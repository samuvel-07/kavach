/**
 * KAVACH 2.0 | API Gateway (Catalyst Advanced I/O, Express)
 * Stage 01: Intent Router, Structured Query Planner, Hardened ZCQL Guards,
 *           Trusted Server Auth/RBAC, Env-Based Config, Dashboard Reconciliation,
 *           Standardized Errors, and Stage-Level Request Telemetry.
 */

'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const catalyst = require('zcatalyst-sdk-node');
const crypto = require('crypto');
const multer = require('multer');

const { config, getMissingZohoConfig, isGenAiEndpointUrl } = require('./config');
const { EXPECTED, TABLES, INT_COLS, FLOAT_COLS, LOOKUPS, invert } = require('./lookups');
const { getDateContext } = require('./fix_4_dynamic_date');
const { KavachError, withTimeout, sendError } = require('./lib/errors');
const { escapeHtml } = require('./lib/htmlEscape');
const { createRequestContext } = require('./lib/telemetry');
const {
  extractSQL,
  validateSQL,
  sanitizeCrimeNoList,
  sanitizeIntIdList,
  sanitizeSearchToken,
  flattenRows,
} = require('./lib/sqlGuard');
const { compileQueryPlan, buildDeterministicPlan } = require('./lib/queryPlanner');
const { classifyIntent, buildConversationalResponse } = require('./lib/intentRouter');
const { attachAuth, requireAuth, requireSupervisor, requireBaseSupervisor, requireAdminKey } = require('./middleware/auth');
const { createCatalystDataProvider } = require('./agent/dataProvider');
const { getPublicToolCatalog, getApproval, resolveApproval } = require('./agent/toolRegistry');
const { getSession, clearSession, getSanitizedSnapshot } = require('./agent/sessionMemory');
const { runAgentOrchestrator } = require('./agent/orchestrator');
const { defaultApprovalStore } = require('./governance/policyEngine');
const { defaultAuditLedger } = require('./governance/auditLedger');
const { RESPONSIBLE_AI_NOTICE } = require('./governance/evidenceVerifier');
const { defaultAccessElevationStore } = require('./governance/accessElevation');
const { defaultTelemetryStore, loadBenchmarkV2Safe } = require('./ops/telemetryStore');
const { probeAllProviders, callWithFallback } = require('./providers/aiProviderRouter');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(attachAuth);

// Attach request ID header for observability across all endpoints
app.use((req, res, next) => {
  const ctx = createRequestContext(req);
  req.reqCtx = ctx;
  res.setHeader('X-Request-Id', ctx.requestId);
  next();
});

// ======================= ZOHO OAUTH & LLM CLIENT =======================

let _tok = { value: null, exp: 0 };

async function getZohoToken({ requireQuickMl = false } = {}) {
  const missing = getMissingZohoConfig({ requireQuickMl });
  if (missing.length > 0) {
    throw new KavachError(
      'AI_SERVICE_UNAVAILABLE',
      `AI service credentials not configured (${missing.join(', ')}). Configure kavach/functions/api/.env from .env.example.`,
      { status: 503, detail: `Missing env vars: ${missing.join(', ')}`, retryable: false }
    );
  }
  if (_tok.value && Date.now() < _tok.exp) return _tok.value;

  const p = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: config.zoho.clientId,
    client_secret: config.zoho.clientSecret,
    refresh_token: config.zoho.refreshToken,
  });

  const resp = await withTimeout(
    fetch(`${config.zoho.oauthTokenUrl}?${p.toString()}`, { method: 'POST' }),
    config.timeouts.llmMs,
    'AI_SERVICE_UNAVAILABLE',
    'Zoho OAuth token refresh timed out.'
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    throw new KavachError(
      'AI_SERVICE_UNAVAILABLE',
      'Zoho OAuth authentication failed.',
      { status: 503, detail: JSON.stringify(data).slice(0, 200), retryable: true }
    );
  }
  _tok = { value: data.access_token, exp: Date.now() + 50 * 60 * 1000 };
  return _tok.value;
}

