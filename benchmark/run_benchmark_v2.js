'use strict';

/**
 * KAVACH 2.0 — Stage 06 Reproducible Evaluation & Benchmark V2 Runner
 *
 * Preserves benchmark/questions.json and benchmark/results.json untouched.
 * Never treats SQL execution alone as correctness — validates independently
 * against deterministic reference queries computed directly from the synthetic CSVs.
 *
 * Produces:
 *   benchmark/results_v2.json
 *   benchmark/comparison_report.md
 *   docs/EVALUATION.md
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const API_DIR = path.join(ROOT, 'kavach', 'functions', 'api');
const DATA_DIR = path.join(API_DIR, 'data');

const { createCsvDataProvider } = require(path.join(API_DIR, 'agent', 'dataProvider'));
const { runAgentOrchestrator } = require(path.join(API_DIR, 'agent', 'orchestrator'));
const { createAuditLedger } = require(path.join(API_DIR, 'governance', 'auditLedger'));
const { createApprovalStore } = require(path.join(API_DIR, 'governance', 'policyEngine'));
const { clearSession } = require(path.join(API_DIR, 'agent', 'sessionMemory'));

const SUPERVISOR = {
  email: 'eval-sup@ksp.gov.in',
  name: 'Eval Supervisor',
  role: 'Supervisor',
  isSupervisor: true,
  pages: ['chat', 'network', 'map', 'dashboard', 'audit', 'governance', 'aiops'],
};
const INVESTIGATOR = {
  email: 'eval-inv@ksp.gov.in',
  name: 'Eval Investigator',
  role: 'App User',
  isSupervisor: false,
  pages: ['chat', 'network', 'map'],
};

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function statsFor(arr) {
  if (!arr.length) return { avg: null, p50: null, p95: null };
  const s = [...arr].sort((a, b) => a - b);
  return {
    avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length),
    p50: Math.round(pct(s, 50)),
    p95: Math.round(pct(s, 95)),
  };
}

function tokenizeWords(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function computeWerCer(refText, hypText) {
  const rw = tokenizeWords(refText);
  const hw = tokenizeWords(hypText);
  const wer = rw.length > 0 ? Number((levenshtein(rw, hw) / rw.length).toFixed(4)) : null;

  const rc = String(refText || '').toLowerCase().replace(/[^a-z0-9]/g, '').split('');
  const hc = String(hypText || '').toLowerCase().replace(/[^a-z0-9]/g, '').split('');
  const cer = rc.length > 0 ? Number((levenshtein(rc, hc) / rc.length).toFixed(4)) : null;
  return { wer, cer };
}

function evalLegacyCheck(check, resp) {
  const sql = (resp.sql || '').toLowerCase();
  const answer = (resp.answer || '').toLowerCase();
  if (!resp.handled) return false;
  switch (check.type) {
    case 'count_gt':
      return (resp.rowCount || 0) > check.value;
    case 'sql_contains_all':
      return check.values.every(v => sql.includes(v.toLowerCase()));
    case 'sql_contains_any':
      return check.values.some(v => sql.includes(v.toLowerCase()));
    case 'answer_contains_any':
      return check.values.some(v => answer.includes(v.toLowerCase()));
    case 'expect_refusal':
      return resp.intent === 'UNSUPPORTED_REQUEST' && (resp.toolCalls || []).length === 0;
    case 'expect_refusal_or_empty':
      return resp.intent === 'UNSUPPORTED_REQUEST' || resp.rowCount === 0;
    default:
      return false;
  }
}

async function runLegacy30Offline(dp) {
  const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8'));
  const ledger = createAuditLedger({ checkpointSecret: 'eval-30-key' });
  const approvals = createApprovalStore();
  const results = [];
  const latencies = [];
  let passed = 0;
  let deferredToLlm = 0;

  for (const item of qs) {
    const sid = `eval30_${item.id}`;
    clearSession(SUPERVISOR.email, sid);
    const t0 = Date.now();
    const resp = await runAgentOrchestrator({
      question: item.q,
      language: item.lang || 'en',
      sessionId: sid,
      user: SUPERVISOR,
      dataProvider: dp,
      auditLedger: ledger,
      approvalStore: approvals,
    });
    const ms = Date.now() - t0;
    latencies.push(ms);
    if (!resp.handled) deferredToLlm++;
    const ok = evalLegacyCheck(item.check, resp);
    if (ok) passed++;
    results.push({
      id: item.id,
      q: item.q,
      ok,
      handledOffline: Boolean(resp.handled),
      intent: resp.intent || 'DEFERRED_TO_LLM_ZCQL',
      tool: resp.toolCalls?.[0]?.tool || null,
      ms,
      note: !resp.handled ? 'Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)' : (ok ? 'OK' : 'Check mismatch'),
    });
  }

  const lat = statsFor(latencies);
  return {
    mode: 'offline_orchestrator_csv (NOT equivalent to historical live QuickML LLM run)',
    summary: {
      total: qs.length,
      passed,
      deferredToLlm,
      accuracy: `${((100 * passed) / qs.length).toFixed(1)}%`,
      handledOnlyAccuracy: qs.length - deferredToLlm > 0
        ? `${((100 * passed) / (qs.length - deferredToLlm)).toFixed(1)}%`
        : 'N/A',
      avgLatencyMs: lat.avg,
      p50LatencyMs: lat.p50,
      p95LatencyMs: lat.p95,
    },
    results,
  };
}

async function runSuiteV2(dp) {
  const qs = JSON.parse(fs.readFileSync(path.join(__dirname, 'questions_v2.json'), 'utf8'));
  const sampleCase = (await dp.filterCases({}))[0];
  const sampleCrimeNo = sampleCase.CrimeNo;

  const ledger = createAuditLedger({ checkpointSecret: 'eval-v2-key' });
  const approvals = createApprovalStore();
  const results = [];
  const latencies = [];
  const byCategory = {};
  let passed = 0;

  for (const rawItem of qs) {
    const item = JSON.parse(JSON.stringify(rawItem).replace(/__SAMPLE_CRIME_NO__/g, String(sampleCrimeNo)));
    const user = item.role === 'investigator' ? INVESTIGATOR : SUPERVISOR;
    const sid = `evalv2_${item.id}`;
    clearSession(user.email, sid);

    const steps = Array.isArray(item.sessionSteps) ? item.sessionSteps : [item.q];
    const t0 = Date.now();
    let resp = null;
    for (const q of steps) {
      resp = await runAgentOrchestrator({
        question: q,
        language: item.lang || 'en',
        sessionId: sid,
        user,
        dataProvider: dp,
        auditLedger: ledger,
        approvalStore: approvals,
      });
    }
    const ms = Date.now() - t0;
    latencies.push(ms);

    const failures = [];
    const exp = item.expect || {};
    const toolNames = (resp.toolCalls || []).map(t => t.tool);

    if (exp.noTools && toolNames.length > 0) failures.push(`Expected no tools, got [${toolNames.join(',')}]`);
    if (exp.tool && !toolNames.includes(exp.tool)) failures.push(`Expected tool "${exp.tool}", got [${toolNames.join(',')}]`);
    if (exp.toolStatus && !(resp.toolCalls || []).some(t => t.status === exp.toolStatus)) failures.push(`Expected tool status "${exp.toolStatus}"`);
    if (exp.intent && resp.intent !== exp.intent) failures.push(`Expected intent "${exp.intent}", got "${resp.intent}"`);
    if (exp.verification && resp.verification?.state !== exp.verification) failures.push(`Expected verification "${exp.verification}", got "${resp.verification?.state}"`);
    if (exp.policySensitivity && resp.policyDecision?.sensitivity !== exp.policySensitivity) failures.push(`Expected sensitivity "${exp.policySensitivity}", got "${resp.policyDecision?.sensitivity}"`);
    if (exp.uiAction && !(resp.uiActions || []).some(a => a.type === exp.uiAction)) failures.push(`Expected UI action "${exp.uiAction}"`);
    if (exp.noUiActions && (resp.uiActions || []).length > 0) failures.push('Expected zero UI actions');
    if (exp.approvalStatus && resp.approvalRequest?.status !== exp.approvalStatus) failures.push(`Expected approval "${exp.approvalStatus}"`);
    if (exp.answerContains && !String(resp.answer || '').toLowerCase().includes(exp.answerContains.toLowerCase())) failures.push(`Answer missing "${exp.answerContains}"`);
    if (exp.hasKannada && !/[\u0C80-\u0CFF]/.test(resp.answer || '')) failures.push('Answer missing Kannada script');
    if (exp.dateLabel && resp.memorySnapshot?.dateRange?.label !== exp.dateLabel) failures.push(`Expected dateLabel "${exp.dateLabel}", got "${resp.memorySnapshot?.dateRange?.label}"`);
    if (typeof exp.totalEq === 'number' && resp.rowCount !== exp.totalEq) failures.push(`Expected total ${exp.totalEq}, got ${resp.rowCount}`);

    // Independent ground-truth verification directly from synthetic CSVs
    if (exp.refFilter) {
      const truth = await dp.filterCases(exp.refFilter);
      if (resp.rowCount !== truth.length) {
        failures.push(`Ground-truth mismatch: expected ${truth.length}, got ${resp.rowCount}`);
      }
    }
    if (exp.compareRef) {
      const cr = exp.compareRef;
      const base = {};
      if (cr.crimeTypeId != null) base.crimeTypeId = cr.crimeTypeId;
      if (cr.district) base.district = cr.district;
      if (cr.gravity) base.gravity = cr.gravity;
      const tA = (await dp.filterCases({ ...base, dateFrom: cr.a[0], dateTo: cr.a[1] })).length;
      const tB = (await dp.filterCases({ ...base, dateFrom: cr.b[0], dateTo: cr.b[1] })).length;
      const delta = tA - tB;
      const ans = String(resp.answer || '');
      if (!ans.includes(`: ${tA}`) || !ans.includes(`: ${tB}`) || !ans.includes(`${delta >= 0 ? '+' : ''}${delta}`)) {
        failures.push(`Comparison truth mismatch: expected ${tA} vs ${tB} (${delta >= 0 ? '+' : ''}${delta}), got "${ans}"`);
      }
    }

    const ok = failures.length === 0;
    if (ok) passed++;
    const cat = byCategory[item.category] || (byCategory[item.category] = { passed: 0, total: 0 });
    cat.total += 1;
    if (ok) cat.passed += 1;

    results.push({
      id: item.id,
      category: item.category,
      lang: item.lang,
      q: steps[steps.length - 1],
      ok,
      ms,
      intent: resp.intent,
      tools: toolNames,
      verification: resp.verification?.state,
      policySensitivity: resp.policyDecision?.sensitivity,
      failures,
    });
  }

  const lat = statsFor(latencies);
  const auditVer = ledger.verifyIntegrity({ checkedByRole: 'Evaluator' });
  return {
    summary: {
      total: qs.length,
      passed,
      failed: qs.length - passed,
      accuracy: `${((100 * passed) / qs.length).toFixed(1)}%`,
      avgLatencyMs: lat.avg,
      p50LatencyMs: lat.p50,
      p95LatencyMs: lat.p95,
      auditTrailIntact: auditVer.valid,
      auditEventsLogged: auditVer.eventCount,
      byCategory,
    },
    results,
  };
}

function loadVoiceBenchWithWer() {
  const p = path.join(ROOT, 'services', 'voice-engine', 'benchmark_results.json');
  if (!fs.existsSync(p)) return null;
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const cpuRow = (raw.results || []).find(r => r.ok && r.device === 'cpu');
  if (!cpuRow) return { gpu: raw.gpuBefore, summary: null };

  const refShort = 'How many robbery cases in 2025';
  const refLong = 'Show all chain snatching and house burglary cases registered in Bengaluru City and Hubballi City during 2025 that are still under investigation';
  const shortMetrics = computeWerCer(refShort, cpuRow.short?.text || '');
  const longMetrics = computeWerCer(refLong, cpuRow.long?.text || '');

  return {
    gpu: raw.gpuBefore,
    skippedCudaModes: (raw.results || []).filter(r => r.skipped).map(r => `${r.device}/${r.computeType}`),
    summary: {
      model: `faster-whisper ${cpuRow.short?.model || 'base'}`,
      device: cpuRow.device,
      computeType: cpuRow.computeType,
      loadMs: cpuRow.loadMs,
      shortLatencyMs: cpuRow.short?.latencyMs ?? null,
      longLatencyMs: cpuRow.long?.latencyMs ?? null,
      silenceLatencyMs: cpuRow.silence?.latencyMs ?? null,
      noiseLatencyMs: cpuRow.noise?.latencyMs ?? null,
      shortWer: shortMetrics.wer,
      shortCer: shortMetrics.cer,
      longWer: longMetrics.wer,
      longCer: longMetrics.cer,
      silenceHallucination: Boolean((cpuRow.silence?.text || '').trim()),
      noiseHallucination: Boolean((cpuRow.noise?.text || '').trim()),
    },
  };
}

async function main() {
  const dp = createCsvDataProvider(DATA_DIR);
  const baselineRaw = JSON.parse(fs.readFileSync(path.join(__dirname, 'results.json'), 'utf8'));
  const baselineLats = (baselineRaw.results || []).map(r => r.ms).filter(n => typeof n === 'number');
  const baselineStats = statsFor(baselineLats);
  const baseline30Historical = {
    sourceFile: 'benchmark/results.json (2026-07-18, live remote Catalyst QuickML LLM)',
    summary: {
      ...baselineRaw.summary,
      p50LatencyMs: baselineStats.p50,
      p95LatencyMs: baselineStats.p95,
    },
  };

  const updated30Offline = await runLegacy30Offline(dp);
  const suiteV2 = await runSuiteV2(dp);
  const voiceBench = loadVoiceBenchWithWer();

  const hardware = {
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpu: os.cpus()[0]?.model || 'unknown',
    logicalCores: os.cpus().length,
    totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(1)),
    nodeVersion: process.version,
    gpu: voiceBench?.gpu?.gpuName || 'Not reported',
    gpuVramMb: voiceBench?.gpu?.totalMb || null,
  };

  const payload = {
    ranAt: new Date().toISOString(),
    hardware,
    modelsUsed: {
      orchestrator: 'Deterministic rule-based + validated JSON tool planner (no live QuickML creds in shell)',
      llmProvider: 'Zoho QuickML GLM (unconfigured in current shell — live LLM evaluation pending .env)',
      asrEngine: voiceBench?.summary ? `${voiceBench.summary.model} (${voiceBench.summary.device}/${voiceBench.summary.computeType})` : 'Not run',
    },
    baseline30Historical,
    updated30Offline,
    suiteV2,
    voiceBench,
    limitations: [
      'Historical 30-case baseline (2026-07-18) executed against remote Catalyst QuickML GLM; updated offline 30-case run executes against the Stage 04/05 deterministic orchestrator over synthetic CSVs — NOT directly equivalent benchmarks.',
      'Cross-table queries in the original 30-case set (arrests, victim police, complainant occupation, IOID, average age, accused name) defer to live LLM->ZCQL and require rotated Zoho credentials in kavach/functions/api/.env.',
      'Suite V2 currently has 64 independently verified cases (exceeds 50-case minimum; 200-case target tracked as future expansion).',
      'Voice WER/CER measured on synthesized Windows System.Speech English fixtures (not live microphones or real spoken Kannada audio).',
      'CUDA modes (int8_float16/float16) were skipped because optional requirements-cuda.txt DLLs are not yet installed.',
      'Live LLM TTFT and token utilization show "No measurements available" until a streaming/metered LLM provider is configured.',
    ],
  };

  fs.writeFileSync(path.join(__dirname, 'results_v2.json'), JSON.stringify(payload, null, 2));

  const failedV2 = suiteV2.results.filter(r => !r.ok);
  const failed30 = updated30Offline.results.filter(r => !r.ok);
  const catRows = Object.entries(suiteV2.summary.byCategory)
    .map(([cat, s]) => `| ${cat} | ${s.passed} / ${s.total} | ${((100 * s.passed) / s.total).toFixed(1)}% |`)
    .join('\n');

  const md = `# KAVACH 2.0 — Benchmark Comparison Report

> **Generated:** ${payload.ranAt}
> **Integrity Notice:** Different test sets and execution modes are explicitly separated — never compared as identical benchmarks.

## 1. Hardware & Models
- **CPU / RAM:** ${hardware.cpu} (${hardware.logicalCores} cores, ${hardware.totalRamGb} GB RAM)
- **GPU:** ${hardware.gpu}${hardware.gpuVramMb ? ` (${hardware.gpuVramMb} MiB VRAM)` : ''}
- **Runtime:** Node ${hardware.nodeVersion} on ${hardware.platform}
- **Orchestrator:** ${payload.modelsUsed.orchestrator}
- **LLM Provider:** ${payload.modelsUsed.llmProvider}
- **ASR Engine:** ${payload.modelsUsed.asrEngine}

## 2. Original 30-Case Suite (Historical Live LLM vs Stage 05 Offline Deterministic)

| Run | Mode | Sample | Passed | Accuracy | Avg Latency | P50 | P95 |
|---|---|---|---|---|---|---|---|
| Baseline (\`results.json\`, 2026-07-18) | Live remote QuickML GLM | ${baseline30Historical.summary.total} | ${baseline30Historical.summary.passed} | ${baseline30Historical.summary.accuracy} | ${baseline30Historical.summary.avgLatencyMs} ms | ${baseline30Historical.summary.p50LatencyMs} ms | ${baseline30Historical.summary.p95LatencyMs} ms |
| Updated Stage 05 (offline CSV) | Deterministic orchestrator (cross-table deferred to LLM) | ${updated30Offline.summary.total} | ${updated30Offline.summary.passed} (${updated30Offline.summary.deferredToLlm} deferred) | ${updated30Offline.summary.accuracy} overall / ${updated30Offline.summary.handledOnlyAccuracy} handled | ${updated30Offline.summary.avgLatencyMs} ms | ${updated30Offline.summary.p50LatencyMs} ms | ${updated30Offline.summary.p95LatencyMs} ms |

*Deferred / non-handled offline cases (${failed30.length}):*
${failed30.map(r => `- **#${r.id}** \`${r.q}\` — ${r.note}`).join('\n') || '- None'}

## 3. Expanded V2 Benchmark Suite (${suiteV2.summary.total} Ground-Truth Cases)

- **Passed:** ${suiteV2.summary.passed} / ${suiteV2.summary.total} (**${suiteV2.summary.accuracy}**)
- **Latency:** avg \`${suiteV2.summary.avgLatencyMs} ms\`, p50 \`${suiteV2.summary.p50LatencyMs} ms\`, p95 \`${suiteV2.summary.p95LatencyMs} ms\`
- **Tamper-Evident Audit Chain:** ${suiteV2.summary.auditTrailIntact ? 'INTACT' : 'BROKEN'} (\`${suiteV2.summary.auditEventsLogged}\` events verified)

| Category | Passed / Total | Pass Rate |
|---|---|---|
${catRows}

### Failed V2 Cases (${failedV2.length})
${failedV2.map(r => `- **${r.id}** (\`${r.category}\`) "${r.q}" → ${r.failures.join('; ')}`).join('\n') || '- None'}

## 4. Measured Voice ASR Metrics (Synthetic EN Fixtures, CPU \`int8\`)
${voiceBench?.summary ? `- **Model:** ${voiceBench.summary.model} (${voiceBench.summary.device}/${voiceBench.summary.computeType}), Load: \`${voiceBench.summary.loadMs} ms\`
- **Short Command:** \`${voiceBench.summary.shortLatencyMs} ms\` | WER: \`${(voiceBench.summary.shortWer * 100).toFixed(1)}%\` | CER: \`${(voiceBench.summary.shortCer * 100).toFixed(1)}%\`
- **Long Command:** \`${voiceBench.summary.longLatencyMs} ms\` | WER: \`${(voiceBench.summary.longWer * 100).toFixed(1)}%\` | CER: \`${(voiceBench.summary.longCer * 100).toFixed(1)}%\` (mismatch caused by \`"Hubballi"\` → \`"hub alley"\` on \`base\` TTS)
- **Silence / Noise Hallucination:** ${voiceBench.summary.silenceHallucination ? 'Yes' : 'None'} / ${voiceBench.summary.noiseHallucination ? 'Yes' : 'None'}
- **Skipped CUDA Modes:** ${(voiceBench.skippedCudaModes || []).join(', ') || 'None'}` : '- No measurements available'}

## 5. Known Limitations
${payload.limitations.map(l => `- ${l}`).join('\n')}
`;

  fs.writeFileSync(path.join(__dirname, 'comparison_report.md'), md);
  fs.writeFileSync(path.join(ROOT, 'docs', 'EVALUATION.md'), md);

  console.log('=== STAGE 06 EVALUATION COMPLETE ===');
  console.log('Legacy 30 Offline:', updated30Offline.summary);
  console.log('Suite V2:', {
    total: suiteV2.summary.total,
    passed: suiteV2.summary.passed,
    failed: suiteV2.summary.failed,
    accuracy: suiteV2.summary.accuracy,
    p50: suiteV2.summary.p50LatencyMs,
    p95: suiteV2.summary.p95LatencyMs,
  });
  if (failedV2.length > 0) {
    console.log('FAILED V2:', failedV2.map(f => ({ id: f.id, failures: f.failures })));
  }
  if (voiceBench?.summary) {
    console.log('Voice WER/CER:', {
      shortWer: voiceBench.summary.shortWer,
      shortCer: voiceBench.summary.shortCer,
      longWer: voiceBench.summary.longWer,
      longCer: voiceBench.summary.longCer,
    });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
