'use strict';

const crypto = require('crypto');
const { LOOKUPS, DISTRICT_ALIASES } = require('../lookups');
const { withTimeout, KavachError } = require('../lib/errors');
const { classifyIntent, buildConversationalResponse } = require('../lib/intentRouter');
const { validateSchema } = require('./schemaValidator');
const { validateUiActionList } = require('./uiActions');
const {
  getSession,
  updateSession,
  getSanitizedSnapshot,
  shiftYearRange,
  resolveReferences,
} = require('./sessionMemory');
const { getTool, checkToolPermission } = require('./toolRegistry');
const { verifyEvidence, RESPONSIBLE_AI_NOTICE } = require('../governance/evidenceVerifier');
const {
  evaluatePromptPolicy,
  evaluateToolPolicy,
  defaultApprovalStore,
} = require('../governance/policyEngine');
const { defaultAuditLedger } = require('../governance/auditLedger');

const DEFAULT_MAX_TOOL_CALLS = 4;
const HARD_CAP_TOOL_CALLS = 6;

const CRIME_KN = {
  Murder: 'ಕೊಲೆ',
  'Attempt to Murder': 'ಕೊಲೆ ಯತ್ನ',
  Robbery: 'ದರೋಡೆ',
  Dacoity: 'ಡಕಾಯಿತಿ',
  'House Burglary': 'ಮನೆ ಕಳ್ಳತನ',
  Theft: 'ಕಳ್ಳತನ',
  'Vehicle Theft': 'ವಾಹನ ಕಳ್ಳತನ',
  'Chain Snatching': 'ಚೈನ್ ಸ್ನ್ಯಾಚಿಂಗ್',
  Molestation: 'ಮಹಿಳಾ ದೌರ್ಜನ್ಯ',
  Cheating: 'ವಂಚನೆ',
  'Online Financial Fraud': 'ಆನ್‌ಲೈನ್ ಆರ್ಥಿಕ ವಂಚನೆ',
};