async function callZohoQuickMl(systemPrompt, userPrompt, maxTokens = 800) {
  const token = await getZohoToken({ requireQuickMl: true });
  const isGenAiEndpoint = isGenAiEndpointUrl(config.zoho.quickMlUrl) || Boolean(config.zoho.quickMlEndpointKey);
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Zoho-oauthtoken ${token}`,
    'CATALYST-ORG': config.zoho.orgId,
  };
  let body;

  if (isGenAiEndpoint) {
    headers.Environment = config.zoho.quickMlEnv || 'Development';
    headers['x-quickml-endpoint-key'] = config.zoho.quickMlEndpointKey;
    const prompt = systemPrompt
      ? `${systemPrompt.trim()}\n\n${String(userPrompt || '').trim()}`
      : String(userPrompt || '').trim();
    body = { prompt };
  } else {
    body = {
      model: config.zoho.quickMlModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: maxTokens,
      temperature: 0.1,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    };
  }

  const resp = await withTimeout(
    fetch(config.zoho.quickMlUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    config.timeouts.llmMs,
    'AI_SERVICE_UNAVAILABLE',
    'AI model request timed out.'
  );

  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 250);
    throw new KavachError(
      'AI_SERVICE_UNAVAILABLE',
      `AI service returned HTTP ${resp.status}.`,
      { status: 503, detail: errText, retryable: resp.status >= 500 || resp.status === 429 }
    );
  }

  const data = await resp.json();
  let out = '';
  if (Array.isArray(data.data) && data.data.length > 0) {
    const first = data.data[0];
    if (typeof first === 'string') out = first.trim();
    else if (typeof first?.data === 'string') out = first.data.trim();
    else if (typeof first?.content === 'string') out = first.content.trim();
    else if (typeof first?.response === 'string') out = first.response.trim();
  }
  if (!out && typeof data.data === 'string') out = data.data.trim();
  if (!out && Array.isArray(data.result) && data.result.length > 0) {
    const first = data.result[0];
    out = String(first?.content || first?.data || first?.response || '').trim();
  }
  if (!out && typeof data.response === 'string') out = data.response.trim();
  if (!out) {
    const msg = data.choices?.[0]?.message || {};
    out = (msg.content || '').trim();
    if (!out && msg.reasoning) out = msg.reasoning;
  }
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!out) {
    throw new KavachError('AI_SERVICE_UNAVAILABLE', 'AI model returned an empty response.', { status: 503, retryable: true });
  }
  return out;
}

async function callLLM(systemPrompt, userPrompt, maxTokens = 800, { allowExternal = config.allowSyntheticExternalFallback } = {}) {
  const t0 = Date.now();
  const result = await callWithFallback({
    systemPrompt,
    userPrompt,
    maxTokens,
    zohoCall: callZohoQuickMl,
    allowExternal,
  });
  defaultTelemetryStore.recordLlmCall({
    model: `${result.provider}:${result.model}`,
    durationMs: Date.now() - t0,
    promptTokens: result.usage?.prompt_tokens ?? result.usage?.promptTokenCount ?? null,
    completionTokens: result.usage?.completion_tokens ?? result.usage?.candidatesTokenCount ?? null,
    fallback: result.provider !== 'ZOHO_QUICKML',
  });
  return result.text;
}

// ======================= NL -> SQL PROMPTS =======================

function buildSqlPrompt(dateRange) {
  return `You translate an investigator's question about the Karnataka Police FIR database into ONE ZCQL query (a RESTRICTED SQL dialect).

ABSOLUTE RULE: JOINs are NOT SUPPORTED. No UNION. No SQL comments. Query exactly ONE table in the main FROM clause. Single-level subqueries in WHERE ... IN (SELECT ...) are allowed for cross-table conditions.

TABLES:
- CaseMaster(CaseMasterID, CrimeNo, CaseNo, CrimeRegisteredDate[DATE 'YYYY-MM-DD'], PolicePersonID, PoliceStationID, CaseCategoryID, GravityOffenceID, CrimeMajorHeadID, CrimeMinorHeadID, CaseStatusID, CourtID, IncidentFromDate, IncidentToDate, latitude, longitude, BriefFacts, DistrictID, DistrictName, PoliceStationName)
- Accused(AccusedMasterID, CaseMasterID, AccusedName, AgeYear, GenderID, PersonID)
- Victim(VictimMasterID, CaseMasterID, VictimName, AgeYear, GenderID, VictimPolice)
- ComplainantDetails(ComplainantID, CaseMasterID, ComplainantName, AgeYear, OccupationID, GenderID)
- ArrestSurrender(ArrestSurrenderID, CaseMasterID, ArrestSurrenderTypeID, ArrestSurrenderDate, ArrestSurrenderDistrictId, PoliceStationID, IOID, AccusedMasterID)
- ActSectionAssociation(CaseMasterID, ActID, SectionID)
- ChargesheetDetails(CSID, CaseMasterID, csdate, cstype, PolicePersonID)
- Employee(EmployeeID, DistrictID, UnitID, RankID, DesignationID, FirstName)

ID MAPPINGS for WHERE clauses:
- CrimeMinorHeadID (crime type): ${invert(LOOKUPS.CrimeSubHead)}
- CrimeMajorHeadID (crime group): ${invert(LOOKUPS.CrimeHead)}
- CaseStatusID: ${invert(LOOKUPS.CaseStatus)}
- CaseCategoryID: ${invert(LOOKUPS.CaseCategory)}
- GravityOffenceID: 1=Heinous, 2=Non-Heinous
- cstype: A=Chargesheet filed, B=False Case, C=Undetected
- ComplainantDetails.OccupationID: ${invert(LOOKUPS.Occupation)}

RULES:
1. ONE single-table SELECT. Allowed: WHERE (=,!=,<,>,<=,>=,LIKE,IN,BETWEEN,AND,OR), GROUP BY, HAVING, ORDER BY, LIMIT, COUNT, SUM, AVG, MIN, MAX, DISTINCT.
2. Dates are literal strings 'YYYY-MM-DD'; NO date functions.
3. Name/text search: LIKE '%value%'.
4. Repeat offenders: SELECT Accused.AccusedName, COUNT(Accused.CaseMasterID) FROM Accused GROUP BY Accused.AccusedName HAVING COUNT(Accused.CaseMasterID) > 1
5. Cross-table conditions: single-level subquery only · WHERE Table.CaseMasterID IN (SELECT X.CaseMasterID FROM X WHERE ...).
6. List queries: add LIMIT 100. When listing cases, include CaseMasterID and CrimeNo.
7. Always use Table.Column notation.
8. District questions: filter with CaseMaster.DistrictName LIKE '%Mysuru%' or group with GROUP BY CaseMaster.DistrictName.
9. Station questions: use CaseMaster.PoliceStationName.
10. Case lookup by CrimeNo: WHERE CaseMaster.CrimeNo = 'theValue'.
11. GenderID is TEXT 'M'/'F'/'T' in Accused and Victim. ComplainantDetails.GenderID is numeric (1=Male, 2=Female).
12. Officer/IO questions: GROUP BY ArrestSurrender.IOID.
13. City name aliases: Bangalore/ಬೆಂಗಳೂರು → 'Bengaluru City'; Mysore → 'Mysuru'; Hubli → 'Hubballi City'.
14. False cases: CaseStatusID = 3 or cstype 'B'. Undetected cases: CaseStatusID = 4 or cstype 'C'.

OUTPUT: ONLY the ZCQL query. No explanation, no markdown.

${getDateContext(dateRange)}`;
}

const ANSWER_SYSTEM_PROMPT = `You are KAVACH, a crime intelligence assistant for Karnataka State Police investigators.
Given the investigator's question, executed ZCQL query, and returned JSON rows, write a concise factual answer.
Rules:
- Crime type is defined ONLY by CrimeMinorHeadID: ${invert(LOOKUPS.CrimeSubHead)}.
- GravityOffenceID means ONLY severity: 1=Heinous, 2=Non-Heinous.
- CaseStatusID: ${invert(LOOKUPS.CaseStatus)}. Never say "Active".
- Base EVERY claim strictly on the provided rows. If rows are empty, clearly state no matching records were found.
- Cite CrimeNo (or CaseMasterID) when present.
- Keep under 150 words. Plain sentences, no markdown headers.
- If language is 'kn', answer in Kannada.`;

// ======================= SHARED DATA & AUDIT HELPERS =======================

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift();
  return rows.map(r => Object.fromEntries(header.map((h, idx) => [h, r[idx] ?? ''])));
}

function coerceRow(table, row) {
  const out = { ...row };
  (INT_COLS[table] || []).forEach(c => { if (out[c] !== '') out[c] = parseInt(out[c], 10); });
  (FLOAT_COLS[table] || []).forEach(c => { if (out[c] !== '') out[c] = parseFloat(out[c]); });
  return out;
}

async function zcql(catalystApp, query) {
  return withTimeout(
    catalystApp.zcql().executeZCQLQuery(query),
    config.timeouts.dbMs,
    'DB_TIMEOUT'
  );
}

async function tableCount(catalystApp, t) {
  const r = await zcql(catalystApp, `SELECT COUNT(ROWID) FROM ${t}`);
  const rec = r && r[0] && r[0][t];
  return rec ? Number(Object.values(rec)[0]) : 0;
}

async function pageAll(catalystApp, table, cols) {
  const out = [];
  let lastRow = 0;
  for (let i = 0; i < 40; i++) {
    const page = await zcql(
      catalystApp,
      `SELECT ROWID, ${cols} FROM ${table} WHERE ROWID > ${lastRow} ORDER BY ROWID LIMIT 300`
    );
    if (!page || page.length === 0) break;
    page.forEach(r => out.push(r[table]));
    lastRow = page[page.length - 1][table].ROWID;
    if (page.length < 300) break;
  }
  return out;
}

let _geo = null;
async function getGeo(catalystApp) {
  if (_geo) return _geo;
  const [dists, units] = await Promise.all([
    zcql(catalystApp, 'SELECT DistrictID, DistrictName FROM District LIMIT 100'),
    zcql(catalystApp, 'SELECT UnitID, UnitName, DistrictID FROM Unit LIMIT 300'),
  ]);
  const dName = {};
  dists.forEach(r => { dName[r.District.DistrictID] = r.District.DistrictName; });
  const districtUnits = {}, unitToDistrict = {}, unitNames = {};
  units.forEach(r => {
    const u = r.Unit, dn = dName[u.DistrictID] || (`District ${u.DistrictID}`);
    (districtUnits[dn] = districtUnits[dn] || []).push(u.UnitID);
    unitToDistrict[u.UnitID] = dn;
    unitNames[u.UnitID] = u.UnitName;
  });
  _geo = { districtUnits, unitToDistrict, unitNames, districts: Object.values(dName).sort() };
  return _geo;
}

let _cases = { data: null, exp: 0 };
async function getCases(catalystApp) {
  if (_cases.data && Date.now() < _cases.exp) return _cases.data;
  const rows = await pageAll(
    catalystApp,
    'CaseMaster',
    'CaseMasterID, CrimeNo, CrimeRegisteredDate, CrimeMinorHeadID, CrimeMajorHeadID, GravityOffenceID, CaseStatusID, latitude, longitude, DistrictName, PoliceStationName, PoliceStationID'
  );
  const geo = await getGeo(catalystApp);
  rows.forEach(r => {
    if (!r.DistrictName && r.PoliceStationID) {
      r.DistrictName = geo.unitToDistrict[r.PoliceStationID] || 'Unknown';
    }
    if (!r.PoliceStationName && r.PoliceStationID) {
      r.PoliceStationName = geo.unitNames[r.PoliceStationID] || 'Unknown Station';
    }
  });
  _cases = { data: rows, exp: Date.now() + 10 * 60 * 1000 };
  return rows;
}

let _dateRange = { data: null, exp: 0 };
async function getDatasetDateRange(catalystApp) {
  if (_dateRange.data && Date.now() < _dateRange.exp) return _dateRange.data;
  try {
    const cases = await getCases(catalystApp);
    let min = '', max = '';
    for (const r of cases) {
      const d = String(r.CrimeRegisteredDate || '');
      if (!d) continue;
      if (!min || d < min) min = d;
      if (!max || d > max) max = d;
    }
    if (min && max) {
      _dateRange = { data: { min, max }, exp: Date.now() + 10 * 60 * 1000 };
      return _dateRange.data;
    }
  } catch (_) { /* best effort */ }
  return null;
}

let _auditSqlColName = 'GeneratedSQL';
function writeAudit(catalystApp, userEmail, { question = '', sql = '', rowCount = 0, status = 'unknown', totalMs = 0 }) {
  if (!catalystApp || !userEmail) return;
  const tableRef = catalystApp.datastore().table('AuditLog');
  const basePayload = {
    UserEmail: String(userEmail).slice(0, 120),
    Query: String(question).slice(0, 500),
    RowCount: String(Number(rowCount) || 0),
    Status: String(status).slice(0, 50),
    ExecutionTime: `${Math.max(0, Math.round(totalMs))}ms`,
  };
  const payload = _auditSqlColName && sql
    ? { ...basePayload, [_auditSqlColName]: String(sql).slice(0, 1000) }
    : basePayload;

  tableRef.insertRow(payload).catch(err => {
    const msg = String((err && err.message) || err);
    if (_auditSqlColName && /GeneratedSQL|SQL|column|invalid.*key|no such/i.test(msg)) {
      _auditSqlColName = null;
      tableRef.insertRow(basePayload).catch(e2 => console.warn('[AuditLog] Fallback insert skipped:', e2.message || e2));
    } else {
      console.warn('[AuditLog] Write skipped:', msg);
    }
  });
}

function buildDeterministicAnswer(question, rows, sql) {
  if (!rows || rows.length === 0) {
    return 'No matching FIR records were found for those criteria.';
  }
  if (rows.length === 1) {
    const entries = Object.entries(rows[0]).filter(([, v]) => v != null && v !== '');
    const countEntry = entries.find(([k]) => /COUNT/i.test(k));
    if (countEntry) {
      return `The query returned a count of ${Number(countEntry[1]).toLocaleString()} matching records. (Synthesized deterministically because the AI narrative service was unavailable.)`;
    }
  }
  const sampleCrimeNos = rows.map(r => r.CrimeNo).filter(Boolean).slice(0, 5);
  return `Found ${rows.length} matching record(s)${sampleCrimeNos.length ? `, including CrimeNo ${sampleCrimeNos.join(', ')}` : ''}. Review the SQL and results table below for full details. (AI narrative service unavailable; factual summary shown.)`;
}

function computeInsights(rows) {
  const insights = [];
  if (!rows || rows.length === 0) return insights;

  const distCount = {};
  rows.forEach(r => { if (r.DistrictName) distCount[r.DistrictName] = (distCount[r.DistrictName] || 0) + 1; });
  const topDist = Object.entries(distCount).sort((a, b) => b[1] - a[1])[0];
  if (topDist && rows.length >= 5 && topDist[1] / rows.length >= 0.4) {
    insights.push({
      type: 'cluster',
      title: 'Geographic Concentration',
      text: `${Math.round((100 * topDist[1]) / rows.length)}% of these cases (${topDist[1]} of ${rows.length}) are in ${topDist[0]}.`,
    });
  }

  const heinous = rows.filter(r => Number(r.GravityOffenceID) === 1).length;
  if (rows.length >= 5 && heinous / rows.length >= 0.3) {
    insights.push({
      type: 'warning',
      title: 'High Severity',
      text: `${Math.round((100 * heinous) / rows.length)}% of these cases are classified Heinous.`,
    });
  }

  const names = {};
  rows.forEach(r => { if (r.AccusedName) names[r.AccusedName] = (names[r.AccusedName] || 0) + 1; });
  const repeat = Object.entries(names).filter(([, c]) => c > 1).sort((a, b) => b[1] - a[1])[0];
  if (repeat) {
    insights.push({
      type: 'repeat_offender',
      title: 'Repeat Name',
      text: `${repeat[0]} appears in ${repeat[1]} of these records · review for repeat offending.`,
    });
  }
  return insights;
}

// ======================= CONVERSATIONAL + NL->SQL ENGINE =======================

app.post('/api/ask', requireAuth, async (req, res) => {
  const ctx = req.reqCtx;
  const { question, history = [], language = 'en', sessionId = null, limit = null } = req.body || {};
  const auditUser = req.kavachUser.email; // Strictly from trusted backend context

  if (!question || typeof question !== 'string' || !question.trim()) {
    return sendError(
      res,
      new KavachError('INVALID_QUESTION', 'Please enter a question about FIR records.', { status: 400 }),
      { requestId: ctx.requestId, trace: ctx.snapshot() }
    );
  }
  if (!config.limits.supportedLanguages.includes(language)) {
    return sendError(
      res,
      new KavachError('UNSUPPORTED_LANGUAGE', 'Only English (en) and Kannada (kn) are currently supported.', { status: 400 }),
      { requestId: ctx.requestId, trace: ctx.snapshot() }
    );
  }

  const trimmedQuestion = question.trim().slice(0, 800);
  const safeHistory = Array.isArray(history) ? history.slice(-6) : [];
  const catalystApp = req.catalystApp || catalyst.initialize(req);
  let auditApp = catalystApp;
  try { auditApp = catalyst.initialize(req, { scope: 'admin' }); } catch (_) { /* fallback to user scope */ }

  try {
    // 0) Stage 04 Controlled Agent Orchestrator (14-tool registry + session memory + UI actions)
    const dataProvider = createCatalystDataProvider(catalystApp, {
      getCases,
      getGeo,
      getDatasetDateRange,
      zcql,
      pageAll,
    });
    const orch = await runAgentOrchestrator({
      question: trimmedQuestion,
      history: safeHistory,
      language,
      sessionId,
      requestedLimit: Number.isFinite(Number(limit)) ? Math.min(100, Math.max(1, Number(limit))) : null,
      user: req.kavachUser,
      dataProvider,
      llmCall: (sys, usr, maxT) => callLLM(sys, usr, maxT),
      requestId: ctx.requestId,
    });

    if (orch.handled) {
      defaultTelemetryStore.recordAskOutcome(orch, {
        ok: true,
        durationMs: orch.trace?.timings?.totalMs || ctx.snapshot().timings.totalMs,
        modelName: orch.trace?.querySource || 'agent_orchestrator',
      });
      writeAudit(auditApp, auditUser, {
        question: trimmedQuestion,
        sql: orch.sql || (orch.toolCalls || []).map(t => t.tool).join(','),
        rowCount: orch.rowCount || 0,
        status: orch.intent === 'UNSUPPORTED_REQUEST' ? 'Blocked' : 'Agent_OK',
        totalMs: orch.trace?.timings?.totalMs || ctx.snapshot().timings.totalMs,
      });
      return res.json(orch);
    }

    // 1) Fallback to Stage 01 Intent + Hardened LLM->ZCQL pipeline for novel cross-table queries
    ctx.start('classifyMs');
    const classification = await classifyIntent(
      trimmedQuestion,
      safeHistory,
      (sys, usr, maxT) => callLLM(sys, usr, maxT)
    );
    ctx.end('classifyMs');

    const traceBase = {
      intent: classification.intent,
      intentConfidence: classification.confidence,
      intentMethod: classification.method,
      intentReason: classification.reason,
      selfCorrected: false,
      querySource: null,
    };

    // Short-circuit conversational, navigation, report, clarification, and unsupported intents (NO ZCQL!)
    const nonDbReply = buildConversationalResponse(classification.intent, language, classification.reason);
    if (nonDbReply) {
      const snap = ctx.snapshot();
      const statusTag = classification.intent === 'UNSUPPORTED_REQUEST'
        ? 'Blocked'
        : classification.intent === 'CLARIFICATION_REQUIRED'
          ? 'Clarification'
          : 'Conversational';
      writeAudit(auditApp, auditUser, {
        question: trimmedQuestion,
        sql: '',
        rowCount: 0,
        status: statusTag,
        totalMs: snap.timings.totalMs,
      });
      return res.json({
        answer: nonDbReply.answer,
        action: nonDbReply.action || null,
        intent: classification.intent,
        sql: null,
        rows: [],
        rowCount: 0,
        evidence: [],
        insights: [],
        requestId: snap.requestId,
        trace: { ...traceBase, ...snap },
      });
    }

    // 2) Load geo + dataset coverage window
    const [geo, dateRange] = await Promise.all([
      getGeo(catalystApp),
      getDatasetDateRange(catalystApp),
    ]);

    let sql = null;
    let rows = null;
    let lastErr = null;
    let querySource = 'deterministic_planner';

    // 3) Try trusted deterministic structured query plan first (zero unrestricted LLM SQL)
    ctx.start('planMs');
    const detPlan = buildDeterministicPlan(trimmedQuestion, {
      knownDistricts: geo.districts,
      dateRange,
    });
    if (detPlan) {
      try {
        sql = compileQueryPlan(detPlan);
        ctx.end('planMs');
        ctx.start('sqlExecMs');
        rows = flattenRows(await zcql(catalystApp, sql));
        ctx.end('sqlExecMs');
      } catch (err) {
        if (err instanceof KavachError && err.code === 'DB_TIMEOUT') throw err;
        // Fall back to LLM planner if deterministic plan hit an unexpected dialect quirk
        sql = null;
        rows = null;
        lastErr = String((err && err.message) || err);
        ctx.end('sqlExecMs');
      }
    }

    // 4) Hardened LLM -> ZCQL fallback with bounded self-correction for complex queries
    if (!rows) {
      querySource = 'llm_zcql';
      const historyBlock = safeHistory.slice(-4).map((h, i) =>
        `Previous Q${i + 1}: ${String(h.question || '').slice(0, 200)}\nPrevious SQL${i + 1}: ${String(h.sql || '').slice(0, 400)}`
      ).join('\n');
      const userPrompt =
        (historyBlock ? `CONVERSATION SO FAR:\n${historyBlock}\n\n` : '') +
        `QUESTION: ${trimmedQuestion}`;

      const maxAttempts = config.limits.maxSelfCorrections;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const prompt = attempt === 0
          ? userPrompt
          : `${userPrompt}\n\nYOUR PREVIOUS QUERY FAILED.\nPrevious query: ${traceBase.sql || traceBase.rawSQL || ''}\nDatabase error: ${lastErr}\nWrite a corrected read-only ZCQL query following ALL rules strictly. Output only the query.`;
        try {
          if (attempt === 0) ctx.start('planMs');
          const raw = await callLLM(buildSqlPrompt(dateRange), prompt, 400);
          traceBase.rawSQL = raw;
          sql = validateSQL(extractSQL(raw));
          traceBase.sql = sql;
          if (attempt === 0) ctx.end('planMs');

          ctx.start('sqlExecMs');
          rows = flattenRows(await zcql(catalystApp, sql));
          ctx.end('sqlExecMs');

          traceBase.selfCorrected = attempt > 0;
          lastErr = null;
          break;
        } catch (err) {
          ctx.end('planMs');
          ctx.end('sqlExecMs');
          if (err instanceof KavachError && (err.code === 'AI_SERVICE_UNAVAILABLE' || err.code === 'DB_TIMEOUT')) {
            throw err;
          }
          lastErr = String((err && err.message) || err);
          traceBase[`attempt${attempt + 1}_error`] = lastErr;
        }
      }

      if (lastErr || !rows) {
        const snap = ctx.snapshot();
        writeAudit(auditApp, auditUser, {
          question: trimmedQuestion,
          sql: sql || '',
          rowCount: 0,
          status: 'SQL_Failed',
          totalMs: snap.timings.totalMs,
        });
        return sendError(
          res,
          new KavachError(
            'INVALID_QUESTION',
            "I couldn't construct a valid read-only query for that question. Try naming the crime type, district, or year explicitly.",
            { status: 422, detail: lastErr || 'Query planning failed', retryable: true }
          ),
          { requestId: snap.requestId, trace: { ...traceBase, querySource, ...snap } }
        );
      }
    }

    traceBase.querySource = querySource;
    traceBase.rowCount = rows.length;
    traceBase.datasetCoverage = dateRange;

    rows.forEach(r => {
      if (r.PoliceStationID != null) {
        if (!r.DistrictName) r.DistrictName = geo.unitToDistrict[r.PoliceStationID];
        if (!r.StationName) r.StationName = geo.unitNames[r.PoliceStationID];
      }
    });

    // Empty result handling (graceful, clear, zero hallucination)
    if (rows.length === 0) {
      const snap = ctx.snapshot();
      const rangeNote = dateRange ? ` Available synthetic FIR records cover ${dateRange.min} to ${dateRange.max}.` : '';
      writeAudit(auditApp, auditUser, {
        question: trimmedQuestion,
        sql,
        rowCount: 0,
        status: 'Empty',
        totalMs: snap.timings.totalMs,
      });
      return res.json({
        answer: `No matching records were found for that query.${rangeNote}`,
        code: 'EMPTY_RESULTS',
        intent: classification.intent,
        sql,
        rows: [],
        rowCount: 0,
        evidence: [],
        insights: [],
        requestId: snap.requestId,
        trace: { ...traceBase, ...snap },
      });
    }

    // 5) Answer synthesis with graceful degradation if LLM synthesis fails
    const evidenceSample = rows.slice(0, 15);
    let answer;
    let degraded = false;
    ctx.start('answerMs');
    try {
      answer = (await callLLM(
        ANSWER_SYSTEM_PROMPT,
        `Language: ${language}\nQuestion: ${trimmedQuestion}\nExecuted ZCQL: ${sql}\nRows (${rows.length} total, first ${evidenceSample.length} shown):\n${JSON.stringify(evidenceSample)}`,
        350
      )).trim();
    } catch (synthErr) {
      degraded = true;
      traceBase.answerFallbackReason = synthErr.message || String(synthErr);
      answer = buildDeterministicAnswer(trimmedQuestion, rows, sql);
    }
    ctx.end('answerMs');

    const evidence = [...new Set(rows.map(r => r.CrimeNo || r.CaseMasterID).filter(Boolean))].slice(0, 50);
    const insights = computeInsights(rows);
    const snap = ctx.snapshot();

    const responsePayload = {
      answer,
      intent: classification.intent,
      degraded,
      sql,
      rows: evidenceSample,
      rowCount: rows.length,
      evidence,
      insights,
      requestId: snap.requestId,
      trace: { ...traceBase, ...snap },
    };
    defaultTelemetryStore.recordAskOutcome(responsePayload, {
      ok: true,
      durationMs: snap.timings.totalMs,
      modelName: degraded ? 'deterministic-fallback' : config.zoho.quickMlModel,
    });

    writeAudit(auditApp, auditUser, {
      question: trimmedQuestion,
      sql,
      rowCount: rows.length,
      status: degraded ? 'Success_Degraded' : 'Success',
      totalMs: snap.timings.totalMs,
    });

    return res.json(responsePayload);
  } catch (err) {
    const snap = ctx.snapshot();
    defaultTelemetryStore.recordAskOutcome({}, { ok: false, durationMs: snap.timings.totalMs });
    writeAudit(auditApp, auditUser, {
      question: trimmedQuestion,
      sql: '',
      rowCount: 0,
      status: err instanceof KavachError ? err.code : 'Error',
      totalMs: snap.timings.totalMs,
    });
    return sendError(res, err, { requestId: snap.requestId, trace: snap });
  }
});

// ======================= INTELLIGENCE INSIGHTS =======================

const INTELLIGENCE_SYSTEM_PROMPT = `You are a senior Crime Intelligence AI for the Karnataka State Police.
Given a police investigator's question, executed ZCQL, and sample rows, return ONLY a valid JSON object:
{"insights":[{"id":"string","title":"string","description":"string","type":"pattern|warning|recommendation|hotspot|repeat_offender","severity":"low|medium|high"}],"followUps":["string"]}
Be concise and factual. Never invent fields not in the schema.`;

app.post('/api/intelligence', requireAuth, async (req, res) => {
  const { question, sql, rows = [] } = req.body || {};
  if (!question || !sql) {
    return sendError(res, new KavachError('INVALID_QUESTION', 'Body must include { question, sql, rows }.', { status: 400 }), { requestId: req.reqCtx.requestId });
  }
  try {
    const userPrompt = `Question: ${String(question).slice(0, 400)}\nSQL: ${String(sql).slice(0, 800)}\nRows (${rows.length}):\n${JSON.stringify(rows.slice(0, 30))}`;
    const rawAnswer = await callLLM(INTELLIGENCE_SYSTEM_PROMPT, userPrompt, 500);
    const cleaned = rawAnswer.replace(/```(?:json)?|```/gi, '').trim();
    return res.json(JSON.parse(cleaned));
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= INVESTIGATION BOARD (HARDENED) =======================

app.post('/api/board', requireAuth, async (req, res) => {
  const { crimeNos = [], accusedNames = [] } = req.body || {};
  try {
    const catalystApp = req.catalystApp || catalyst.initialize(req);
    const geo = await getGeo(catalystApp);
    const safeCrimeNos = sanitizeCrimeNoList(crimeNos, 50);
    const safeNames = (Array.isArray(accusedNames) ? accusedNames : [])
      .map(sanitizeSearchToken)
      .filter(Boolean)
      .slice(0, 20);

    let caseIds = [];
    if (safeCrimeNos.length > 0) {
      const inList = safeCrimeNos.map(c => `'${c}'`).join(',');
      const cm = await zcql(catalystApp, `SELECT CaseMasterID, CrimeNo FROM CaseMaster WHERE CrimeNo IN (${inList}) LIMIT 100`);
      caseIds.push(...cm.map(r => r.CaseMaster.CaseMasterID));
    }
    for (const nm of safeNames) {
      const ac = await zcql(catalystApp, `SELECT CaseMasterID FROM Accused WHERE AccusedName LIKE '%${nm}%' LIMIT 50`);
      ac.forEach(r => caseIds.push(r.Accused.CaseMasterID));
    }

    const safeIds = sanitizeIntIdList(caseIds, 60);
    if (safeIds.length === 0) return res.json({ nodes: [], edges: [], cases: [] });
    const idList = safeIds.join(',');

    const [casesRaw, accusedRaw, victimsRaw] = await Promise.all([
      zcql(catalystApp, `SELECT CaseMasterID, CrimeNo, CrimeMinorHeadID, GravityOffenceID, CrimeRegisteredDate, PoliceStationID, DistrictName, PoliceStationName, CaseStatusID, BriefFacts FROM CaseMaster WHERE CaseMasterID IN (${idList}) LIMIT 100`),
      zcql(catalystApp, `SELECT AccusedName, AgeYear, GenderID, CaseMasterID FROM Accused WHERE CaseMasterID IN (${idList}) LIMIT 300`),
      zcql(catalystApp, `SELECT VictimName, AgeYear, CaseMasterID FROM Victim WHERE CaseMasterID IN (${idList}) LIMIT 300`),
    ]);

    const cases = casesRaw.map(r => {
      const c = r.CaseMaster;
      if (!c.DistrictName && c.PoliceStationID) c.DistrictName = geo.unitToDistrict[c.PoliceStationID] || 'Unknown';
      if (!c.PoliceStationName && c.PoliceStationID) c.PoliceStationName = geo.unitNames[c.PoliceStationID] || '';
      return c;
    });
    const accused = accusedRaw.map(r => r.Accused);
    const victims = victimsRaw.map(r => r.Victim);
    const caseById = {};
    cases.forEach(c => { caseById[c.CaseMasterID] = c; });

    const people = {};
    accused.forEach(a => {
      const p = (people[a.AccusedName] = people[a.AccusedName] || {
        id: a.AccusedName, name: a.AccusedName, role: 'accused', age: a.AgeYear, cases: [],
      });
      const c = caseById[a.CaseMasterID];
      if (c) p.cases.push({
        crimeNo: c.CrimeNo, date: c.CrimeRegisteredDate, typeId: c.CrimeMinorHeadID,
        district: c.DistrictName, station: c.PoliceStationName,
        heinous: Number(c.GravityOffenceID) === 1, briefFacts: c.BriefFacts || '',
      });
    });

    const victimNodes = victims.map(v => {
      const c = caseById[v.CaseMasterID];
      return {
        id: `V:${v.VictimName}:${v.CaseMasterID}`, name: v.VictimName, role: 'victim', age: v.AgeYear,
        cases: c ? [{
          crimeNo: c.CrimeNo, date: c.CrimeRegisteredDate, typeId: c.CrimeMinorHeadID,
          district: c.DistrictName, station: c.PoliceStationName,
          heinous: Number(c.GravityOffenceID) === 1, briefFacts: c.BriefFacts || '',
        }] : [],
      };
    });

    Object.values(people).forEach(p => {
      const heinous = p.cases.filter(c => c.heinous).length;
      p.caseCount = p.cases.length;
      p.heinousCount = heinous;
      p.risk = Math.min(100, p.cases.length * 12 + heinous * 20);
      p.districts = [...new Set(p.cases.map(c => c.district).filter(Boolean))];
    });
    victimNodes.forEach(v => {
      v.caseCount = v.cases.length;
      v.heinousCount = 0;
      v.risk = 0;
      v.districts = [...new Set(v.cases.map(c => c.district).filter(Boolean))];
    });

    const byCase = {};
    accused.forEach(a => (byCase[a.CaseMasterID] = byCase[a.CaseMasterID] || []).push(a.AccusedName));
    const edgeMap = {};
    Object.values(byCase).forEach(names => {
      const uniq = [...new Set(names)];
      for (let i = 0; i < uniq.length; i++) {
        for (let j = i + 1; j < uniq.length; j++) {
          const k = [uniq[i], uniq[j]].sort().join('~~');
          edgeMap[k] = (edgeMap[k] || 0) + 1;
        }
      }
    });
    const edges = Object.entries(edgeMap).map(([k, w]) => {
      const [s, t] = k.split('~~');
      return { source: s, target: t, weight: w, type: 'co-accused' };
    });
    victims.forEach(v => {
      (byCase[v.CaseMasterID] || []).forEach(accName => {
        edges.push({ source: `V:${v.VictimName}:${v.CaseMasterID}`, target: accName, weight: 1, type: 'victim-of' });
      });
    });

    return res.json({ nodes: [...Object.values(people), ...victimNodes], edges, cases });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= NETWORK GRAPH =======================

let _network = { data: null, exp: 0 };

app.get('/api/network', requireAuth, async (req, res) => {
  const minShared = parseInt(req.query.minShared || '1', 10);
  const minCases = parseInt(req.query.minCases || '2', 10);
  const minRisk = parseInt(req.query.minRisk || '0', 10);
  const maxNodes = parseInt(req.query.maxNodes || '0', 10);
  const districtFilter = (req.query.district || '').trim();
  const showIsolated = req.query.showIsolated === 'true';
  const search = (req.query.search || '').trim().toLowerCase();

  try {
    if (!_network.data || Date.now() > _network.exp) {
      const catalystApp = req.catalystApp || catalyst.initialize(req);
      const [accused, cases, geo] = await Promise.all([
        pageAll(catalystApp, 'Accused', 'AccusedName, AgeYear, CaseMasterID'),
        pageAll(
          catalystApp,
          'CaseMaster',
          'CaseMasterID, CrimeNo, GravityOffenceID, CrimeMinorHeadID, CaseStatusID, DistrictName, PoliceStationName, PoliceStationID, CrimeRegisteredDate'
        ),
        getGeo(catalystApp),
      ]);
      const caseInfo = {};
      cases.forEach(c => {
        if (!c.DistrictName && c.PoliceStationID) c.DistrictName = geo.unitToDistrict[c.PoliceStationID] || 'Unknown';
        if (!c.PoliceStationName && c.PoliceStationID) c.PoliceStationName = geo.unitNames[c.PoliceStationID] || '';
        caseInfo[c.CaseMasterID] = c;
      });

      const people = {};
      accused.forEach(a => {
        const key = `${a.AccusedName}|${a.AgeYear}`;
        (people[key] = people[key] || { name: a.AccusedName, age: a.AgeYear, cases: new Set() })
          .cases.add(Number(a.CaseMasterID));
      });

      const byCase = {};
      Object.entries(people).forEach(([key, p]) =>
        p.cases.forEach(cid => (byCase[cid] = byCase[cid] || []).push(key))
      );
      const edgeMap = {};
      Object.entries(byCase).forEach(([cid, keys]) => {
        for (let i = 0; i < keys.length; i++) {
          for (let j = i + 1; j < keys.length; j++) {
            const ek = [keys[i], keys[j]].sort().join('~~');
            (edgeMap[ek] = edgeMap[ek] || { cases: [] }).cases.push(Number(cid));
          }
        }
      });

      const nodes = Object.entries(people).map(([key, p]) => {
        const cs = [...p.cases];
        const heinous = cs.filter(c => caseInfo[c] && Number(caseInfo[c].GravityOffenceID) === 1).length;
        const nodeCases = cs
          .map(c => {
            const info = caseInfo[c];
            if (!info) return null;
            return {
              crimeNo: info.CrimeNo,
              date: info.CrimeRegisteredDate,
              typeId: info.CrimeMinorHeadID,
              statusId: Number(info.CaseStatusID || 0),
              district: info.DistrictName || 'Unknown',
              station: info.PoliceStationName || '',
              heinous: Number(info.GravityOffenceID) === 1,
            };
          })
          .filter(Boolean)
          .sort((a, b) => new Date(b.date) - new Date(a.date))
          .slice(0, 20);

        return {
          id: key, name: p.name, age: p.age, caseCount: cs.length,
          heinousCount: heinous,
          risk: Math.min(100, cs.length * 12 + heinous * 20),
          crimeNos: cs.map(c => caseInfo[c] ? caseInfo[c].CrimeNo : String(c)).slice(0, 20),
          districts: [...new Set(cs.map(c => caseInfo[c] && caseInfo[c].DistrictName).filter(Boolean))],
          cases: nodeCases,
        };
      });

      const edges = Object.entries(edgeMap).map(([ek, e]) => {
        const [a, b] = ek.split('~~');
        const uniqueCaseIds = [...new Set(e.cases)];
        return {
          source: a, target: b, weight: uniqueCaseIds.length, caseIds: uniqueCaseIds,
          sharedCrimes: uniqueCaseIds.map(c => caseInfo[c] ? caseInfo[c].CrimeNo : String(c)).slice(0, 10),
        };
      });

      const degAll = {};
      edges.forEach(e => {
        degAll[e.source] = (degAll[e.source] || 0) + 1;
        degAll[e.target] = (degAll[e.target] || 0) + 1;
      });
      nodes.forEach(n => { n.degree = degAll[n.id] || 0; });

      const allDistricts = [...new Set(nodes.flatMap(n => n.districts))].sort();
      _network = {
        data: {
          nodes, edges, allDistricts,
          summary: {
            totalPeople: nodes.length,
            totalLinks: edges.length,
            repeatOffenders: nodes.filter(n => n.caseCount >= 2).length,
            highRiskCount: nodes.filter(n => n.risk > 70).length,
            multiDistrictCount: nodes.filter(n => n.districts.length >= 2).length,
            multiCaseLinks: edges.filter(e => e.weight >= 2).length,
          },
        },
        exp: Date.now() + 10 * 60 * 1000,
      };
    }

    const { nodes, edges, allDistricts, summary } = _network.data;
    const nodeById = {};
    nodes.forEach(n => { nodeById[n.id] = n; });

    let keepEdges = edges.filter(e => e.weight >= minShared);
    if (districtFilter) {
      keepEdges = keepEdges.filter(e => {
        const a = nodeById[e.source], b = nodeById[e.target];
        return (a && a.districts.includes(districtFilter)) || (b && b.districts.includes(districtFilter));
      });
    }
    const connected = new Set(keepEdges.flatMap(e => [e.source, e.target]));
    let keepNodes = nodes.filter(n => {
      const matchDist = !districtFilter || n.districts.includes(districtFilter);
      const matchRisk = n.risk >= minRisk;
      const matchSearch = search && (
        n.name.toLowerCase().includes(search) ||
        n.crimeNos.some(cn => String(cn).toLowerCase().includes(search))
      );
      if (matchSearch) return true;
      return matchDist && matchRisk && (connected.has(n.id) || (showIsolated && n.caseCount >= minCases));
    });

    const totalMatched = keepNodes.length;
    if (maxNodes > 0 && keepNodes.length > maxNodes && !search) {
      const edgeWeightByNode = {};
      keepEdges.forEach(e => {
        edgeWeightByNode[e.source] = (edgeWeightByNode[e.source] || 0) + e.weight;
        edgeWeightByNode[e.target] = (edgeWeightByNode[e.target] || 0) + e.weight;
      });
      const sorted = [...keepNodes].sort((a, b) =>
        (edgeWeightByNode[b.id] || 0) - (edgeWeightByNode[a.id] || 0) ||
        b.caseCount - a.caseCount ||
        b.risk - a.risk
      );
      const adj = {};
      keepEdges.forEach(e => {
        (adj[e.source] = adj[e.source] || []).push(e.target);
        (adj[e.target] = adj[e.target] || []).push(e.source);
      });
      const keepSet = new Set(keepNodes.map(n => n.id));
      const picked = new Set();
      for (const seed of sorted) {
        if (picked.size >= maxNodes) break;
        if (picked.has(seed.id)) continue;
        const q = [seed.id];
        while (q.length > 0 && picked.size < maxNodes) {
          const curr = q.shift();
          if (picked.has(curr) || !keepSet.has(curr)) continue;
          picked.add(curr);
          (adj[curr] || []).forEach(nb => { if (!picked.has(nb) && keepSet.has(nb)) q.push(nb); });
        }
      }
      keepNodes = keepNodes.filter(n => picked.has(n.id));
    }

    const keepIds = new Set(keepNodes.map(n => n.id));
    const finalEdges = keepEdges.filter(e => keepIds.has(e.source) && keepIds.has(e.target));
    return res.json({
      nodes: keepNodes,
      edges: finalEdges,
      allDistricts,
      summary,
      totals: { people: summary.totalPeople, links: summary.totalLinks, matched: totalMatched },
    });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= MAP + DASHBOARD DATA =======================

app.get('/api/map', requireAuth, async (req, res) => {
  try {
    const rows = await getCases(req.catalystApp || catalyst.initialize(req));
    const { crimeType, district, gravity, status, from, to } = req.query;
    const districts = [...new Set(rows.map(r => r.DistrictName).filter(d => d && d !== 'Unknown'))].sort();
    let f = rows;
    if (crimeType) f = f.filter(r => String(r.CrimeMinorHeadID) === String(crimeType));
    if (district) f = f.filter(r => r.DistrictName === district);
    if (gravity === 'heinous') f = f.filter(r => Number(r.GravityOffenceID) === 1);
    if (gravity === 'standard') f = f.filter(r => Number(r.GravityOffenceID) !== 1);
    if (status) f = f.filter(r => String(r.CaseStatusID) === String(status));
    if (from) f = f.filter(r => r.CrimeRegisteredDate >= from);
    if (to) f = f.filter(r => r.CrimeRegisteredDate <= to);
    return res.json({
      points: f.map(r => ({
        id: r.CaseMasterID, crimeNo: r.CrimeNo,
        lat: Number(r.latitude), lng: Number(r.longitude),
        type: Number(r.CrimeMinorHeadID), heinous: Number(r.GravityOffenceID) === 1,
        statusId: Number(r.CaseStatusID || 0),
        district: r.DistrictName, station: r.PoliceStationName || '',
        date: r.CrimeRegisteredDate,
      })),
      districts,
      total: f.length,
    });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

app.get('/api/stats', requireSupervisor, async (req, res) => {
  try {
    const allRows = await getCases(req.catalystApp || catalyst.initialize(req));
    const { year, district, gravity } = req.query;
    const years = [...new Set(allRows.map(r => String(r.CrimeRegisteredDate || '').slice(0, 4)).filter(Boolean))].sort();
    const allDistricts = [...new Set(allRows.map(r => r.DistrictName).filter(d => d && d !== 'Unknown'))].sort();

    let rows = allRows;
    if (year) rows = rows.filter(r => String(r.CrimeRegisteredDate || '').startsWith(year));
    if (district) rows = rows.filter(r => r.DistrictName === district);
    if (gravity === 'heinous') rows = rows.filter(r => Number(r.GravityOffenceID) === 1);
    if (gravity === 'standard') rows = rows.filter(r => Number(r.GravityOffenceID) !== 1);

    const byMonth = {}, byDistrict = {}, byType = {}, byStatus = {};
    const monthDet = {}, distDet = {}, typeDet = {}, stationDet = {};
    let heinousTotal = 0, minDate = '', maxDate = '';

    rows.forEach(r => {
      const dateStr = String(r.CrimeRegisteredDate || '');
      if (dateStr) {
        if (!minDate || dateStr < minDate) minDate = dateStr;
        if (!maxDate || dateStr > maxDate) maxDate = dateStr;
      }
      const m = dateStr.slice(0, 7);
      const d = r.DistrictName || 'Unknown';
      const t = String(r.CrimeMinorHeadID);
      const st = Number(r.CaseStatusID || 0);
      const isHeinous = Number(r.GravityOffenceID) === 1;
      const isCS = st === 2 || st === 5;
      if (isHeinous) heinousTotal++;

      byMonth[m] = (byMonth[m] || 0) + 1;
      byDistrict[d] = (byDistrict[d] || 0) + 1;
      byType[t] = (byType[t] || 0) + 1;
      byStatus[st] = (byStatus[st] || 0) + 1;

      const md = monthDet[m] || (monthDet[m] = { month: m, total: 0, heinous: 0, chargesheeted: 0, underInv: 0, closedUnresolved: 0 });
      md.total++; if (isHeinous) md.heinous++; if (isCS) md.chargesheeted++; if (st === 1) md.underInv++; if (st === 3 || st === 4) md.closedUnresolved++;

      const dd = distDet[d] || (distDet[d] = { district: d, total: 0, heinous: 0, underInv: 0, chargesheeted: 0, trial: 0, falseCase: 0, undetected: 0, closedUnresolved: 0 });
      dd.total++;
      if (isHeinous) dd.heinous++;
      if (st === 1) dd.underInv++;
      else if (st === 2) dd.chargesheeted++;
      else if (st === 3) { dd.falseCase++; dd.closedUnresolved++; }
      else if (st === 4) { dd.undetected++; dd.closedUnresolved++; }
      else if (st === 5) dd.trial++;

      const td = typeDet[t] || (typeDet[t] = { typeId: Number(t), name: LOOKUPS.CrimeSubHead[t] || `Type ${t}`, total: 0, heinous: 0, chargesheeted: 0, underInv: 0, undetected: 0, falseCase: 0, closedUnresolved: 0 });
      td.total++;
      if (isHeinous) td.heinous++;
      if (isCS) td.chargesheeted++;
      if (st === 1) td.underInv++;
      if (st === 4) { td.undetected++; td.closedUnresolved++; }
      if (st === 3) { td.falseCase++; td.closedUnresolved++; }

      const stn = r.PoliceStationName || 'Unknown Station';
      const sk = `${stn}__${d}`;
      const sd = stationDet[sk] || (stationDet[sk] = { station: stn, district: d, total: 0, heinous: 0, chargesheeted: 0 });
      sd.total++; if (isHeinous) sd.heinous++; if (isCS) sd.chargesheeted++;
    });

    const snatchByMonth = {};
    rows.filter(r => Number(r.CrimeMinorHeadID) === 10)
      .forEach(r => { const m = String(r.CrimeRegisteredDate).slice(0, 7); snatchByMonth[m] = (snatchByMonth[m] || 0) + 1; });

    const byMonthDetailed = Object.values(monthDet).sort((a, b) => a.month.localeCompare(b.month));
    const byDistrictDetailed = Object.values(distDet)
      .filter(d => d.district && d.district !== 'Unknown')
      .map(d => ({ ...d, csRate: d.total > 0 ? Number((((d.chargesheeted + d.trial) / d.total) * 100).toFixed(1)) : 0 }))
      .sort((a, b) => b.total - a.total);
    const byTypeDetailed = Object.values(typeDet)
      .map(t => ({ ...t, csRate: t.total > 0 ? Number(((t.chargesheeted / t.total) * 100).toFixed(1)) : 0 }))
      .sort((a, b) => b.total - a.total);
    const byStationTop = Object.values(stationDet)
      .map(s => ({ ...s, csRate: s.total > 0 ? Number(((s.chargesheeted / s.total) * 100).toFixed(1)) : 0 }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);

    const recentCases = [...rows]
      .sort((a, b) => String(b.CrimeRegisteredDate || '').localeCompare(String(a.CrimeRegisteredDate || '')))
      .slice(0, 12)
      .map(r => ({
        id: r.CaseMasterID,
        crimeNo: r.CrimeNo,
        date: r.CrimeRegisteredDate,
        typeId: Number(r.CrimeMinorHeadID),
        typeName: LOOKUPS.CrimeSubHead[r.CrimeMinorHeadID] || `Type ${r.CrimeMinorHeadID}`,
        heinous: Number(r.GravityOffenceID) === 1,
        district: r.DistrictName || 'Unknown',
        station: r.PoliceStationName || '',
        statusId: Number(r.CaseStatusID || 0),
        statusName: LOOKUPS.CaseStatus[r.CaseStatusID] || 'Unknown',
      }));

    const total = rows.length;
    const activeInv = Number(byStatus[1] || 0);
    const chargesheeted = Number(byStatus[2] || 0);
    const falseCount = Number(byStatus[3] || 0);
    const undetected = Number(byStatus[4] || 0);
    const trialCount = Number(byStatus[5] || 0);
    const csCount = chargesheeted + trialCount;
    const closedUnresolved = undetected + falseCount;
    const statusSum = activeInv + chargesheeted + falseCount + undetected + trialCount;
    const peakM = byMonthDetailed.reduce((best, m) => (!best || m.total > best.total ? m : best), null);
    const topD = byDistrictDetailed[0] || null;

    return res.json({
      byMonth, byDistrict, byType, byStatus, snatchByMonth, lookups: LOOKUPS, total,
      heinousTotal, years, allDistricts,
      byMonthDetailed, byDistrictDetailed, byTypeDetailed, byStationTop, recentCases,
      statusReconciliation: {
        total,
        statusSum,
        reconciled: statusSum === total,
        underInvestigation: activeInv,
        chargeSheeted: chargesheeted,
        trial: trialCount,
        chargesheetedAndTrial: csCount,
        undetected,
        falseCase: falseCount,
        closedUnresolved,
      },
      summary: {
        chargesheetRate: total > 0 ? Number(((csCount / total) * 100).toFixed(1)) : 0,
        heinousRate: total > 0 ? Number(((heinousTotal / total) * 100).toFixed(1)) : 0,
        pendingRate: total > 0 ? Number(((activeInv / total) * 100).toFixed(1)) : 0,
        closedUnresolvedRate: total > 0 ? Number(((closedUnresolved / total) * 100).toFixed(1)) : 0,
        activeInv,
        chargesheeted,
        trialCount,
        falseCount,
        undetected,
        closedUnresolved,
        csTotal: csCount,
        avgMonthly: byMonthDetailed.length > 0 ? Math.round(total / byMonthDetailed.length) : 0,
        peakMonth: peakM ? peakM.month : 'N/A',
        peakCount: peakM ? peakM.total : 0,
        topDistrict: topD ? topD.district : 'N/A',
        topDistrictCount: topD ? topD.total : 0,
        activeDistricts: byDistrictDetailed.length,
        dateRange: minDate && maxDate ? `${minDate.slice(0, 7)} to ${maxDate.slice(0, 7)}` : 'N/A',
      },
    });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= PDF EXPORT (XSS-ESCAPED) =======================

app.post('/api/export-pdf', requireAuth, async (req, res) => {
  try {
    const { messages = [], title = 'KAVACH Intelligence Report' } = req.body || {};
    const safeTitle = escapeHtml(title);
    const safeUser = escapeHtml(req.kavachUser.email);
    let html = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>${safeTitle}</title>
        <style>
          body { font-family: 'Inter', sans-serif; color: #111827; margin: 40px; }
          .header { border-bottom: 2px solid #1e3a8a; padding-bottom: 10px; margin-bottom: 30px; }
          .header h1 { margin: 0; color: #1e3a8a; font-size: 24px; }
          .header p { margin: 4px 0 0; color: #6b7280; font-size: 12px; }
          .qa-block { margin-bottom: 24px; page-break-inside: avoid; }
          .q { font-weight: bold; font-size: 14px; margin-bottom: 8px; color: #1f2937; }
          .a { font-size: 13px; color: #374151; line-height: 1.5; margin-bottom: 8px; white-space: pre-wrap; }
          .sql-box { background: #f3f4f6; border-left: 3px solid #10b981; padding: 10px; font-family: monospace; font-size: 11px; color: #047857; margin-bottom: 8px; overflow-x: auto; white-space: pre-wrap; }
          .evidence { font-size: 11px; color: #6b7280; }
          .footer { margin-top: 40px; padding-top: 10px; border-top: 1px solid #e5e7eb; font-size: 10px; color: #9ca3af; text-align: center; }
        </style>
      </head>
      <body>
        <div class="header">
          <h1>${safeTitle}</h1>
          <p>Generated: ${escapeHtml(new Date().toISOString())} · Requested by: ${safeUser}</p>
        </div>`;

    let currentQ = '';
    for (const m of (Array.isArray(messages) ? messages : [])) {
      if (m.role === 'user') {
        currentQ = m.text || '';
      } else if (m.role === 'assistant' && !m.error && !m.loading) {
        html += `<div class="qa-block"><div class="q">Q: ${escapeHtml(currentQ)}</div>`;
        html += `<div class="a">${escapeHtml(m.answer || 'No text answer')}</div>`;
        if (m.sql) html += `<div class="sql-box">${escapeHtml(m.sql)}</div>`;
        if (Array.isArray(m.evidence) && m.evidence.length > 0) {
          html += `<div class="evidence">Evidence cases: ${escapeHtml(m.evidence.join(', '))}</div>`;
        }
        html += `</div>`;
        currentQ = '';
      }
    }

    html += `<div class="footer">Generated by KAVACH | Karnataka State Police</div></body></html>`;

    const catalystApp = req.catalystApp || catalyst.initialize(req);
    try {
      const pdfStream = await catalystApp.smartBrowz().convertToPdf(Buffer.from(html));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="KAVACH-report.pdf"');
      pdfStream.pipe(res);
    } catch (_) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    }
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= DEMO USER (DISABLED BY DEFAULT) =======================

