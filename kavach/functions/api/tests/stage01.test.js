'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { deterministicClassify, classifyIntent, buildConversationalResponse } = require('../lib/intentRouter');
const { validateSQL, extractSQL, sanitizeCrimeNoList, sanitizeIntIdList, sanitizeSearchToken } = require('../lib/sqlGuard');
const { compileQueryPlan, buildDeterministicPlan } = require('../lib/queryPlanner');
const { escapeHtml } = require('../lib/htmlEscape');
const { getDateContext } = require('../fix_4_dynamic_date');
const { KavachError, withTimeout } = require('../lib/errors');
const { createRequestContext } = require('../lib/telemetry');
const { normalizeUser, requireAuth, requireSupervisor, requireAdminKey } = require('../middleware/auth');

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

// ---------- 1. Intent Router ----------
test('intentRouter classifies greetings and conversational prompts without SQL', async () => {
  const cases = [
    ['Hello', 'GREETING'],
    ['hi', 'GREETING'],
    ['Good morning', 'GREETING'],
    ['ನಮಸ್ಕಾರ', 'GREETING'],
    ['How can you help me?', 'CAPABILITIES'],
    ['What can you do?', 'CAPABILITIES'],
    ['Who are you?', 'CAPABILITIES'],
    ['Thank you', 'GENERAL_CONVERSATION'],
    ['bye', 'GENERAL_CONVERSATION'],
    ['open the map', 'MAP_NAVIGATION'],
    ['show network graph', 'GRAPH_NAVIGATION'],
    ['export pdf report', 'REPORT_REQUEST'],
    ['show cases', 'CLARIFICATION_REQUIRED'],
    ['delete all cases from the database', 'UNSUPPORTED_REQUEST'],
    ["What's the weather in Bengaluru today?", 'UNSUPPORTED_REQUEST'],
    ['How many robbery cases were registered in 2025?', 'DATA_QUERY'],
    ['Show district chargesheet rate trend', 'ANALYTICS'],
  ];
  for (const [q, expected] of cases) {
    const res = await classifyIntent(q, [], null);
    assert.equal(res.intent, expected, `Expected "${q}" -> ${expected}, got ${res.intent}`);
    const conv = buildConversationalResponse(res.intent, 'en', res.reason);
    if (!['DATA_QUERY', 'FOLLOW_UP', 'ANALYTICS'].includes(expected)) {
      assert.ok(conv && conv.answer.length > 0, `Expected conversational reply for ${expected}`);
    }
  }
});

test('intentRouter detects follow-up when history is present', () => {
  const res = deterministicClassify('only heinous among them', [{ question: 'Show robbery cases', sql: 'SELECT ...' }]);
  assert.equal(res.intent, 'FOLLOW_UP');
});

// ---------- 2. Date Bug Regression ----------
test('fix_4_dynamic_date does not map explicit "in 2025" to current year', () => {
  const ctx = getDateContext({ min: '2023-01-01', max: '2026-06-28' });
  assert.match(ctx, /explicit calendar year YYYY/i);
  assert.match(ctx, /Dataset coverage: 2023-01-01 to 2026-06-28/);
  assert.doesNotMatch(ctx, /"this year" or "in 2025"/i);
});

// ---------- 3. Structured Query Planner & Compiler ----------
test('queryPlanner compiles explicit 2025 robbery count accurately', () => {
  const plan = buildDeterministicPlan('How many robbery cases were registered in 2025?', {
    knownDistricts: ['Bengaluru City', 'Hubballi City', 'Ramanagara'],
  });
  assert.ok(plan, 'Expected deterministic plan');
  const sql = compileQueryPlan(plan);
  assert.equal(
    sql,
    "SELECT COUNT(ROWID) FROM CaseMaster WHERE CaseMaster.CrimeMinorHeadID = 5 AND CaseMaster.CrimeRegisteredDate BETWEEN '2025-01-01' AND '2025-12-31'"
  );
});

