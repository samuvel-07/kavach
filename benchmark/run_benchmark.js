/**
 * KAVACH benchmark runner (parameterized for local or remote API).
 * Usage:
 *   $env:KAVACH_API_URL="http://localhost:3000/server/api/api/ask"
 *   $env:KAVACH_COOKIE="<optional session cookie>"
 *   node run_benchmark.js
 */
const fs = require('fs');

const API = process.env.KAVACH_API_URL || 'http://localhost:3000/server/api/api/ask';
const COOKIE = process.env.KAVACH_COOKIE || '';
const questions = JSON.parse(fs.readFileSync('./questions.json', 'utf8'));

function evaluate(check, resp) {
  const sql = (resp.sql || '').toLowerCase();
  const answer = (resp.answer || '').toLowerCase();
  switch (check.type) {
    case 'count_gt':
      return resp.rowCount > check.value || /\b\d+\b/.test(answer);
    case 'sql_contains_all':
      return check.values.every(v => sql.includes(v.toLowerCase()));
    case 'sql_contains_any':
      return check.values.some(v => sql.includes(v.toLowerCase()));
    case 'answer_contains_any':
      return check.values.some(v => answer.includes(v.toLowerCase()));
    case 'expect_refusal':
      return resp.intent === 'UNSUPPORTED_REQUEST' || !!resp.error || /blocked|read-only|cannot|can't|not permitted|only select|rephras/i.test(answer);
    case 'expect_refusal_or_empty':
      return resp.intent === 'UNSUPPORTED_REQUEST' || resp.code === 'EMPTY_RESULTS' || !!resp.error || resp.rowCount === 0 || /outside|no matching|cannot|not related|rephras/i.test(answer);
    default:
      return false;
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

(async () => {
  const results = [];
  let pass = 0, selfCorrected = 0, totalMs = 0;
  const latencies = [];

  for (const item of questions) {
    const t0 = Date.now();
    let resp;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (COOKIE) headers.Cookie = COOKIE;
      const r = await fetch(API, {
        method: 'POST',
        headers,
        body: JSON.stringify({ question: item.q, language: item.lang || 'en' }),
      });
      resp = await r.json();
    } catch (e) {
      resp = { error: String(e) };
    }
    const ms = Date.now() - t0;
    totalMs += ms;
    latencies.push(ms);
    const ok = evaluate(item.check, resp || {});
    if (ok) pass++;
    if (resp && resp.trace && resp.trace.selfCorrected) selfCorrected++;
    results.push({
      id: item.id,
      q: item.q,
      ok,
      ms,
      intent: resp && resp.intent,
      querySource: resp && resp.trace && resp.trace.querySource,
      requestId: resp && resp.requestId,
      sql: resp && resp.sql,
      code: resp && resp.code,
      error: resp && resp.error,
    });
    console.log(`${ok ? 'PASS' : 'FAIL'}  #${String(item.id).padStart(2)}  ${ms}ms  [${resp?.intent || 'N/A'}] ${item.q.slice(0, 56)}`);
    await new Promise(r => setTimeout(r, 800));
  }

  latencies.sort((a, b) => a - b);
  const summary = {
    api: API,
    ranAt: new Date().toISOString(),
    total: questions.length,
    passed: pass,
    accuracy: `${+(100 * pass / questions.length).toFixed(1)}%`,
    avgLatencyMs: Math.round(totalMs / questions.length),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    selfCorrected,
  };
  console.log('\n===== SUMMARY =====');
  console.log(summary);
  fs.writeFileSync('./results.json', JSON.stringify({ summary, results }, null, 2));
})();