app.get('/api/create-demo-user', (req, res) => {
  if (!config.enableDemoUserEndpoint) {
    return sendError(res, new KavachError('FORBIDDEN', 'Demo user provisioning endpoint is disabled.', { status: 403 }));
  }
  if (!requireAdminKey(req, res)) return;
  return res.status(501).json({ error: 'Use Catalyst Console User Management to provision authorized accounts.' });
});

// ======================= AUDIT LOGS (SUPERVISOR ONLY) =======================

app.get('/api/audit', requireSupervisor, async (req, res) => {
  const ledgerEvents = defaultAuditLedger.list({ limit: 50 }).map(ev => ({
    timestamp: ev.timestamp ? ev.timestamp.replace('T', ' ').slice(0, 19) : '',
    user: `${ev.actorRole} (${ev.actorRef})`,
    query: `${ev.action}${ev.toolName ? ` · ${ev.toolName}` : ''}`,
    sql: ev.evidenceRefs?.length ? `CrimeNos: ${ev.evidenceRefs.slice(0, 3).join(', ')}` : (ev.meta?.policyRule || ''),
    rowCount: ev.evidenceRefs?.length || 0,
    status: ev.executionResult === 'OK' ? 'Agent_OK' : ev.executionResult,
    executionTime: `${ev.durationMs}ms`,
    source: 'Ledger',
    digest: (ev.digest || '').slice(0, 10),
  }));

  try {
    let catalystApp = req.catalystApp || catalyst.initialize(req);
    try { catalystApp = catalyst.initialize(req, { scope: 'admin' }); } catch (_) {}
    let raw;
    let sqlColumnAvailable = Boolean(_auditSqlColName);
    if (sqlColumnAvailable) {
      try {
        raw = await zcql(
          catalystApp,
          `SELECT ROWID, UserEmail, Query, ${_auditSqlColName}, RowCount, Status, ExecutionTime, CREATEDTIME FROM AuditLog ORDER BY ROWID DESC LIMIT 100`
        );
      } catch (_) {
        _auditSqlColName = null;
        sqlColumnAvailable = false;
      }
    }
    if (!sqlColumnAvailable) {
      raw = await zcql(
        catalystApp,
        'SELECT ROWID, UserEmail, Query, RowCount, Status, ExecutionTime, CREATEDTIME FROM AuditLog ORDER BY ROWID DESC LIMIT 100'
      );
    }
    const dbLogs = (raw || []).map(r => {
      const a = r.AuditLog || r;
      return {
        timestamp: a.CREATEDTIME || '',
        user: a.UserEmail || 'legacy-unknown',
        query: a.Query || 'N/A',
        sql: a.GeneratedSQL || a.SQL || '',
        rowCount: a.RowCount,
        status: a.Status || 'Success',
        executionTime: a.ExecutionTime || '',
        source: 'Datastore',
        digest: '',
      };
    });
    return res.json({
      logs: [...ledgerEvents, ...dbLogs],
      sqlColumnAvailable,
      ledgerCount: ledgerEvents.length,
      datastoreCount: dbLogs.length,
    });
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/Table|not exist|AuditLog/i.test(msg)) {
      return res.json({
        logs: ledgerEvents,
        sqlColumnAvailable: false,
        ledgerCount: ledgerEvents.length,
        datastoreCount: 0,
        note: 'Showing live tamper-evident ledger events. AuditLog table not yet created in Catalyst Data Store.',
      });
    }
    if (ledgerEvents.length > 0) {
      return res.json({
        logs: ledgerEvents,
        sqlColumnAvailable: false,
        ledgerCount: ledgerEvents.length,
        datastoreCount: 0,
        note: `Showing live ledger events (Datastore read skipped: ${msg}).`,
      });
    }
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

// ======================= AUTH / RBAC =======================

app.get('/api/me', requireAuth, (req, res) => {
  const u = req.kavachUser;
  return res.json({
    email: u.email,
    name: u.name,
    role: u.role,
    isSupervisor: Boolean(u.isSupervisor),
    baseIsSupervisor: Boolean(u.baseIsSupervisor),
    isDemoPreview: Boolean(u.isDemoPreview),
    elevated: Boolean(u.elevated),
    elevationExpiresAt: u.elevationExpiresAt || null,
    pages: u.pages,
    authSource: u.source,
    myAccessRequest: defaultAccessElevationStore.getLatestForRequester(u.email),
  });
});

// ======================= ROLE-BASED ACCESS ELEVATION (OTP + SUPERVISOR APPROVAL) =======================

app.post('/api/access-requests', requireAuth, async (req, res) => {
  const { gmail, reason = '' } = req.body || {};
  const result = defaultAccessElevationStore.createRequest({
    requester: req.kavachUser,
    targetGmail: gmail,
    reason,
  });
  if (!result.ok) {
    return sendError(res, new KavachError(result.code, result.error, { status: 400 }), { requestId: req.reqCtx.requestId });
  }
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: 'ACCESS_REQUEST_CREATED',
    policySensitivity: 'HIGH',
    authorizationOutcome: 'REQUIRE_APPROVAL',
    executionResult: 'PENDING',
    durationMs: 0,
    meta: { requestId: result.request.requestId, scopes: result.request.requestedScopes.join(',') },
  });
  return res.status(201).json({ request: result.request });
});

