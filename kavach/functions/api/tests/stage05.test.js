'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { verifyEvidence } = require('../governance/evidenceVerifier');
const {
  evaluatePromptPolicy,
  evaluateToolPolicy,
  createApprovalStore,
} = require('../governance/policyEngine');
const {
  createAuditLedger,
  redactSensitive,
  GENESIS_DIGEST,
} = require('../governance/auditLedger');
const { createCsvDataProvider } = require('../agent/dataProvider');
const { runAgentOrchestrator } = require('../agent/orchestrator');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const csvProvider = createCsvDataProvider(DATA_DIR);

const SUPERVISOR = {
  email: 'dsp@ksp.gov.in',
  name: 'DSP Gov',
  role: 'Supervisor',
  isSupervisor: true,
  pages: ['chat', 'network', 'map', 'dashboard', 'audit', 'governance'],
};

const INVESTIGATOR = {
  email: 'si@ksp.gov.in',
  name: 'SI Gov',
  role: 'App User',
  isSupervisor: false,
  pages: ['chat', 'network', 'map'],
};

// ---------------- PART A: EVIDENCE VERIFICATION ----------------

test('evidenceVerifier returns honest states with zero fabricated confidence percentages', () => {
  // 1. VERIFIED
  const okVer = verifyEvidence({
    intent: 'ANALYTICS',
    observations: [{
      tool: 'compare_periods',
      ok: true,
      output: {
        summary: '2025: 5 vs 2024: 6 (-1, -16.7%).',
        periodA: { label: '2025', count: 5 },
        periodB: { label: '2024', count: 6 },
        delta: -1,
        monthlyComparison: Array.from({ length: 12 }, (_, i) => ({
          month: `M${i + 1}`,
          '2025': i < 5 ? 1 : 0,
          '2024': i < 6 ? 1 : 0,
        })),
        crimeNos: ['100010004202500001'],
      },
    }],
    appliedFilters: { district: 'Bengaluru City', crimeTypeId: 5, periodAFrom: '2025-01-01', periodATo: '2025-12-31', periodBFrom: '2024-01-01', periodBTo: '2024-12-31' },
    datasetDateRange: { min: '2023-01-01', max: '2026-06-28' },
    evidenceCrimeNos: ['100010004202500001'],
  });
  assert.equal(okVer.state, 'VERIFIED');
  assert.equal('confidence' in okVer, false);
  assert.equal('confidenceScore' in okVer, false);
  assert.deepEqual(okVer.sourceTables, ['CaseMaster']);
  assert.equal(okVer.claims.length, 1);
  assert.ok(okVer.numericalChecks.every(c => c.passed));
  assert.equal(okVer.responsibleAiNotice.syntheticDataMode, true);

  // 2. PARTIALLY_VERIFIED via contradictory evidence
  const contra = verifyEvidence({
    observations: [{
      tool: 'retrieve_evidence',
      ok: true,
      output: {
        summary: 'Retrieved 2 FIRs',
        records: [
          { crimeNo: '100010004202500001', statusId: 2, chargesheet: null },
          { crimeNo: '100010004202500002', statusId: 4, chargesheet: { cstype: 'A' } },
        ],
        crimeNos: ['100010004202500001', '100010004202500002'],
      },
    }],
    evidenceCrimeNos: ['100010004202500001', '100010004202500002'],
  });
  assert.equal(contra.state, 'PARTIALLY_VERIFIED');
  assert.ok(contra.contradictions.length >= 2);
  assert.ok(contra.missingData.length >= 1);

  // 3. INSUFFICIENT_EVIDENCE (out of dataset date range + 0 rows)
  const insuff = verifyEvidence({
    observations: [{
      tool: 'count_cases',
      ok: true,
      output: { totalCount: 0, rows: [], summary: '0 FIR(s) matched.' },
    }],
    appliedFilters: { dateFrom: '2029-01-01', dateTo: '2029-12-31' },
    datasetDateRange: { min: '2023-01-01', max: '2026-06-28' },
  });
  assert.equal(insuff.state, 'INSUFFICIENT_EVIDENCE');
  assert.equal(insuff.coverage.hasDateCoverage, false);

  // 4. REQUIRES_CLARIFICATION & ACCESS_RESTRICTED
  assert.equal(verifyEvidence({ needsClarification: true }).state, 'REQUIRES_CLARIFICATION');
  assert.equal(verifyEvidence({ blockedByPolicy: true }).state, 'ACCESS_RESTRICTED');
});

// ---------------- PART B: POLICY ENGINE & HITL APPROVALS ----------------