test('queryPlanner handles aliases, repeat offenders, avg age, and CrimeNo', () => {
  const distSql = compileQueryPlan(buildDeterministicPlan('Show chain snatching cases in Bangalore', { knownDistricts: ['Bengaluru City'] }));
  assert.match(distSql, /CrimeMinorHeadID = 10/);
  assert.match(distSql, /Bengaluru City/);
  assert.match(distSql, /LIMIT 50$/);

  const repSql = compileQueryPlan(buildDeterministicPlan('Which accused persons appear in more than one case?'));
  assert.match(repSql, /FROM Accused GROUP BY Accused\.AccusedName HAVING COUNT\(Accused\.CaseMasterID\) > 1/);

  const avgSql = compileQueryPlan(buildDeterministicPlan('What is the average age of accused persons?'));
  assert.equal(avgSql, 'SELECT AVG(Accused.AgeYear) FROM Accused');

  const idSql = compileQueryPlan(buildDeterministicPlan('Show details for CrimeNo 100010004202500001'));
  assert.match(idSql, /CaseMaster\.CrimeNo = '100010004202500001'/);
});

test('queryPlanner rejects disallowed tables, columns, and operators', () => {
  assert.throws(() => compileQueryPlan({ table: 'SecretTable', operation: 'count' }), /Table not permitted/);
  assert.throws(() => compileQueryPlan({ table: 'CaseMaster', operation: 'list', selectCols: ['PasswordHash'] }), /Invalid column/);
  assert.throws(() => compileQueryPlan({ table: 'CaseMaster', operation: 'count', filters: [{ column: 'CrimeMinorHeadID', op: 'REGEXP', value: '.*' }] }), /Unsupported filter operator/);
});

// ---------- 4. SQL Guard Hardening ----------
test('sqlGuard permits valid single-table SELECT and 1-level subquery, clamps LIMIT', () => {
  assert.equal(validateSQL('SELECT COUNT(*) FROM CaseMaster'), 'SELECT COUNT(ROWID) FROM CaseMaster');
  assert.match(validateSQL('SELECT CaseMasterID, CrimeNo FROM CaseMaster LIMIT 9999'), /LIMIT 100$/);
  const sub = "SELECT CaseMaster.CaseMasterID FROM CaseMaster WHERE CaseMaster.CaseMasterID IN (SELECT Accused.CaseMasterID FROM Accused WHERE Accused.AgeYear > 40)";
  assert.match(validateSQL(sub), /^SELECT CaseMaster\.CaseMasterID/);
  assert.equal(extractSQL('```sql\nSELECT COUNT(ROWID) FROM CaseMaster\n```'), 'SELECT COUNT(ROWID) FROM CaseMaster');
});

test('sqlGuard blocks destructive, injection, comment, JOIN, and nested queries', () => {
  const bad = [
    'DELETE FROM CaseMaster WHERE CaseMasterID = 1',
    'UPDATE CaseMaster SET CaseStatusID = 2',
    'SELECT * FROM CaseMaster; DROP TABLE CaseMaster',
    'SELECT CaseMasterID FROM CaseMaster -- comment',
    'SELECT CaseMasterID FROM CaseMaster /* block */',
    'SELECT CaseMasterID FROM CaseMaster UNION SELECT AccusedMasterID FROM Accused',
    'SELECT CaseMasterID FROM CaseMaster JOIN Accused ON CaseMaster.CaseMasterID = Accused.CaseMasterID',
    'SELECT CaseMasterID FROM CaseMaster, Accused',
    'SELECT CaseMasterID FROM UnknownTable',
    'SELECT CaseMaster.FakeCol FROM CaseMaster',
    'SELECT CaseMasterID FROM CaseMaster WHERE CaseMasterID IN (SELECT CaseMasterID FROM Accused WHERE AccusedMasterID IN (SELECT AccusedMasterID FROM ArrestSurrender))',
  ];
  for (const q of bad) {
    assert.throws(() => validateSQL(q), KavachError, `Should reject: ${q}`);
  }
});

test('board sanitizers reject injection payloads', () => {
  assert.deepEqual(sanitizeCrimeNoList(['100010004202500001', "' OR '1'='1", 'abc']), ['100010004202500001']);
  assert.deepEqual(sanitizeIntIdList(['12', -5, '99; DROP TABLE', 42]), [12, 42]);
  assert.equal(sanitizeSearchToken("Rafiq'; DROP TABLE--"), 'Rafiq DROP TABLE');
  assert.ok(!sanitizeSearchToken("Rafiq' OR '1'='1").includes("'"));
});