app.get('/api/access-requests/mine', requireAuth, (req, res) => {
  const u = req.kavachUser;
  return res.json({
    request: defaultAccessElevationStore.getLatestForRequester(u.email),
    elevated: Boolean(u.elevated),
    isSupervisor: Boolean(u.isSupervisor),
    elevationExpiresAt: u.elevationExpiresAt || null,
  });
});

app.post('/api/access-requests/verify-otp', requireAuth, async (req, res) => {
  const { requestId, gmail, otp } = req.body || {};
  const result = defaultAccessElevationStore.verifyOtp({
    requester: req.kavachUser,
    requestId,
    targetGmail: gmail,
    otp,
  });
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: result.ok ? 'ACCESS_ELEVATION_GRANTED' : 'ACCESS_OTP_FAILED',
    policySensitivity: 'HIGH',
    authorizationOutcome: result.ok ? 'ALLOWED' : 'DENIED',
    executionResult: result.ok ? 'ELEVATED' : result.code,
    durationMs: 0,
    meta: { requestId: requestId || result.request?.requestId || '' },
  });
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'OTP_USER_MISMATCH' ? 403 : result.code === 'OTP_INVALID' ? 400 : 409;
    return sendError(res, new KavachError(result.code, result.error, { status }), { requestId: req.reqCtx.requestId });
  }
  return res.json({
    ok: true,
    request: result.request,
    elevation: result.elevation,
    pages: result.elevation.scopes,
    elevationExpiresAt: result.elevation.expiresAt,
  });
});

