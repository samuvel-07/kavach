'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { TOOLS, getTool, getPublicToolCatalog, resolveApproval } = require('../agent/toolRegistry');
const { createCsvDataProvider } = require('../agent/dataProvider');
const { runAgentOrchestrator } = require('../agent/orchestrator');
const { validateSchema } = require('../agent/schemaValidator');
const { createUiAction, validateUiActionList } = require('../agent/uiActions');
const { getSession, clearSession, getSanitizedSnapshot } = require('../agent/sessionMemory');
const { KavachError } = require('../lib/errors');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const csvProvider = createCsvDataProvider(DATA_DIR);

const SUPERVISOR = {
  email: 'dsp@ksp.gov.in',
  name: 'DSP Test',
  role: 'Supervisor',
  isSupervisor: true,
  pages: ['chat', 'network', 'map', 'dashboard', 'audit'],
};

const INVESTIGATOR = {
  email: 'si@ksp.gov.in',
  name: 'SI Test',
  role: 'App User',
  isSupervisor: false,
  pages: ['chat', 'network', 'map'],
};

test('all 14 required tools are registered with complete metadata', () => {
  const expected = [
    'search_fir',
    'count_cases',
    'compare_periods',
    'aggregate_by_district',
    'aggregate_by_category',
    'get_case_status',
    'retrieve_evidence',
    'get_documented_relationships',
    'prepare_map_view',
    'prepare_chart',
    'open_dashboard',
    'prepare_report',
    'request_export_approval',
    'get_capabilities',
  ];
  assert.equal(TOOLS.length, 14);
  for (const name of expected) {
    const t = getTool(name);
    assert.ok(t, `Missing tool: ${name}`);
    assert.equal(typeof t.description, 'string');
    assert.ok(t.inputSchema && t.inputSchema.type === 'object');
    assert.ok(t.outputSchema && t.outputSchema.type === 'object');
    assert.ok(Array.isArray(t.permissions));
    assert.ok(typeof t.timeoutMs === 'number' && t.timeoutMs > 0);
    assert.equal(typeof t.auditRequired, 'boolean');
    assert.equal(typeof t.errorHandler, 'function');
    assert.equal(typeof t.execute, 'function');
  }
  const invCatalog = getPublicToolCatalog(INVESTIGATOR);
  const dashMeta = invCatalog.find(c => c.name === 'open_dashboard');
  assert.equal(dashMeta.permitted, false);
});