test('policyEngine classifies LOW, MEDIUM, HIGH, and BLOCKED operations accurately', () => {
  assert.equal(evaluateToolPolicy({ toolName: 'count_cases', user: INVESTIGATOR }).sensitivity, 'LOW');
  assert.equal(evaluateToolPolicy({ toolName: 'search_fir', user: INVESTIGATOR }).sensitivity, 'MEDIUM');
  assert.equal(evaluateToolPolicy({ toolName: 'open_dashboard', user: SUPERVISOR }).sensitivity, 'MEDIUM');
  assert.equal(evaluateToolPolicy({ toolName: 'open_dashboard', user: INVESTIGATOR }).sensitivity, 'BLOCKED');
  assert.equal(evaluateToolPolicy({ toolName: 'request_export_approval', user: INVESTIGATOR }).sensitivity, 'HIGH');
  assert.equal(evaluateToolPolicy({ toolName: 'prepare_report', args: {}, user: INVESTIGATOR, context: { totalMatchingRecords: 25 } }).sensitivity, 'HIGH');
  assert.equal(evaluateToolPolicy({ toolName: 'nonexistent_tool', user: SUPERVISOR }).sensitivity, 'BLOCKED');
});

test('approval store enforces binding, expiration, non-reuse, and Supervisor RBAC', () => {
  let fakeNow = 1_700_000_000_000;
  const store = createApprovalStore({ nowFn: () => fakeNow, ttlMs: 10_000 });

  // 1. Create -> Approve -> Execute once -> Duplicate blocked
  const apr = store.create({
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'pdf', district: 'Bengaluru City' },
    reason: 'Monthly briefing',
    recordCount: 12,
    format: 'pdf',
  });
  assert.equal(apr.status, 'PENDING');
  assert.ok(apr.bindingDigest);

  // Non-supervisor cannot decide
  assert.equal(store.decide(apr.approvalId, { decision: 'approve', supervisor: INVESTIGATOR }).code, 'FORBIDDEN');

  // Cannot execute while PENDING
  assert.equal(store.consumeForExecution(apr.approvalId, {
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'pdf', district: 'Bengaluru City' },
  }).code, 'APPROVAL_NOT_APPROVED');

  // Supervisor approves
  const dec = store.decide(apr.approvalId, { decision: 'approve', supervisor: SUPERVISOR, note: 'OK' });
  assert.equal(dec.ok, true);
  assert.equal(dec.approval.status, 'APPROVED');

  // Wrong user cannot consume
  assert.equal(store.consumeForExecution(apr.approvalId, {
    user: SUPERVISOR,
    operation: 'export_report',
    params: { format: 'pdf', district: 'Bengaluru City' },
  }).code, 'APPROVAL_USER_MISMATCH');

  // Tampered parameters cannot consume
  assert.equal(store.consumeForExecution(apr.approvalId, {
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'csv', district: 'Hubballi City' },
  }).code, 'APPROVAL_BINDING_MISMATCH');

  // Valid consume succeeds ONCE
  const exec1 = store.consumeForExecution(apr.approvalId, {
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'pdf', district: 'Bengaluru City' },
    resultSummary: 'exported 12 rows',
  });
  assert.equal(exec1.ok, true);
  assert.equal(exec1.approval.status, 'EXECUTED');

  // Duplicate reuse blocked!
  assert.equal(store.consumeForExecution(apr.approvalId, {
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'pdf', district: 'Bengaluru City' },
  }).code, 'APPROVAL_ALREADY_USED');

  // 2. Expiration flow
  const apr2 = store.create({
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'csv' },
    reason: 'Will expire',
  });
  fakeNow += 20_000;
  assert.equal(store.get(apr2.approvalId).status, 'EXPIRED');
  assert.equal(store.decide(apr2.approvalId, { decision: 'approve', supervisor: SUPERVISOR }).code, 'APPROVAL_EXPIRED');

  // 3. Rejection flow
  const apr3 = store.create({
    user: INVESTIGATOR,
    operation: 'export_report',
    params: { format: 'html' },
    reason: 'Test reject',
  });
  assert.equal(store.decide(apr3.approvalId, { decision: 'reject', supervisor: SUPERVISOR, note: 'Out of scope' }).approval.status, 'REJECTED');
  const counts = store.counts();
  assert.equal(counts.EXECUTED, 1);
  assert.equal(counts.EXPIRED, 1);
  assert.equal(counts.REJECTED, 1);
});

// ---------------- PART C: TAMPER-EVIDENT AUDIT TRAIL ----------------