app.get('/api/governance/access-requests', requireSupervisor, (req, res) => {
  const status = String(req.query.status || 'ALL').toUpperCase();
  const search = String(req.query.search || '');
  return res.json({
    requests: defaultAccessElevationStore.listRequests({ status, search }),
    activeElevations: defaultAccessElevationStore.listActiveElevations(),
    counts: defaultAccessElevationStore.counts(),
    mailConfigured: Boolean(config.mailFrom),
  });
});

app.post('/api/governance/access-requests/:id/decision', requireSupervisor, async (req, res) => {
  const { decision, note = '', ttlMinutes } = req.body || {};
  const result = defaultAccessElevationStore.decide(req.params.id, {
    decision,
    supervisor: req.kavachUser,
    note,
    ttlMinutes,
  });
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'FORBIDDEN' ? 403 : 409;
    return sendError(res, new KavachError(result.code, result.error, { status }), { requestId: req.reqCtx.requestId });
  }

  let delivery = { channel: 'none', sent: false, reason: '' };
  let oneTimeOtp = null;

  if (decision === 'approve' && result.otpForDelivery) {
    if (config.mailFrom) {
      try {
        const mailApp = req.catalystApp || catalyst.initialize(req);
        const subject = 'KAVACH V2.0 | One-Time Access Verification Code';
        const content = `
          <div style="font-family:Inter,Arial,sans-serif;padding:20px;background:#080D16;color:#F1F5F9;border-radius:8px;">
            <h2 style="color:#F5A623;margin-top:0;">KAVACH V2.0 | Elevated Access OTP</h2>
            <p>A Supervisor approved your temporary full-access request (<code>${escapeHtml(result.request.requestId)}</code>).</p>
            <p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#38BDF8;margin:18px 0;">${escapeHtml(result.otpForDelivery)}</p>
            <p style="color:#94A3B8;font-size:13px;">Valid for 10 minutes. Grants ${Number(result.ttlMinutes)} minutes of access to Analytics, AI Operations, Governance, and Audit Log. Never share this code.</p>
          </div>`;
        await mailApp.email().sendMail({
          from_email: config.mailFrom,
          to_email: result.targetGmail,
          subject,
          content,
          html_mode: true,
        });
        delivery = { channel: 'catalyst_email', sent: true, reason: `OTP emailed to ${result.targetGmail}` };
      } catch (mailErr) {
        delivery = {
          channel: 'supervisor_manual',
          sent: false,
          reason: `Catalyst Mail failed (${String(mailErr.message || mailErr).slice(0, 120)}). Share this one-time OTP with ${result.targetGmail} manually.`,
        };
        oneTimeOtp = result.otpForDelivery;
      }
    } else {
      delivery = {
        channel: 'supervisor_manual',
        sent: false,
        reason: `KAVACH_MAIL_FROM not configured yet · share this one-time OTP with ${result.targetGmail} manually (or configure a verified sender in Catalyst Mail).`,
      };
      oneTimeOtp = result.otpForDelivery;
    }
    defaultAccessElevationStore.recordDeliveryOutcome(result.request.requestId, delivery.channel);
  }

  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: decision === 'approve' ? 'ACCESS_REQUEST_APPROVED_OTP_ISSUED' : 'ACCESS_REQUEST_REJECTED',
    policySensitivity: 'HIGH',
    authorizationOutcome: decision === 'approve' ? 'ALLOWED' : 'DENIED',
    executionResult: result.request.status,
    durationMs: 0,
    meta: { requestId: result.request.requestId, deliveryChannel: delivery.channel },
  });

  return res.json({
    request: defaultAccessElevationStore.listRequests({ status: 'ALL' }).find(r => r.requestId === result.request.requestId) || result.request,
    delivery,
    oneTimeOtp, // Only present when email delivery could not send; NEVER persisted or logged
  });
});