function canonicalFingerprint(toolName, args) {
  const keys = Object.keys(args || {}).sort();
  const norm = JSON.stringify({ tool: toolName, args: args || {} }, ['tool', 'args', ...keys]);
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

function buildDisplaySql(kind, input = {}, limit = 50) {
  const conds = [];
  if (input.crimeNo) conds.push(`CaseMaster.CrimeNo = '${String(input.crimeNo).replace(/[^0-9]/g, '')}'`);
  if (input.crimeTypeId != null) conds.push(`CaseMaster.CrimeMinorHeadID = ${Number(input.crimeTypeId)}`);
  if (input.majorHeadId != null) conds.push(`CaseMaster.CrimeMajorHeadID = ${Number(input.majorHeadId)}`);
  if (input.district) conds.push(`CaseMaster.DistrictName LIKE '%${String(input.district).replace(/'/g, '')}%'`);
  if (input.gravity === 'heinous') conds.push('CaseMaster.GravityOffenceID = 1');
  if (input.gravity === 'standard') conds.push('CaseMaster.GravityOffenceID = 2');
  if (input.statusId != null) conds.push(`CaseMaster.CaseStatusID = ${Number(input.statusId)}`);
  if (input.dateFrom && input.dateTo) {
    conds.push(`CaseMaster.CrimeRegisteredDate BETWEEN '${input.dateFrom}' AND '${input.dateTo}'`);
  }
  const where = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
  if (kind === 'count') return `SELECT COUNT(ROWID) FROM CaseMaster${where}`;
  if (kind === 'group_district') return `SELECT CaseMaster.DistrictName, COUNT(ROWID) FROM CaseMaster${where} GROUP BY CaseMaster.DistrictName ORDER BY COUNT(ROWID) DESC LIMIT ${limit}`;
  if (kind === 'group_category') return `SELECT CaseMaster.CrimeMinorHeadID, COUNT(ROWID) FROM CaseMaster${where} GROUP BY CaseMaster.CrimeMinorHeadID ORDER BY COUNT(ROWID) DESC LIMIT ${limit}`;
  if (kind === 'status') return `SELECT CaseMaster.CaseStatusID, COUNT(ROWID) FROM CaseMaster${where} GROUP BY CaseMaster.CaseStatusID`;
  if (kind === 'compare') {
    const base = where ? `${where} AND ` : ' WHERE ';
    return `SELECT COUNT(ROWID) FROM CaseMaster${base}CaseMaster.CrimeRegisteredDate BETWEEN '${input.periodAFrom}' AND '${input.periodATo}' /* vs ${input.periodBFrom}..${input.periodBTo} */`;
  }
  return `SELECT CaseMaster.CaseMasterID, CaseMaster.CrimeNo, CaseMaster.CrimeRegisteredDate, CaseMaster.DistrictName, CaseMaster.CaseStatusID FROM CaseMaster${where} ORDER BY CaseMaster.CrimeRegisteredDate DESC LIMIT ${limit}`;
}

function extractFiltersFromText(text, knownDistricts = []) {
  const lower = String(text || '').toLowerCase();
  const out = {};

  // District (aliases first, then exact known districts)
  for (const [alias, canonical] of Object.entries(DISTRICT_ALIASES)) {
    if (lower.includes(alias)) { out.district = canonical; break; }
  }
  if (!out.district) {
    const sorted = [...knownDistricts].sort((a, b) => b.length - a.length);
    for (const d of sorted) {
      if (d && lower.includes(d.toLowerCase())) { out.district = d; break; }
    }
  }

  // Crime SubHead
  const subEntries = Object.entries(LOOKUPS.CrimeSubHead)
    .map(([id, name]) => [Number(id), name])
    .sort((a, b) => b[1].length - a[1].length);
  for (const [id, name] of subEntries) {
    if (lower.includes(name.toLowerCase())) {
      out.crimeType = { id, name };
      break;
    }
  }
  if (!out.crimeType) {
    if (/\bcyber\s*(crime|fraud)\b/i.test(lower)) out.crimeType = { majorHeadId: 5, name: 'Cyber Crimes' };
    else if (/\bsnatching\b/i.test(lower)) out.crimeType = { id: 10, name: 'Chain Snatching' };
    else if (/\bburglary\b/i.test(lower)) out.crimeType = { id: 7, name: 'House Burglary' };
    else if (/ದರೋಡೆ/.test(text)) out.crimeType = { id: 5, name: 'Robbery' };
    else if (/ಮನೆ\s*ಕಳ್ಳತನ/.test(text)) out.crimeType = { id: 7, name: 'House Burglary' };
    else if (/ಕಳ್ಳತನ/.test(text)) out.crimeType = { id: 8, name: 'Theft' };
    else if (/ಕೊಲೆ/.test(text)) out.crimeType = { id: 1, name: 'Murder' };
  }

  // Gravity
  if (/\bnon[-\s]?heinous\b/i.test(lower)) out.gravity = 'standard';
  else if (/\bheinous\b/i.test(lower)) out.gravity = 'heinous';

  // Status
  if (/\bunder investigation\b/i.test(lower)) out.statusId = 1;
  else if (/\b(charge\s*sheeted|chargesheeted)\b/i.test(lower)) out.statusId = 2;
  else if (/\bfalse cases?\b/i.test(lower)) out.statusId = 3;
  else if (/\bundetected\b/i.test(lower)) out.statusId = 4;
  else if (/\bpending trial\b/i.test(lower) || /\bin trial\b/i.test(lower)) out.statusId = 5;

  // Relative & explicit years ("last year", "this year", "2025", "2025 and 2024")
  const years = [...lower.matchAll(/\b(20\d{2})\b/g)].map(m => m[1]);
  if (years.length >= 2) {
    out.dateRange = { from: `${years[0]}-01-01`, to: `${years[0]}-12-31`, label: years[0] };
    out.secondDateRange = { from: `${years[1]}-01-01`, to: `${years[1]}-12-31`, label: years[1] };
  } else if (years.length === 1) {
    out.dateRange = { from: `${years[0]}-01-01`, to: `${years[0]}-12-31`, label: years[0] };
  } else if (/\blast year\b/i.test(lower)) {
    const ly = new Date().getUTCFullYear() - 1;
    out.dateRange = { from: `${ly}-01-01`, to: `${ly}-12-31`, label: String(ly) };
  } else if (/\bthis year\b/i.test(lower)) {
    const now = new Date();
    const cy = now.getUTCFullYear();
    out.dateRange = { from: `${cy}-01-01`, to: now.toISOString().slice(0, 10), label: String(cy) };
  }

  // Explicit CrimeNo
  const cm = text.match(/\b(\d{10,22})\b/);
  if (cm) out.crimeNo = cm[1];

  return out;
}

function buildFilterArgs(district, crimeType, gravity, statusId, dateRange) {
  const args = {};
  if (district) args.district = district;
  if (crimeType?.id != null) {
    args.crimeTypeId = crimeType.id;
    args.crimeTypeName = crimeType.name;
  } else if (crimeType?.majorHeadId != null) {
    args.majorHeadId = crimeType.majorHeadId;
    args.crimeTypeName = crimeType.name;
  }
  if (gravity && gravity !== 'all') args.gravity = gravity;
  if (statusId != null) args.statusId = statusId;
  if (dateRange?.from && dateRange?.to) {
    args.dateFrom = dateRange.from;
    args.dateTo = dateRange.to;
  }
  return args;
}

function buildKannadaExplanation(mem) {
  const ref = mem?.lastResultRef;
  if (!ref) return null;
  const distKn = mem.district || 'ಕರ್ನಾಟಕ';
  const crimeKn = mem.crimeType?.name ? (CRIME_KN[mem.crimeType.name] || mem.crimeType.name) : 'FIR';
  if (ref.comparison) {
    const { periodA, periodB, delta, pctChange } = ref.comparison;
    const trend = delta > 0 ? 'ಹೆಚ್ಚಳವಾಗಿದೆ' : delta < 0 ? 'ಕಡಿಮೆಯಾಗಿದೆ' : 'ಬದಲಾವಣೆ ಇಲ್ಲ';
    const pctText = pctChange != null ? ` (${delta >= 0 ? '+' : ''}${pctChange}%)` : '';
    return `${distKn} ವ್ಯಾಪ್ತಿಯಲ್ಲಿ ${crimeKn} ಪ್ರಕರಣಗಳು: ${periodA.label} ರಲ್ಲಿ ${periodA.count} ಮತ್ತು ${periodB.label} ರಲ್ಲಿ ${periodB.count} ಪ್ರಕರಣಗಳು ದಾಖಲಾಗಿವೆ. ಒಟ್ಟು ${Math.abs(delta)} ಪ್ರಕರಣ ${trend}${pctText}. (ಸತ್ಯಾಸತ್ಯ ಪರಿಶೀಲಿತ ಡೇಟಾದಿಂದ ಸಿದ್ಧಪಡಿಸಲಾಗಿದೆ.)`;
  }
  const yr = mem.dateRange?.label ? `${mem.dateRange.label} ರಲ್ಲಿ ` : '';
  return `${distKn} ವ್ಯಾಪ್ತಿಯಲ್ಲಿ ${yr}${crimeKn} ಕುರಿತು ಒಟ್ಟು ${ref.totalCount ?? 0} ಪರಿಶೀಲಿತ FIR ಪ್ರಕರಣಗಳು ದಾಖಲಾಗಿವೆ.`;
}

function buildDeterministicSteps(question, intent, refCheck, extracted, mem, requestedLimit = null) {
  const lower = question.toLowerCase();
  const { refs, resolved } = refCheck;

  const district = extracted.district || resolved.district;
  const crimeType = extracted.crimeType || resolved.crimeType;
  const gravity = extracted.gravity || resolved.gravity || 'all';
  const statusId = extracted.statusId != null ? extracted.statusId : resolved.statusId;
  const dateRange = extracted.dateRange || resolved.dateRange;
  const prevPeriod = extracted.secondDateRange || resolved.previousPeriod || (refs.compareThem && dateRange ? shiftYearRange(dateRange, -1) : null);

  // Capabilities
  if (intent === 'CAPABILITIES') {
    return {
      mode: 'tools',
      steps: [{ tool: 'get_capabilities', args: { language: refs.wantsKannada ? 'kn' : (mem.language || 'en') } }],
    };
  }

  // Export approval request
  if (refs.wantsApproval) {
    const fmt = /\bcsv\b/i.test(lower) ? 'csv' : /\bhtml\b/i.test(lower) ? 'html' : 'pdf';
    return {
      mode: 'tools',
      steps: [{
        tool: 'request_export_approval',
        args: {
          reason: `Investigator requested governed ${fmt.toUpperCase()} export approval.`,
          format: fmt,
          recordCount: mem.lastResultRef?.totalCount || 0,
        },
      }],
    };
  }

  // Report preview (must precede generic chat/map)
  if (refs.wantsReport || intent === 'REPORT_REQUEST') {
    return {
      mode: 'tools',
      steps: [{
        tool: 'prepare_report',
        args: {
          includeApprovalCheck: true,
        },
      }],
    };
  }

  // Pure Kannada explanation of the last verified result (no redundant DB query!)
  if (refs.wantsExplain && refs.wantsKannada && mem.lastResultRef && !extracted.district && !extracted.crimeType && !extracted.dateRange) {
    return { mode: 'explain_last_kn', steps: [] };
  }

  // Map navigation with active or explicit filters
  if (refs.wantsMap || intent === 'MAP_NAVIGATION') {
    const mode = /\bpoints?\b/i.test(lower) ? 'points' : /\bhybrid|both\b/i.test(lower) ? 'both' : 'heat';
    const args = { ...buildFilterArgs(district, crimeType, gravity, statusId, dateRange), mode };
    return { mode: 'tools', steps: [{ tool: 'prepare_map_view', args }] };
  }

  // Dashboard navigation with filters (permission checked inside orchestrator!)
  if (refs.wantsDashboard) {
    const args = {};
    if (dateRange?.label && /^\d{4}$/.test(dateRange.label)) args.year = dateRange.label;
    if (district) args.district = district;
    if (gravity && gravity !== 'all') args.gravity = gravity;
    return { mode: 'tools', steps: [{ tool: 'open_dashboard', args }] };
  }

  // Chart generation (monthly comparison, trend, district, category)
  if (refs.wantsChart) {
    const baseArgs = buildFilterArgs(district, crimeType, gravity, statusId, dateRange);
    const hasComparison = Boolean(mem.lastResultRef?.comparison) || Boolean(prevPeriod && dateRange);
    if (/\bmonthly\b/i.test(lower) && hasComparison) {
      const cmp = mem.lastResultRef?.comparison;
      const pA = cmp?.periodA || { label: dateRange.label, from: dateRange.from, to: dateRange.to };
      const pB = cmp?.periodB || { label: prevPeriod.label, from: prevPeriod.from, to: prevPeriod.to };
      return {
        mode: 'tools',
        steps: [{
          tool: 'prepare_chart',
          args: {
            chartKind: 'monthly_comparison',
            ...buildFilterArgs(district, crimeType, gravity, statusId, null),
            periodALabel: pA.label, periodAFrom: pA.from, periodATo: pA.to,
            periodBLabel: pB.label, periodBFrom: pB.from, periodBTo: pB.to,
          },
        }],
      };
    }
    const chartKind = /\bdistrict\b/i.test(lower)
      ? 'by_district'
      : /\bcategory|type\b/i.test(lower)
        ? 'by_category'
        : 'monthly_trend';
    return { mode: 'tools', steps: [{ tool: 'prepare_chart', args: { chartKind, ...baseArgs } }] };
  }

  // Period comparison (e.g., "Compare that with the previous year")
  if (refs.compareThem && dateRange && prevPeriod) {
    const baseArgs = buildFilterArgs(district, crimeType, gravity, statusId, null);
    return {
      mode: 'tools',
      steps: [{
        tool: 'compare_periods',
        args: {
          ...baseArgs,
          periodALabel: dateRange.label || dateRange.from.slice(0, 4),
          periodAFrom: dateRange.from,
          periodATo: dateRange.to,
          periodBLabel: prevPeriod.label || prevPeriod.from.slice(0, 4),
          periodBFrom: prevPeriod.from,
          periodBTo: prevPeriod.to,
        },
      }],
    };
  }

  // Specific CrimeNo evidence retrieval
  if (extracted.crimeNo && /\b(evidence|details?|full|record|dossier|everything|show)\b/i.test(lower)) {
    return {
      mode: 'tools',
      steps: [
        { tool: 'get_case_status', args: { crimeNo: extracted.crimeNo } },
        { tool: 'retrieve_evidence', args: { crimeNos: [extracted.crimeNo] } },
      ],
    };
  }
  if (extracted.crimeNo) {
    return { mode: 'tools', steps: [{ tool: 'get_case_status', args: { crimeNo: extracted.crimeNo } }] };
  }

  // Documented relationships (never imply guilt or predict dangerousness)
  if (/\b(relationships?|co[-\s]?accused|linked|associations?|repeat offenders?|syndicate|more than one case)\b/i.test(lower)) {
    const args = { minShared: /\b2\+|two\+|strong\b/i.test(lower) ? 2 : 1, maxNodes: 15 };
    if (district) args.district = district;
    return { mode: 'tools', steps: [{ tool: 'get_documented_relationships', args }] };
  }

  // Defer complex cross-table queries (complainant/victim age/arrests/IOID) to hardened Stage 01 ZCQL fallback
  if (/\b(with accused|where the victim|older than|younger than|complainant|farmer|arrests?|chargesheet.*officer|investigating officer|ioid|average age)\b/i.test(lower)) {
    return { mode: 'defer_zcql', steps: [] };
  }

  // Aggregations
  if (/\b(by district|which district|top district|rank district)\b/i.test(lower)) {
    return {
      mode: 'tools',
      steps: [{ tool: 'aggregate_by_district', args: buildFilterArgs(null, crimeType, gravity, statusId, dateRange) }],
    };
  }
  if (/\b(by (?:crime )?category|by crime type|which crime|top crime|breakdown by type|crime categor(?:y|ies))\b/i.test(lower)) {
    return {
      mode: 'tools',
      steps: [{ tool: 'aggregate_by_category', args: buildFilterArgs(district, null, gravity, statusId, dateRange) }],
    };
  }
  if (/\b(status breakdown|by status|reconcil\w*|case status)\b/i.test(lower)) {
    return {
      mode: 'tools',
      steps: [{ tool: 'get_case_status', args: buildFilterArgs(district, crimeType, gravity, null, dateRange) }],
    };
  }

  // Count vs list FIRs (English + Kannada)
  const hasAnyFilter = Boolean(district || crimeType || (gravity && gravity !== 'all') || statusId != null || dateRange);
  if (hasAnyFilter) {
    if (/\b(how many|count|number of|total)\b/i.test(lower) || /ಎಷ್ಟು/.test(question)) {
      return {
        mode: 'tools',
        steps: [{ tool: 'count_cases', args: buildFilterArgs(district, crimeType, gravity, statusId, dateRange) }],
      };
    }
    if (/\b(show|list|find|get|display|fetch|search)\b/i.test(lower) || /ತೋರಿಸಿ/.test(question)) {
      const wantAll = /\b(show all|all records|list all)\b/i.test(lower);
      const effLimit = requestedLimit || (wantAll ? 100 : 25);
      return {
        mode: 'tools',
        steps: [{ tool: 'search_fir', args: { ...buildFilterArgs(district, crimeType, gravity, statusId, dateRange), limit: effLimit } }],
      };
    }
  }

  return { mode: 'unknown', steps: [] };
}

const PLANNER_PROMPT = `Return ONLY a strict JSON plan choosing from allowlisted tools:
{"steps":[{"tool":"<tool_name>","args":{...}}]}
Max 3 steps. Allowed tools & valid args (no extra keys!):
- count_cases / search_fir / aggregate_by_district / aggregate_by_category / get_case_status: {district, crimeTypeId, majorHeadId, gravity:"all|heinous|standard", statusId, dateFrom:"YYYY-MM-DD", dateTo:"YYYY-MM-DD", crimeNo, limit}
- compare_periods: {district, crimeTypeId, gravity, periodALabel, periodAFrom, periodATo, periodBLabel, periodBFrom, periodBTo}
- retrieve_evidence: {crimeNos:["..."]}
- get_documented_relationships: {district, crimeNo, minShared, maxNodes}
- prepare_map_view: {district, crimeTypeId, gravity, statusId, dateFrom, dateTo, mode:"heat|both|points"}
- prepare_chart: {chartKind:"monthly_comparison|monthly_trend|by_district|by_category", district, crimeTypeId, dateFrom, dateTo, periodALabel, periodAFrom, periodATo, periodBLabel, periodBFrom, periodBTo}
- open_dashboard: {year:"YYYY", district, gravity}
- prepare_report: {title, includeApprovalCheck}
- request_export_approval: {reason, recordCount, format:"pdf|csv|html"}
- get_capabilities: {language:"en|kn"}
Never emit SQL, JavaScript, or keys like "year" on count_cases. Output JSON only.`;

async function tryLlmPlan(question, mem, llmCall) {
  if (typeof llmCall !== 'function') return null;
  try {
    const context = JSON.stringify({
      district: mem.district,
      crimeType: mem.crimeType,
      dateRange: mem.dateRange,
      hasLastResult: Boolean(mem.lastResultRef),
    });
    const raw = await llmCall(PLANNER_PROMPT, `Context: ${context}\nUser: ${question}`, 260);
    const cleaned = String(raw || '').replace(/```(?:json)?|```/gi, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return parsed.steps.filter(s => s && typeof s.tool === 'string' && getTool(s.tool)).slice(0, 3);
  } catch (_) {
    return null;
  }
}

/**
 * Main controlled multi-step Agent Orchestrator.
 * Emits strictly observable timeline events (NO private LLM chain-of-thought).
 */
async function runAgentOrchestrator({
  question,
  history = [],
  language = 'en',
  sessionId = null,
  requestedLimit = null,
  user,
  dataProvider,
  llmCall = null,
  maxToolCalls = DEFAULT_MAX_TOOL_CALLS,
  signal = null,
  requestId = null,
  auditLedger = defaultAuditLedger,
  approvalStore = defaultApprovalStore,
}) {
  const reqId = requestId || `req_${crypto.randomBytes(4).toString('hex')}`;
  const tStart = Date.now();
  const timeline = [];
  const pushEvent = (phase, label, status = 'ok', extra = {}) => {
    timeline.push({
      phase,
      label,
      status,
      atMs: Date.now() - tStart,
      ...extra,
    });
  };

  const budget = Math.min(HARD_CAP_TOOL_CALLS, Math.max(1, Number(maxToolCalls) || DEFAULT_MAX_TOOL_CALLS));
  const mem = getSession(user?.email || 'anon', sessionId);
  if (language) updateSession(mem, { language });

  pushEvent('REQUEST_RECEIVED', 'Request received and session context loaded', 'ok', {
    sessionId: mem.sessionId,
    dataSource: dataProvider?.source || 'unknown',
  });

  if (signal?.aborted) {
    throw new KavachError('CANCELLED', 'Request cancelled before execution.', { status: 499 });
  }

  // 0) Server-side Responsible AI & read-only prompt policy screen
  const promptPolicy = evaluatePromptPolicy(question, user);
  if (promptPolicy.outcome === 'DENY') {
    pushEvent('PERMISSIONS_VALIDATED', promptPolicy.reason, 'warn', {
      policyRule: promptPolicy.policyRule,
      sensitivity: promptPolicy.sensitivity,
    });
    pushEvent('EVIDENCE_VERIFIED', 'Verification state: ACCESS_RESTRICTED', 'warn');
    pushEvent('RESPONSE_PREPARED', 'Policy-restricted response returned', 'ok');
    const verification = verifyEvidence({
      intent: 'UNSUPPORTED_REQUEST',
      blockedByPolicy: true,
      dataSource: dataProvider?.source || 'unknown',
    });
    const auditEv = auditLedger
      ? await auditLedger.append({
          requestId: reqId,
          actorRole: user?.role || 'Unknown',
          actorEmail: user?.email,
          action: 'PROMPT_POLICY_BLOCK',
          toolName: null,
          policySensitivity: promptPolicy.sensitivity,
          authorizationOutcome: 'DENIED',
          executionResult: 'BLOCKED',
          durationMs: Date.now() - tStart,
          meta: { policyRule: promptPolicy.policyRule },
        })
      : null;
    return {
      handled: true,
      sessionId: mem.sessionId,
      answer: promptPolicy.reason,
      intent: 'UNSUPPORTED_REQUEST',
      sql: null, rows: [], rowCount: 0, evidence: [], insights: [], uiActions: [], toolCalls: [],
      timeline,
      verification,
      policyDecision: promptPolicy,
      auditEventId: auditEv?.eventId || null,
      auditDigest: auditEv?.digest || null,
      requestId: reqId,
      memorySnapshot: getSanitizedSnapshot(mem),
      trace: { requestId: reqId, intent: 'UNSUPPORTED_REQUEST', querySource: 'policy_engine', timings: { totalMs: Date.now() - tStart } },
    };
  }

  // 1) Intent classification
  const cls = await classifyIntent(question, history, llmCall);
  pushEvent('INTENT_IDENTIFIED', `Intent classified: ${cls.intent}`, 'ok', {
    intent: cls.intent,
    method: cls.method,
    confidence: cls.confidence,
  });

  // Block destructive / out-of-scope requests immediately
  if (cls.intent === 'UNSUPPORTED_REQUEST' || cls.intent === 'GREETING' || cls.intent === 'GENERAL_CONVERSATION') {
    const conv = buildConversationalResponse(cls.intent, language, cls.reason);
    const isBlocked = cls.intent === 'UNSUPPORTED_REQUEST';
    pushEvent('PERMISSIONS_VALIDATED', isBlocked ? 'Blocked by read-only / domain policy' : 'No database permissions required', isBlocked ? 'warn' : 'ok');
    pushEvent('RESPONSE_PREPARED', 'Conversational response prepared', 'ok');
    const convPolicy = {
      sensitivity: isBlocked ? 'BLOCKED' : 'LOW',
      outcome: isBlocked ? 'DENY' : 'ALLOW',
      policyRule: isBlocked ? 'DOMAIN_SCOPE_POLICY' : 'CONVERSATIONAL_NO_DATA',
      reason: isBlocked ? cls.reason : 'No data access required.',
      requiresApproval: false,
    };
    const convVerification = verifyEvidence({
      intent: cls.intent,
      blockedByPolicy: isBlocked,
      dataSource: dataProvider?.source || 'unknown',
    });
    const convAudit = auditLedger
      ? await auditLedger.append({
          requestId: reqId,
          actorRole: user?.role || 'Unknown',
          actorEmail: user?.email,
          action: isBlocked ? 'DOMAIN_BLOCK' : cls.intent,
          policySensitivity: convPolicy.sensitivity,
          authorizationOutcome: isBlocked ? 'DENIED' : 'ALLOWED',
          executionResult: isBlocked ? 'BLOCKED' : 'OK',
          durationMs: Date.now() - tStart,
        })
      : null;
    return {
      handled: true,
      sessionId: mem.sessionId,
      answer: conv.answer,
      intent: cls.intent,
      sql: null,
      rows: [],
      rowCount: 0,
      evidence: [],
      insights: [],
      uiActions: [],
      toolCalls: [],
      timeline,
      verification: convVerification,
      policyDecision: convPolicy,
      auditEventId: convAudit?.eventId || null,
      auditDigest: convAudit?.digest || null,
      requestId: reqId,
      memorySnapshot: getSanitizedSnapshot(mem),
      trace: { requestId: reqId, intent: cls.intent, intentMethod: cls.method, querySource: 'agent_router', timings: { totalMs: Date.now() - tStart } },
    };
  }

  // 2) Load districts + dataset coverage window and resolve conversational references
  const [knownDistricts, datasetDateRange] = await Promise.all([
    dataProvider.getDistricts(),
    dataProvider.getDatasetDateRange(),
  ]);
  const extracted = extractFiltersFromText(question, knownDistricts);
  const refCheck = resolveReferences(question, mem, datasetDateRange);

  // If follow-up lacks baseline context, ask for clarification instead of guessing
  if (refCheck.needsClarification) {
    pushEvent('PERMISSIONS_VALIDATED', 'Read-only access verified', 'ok');
    pushEvent('RESPONSE_PREPARED', 'Clarification requested due to missing context', 'warn');
    const clarVerification = verifyEvidence({
      intent: 'CLARIFICATION_REQUIRED',
      needsClarification: true,
      datasetDateRange,
      dataSource: dataProvider?.source || 'unknown',
    });
    return {
      handled: true,
      sessionId: mem.sessionId,
      answer: refCheck.clarificationMessage,
      intent: 'CLARIFICATION_REQUIRED',
      sql: null,
      rows: [],
      rowCount: 0,
      evidence: [],
      insights: [],
      uiActions: [],
      toolCalls: [],
      timeline,
      verification: clarVerification,
      policyDecision: { sensitivity: 'LOW', outcome: 'ALLOW', policyRule: 'CLARIFICATION_NO_READ', requiresApproval: false },
      requestId: reqId,
      memorySnapshot: getSanitizedSnapshot(mem),
      trace: { requestId: reqId, intent: 'CLARIFICATION_REQUIRED', querySource: 'memory_guard', timings: { totalMs: Date.now() - tStart } },
    };
  }

  const plan = buildDeterministicSteps(question, cls.intent, refCheck, extracted, mem, requestedLimit);

  // Handle pure Kannada re-explanation of last verified result directly from memory
  if (plan.mode === 'explain_last_kn') {
    pushEvent('PERMISSIONS_VALIDATED', 'Verified access to active session summary', 'ok');
    let answer = buildKannadaExplanation(mem);
    if (llmCall) {
      try {
        const llmAns = await llmCall(
          'Summarize this verified FIR result strictly in Kannada. Never invent numbers.',
          JSON.stringify(mem.lastResultRef),
          220
        );
        if (llmAns) answer = llmAns.trim();
      } catch (_) { /* deterministic verified Kannada summary preserved */ }
    }
    updateSession(mem, { language: 'kn' });
    pushEvent('EVIDENCE_VERIFIED', 'Re-used verified prior result (no redundant DB read)', 'ok');
    pushEvent('RESPONSE_PREPARED', 'Kannada summary prepared', 'ok');
    const knVerification = {
      state: mem.lastResultRef?.totalCount > 0 || mem.lastResultRef?.comparison ? 'VERIFIED' : 'INSUFFICIENT_EVIDENCE',
      claims: [{
        claim: answer,
        tool: 'session_memory_translate',
        sourceTables: ['CaseMaster'],
        evidenceRefs: (mem.lastResultRef?.crimeNos || []).slice(0, 10),
        deterministic: true,
        status: 'SUPPORTED',
      }],
      sourceTables: ['CaseMaster'],
      crimeNoRefs: (mem.lastResultRef?.crimeNos || []).slice(0, 25),
      appliedFilters: mem.filters || {},
      numericalChecks: [],
      missingData: [],
      contradictions: [],
      coverage: {
        retrievedRecords: mem.lastResultRef?.totalCount || 0,
        citedEvidenceCount: (mem.lastResultRef?.crimeNos || []).length,
        totalMatchingRecords: mem.lastResultRef?.totalCount || 0,
        hasDateCoverage: true,
        fieldsPopulatedRatio: null,
      },
      limitations: ['Translated/summarized from verified prior result in active session memory.', 'Synthetic FIR dataset used for demonstration.'],
      responsibleAiNotice: RESPONSIBLE_AI_NOTICE,
      dataSource: dataProvider?.source || 'session_memory',
    };
    const knAudit = auditLedger
      ? await auditLedger.append({
          requestId: reqId,
          actorRole: user?.role || 'Unknown',
          actorEmail: user?.email,
          action: 'EXPLAIN_LAST_RESULT_KN',
          policySensitivity: 'LOW',
          authorizationOutcome: 'ALLOWED',
          executionResult: 'OK',
          durationMs: Date.now() - tStart,
          evidenceRefs: mem.lastResultRef?.crimeNos || [],
        })
      : null;
    return {
      handled: true,
      sessionId: mem.sessionId,
      answer,
      intent: 'FOLLOW_UP',
      sql: null,
      rows: [],
      rowCount: mem.lastResultRef?.totalCount || 0,
      evidence: mem.lastResultRef?.crimeNos || [],
      insights: [],
      uiActions: [],
      toolCalls: [],
      timeline,
      verification: knVerification,
      policyDecision: { sensitivity: 'LOW', outcome: 'ALLOW', policyRule: 'SESSION_SUMMARY_READ', requiresApproval: false },
      auditEventId: knAudit?.eventId || null,
      auditDigest: knAudit?.digest || null,
      requestId: reqId,
      memorySnapshot: getSanitizedSnapshot(mem),
      trace: { requestId: reqId, intent: 'FOLLOW_UP', querySource: 'session_memory', timings: { totalMs: Date.now() - tStart } },
    };
  }

  // Defer complex cross-table queries to Stage 01 hardened LLM->ZCQL path
  if (plan.mode === 'defer_zcql') {
    return { handled: false, sessionId: mem.sessionId, timeline, memorySnapshot: getSanitizedSnapshot(mem) };
  }

  let steps = plan.steps;
  if (plan.mode === 'unknown' && steps.length === 0) {
    if (cls.intent === 'CLARIFICATION_REQUIRED') {
      const conv = buildConversationalResponse('CLARIFICATION_REQUIRED', language, cls.reason);
      const clarVer = verifyEvidence({
        intent: 'CLARIFICATION_REQUIRED',
        needsClarification: true,
        datasetDateRange,
        dataSource: dataProvider?.source || 'unknown',
      });
      pushEvent('RESPONSE_PREPARED', 'Clarification requested', 'warn');
      return {
        handled: true,
        sessionId: mem.sessionId,
        answer: conv.answer,
        intent: 'CLARIFICATION_REQUIRED',
        sql: null, rows: [], rowCount: 0, evidence: [], insights: [], uiActions: [], toolCalls: [],
        timeline,
        verification: clarVer,
        policyDecision: { sensitivity: 'LOW', outcome: 'ALLOW', policyRule: 'CLARIFICATION_NO_READ', requiresApproval: false },
        requestId: reqId, memorySnapshot: getSanitizedSnapshot(mem),
        trace: { requestId: reqId, intent: 'CLARIFICATION_REQUIRED', querySource: 'agent_router', timings: { totalMs: Date.now() - tStart } },
      };
    }
    const llmSteps = await tryLlmPlan(question, mem, llmCall);
    if (llmSteps && llmSteps.length > 0) {
      steps = llmSteps;
    } else {
      return { handled: false, sessionId: mem.sessionId, timeline, memorySnapshot: getSanitizedSnapshot(mem) };
    }
  }

  // 3) Validate permissions & execute tools under budget, dedup, schema, and timeout guards
  pushEvent('PERMISSIONS_VALIDATED', `Authenticated role: ${user?.role || 'Unknown'}`, 'ok', {
    isSupervisor: Boolean(user?.isSupervisor),
  });

  const seenFingerprints = new Set();
  const toolCalls = [];
  const observations = [];
  const allUiActions = [];
  let primaryRows = [];
  let primarySql = null;
  let totalCount = 0;
  let evidenceCrimeNos = [];
  let chart = null;
  let reportPreview = null;
  let approvalRequest = null;
  let usedCount = 0;
  let highestPolicy = { sensitivity: 'LOW', outcome: 'ALLOW', policyRule: 'DEFAULT', reason: 'Authorized read-only operation.', requiresApproval: false };
  const sensitivityRank = { LOW: 1, MEDIUM: 2, HIGH: 3, BLOCKED: 4 };
  let lastAppliedFilters = {};

  for (const step of steps) {
    if (usedCount >= budget) {
      pushEvent('TOOL_SELECTED', `Tool budget limit reached (${budget})`, 'warn');
      break;
    }
    if (signal?.aborted) {
      throw new KavachError('CANCELLED', 'Agent execution cancelled.', { status: 499 });
    }

    const tool = getTool(step.tool);
    if (!tool) {
      pushEvent('TOOL_SELECTED', `Rejected unknown tool: ${step.tool}`, 'err');
      continue;
    }

    const toolPolicy = evaluateToolPolicy({
      toolName: tool.name,
      args: step.args || {},
      user,
      context: { totalMatchingRecords: mem.lastResultRef?.totalCount || 0 },
    });
    if (sensitivityRank[toolPolicy.sensitivity] >= sensitivityRank[highestPolicy.sensitivity]) {
      highestPolicy = toolPolicy;
    }

    const perm = checkToolPermission(tool, user);
    if (!perm.allowed || toolPolicy.outcome === 'DENY') {
      const denyReason = !perm.allowed ? perm.reason : toolPolicy.reason;
      pushEvent('PERMISSIONS_VALIDATED', denyReason, 'warn', { tool: tool.name, sensitivity: toolPolicy.sensitivity });
      toolCalls.push({ tool: tool.name, status: 'forbidden', error: denyReason, sensitivity: toolPolicy.sensitivity });
      observations.push({ tool: tool.name, ok: false, code: 'FORBIDDEN', message: denyReason });
      if (auditLedger) {
        await auditLedger.append({
          requestId: reqId,
          actorRole: user?.role || 'Unknown',
          actorEmail: user?.email,
          action: 'TOOL_ACCESS_DENIED',
          toolName: tool.name,
          policySensitivity: toolPolicy.sensitivity,
          authorizationOutcome: 'DENIED',
          executionResult: 'BLOCKED',
          durationMs: 0,
          meta: { policyRule: toolPolicy.policyRule },
        });
      }
      continue;
    }

    const args = step.args || {};
    lastAppliedFilters = { ...lastAppliedFilters, ...args };
    const inCheck = validateSchema(args, tool.inputSchema, `${tool.name}.input`);
    if (!inCheck.valid) {
      const msg = `Invalid tool input: ${inCheck.errors.join('; ')}`;
      pushEvent('TOOL_SELECTED', `${tool.name} schema rejected`, 'err');
      toolCalls.push({ tool: tool.name, status: 'schema_error', error: msg });
      observations.push({ tool: tool.name, ok: false, code: 'INVALID_INPUT', message: msg });
      continue;
    }

    const fp = canonicalFingerprint(tool.name, args);
    if (seenFingerprints.has(fp)) {
      pushEvent('TOOL_SELECTED', `Skipped duplicate action: ${tool.name}`, 'warn');
      continue;
    }
    seenFingerprints.add(fp);

    usedCount += 1;
    const toolT0 = Date.now();
    pushEvent('TOOL_SELECTED', `Executing tool: ${tool.name}`, 'ok', { tool: tool.name, args });

    try {
      const output = await withTimeout(
        tool.execute(args, {
          user,
          memory: mem,
          dataProvider,
          approvalStore,
          buildDisplaySql,
          signal,
        }),
        tool.timeoutMs,
        'DB_TIMEOUT',
        `Tool "${tool.name}" timed out after ${tool.timeoutMs}ms.`
      );

      const outCheck = validateSchema(output, tool.outputSchema, `${tool.name}.output`);
      if (!outCheck.valid) {
        throw new KavachError('TOOL_OUTPUT_INVALID', `Tool output failed validation: ${outCheck.errors.join('; ')}`);
      }

      const dur = Date.now() - toolT0;
      toolCalls.push({
        tool: tool.name,
        args,
        status: 'ok',
        durationMs: dur,
        auditRequired: tool.auditRequired,
        auditCategory: tool.auditCategory,
        summary: output.summary,
      });
      observations.push({ tool: tool.name, ok: true, output });

      if (output.sql && !primarySql) primarySql = output.sql;
      if (Array.isArray(output.rows) && output.rows.length > 0) primaryRows = output.rows;
      if (typeof output.totalCount === 'number') totalCount = output.totalCount;
      if (Array.isArray(output.crimeNos) && output.crimeNos.length > 0) {
        evidenceCrimeNos = [...new Set([...evidenceCrimeNos, ...output.crimeNos])].slice(0, 100);
      }
      if (output.chart) chart = output.chart;
      if (output.reportPreview) reportPreview = output.reportPreview;
      if (tool.name === 'request_export_approval') approvalRequest = output;
      if (Array.isArray(output.uiActions)) allUiActions.push(...output.uiActions);

      if (['search_fir', 'count_cases', 'retrieve_evidence', 'get_case_status'].includes(tool.name)) {
        pushEvent('RECORDS_RETRIEVED', output.summary, 'ok', { tool: tool.name, durationMs: dur, count: output.totalCount ?? output.evidenceCount ?? 0 });
      } else if (['compare_periods', 'aggregate_by_district', 'aggregate_by_category', 'prepare_chart', 'get_documented_relationships'].includes(tool.name)) {
        pushEvent('CALCULATIONS_COMPLETED', output.summary, 'ok', { tool: tool.name, durationMs: dur });
      }

      // Persist compact, authorized analytical context into session memory
      const memPatch = {
        outputEntry: {
          tool: tool.name,
          summary: output.summary,
          count: typeof output.totalCount === 'number' ? output.totalCount : (output.matchedCount ?? null),
          district: args.district || mem.district,
          crimeTypeName: args.crimeTypeName || mem.crimeType?.name,
          dateRange: args.dateFrom ? { from: args.dateFrom, to: args.dateTo, label: args.dateFrom.slice(0, 4) } : mem.dateRange,
          comparison: tool.name === 'compare_periods' ? { periodA: output.periodA, periodB: output.periodB, delta: output.delta, pctChange: output.pctChange } : null,
          requestId: reqId,
        },
      };
      if (extracted.district) memPatch.district = extracted.district;
      if (extracted.crimeType) memPatch.crimeType = extracted.crimeType;
      if (extracted.gravity) memPatch.gravity = extracted.gravity;
      if (extracted.statusId != null) memPatch.statusId = extracted.statusId;
      if (extracted.dateRange) memPatch.dateRange = extracted.dateRange;
      else if (refCheck.refs.lastMonth && refCheck.resolved.dateRange) memPatch.dateRange = refCheck.resolved.dateRange;

      if (tool.name === 'prepare_map_view') memPatch.selectedViz = 'map';
      if (tool.name === 'prepare_chart') memPatch.selectedViz = 'chart';
      if (tool.name === 'open_dashboard') memPatch.selectedViz = 'dashboard';
      if (tool.name === 'prepare_report') memPatch.selectedViz = 'report';
      if (tool.name === 'request_export_approval') memPatch.pendingApproval = { approvalId: output.approvalId, status: output.status };

      if (['count_cases', 'search_fir', 'get_case_status', 'compare_periods', 'aggregate_by_district', 'aggregate_by_category'].includes(tool.name)) {
        memPatch.lastResultRef = {
          tool: tool.name,
          summary: output.summary,
          totalCount: tool.name === 'compare_periods' ? output.periodA.count : (output.totalCount ?? 0),
          comparison: tool.name === 'compare_periods'
            ? { periodA: output.periodA, periodB: output.periodB, delta: output.delta, pctChange: output.pctChange }
            : null,
          crimeNos: evidenceCrimeNos.slice(0, 25),
          requestId: reqId,
        };
      }
      updateSession(mem, memPatch);
    } catch (err) {
      const handledErr = tool.errorHandler(err, args);
      pushEvent('TOOL_SELECTED', `${tool.name} failed: ${handledErr.message}`, 'err', { tool: tool.name, code: handledErr.code });
      toolCalls.push({ tool: tool.name, args, status: 'error', error: handledErr.message, code: handledErr.code });
      observations.push({ tool: tool.name, ok: false, ...handledErr });
    }
  }

  // 4) Validate all UI actions against strict allowlist
  const safeUiActions = validateUiActionList(allUiActions);

  // 5) Deterministic Evidence Verification (ZERO fabricated confidence percentages)
  const hasOkPreVerify = toolCalls.some(t => t.status === 'ok');
  const effectiveIntentForVerify = (cls.intent === 'CLARIFICATION_REQUIRED' && hasOkPreVerify)
    ? (chart ? 'ANALYTICS' : 'DATA_QUERY')
    : cls.intent;
  const verification = verifyEvidence({
    intent: effectiveIntentForVerify,
    observations,
    appliedFilters: lastAppliedFilters,
    datasetDateRange,
    evidenceCrimeNos,
    dataSource: dataProvider?.source || 'unknown',
  });

  // 6) Build grounded answer strictly from verified tool observations
  const okObs = observations.filter(o => o.ok);
  const forbiddenObs = observations.filter(o => o.code === 'FORBIDDEN');
  // If an LLM-proposed plan only hit schema errors (zero tools succeeded, not RBAC-blocked),
  // gracefully defer to Stage 01 hardened ZCQL fallback instead of returning a dead-end error.
  if (okObs.length === 0 && forbiddenObs.length === 0 && toolCalls.length > 0 && toolCalls.every(t => t.status === 'schema_error')) {
    return { handled: false, sessionId: mem.sessionId, timeline, memorySnapshot: getSanitizedSnapshot(mem) };
  }
  let answer = '';
  if (okObs.length > 0) {
    answer = okObs.map(o => o.output.summary).filter(Boolean).join(' ');
    if (refCheck.refs.wantsKannada) {
      const kn = buildKannadaExplanation(mem);
      if (kn) answer = kn;
    }
    pushEvent('EVIDENCE_VERIFIED', `Answered via structured retrieval · ${verification.state} (${evidenceCrimeNos.length} of ${totalCount || evidenceCrimeNos.length} CrimeNo ref(s))`, verification.state === 'VERIFIED' ? 'ok' : 'warn');
  } else if (forbiddenObs.length > 0) {
    answer = forbiddenObs.map(o => o.message).join(' ');
    pushEvent('EVIDENCE_VERIFIED', `Verification state: ${verification.state} (RBAC policy)`, 'warn');
  } else {
    answer = 'No authorized tool succeeded for this request. Please check your filters or try again.';
    pushEvent('EVIDENCE_VERIFIED', `Verification state: ${verification.state}`, 'err');
  }

  pushEvent('RESPONSE_PREPARED', 'Structured response and UI actions ready', 'ok', {
    uiActionCount: safeUiActions.length,
    toolCallCount: toolCalls.length,
  });

  // 7) Append tamper-evident audit event (no raw audio, tokens, or unnecessary PII)
  const auditEv = auditLedger
    ? await auditLedger.append({
        requestId: reqId,
        actorRole: user?.role || 'Unknown',
        actorEmail: user?.email,
        action: toolCalls[0]?.tool || cls.intent,
        toolName: toolCalls.map(t => t.tool).join(',') || null,
        policySensitivity: highestPolicy.sensitivity,
        authorizationOutcome: highestPolicy.outcome === 'DENY'
          ? 'DENIED'
          : highestPolicy.requiresApproval
            ? 'REQUIRE_APPROVAL'
            : 'ALLOWED',
        executionResult: approvalRequest
          ? 'PENDING_APPROVAL'
          : okObs.length > 0
            ? 'OK'
            : forbiddenObs.length > 0
              ? 'BLOCKED'
              : 'ERROR',
        durationMs: Date.now() - tStart,
        evidenceRefs: evidenceCrimeNos,
        meta: {
          verificationState: verification.state,
          policyRule: highestPolicy.policyRule,
          dataSource: dataProvider?.source || 'unknown',
        },
      })
    : null;

  const hasOkTool = toolCalls.some(t => t.status === 'ok');
  const primaryIntent = refCheck.resolved.usedRefs.length > 0
    ? 'FOLLOW_UP'
    : (cls.intent === 'CLARIFICATION_REQUIRED' && hasOkTool)
      ? (chart ? 'ANALYTICS' : 'DATA_QUERY')
      : cls.intent;
  const legacyAction = safeUiActions.find(a => a.type === 'OPEN_MAP' || a.type === 'APPLY_MAP_FILTERS')
    ? { type: 'navigate', page: 'map' }
    : safeUiActions.find(a => a.type === 'OPEN_DASHBOARD' || a.type === 'APPLY_DASHBOARD_FILTERS')
      ? { type: 'navigate', page: 'dashboard' }
      : safeUiActions.find(a => a.type === 'OPEN_REPORT_PREVIEW')
        ? { type: 'report_preview' }
        : null;

  return {
    handled: true,
    sessionId: mem.sessionId,
    answer,
    intent: primaryIntent,
    action: legacyAction,
    sql: primarySql,
    rows: primaryRows.slice(0, 20),
    rowCount: totalCount || primaryRows.length,
    evidence: evidenceCrimeNos,
    evidenceTotal: totalCount || evidenceCrimeNos.length,
    evidenceTruncated: Boolean(totalCount && evidenceCrimeNos.length < totalCount),
    retrievalStatus: 'Answered using structured database retrieval.',
    insights: [],
    uiActions: safeUiActions,
    chart,
    reportPreview,
    approvalRequest,
    toolCalls,
    timeline,
    verification,
    policyDecision: highestPolicy,
    auditEventId: auditEv?.eventId || null,
    auditDigest: auditEv?.digest || null,
    requestId: reqId,
    memorySnapshot: getSanitizedSnapshot(mem),
    trace: {
      requestId: reqId,
      intent: primaryIntent,
      intentMethod: cls.method,
      querySource: `agent_orchestrator:${dataProvider?.source || 'db'}`,
      usedRefs: refCheck.resolved.usedRefs,
      timings: { totalMs: Date.now() - tStart },
    },
  };
}

module.exports = {
  runAgentOrchestrator,
  extractFiltersFromText,
  buildDisplaySql,
};