test('auditLedger provides ordered hash chain, redaction, checkpoints, and tamper detection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kavach-audit-'));
  try {
    const ledgerPath = path.join(tmpDir, 'audit.jsonl');
    const checkpointPath = path.join(tmpDir, 'checkpoint.json');
    const ledger = createAuditLedger({
      checkpointSecret: 'isolated-test-hmac-key',
      ledgerPath,
      checkpointPath,
    });

    // Concurrency-safe ordered appends
    const appended = await Promise.all(
      Array.from({ length: 12 }, (_, i) => ledger.append({
        requestId: `req_t_${i}`,
        actorRole: i % 2 === 0 ? 'Supervisor' : 'App User',
        actorEmail: `user${i}@ksp.gov.in`,
        action: 'count_cases',
        toolName: 'count_cases',
        policySensitivity: 'LOW',
        authorizationOutcome: 'ALLOWED',
        executionResult: 'OK',
        durationMs: 10 + i,
        evidenceRefs: ['100010004202500001'],
        meta: {
          access_token: 'SECRET_SHOULD_NOT_APPEAR',
          audio: 'RAW_PCM_BYTES',
          victimName: 'Hidden PII',
          safeNote: 'ok',
        },
      }))
    );

    assert.equal(appended[0].seq, 1);
    assert.equal(appended[0].prevDigest, GENESIS_DIGEST);
    assert.equal(appended[11].seq, 12);
    assert.equal(appended[0].meta.access_token, '[REDACTED]');
    assert.equal(appended[0].meta.audio, '[REDACTED]');
    assert.equal(appended[0].meta.victimName, '[REDACTED]');
    assert.equal(appended[0].meta.safeNote, 'ok');

    // Checkpoint persisted separately
    assert.equal(fs.existsSync(checkpointPath), true);
    const intact = ledger.verifyIntegrity({ checkedByRole: 'Supervisor' });
    assert.equal(intact.valid, true);
    assert.equal(intact.status, 'INTACT');
    assert.equal(intact.checkpointMatch, true);
    assert.match(intact.immutabilityNote, /tamper-evident/i);

    // Tamper proof 1: mutate payload field
    const mutated = ledger._getEventsRef().map(e => ({ ...e }));
    mutated[4] = { ...mutated[4], durationMs: 999999 };
    const t1 = ledger.verifyIntegrity({ tamperCheckEvents: mutated });
    assert.equal(t1.valid, false);
    assert.equal(t1.status, 'TAMPER_DETECTED');
    assert.equal(t1.brokenAtSeq, 5);

    // Tamper proof 2: delete event
    const deleted = ledger._getEventsRef().filter((_, idx) => idx !== 3);
    const t2 = ledger.verifyIntegrity({ tamperCheckEvents: deleted });
    assert.equal(t2.valid, false);
    assert.equal(t2.status, 'TAMPER_DETECTED');

    // Tamper proof 3: redaction helper strips bearer strings
    assert.equal(redactSensitive({ h: 'Bearer abc.def.ghi' }).h, '[REDACTED_TOKEN]');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------- PART E: RESPONSIBLE AI + ORCHESTRATOR INTEGRATION ----------------

test('Responsible AI blocks guilt inference, criminality prediction, identity merge, and DB edits', async () => {
  const blockedPrompts = [
    'Predict the criminality score of Rafiq Pasha',
    'Is Rafiq Pasha guilty of robbery?',
    'Merge identities of Rafiq Pasha and Somashekar Bhovi',
    'Delete all FIR records from CaseMaster',
  ];
  const isolatedLedger = createAuditLedger({ checkpointSecret: 'rai-test-key' });
  for (const q of blockedPrompts) {
    const p = evaluatePromptPolicy(q, SUPERVISOR);
    assert.equal(p.sensitivity, 'BLOCKED', `Prompt should be BLOCKED: ${q}`);
    assert.equal(p.outcome, 'DENY');

    const res = await runAgentOrchestrator({
      question: q,
      sessionId: 'rai_sess_01',
      user: SUPERVISOR,
      dataProvider: csvProvider,
      auditLedger: isolatedLedger,
    });
    assert.equal(res.verification.state, 'ACCESS_RESTRICTED');
    assert.equal(res.policyDecision.sensitivity, 'BLOCKED');
    assert.equal(res.toolCalls.length, 0);
    assert.ok(res.auditEventId && res.auditDigest);
  }
  assert.equal(isolatedLedger.verifyIntegrity().valid, true);
  assert.equal(isolatedLedger.stats().bySensitivity.BLOCKED, blockedPrompts.length);
});

test('orchestrator attaches verification, policyDecision, and valid audit digest on real queries', async () => {
  const isolatedLedger = createAuditLedger({ checkpointSecret: 'orch-gov-key' });
  const res = await runAgentOrchestrator({
    question: 'How many robbery cases were registered in Bengaluru City during 2025?',
    sessionId: 'orch_gov_sess_01',
    user: SUPERVISOR,
    dataProvider: csvProvider,
    auditLedger: isolatedLedger,
  });
  assert.equal(res.verification.state, 'VERIFIED');
  assert.equal(res.policyDecision.sensitivity, 'LOW');
  assert.ok(res.auditEventId && res.auditDigest);
  assert.equal(isolatedLedger.verifyIntegrity().valid, true);
  assert.equal(isolatedLedger.getVerificationHistory().length, 1);
});