app.post('/api/governance/access-elevations/revoke', requireSupervisor, async (req, res) => {
  const { email } = req.body || {};
  if (!email) {
    return sendError(res, new KavachError('INVALID_QUESTION', 'Provide { email } to revoke.', { status: 400 }), { requestId: req.reqCtx.requestId });
  }
  const result = defaultAccessElevationStore.revokeElevation(email);
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: 'ACCESS_ELEVATION_REVOKED',
    policySensitivity: 'HIGH',
    authorizationOutcome: 'ALLOWED',
    executionResult: result.revoked ? 'REVOKED' : 'NOT_ACTIVE',
    durationMs: 0,
    meta: { targetRevoked: result.revoked },
  });
  return res.json(result);
});

app.post('/api/demo/persona', requireBaseSupervisor, async (req, res) => {
  const persona = String(req.body?.persona || '').toLowerCase();
  if (!['lokesh', 'supervisor'].includes(persona)) {
    return sendError(res, new KavachError('INVALID_QUESTION', 'persona must be "lokesh" or "supervisor".', { status: 400 }), { requestId: req.reqCtx.requestId });
  }
  const baseEmail = req.kavachUser.baseEmail || req.kavachUser.email;
  const active = defaultAccessElevationStore.setDemoPreview(baseEmail, persona === 'lokesh');
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: baseEmail,
    action: 'DEMO_PERSONA_SWITCH',
    policySensitivity: 'MEDIUM',
    authorizationOutcome: 'ALLOWED',
    executionResult: active ? 'PREVIEW_LOKESH' : 'SUPERVISOR',
    durationMs: 0,
    meta: { persona },
  });
  return res.json({ ok: true, persona: active ? 'lokesh' : 'supervisor' });
});