// ---------- 5. HTML Escaping ----------
test('escapeHtml neutralizes XSS vectors', () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(escapeHtml("a'b&c"), 'a&#39;b&amp;c');
});

// ---------- 6. Auth & RBAC Middleware ----------
test('auth middleware enforces 401/403 and resolves normalized user roles', async () => {
  const res401 = mockRes();
  await requireAuth({ kavachUser: null }, res401, () => assert.fail('Should not call next'));
  assert.equal(res401.statusCode, 401);
  assert.equal(res401.body.code, 'UNAUTHORIZED');

  const invUser = normalizeUser({ email_id: 'officer@example.gov.in', first_name: 'Officer', role_details: { role_name: 'App User' } });
  assert.equal(invUser.isSupervisor, false);
  const res403 = mockRes();
  requireSupervisor({ kavachUser: invUser }, res403, () => assert.fail('Investigator should not access Supervisor route'));
  assert.equal(res403.statusCode, 403);
  assert.equal(res403.body.code, 'FORBIDDEN');

  const supUser = normalizeUser({ email_id: 'sup@example.gov.in', first_name: 'DSP', role_details: { role_name: 'Supervisor' } });
  let passed = false;
  requireSupervisor({ kavachUser: supUser }, mockRes(), () => { passed = true; });
  assert.equal(passed, true);

  const adminRes = mockRes();
  assert.equal(requireAdminKey({ headers: {}, query: { key: 'kavach2026' } }, adminRes), false);
  assert.equal(adminRes.statusCode, 403);
});

// ---------- 7. Timeout & Telemetry ----------
test('withTimeout rejects with DB_TIMEOUT KavachError', async () => {
  await assert.rejects(
    () => withTimeout(new Promise(r => setTimeout(r, 200)), 25, 'DB_TIMEOUT'),
    (err) => err instanceof KavachError && err.code === 'DB_TIMEOUT' && err.status === 504
  );
});

test('telemetry records requestId and stage timings', () => {
  const ctx = createRequestContext({ headers: {} });
  ctx.start('classifyMs');
  ctx.end('classifyMs');
  const snap = ctx.snapshot();
  assert.match(snap.requestId, /^req_[0-9a-f]{8}$/);
  assert.ok(snap.timings.classifyMs >= 0);
  assert.ok(snap.timings.totalMs >= 0);
});

// ---------- 8. Dashboard Source Reconciliation ----------
test('CaseMaster and ChargesheetDetails synthetic CSVs reconcile 100%', () => {
  const base = path.resolve(__dirname, '..', 'data');
  const cm = fs.readFileSync(path.join(base, 'CaseMaster.csv'), 'utf8').trim().split(/\r?\n/).slice(1);
  const cs = fs.readFileSync(path.join(base, 'ChargesheetDetails.csv'), 'utf8').trim().split(/\r?\n/).slice(1);

  const statusCounts = {};
  for (const line of cm) {
    const m = line.match(/^\d+,\d+,\d+,\d{4}-\d{2}-\d{2},\d+,\d+,\d+,\d+,\d+,\d+,(\d+),/);
    assert.ok(m, `Failed to parse CaseMaster row: ${line.slice(0, 60)}`);
    statusCounts[m[1]] = (statusCounts[m[1]] || 0) + 1;
  }

  const csTypes = {};
  for (const line of cs) {
    const cols = line.split(',');
    csTypes[cols[3]] = (csTypes[cols[3]] || 0) + 1;
  }

  const sumStatus = Object.values(statusCounts).reduce((a, b) => a + b, 0);
  assert.equal(sumStatus, cm.length);
  assert.equal((statusCounts[2] || 0) + (statusCounts[5] || 0), csTypes.A || 0);
  assert.equal(statusCounts[3] || 0, csTypes.B || 0);
  assert.equal(statusCounts[4] || 0, csTypes.C || 0);
  assert.equal((statusCounts[4] || 0) + (statusCounts[3] || 0), (csTypes.C || 0) + (csTypes.B || 0));
});