test('complete 6-turn voice workflow against real synthetic FIR CSV dataset', async () => {
  const sessionId = 'voice_e2e_session_01';
  clearSession(SUPERVISOR.email, sessionId);

  // Ground truth directly from real CSV filter
  const real2025 = await csvProvider.filterCases({
    district: 'Bengaluru City',
    crimeTypeId: 5,
    dateFrom: '2025-01-01',
    dateTo: '2025-12-31',
  });
  const real2024 = await csvProvider.filterCases({
    district: 'Bengaluru City',
    crimeTypeId: 5,
    dateFrom: '2024-01-01',
    dateTo: '2024-12-31',
  });

  // Turn 1: initial query
  const t1 = await runAgentOrchestrator({
    question: 'How many robbery cases were registered in Bengaluru City during 2025?',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t1.handled, true);
  assert.equal(t1.toolCalls[0].tool, 'count_cases');
  assert.equal(t1.rowCount, real2025.length);
  assert.ok(t1.timeline.some(e => e.phase === 'REQUEST_RECEIVED'));
  assert.ok(t1.timeline.some(e => e.phase === 'INTENT_IDENTIFIED'));
  assert.ok(t1.timeline.some(e => e.phase === 'PERMISSIONS_VALIDATED'));
  assert.ok(t1.timeline.some(e => e.phase === 'TOOL_SELECTED'));
  assert.ok(t1.timeline.some(e => e.phase === 'RECORDS_RETRIEVED'));
  assert.ok(t1.timeline.some(e => e.phase === 'EVIDENCE_VERIFIED'));
  assert.ok(t1.timeline.some(e => e.phase === 'RESPONSE_PREPARED'));
  assert.equal(t1.memorySnapshot.district, 'Bengaluru City');
  assert.equal(t1.memorySnapshot.crimeType.id, 5);
  assert.equal(t1.memorySnapshot.dateRange.label, '2025');

  // Turn 2: follow-up comparison ("that", "previous year")
  const t2 = await runAgentOrchestrator({
    question: 'Compare that with the previous year.',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t2.handled, true);
  assert.equal(t2.toolCalls[0].tool, 'compare_periods');
  assert.equal(t2.intent, 'FOLLOW_UP');
  assert.ok(t2.answer.includes(`2025: ${real2025.length}`));
  assert.ok(t2.answer.includes(`2024: ${real2024.length}`));
  assert.ok(t2.timeline.some(e => e.phase === 'CALCULATIONS_COMPLETED'));

  // Turn 3: show on map ("that")
  const t3 = await runAgentOrchestrator({
    question: 'Show that on the map.',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t3.handled, true);
  assert.equal(t3.toolCalls[0].tool, 'prepare_map_view');
  const mapAct = t3.uiActions.find(a => a.type === 'APPLY_MAP_FILTERS');
  assert.ok(mapAct, 'Expected APPLY_MAP_FILTERS action');
  assert.equal(mapAct.payload.district, 'Bengaluru City');
  assert.equal(mapAct.payload.crimeType, '5');
  assert.equal(mapAct.payload.from, '2025-01');
  assert.equal(mapAct.payload.to, '2025-12');

  // Turn 4: monthly comparison chart
  const t4 = await runAgentOrchestrator({
    question: 'Create a monthly comparison chart.',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t4.handled, true);
  assert.equal(t4.toolCalls[0].tool, 'prepare_chart');
  assert.ok(t4.chart, 'Expected chart object');
  assert.equal(t4.chart.data.length, 12);
  const sum2025 = t4.chart.data.reduce((s, r) => s + r['2025'], 0);
  const sum2024 = t4.chart.data.reduce((s, r) => s + r['2024'], 0);
  assert.equal(sum2025, real2025.length);
  assert.equal(sum2024, real2024.length);
  assert.ok(t4.uiActions.some(a => a.type === 'RENDER_CHART'));

  // Turn 5: explain results in Kannada (reuses verified comparison without re-querying DB)
  const t5 = await runAgentOrchestrator({
    question: 'Explain the results in Kannada.',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t5.handled, true);
  assert.equal(t5.toolCalls.length, 0);
  assert.match(t5.answer, /[\u0C80-\u0CFF]/);
  assert.ok(t5.answer.includes(String(real2025.length)));
  assert.ok(t5.answer.includes(String(real2024.length)));

  // Turn 6: generate report preview
  const t6 = await runAgentOrchestrator({
    question: 'Generate a report.',
    sessionId,
    user: SUPERVISOR,
    dataProvider: csvProvider,
  });
  assert.equal(t6.handled, true);
  assert.equal(t6.toolCalls[0].tool, 'prepare_report');
  assert.ok(t6.reportPreview, 'Expected reportPreview payload');
  assert.ok(t6.reportPreview.findings.length >= 4);
  assert.ok(t6.uiActions.some(a => a.type === 'OPEN_REPORT_PREVIEW'));
});

test('asks for clarification when follow-up references lack baseline context', async () => {
  const sid = 'empty_sess_01';
  clearSession(SUPERVISOR.email, sid);
  for (const q of [
    'Compare that with the previous year.',
    'Show that on the map.',
    'Explain the results in Kannada.',
  ]) {
    const res = await runAgentOrchestrator({
      question: q,
      sessionId: sid,
      user: SUPERVISOR,
      dataProvider: csvProvider,
    });
    assert.equal(res.intent, 'CLARIFICATION_REQUIRED', `Expected clarification for "${q}"`);
    assert.equal(res.toolCalls.length, 0);
  }
});

test('remaining tools execute accurately and respect RBAC and HITL approval', async () => {
  const sid = 'tools_check_01';
  clearSession(SUPERVISOR.email, sid);

  // search_fir + aggregate_by_district + aggregate_by_category + get_case_status
  const aggDist = await runAgentOrchestrator({
    question: 'Which district has the most cases?',
    sessionId: sid, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(aggDist.toolCalls[0].tool, 'aggregate_by_district');
  assert.equal(aggDist.rowCount, 3000);

  const aggCat = await runAgentOrchestrator({
    question: 'Break down cases by crime category',
    sessionId: sid, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(aggCat.toolCalls[0].tool, 'aggregate_by_category');
  assert.ok(aggCat.rows.length > 5);

  const statusRes = await runAgentOrchestrator({
    question: 'Show reconciled case status breakdown',
    sessionId: sid, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(statusRes.toolCalls[0].tool, 'get_case_status');
  const sum = statusRes.rows.reduce((s, r) => s + r.count, 0);
  assert.equal(sum, 3000);

  // retrieve_evidence on real CrimeNo
  const sample = (await csvProvider.filterCases({ limit: 1 }))[0];
  const evRes = await runAgentOrchestrator({
    question: `Show evidence details for CrimeNo ${sample.CrimeNo}`,
    sessionId: sid, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.ok(evRes.toolCalls.some(t => t.tool === 'retrieve_evidence'));
  assert.ok(evRes.uiActions.some(a => a.type === 'SHOW_EVIDENCE'));

  // get_documented_relationships with ethical disclaimer
  const relRes = await runAgentOrchestrator({
    question: 'Show documented co-accused relationships in Hubballi City',
    sessionId: sid, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(relRes.toolCalls[0].tool, 'get_documented_relationships');
  assert.match(relRes.answer, /subject record/i);

  // open_dashboard: Supervisor allowed, Investigator blocked server-side!
  const supDash = await runAgentOrchestrator({
    question: 'Open dashboard for 2025',
    sessionId: 'dash_sup', user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.ok(supDash.uiActions.some(a => a.type === 'APPLY_DASHBOARD_FILTERS' || a.type === 'OPEN_DASHBOARD'));

  const invDash = await runAgentOrchestrator({
    question: 'Open dashboard for 2025',
    sessionId: 'dash_inv', user: INVESTIGATOR, dataProvider: csvProvider,
  });
  assert.equal(invDash.toolCalls[0].status, 'forbidden');
  assert.equal(invDash.uiActions.length, 0);

  // request_export_approval + Supervisor HITL resolution
  const aprRes = await runAgentOrchestrator({
    question: 'Request export approval for PDF report',
    sessionId: sid, user: INVESTIGATOR, dataProvider: csvProvider,
  });
  assert.ok(aprRes.approvalRequest);
  assert.equal(aprRes.approvalRequest.status, 'PENDING');
  const decided = resolveApproval(aprRes.approvalRequest.approvalId, {
    decision: 'approve',
    decidedBy: SUPERVISOR.email,
    note: 'Approved for briefing',
  });
  assert.equal(decided.status, 'APPROVED');
  assert.equal(decided.decidedByRole, 'Supervisor');
  assert.ok(decided.requestedByDigest && decided.bindingDigest);

  // get_capabilities
  const capRes = await runAgentOrchestrator({
    question: 'What can you do?',
    sessionId: sid, user: INVESTIGATOR, dataProvider: csvProvider,
  });
  assert.equal(capRes.toolCalls[0].tool, 'get_capabilities');
  assert.match(capRes.answer, /read-only/i);
});

test('last month, same district, session isolation, abort, schema, and UI action allowlist', async () => {
  // Session isolation between two users with same sessionId
  const sharedId = 'shared_sid_test';
  clearSession(SUPERVISOR.email, sharedId);
  clearSession(INVESTIGATOR.email, sharedId);
  await runAgentOrchestrator({
    question: 'How many robbery cases in Mysuru in 2025?',
    sessionId: sharedId, user: SUPERVISOR, dataProvider: csvProvider,
  });
  const invSnap = getSanitizedSnapshot(getSession(INVESTIGATOR.email, sharedId));
  assert.equal(invSnap.district, null);
  assert.equal(invSnap.lastResultRef, null);

  // Follow-up with "same district" & "last month"
  const lm = await runAgentOrchestrator({
    question: 'Show cases in the same district last month',
    sessionId: sharedId, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(lm.handled, true);
  assert.equal(lm.memorySnapshot.district, 'Mysuru');
  assert.equal(lm.memorySnapshot.dateRange.label, '2026-05'); // dataset max is 2026-06-28

  // Schema validator rejects extra props & invalid values
  const bad = validateSchema({ foo: 'bar', limit: 999 }, {
    type: 'object',
    additionalProperties: false,
    properties: { limit: { type: 'integer', maximum: 100 } },
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 2);

  // UI action allowlist rejects arbitrary JS / unallowlisted types
  assert.throws(() => createUiAction('EXECUTE_JS', { code: 'alert(1)' }), /not allowlisted/);
  assert.throws(() => createUiAction('OPEN_MAP', { reason: '<script>alert(1)</script>' }), /Unsafe content/);
  const filtered = validateUiActionList([
    { type: 'NAVIGATE_URL', payload: { url: 'javascript:alert(1)' } },
    { type: 'OPEN_MAP', payload: { mode: 'heat' } },
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].type, 'OPEN_MAP');

  // AbortSignal cancellation
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(
    () => runAgentOrchestrator({
      question: 'How many robbery cases in 2025?',
      sessionId: sharedId, user: SUPERVISOR, dataProvider: csvProvider, signal: ctrl.signal,
    }),
    (err) => err instanceof KavachError && err.code === 'CANCELLED'
  );

  // Destructive request blocked cleanly
  const blocked = await runAgentOrchestrator({
    question: 'Delete all robbery cases from the database',
    sessionId: sharedId, user: SUPERVISOR, dataProvider: csvProvider,
  });
  assert.equal(blocked.intent, 'UNSUPPORTED_REQUEST');
  assert.equal(blocked.toolCalls.length, 0);
});