// ======================= STAGE 04 AGENT ENDPOINTS =======================

app.get('/api/agent/tools', requireAuth, (req, res) => {
  return res.json({
    tools: getPublicToolCatalog(req.kavachUser),
    role: req.kavachUser.role,
    readOnly: true,
  });
});

app.get('/api/agent/session/:sessionId', requireAuth, (req, res) => {
  const mem = getSession(req.kavachUser.email, req.params.sessionId);
  return res.json(getSanitizedSnapshot(mem));
});

app.delete('/api/agent/session/:sessionId', requireAuth, (req, res) => {
  const cleared = clearSession(req.kavachUser.email, req.params.sessionId);
  return res.json({ cleared, sessionId: req.params.sessionId });
});

app.post('/api/agent/approval', requireSupervisor, async (req, res) => {
  const { approvalId, decision, note = '' } = req.body || {};
  if (!approvalId || !['approve', 'reject'].includes(decision)) {
    return sendError(res, new KavachError('INVALID_QUESTION', 'Provide { approvalId, decision: "approve"|"reject" }.', { status: 400 }), { requestId: req.reqCtx.requestId });
  }
  const result = defaultApprovalStore.decide(approvalId, { decision, supervisor: req.kavachUser, note });
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'FORBIDDEN' ? 403 : 409;
    return sendError(res, new KavachError(result.code, result.error, { status }), { requestId: req.reqCtx.requestId });
  }
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: decision === 'approve' ? 'APPROVAL_GRANTED' : 'APPROVAL_REJECTED',
    policySensitivity: 'HIGH',
    authorizationOutcome: decision === 'approve' ? 'ALLOWED' : 'DENIED',
    executionResult: result.approval.status,
    durationMs: 0,
    meta: { approvalId, operation: result.approval.operation },
  });
  return res.json({ approval: result.approval });
});

// ======================= STAGE 05 GOVERNANCE ENDPOINTS =======================

app.get('/api/governance/summary', requireSupervisor, (req, res) => {
  return res.json({
    approvals: defaultApprovalStore.counts(),
    accessRequests: defaultAccessElevationStore.counts(),
    audit: defaultAuditLedger.stats(),
    responsibleAi: RESPONSIBLE_AI_NOTICE,
  });
});

app.get('/api/governance/approvals', requireSupervisor, (req, res) => {
  const status = String(req.query.status || 'ALL').toUpperCase();
  const search = String(req.query.search || '');
  return res.json({
    approvals: defaultApprovalStore.list({ status, search }),
    counts: defaultApprovalStore.counts(),
  });
});

app.post('/api/governance/approvals/:id/decision', requireSupervisor, async (req, res) => {
  const { decision, note = '' } = req.body || {};
  const result = defaultApprovalStore.decide(req.params.id, { decision, supervisor: req.kavachUser, note });
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'FORBIDDEN' ? 403 : 409;
    return sendError(res, new KavachError(result.code, result.error, { status }), { requestId: req.reqCtx.requestId });
  }
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: decision === 'approve' ? 'APPROVAL_GRANTED' : 'APPROVAL_REJECTED',
    policySensitivity: 'HIGH',
    authorizationOutcome: decision === 'approve' ? 'ALLOWED' : 'DENIED',
    executionResult: result.approval.status,
    durationMs: 0,
    meta: { approvalId: result.approval.approvalId, operation: result.approval.operation },
  });
  return res.json({ approval: result.approval });
});

app.post('/api/governance/approvals/:id/execute', requireAuth, async (req, res) => {
  const { operation = 'export_report', params = {} } = req.body || {};
  const result = defaultApprovalStore.consumeForExecution(req.params.id, {
    user: req.kavachUser,
    operation,
    params,
    resultSummary: `executed:${operation}`,
  });
  await defaultAuditLedger.append({
    requestId: req.reqCtx.requestId,
    actorRole: req.kavachUser.role,
    actorEmail: req.kavachUser.email,
    action: 'APPROVAL_EXECUTE',
    policySensitivity: 'HIGH',
    authorizationOutcome: result.ok ? 'ALLOWED' : 'DENIED',
    executionResult: result.ok ? 'EXECUTED' : result.code,
    durationMs: 0,
    meta: { approvalId: req.params.id, operation },
  });
  if (!result.ok) {
    const status = result.code === 'NOT_FOUND' ? 404 : result.code === 'APPROVAL_USER_MISMATCH' ? 403 : 409;
    return sendError(res, new KavachError(result.code, result.error, { status }), { requestId: req.reqCtx.requestId });
  }
  return res.json({ approval: result.approval });
});

app.get('/api/governance/audit', requireSupervisor, (req, res) => {
  const events = defaultAuditLedger.list({
    sensitivity: String(req.query.sensitivity || 'ALL').toUpperCase(),
    outcome: String(req.query.outcome || 'ALL').toUpperCase(),
    result: String(req.query.result || 'ALL').toUpperCase(),
    role: String(req.query.role || 'ALL'),
    search: String(req.query.search || ''),
    limit: parseInt(req.query.limit || '100', 10) || 100,
  });
  return res.json({
    events,
    stats: defaultAuditLedger.stats(),
  });
});

app.post('/api/governance/audit/verify', requireSupervisor, (req, res) => {
  const report = defaultAuditLedger.verifyIntegrity({ checkedByRole: req.kavachUser.role });
  return res.json({ report });
});

app.get('/api/governance/audit/verifications', requireSupervisor, (req, res) => {
  return res.json({
    history: defaultAuditLedger.getVerificationHistory(),
  });
});

// ======================= STAGE 06 AI OPERATIONS ENDPOINTS =======================

async function probeVoiceEngineHealth() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1500);
    const resp = await fetch(`${config.voiceEngine.url}/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return { reachable: false };
    const data = await resp.json();
    return {
      reachable: true,
      device: data.device,
      computeType: data.computeType,
      asrModel: data.asrModel,
      vadBackend: data.vadBackend,
      fallbackReason: data.fallbackReason || null,
      gpu: data.gpu || null,
    };
  } catch (_) {
    return { reachable: false };
  }
}

app.post('/api/ops/voice-event', requireAuth, (req, res) => {
  const b = req.body || {};
  defaultTelemetryStore.recordVoiceEvent({
    sttLatencyMs: Number.isFinite(Number(b.sttLatencyMs)) ? Number(b.sttLatencyMs) : null,
    endpointDetectionMs: Number.isFinite(Number(b.endpointDetectionMs)) ? Number(b.endpointDetectionMs) : null,
    timeToFirstAudioMs: Number.isFinite(Number(b.timeToFirstAudioMs)) ? Number(b.timeToFirstAudioMs) : null,
    interruptLatencyMs: Number.isFinite(Number(b.interruptLatencyMs)) ? Number(b.interruptLatencyMs) : null,
    wer: Number.isFinite(Number(b.wer)) ? Number(b.wer) : null,
    cer: Number.isFinite(Number(b.cer)) ? Number(b.cer) : null,
    language: typeof b.language === 'string' ? b.language : null,
    ok: b.ok !== false,
  });
  return res.json({ recorded: true });
});

app.get('/api/ops/metrics', requireSupervisor, async (req, res) => {
  const [voiceHealth, prov] = await Promise.all([probeVoiceEngineHealth(), probeAllProviders()]);
  const snap = defaultTelemetryStore.snapshot({
    auditStats: defaultAuditLedger.stats(),
    approvalCounts: defaultApprovalStore.counts(),
    voiceHealth,
    benchmarkV2: loadBenchmarkV2Safe(),
    aiConfigured: prov.llmAvailable,
  });
  snap.providers = prov;
  return res.json(snap);
});

app.get('/api/ops/health-voice', requireSupervisor, async (req, res) => {
  return res.json(await probeVoiceEngineHealth());
});

app.get('/api/providers/status', requireAuth, async (req, res) => {
  const force = req.query.refresh === 'true';
  const [prov, voiceHealth] = await Promise.all([probeAllProviders({ force }), probeVoiceEngineHealth()]);
  const ziaMissing = getMissingZohoConfig({ requireQuickMl: false });
  return res.json({
    ...prov,
    ziaStt: {
      state: ziaMissing.length === 0 ? 'CONFIGURED' : 'MISSING_CREDENTIALS',
      missing: ziaMissing,
    },
    localVoiceEngine: voiceHealth.reachable
      ? { state: voiceHealth.asr_ready ? 'READY' : 'CONFIGURED', ...voiceHealth }
      : { state: 'UNREACHABLE', reachable: false },
  });
});

// ======================= ADMIN ROUTES (KEY-PROTECTED) =======================

app.get('/health', async (req, res) => {
  const prov = await probeAllProviders();
  const ziaMissing = getMissingZohoConfig({ requireQuickMl: false });
  const groqWhisperReady = Boolean(config.allowSyntheticExternalFallback && config.externalProviders.groqApiKey);
  const activeSttProvider = ziaMissing.length === 0 ? 'ZOHO_ZIA' : (groqWhisperReady ? 'GROQ_WHISPER' : 'NONE');
  return res.json({
    ok: true,
    app: 'KAVACH',
    version: '2.0-stage08',
    agentTools: 14,
    governanceEnabled: true,
    opsEnabled: true,
    runtime: process.env.X_ZOHO_CATALYST_IS_LOCAL === 'true' ? 'local' : 'cloud',
    aiConfigured: getMissingZohoConfig({ requireQuickMl: true }).length === 0,
    aiAvailable: prov.llmAvailable,
    activeAiProvider: prov.activeLlmProvider || 'DETERMINISTIC',
    activeAiModel: prov.activeLlmModel || 'structured-planner-v2',
    ziaConfigured: ziaMissing.length === 0,
    cloudSttAvailable: ziaMissing.length === 0 || groqWhisperReady,
    activeSttProvider,
    missingZohoVars: ziaMissing,
    providers: prov.providers.map(p => ({ name: p.name, state: p.state, model: p.model })),
    time: new Date().toISOString(),
  });
});

app.get('/admin/load', async (req, res) => {
  if (!requireAdminKey(req, res)) return;
  try {
    const catalystApp = req.catalystApp || catalyst.initialize(req);
    let html = `<h2>KAVACH data loader | status</h2>
      <table border="1" cellpadding="6" style="border-collapse:collapse">
      <tr><th>Table</th><th>Expected</th><th>Actual</th><th>Status</th></tr>`;
    for (const t of TABLES) {
      const actual = await tableCount(catalystApp, t);
      const exp = EXPECTED[t];
      const status = actual === exp ? 'OK' : actual === 0 ? 'EMPTY' : 'MISMATCH';
      html += `<tr><td>${escapeHtml(t)}</td><td>${exp}</td><td>${actual}</td><td>${status}</td></tr>`;
    }
    html += '</table>';
    return res.send(html);
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

app.get('/admin/load/:table', async (req, res) => {
  if (!requireAdminKey(req, res)) return;
  const table = req.params.table;
  if (!TABLES.includes(table)) return res.status(400).json({ error: `unknown table ${table}` });
  const csvPath = path.join(__dirname, 'data', `${table}.csv`);
  if (!fs.existsSync(csvPath)) {
    return res.status(404).json({ error: `${table}.csv is NOT bundled in the deployment` });
  }
  try {
    const catalystApp = req.catalystApp || catalyst.initialize(req);
    const existing = await tableCount(catalystApp, table);
    if (existing > 0) return res.status(409).json({ table, existing, error: 'Table already has rows.' });
    const rows = parseCSV(fs.readFileSync(csvPath, 'utf8')).map(r => coerceRow(table, r));
    const tableRef = catalystApp.datastore().table(table);
    let inserted = 0;
    for (let i = 0; i < rows.length; i += 100) {
      await tableRef.insertRows(rows.slice(i, i + 100));
      inserted += Math.min(100, rows.length - i);
    }
    return res.json({ table, inserted, of: rows.length, status: 'done' });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

app.get('/admin/clear/:table', async (req, res) => {
  if (!requireAdminKey(req, res)) return;
  const table = req.params.table;
  if (!TABLES.includes(table)) return res.status(400).json({ error: `unknown table ${table}` });
  try {
    const catalystApp = req.catalystApp || catalyst.initialize(req);
    const tableRef = catalystApp.datastore().table(table);
    let deleted = 0;
    for (let round = 0; round < 60; round++) {
      const page = await zcql(catalystApp, `SELECT ROWID FROM ${table} LIMIT 200`);
      if (!page || page.length === 0) break;
      const ids = page.map(r => r[table].ROWID);
      try { await tableRef.deleteRows(ids); }
      catch (_) { await Promise.all(ids.map(id => tableRef.deleteRow(id))); }
      deleted += ids.length;
    }
    const remaining = await tableCount(catalystApp, table);
    return res.json({ table, deleted, remaining, status: remaining === 0 ? 'cleared' : 'partial' });
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

app.get('/admin/counts', async (req, res) => {
  if (!requireAdminKey(req, res)) return;
  try {
    const catalystApp = req.catalystApp || catalyst.initialize(req);
    const counts = {};
    for (const t of TABLES) counts[t] = await tableCount(catalystApp, t);
    return res.json(counts);
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

app.get('/admin/files', (req, res) => {
  if (!requireAdminKey(req, res)) return;
  const dir = path.join(__dirname, 'data');
  if (!fs.existsSync(dir)) return res.json({ dataDir: false, files: [] });
  const files = fs.readdirSync(dir).map(f => ({ name: f, bytes: fs.statSync(path.join(dir, f)).size }));
  return res.json({ dataDir: true, files, missing: TABLES.filter(t => !files.some(f => f.name === `${t}.csv`)) });
});

app.get('/api/lookups', (req, res) => res.json(LOOKUPS));

// ======================= VOICE SESSION & TRANSCRIPTION =======================

app.post('/api/voice/session', requireAuth, (req, res) => {
  const user = req.kavachUser;
  const secret = config.voiceEngine.sessionSecret;
  if (!secret) {
    return res.json({
      configured: false,
      healthUrl: `${config.voiceEngine.url}/health`,
      wsUrl: config.voiceEngine.wsUrl,
      devSessionUrl: `${config.voiceEngine.url}/api/dev-session`,
      userEmail: user.email,
      role: user.role,
      note: 'VOICE_SESSION_SECRET not set; local voice engine may issue dev sessions if ALLOW_LOCAL_DEV_SESSION=true.',
    });
  }
  const exp = Math.floor(Date.now() / 1000) + config.voiceEngine.sessionTtlSeconds;
  const payload = {
    email: user.email,
    exp,
    jti: crypto.randomBytes(6).toString('hex'),
    role: user.role,
  };
  const keys = Object.keys(payload).sort();
  const canonical = JSON.stringify(payload, keys);
  const pB64 = Buffer.from(canonical, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  const sig = crypto.createHmac('sha256', secret).update(pB64).digest('hex');
  return res.json({
    configured: true,
    token: `${pB64}.${sig}`,
    expiresAt: exp,
    healthUrl: `${config.voiceEngine.url}/health`,
    wsUrl: config.voiceEngine.wsUrl,
    userEmail: user.email,
    role: user.role,
  });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

app.post('/api/transcribe', requireAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return sendError(res, new KavachError('INVALID_QUESTION', 'No audio file provided.', { status: 400 }), { requestId: req.reqCtx.requestId });
    }
    const language = String(req.body.language || 'en').toLowerCase();
    if (!config.limits.supportedLanguages.includes(language)) {
      return sendError(
        res,
        new KavachError('UNSUPPORTED_LANGUAGE', 'Only English (en) and Kannada (kn) audio transcription are supported.', { status: 400 }),
        { requestId: req.reqCtx.requestId }
      );
    }

    const originalName = String(req.file.originalname || 'recording.wav');
    if (!/\.wav$/i.test(originalName) && !/wav/i.test(req.file.mimetype || '')) {
      return sendError(
        res,
        new KavachError('INVALID_QUESTION', 'Zoho Zia requires 16 kHz mono PCM WAV audio (.wav).', { status: 400 }),
        { requestId: req.reqCtx.requestId }
      );
    }

    const ziaMissing = getMissingZohoConfig({ requireQuickMl: false });
    const canGroqWhisper = Boolean(config.allowSyntheticExternalFallback && config.externalProviders.groqApiKey);

    // 1) Primary Cloud STT: Zoho Zia (when configured)
    if (ziaMissing.length === 0) {
      const token = await getZohoToken();
      const formData = new FormData();
      const blob = new Blob([req.file.buffer], { type: 'audio/wav' });
      formData.append('file', blob, 'recording.wav');
      formData.append('language', language);

      const sttStart = Date.now();
      const apiRes = await withTimeout(
        fetch(config.zoho.ziaTranscribeUrl, {
          method: 'POST',
          headers: {
            'CATALYST-ORG': config.zoho.orgId,
            Authorization: `Zoho-oauthtoken ${token}`,
          },
          body: formData,
        }),
        config.timeouts.sttMs,
        'AI_SERVICE_UNAVAILABLE',
        'Voice transcription service timed out.'
      );
      const sttMs = Date.now() - sttStart;

      const data = await apiRes.json().catch(() => ({}));
      defaultTelemetryStore.recordVoiceEvent({ sttLatencyMs: sttMs, language, ok: apiRes.ok });
      if (apiRes.ok) {
        return res.json({ ...data, provider: 'ZOHO_ZIA', latencyMs: sttMs });
      }
      if (!canGroqWhisper) {
        throw new KavachError(
          'AI_SERVICE_UNAVAILABLE',
          `Voice transcription failed (HTTP ${apiRes.status}).`,
          { status: 503, detail: JSON.stringify(data).slice(0, 200), retryable: apiRes.status >= 500 }
        );
      }
    }

    // 2) Online Cloud STT Fallback: Groq Whisper Turbo (synthetic demo datasets)
    if (canGroqWhisper) {
      const groqForm = new FormData();
      groqForm.append('file', new Blob([req.file.buffer], { type: 'audio/wav' }), 'recording.wav');
      groqForm.append('model', 'whisper-large-v3-turbo');
      if (language === 'en' || language === 'kn') groqForm.append('language', language);
      const sttStart = Date.now();
      const gRes = await withTimeout(
        fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.externalProviders.groqApiKey}` },
          body: groqForm,
        }),
        config.timeouts.sttMs,
        'AI_SERVICE_UNAVAILABLE',
        'Cloud Whisper transcription timed out.'
      );
      const sttMs = Date.now() - sttStart;
      const gData = await gRes.json().catch(() => ({}));
      defaultTelemetryStore.recordVoiceEvent({ sttLatencyMs: sttMs, language, ok: gRes.ok });
      if (!gRes.ok) {
        throw new KavachError(
          'AI_SERVICE_UNAVAILABLE',
          `Cloud Whisper transcription failed (HTTP ${gRes.status}).`,
          { status: 503, detail: JSON.stringify(gData).slice(0, 200), retryable: gRes.status >= 500 || gRes.status === 429 }
        );
      }
      return res.json({
        status: 'success',
        text: String(gData.text || '').trim(),
        language,
        provider: 'GROQ_WHISPER',
        latencyMs: sttMs,
      });
    }

    throw new KavachError(
      'AI_SERVICE_UNAVAILABLE',
      `Cloud STT credentials not configured (${ziaMissing.join(', ')} or GROQ_API_KEY).`,
      { status: 503, retryable: false }
    );
  } catch (err) {
    return sendError(res, err, { requestId: req.reqCtx.requestId });
  }
});

module.exports = app;
