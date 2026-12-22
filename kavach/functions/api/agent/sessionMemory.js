'use strict';

const crypto = require('crypto');

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 500;
const MAX_PREV_OUTPUTS = 6;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

const _store = new Map();

function sanitizeSessionId(raw) {
  const s = String(raw || '').trim();
  if (SESSION_ID_RE.test(s)) return s;
  return `sess_${crypto.randomBytes(6).toString('hex')}`;
}

function storeKey(userEmail, sessionId) {
  return `${String(userEmail || 'anon').toLowerCase()}::${sessionId}`;
}

function emptyMemory(sessionId, userEmail) {
  return {
    sessionId,
    userEmail: String(userEmail || '').toLowerCase(),
    district: null,
    crimeType: null, // { id: number, name: string } | { majorHeadId: number, name: string }
    gravity: 'all', // 'all' | 'heinous' | 'standard'
    statusId: null,
    dateRange: null, // { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', label: '2025' }
    filters: {},
    lastResultRef: null, // { tool, summary, totalCount, comparison, crimeNos[], requestId }
    selectedViz: null, // 'map' | 'chart' | 'dashboard' | 'report'
    language: 'en',
    previousOutputs: [], // compact ring buffer (NO raw victim/complainant PII)
    pendingApproval: null,
    updatedAt: Date.now(),
  };
}

function pruneExpired() {
  const now = Date.now();
  for (const [k, v] of _store.entries()) {
    if (now - v.updatedAt > SESSION_TTL_MS) _store.delete(k);
  }
  while (_store.size > MAX_SESSIONS) {
    const oldestKey = _store.keys().next().value;
    _store.delete(oldestKey);
  }
}

function getSession(userEmail, rawSessionId) {
  pruneExpired();
  const sessionId = sanitizeSessionId(rawSessionId);
  const key = storeKey(userEmail, sessionId);
  if (!_store.has(key)) {
    _store.set(key, emptyMemory(sessionId, userEmail));
  }
  const mem = _store.get(key);
  mem.updatedAt = Date.now();
  // Refresh LRU order
  _store.delete(key);
  _store.set(key, mem);
  return mem;
}

function clearSession(userEmail, rawSessionId) {
  const sessionId = sanitizeSessionId(rawSessionId);
  return _store.delete(storeKey(userEmail, sessionId));
}

function updateSession(mem, patch = {}) {
  if (!mem) return mem;
  if (patch.district !== undefined) mem.district = patch.district;
  if (patch.crimeType !== undefined) mem.crimeType = patch.crimeType;
  if (patch.gravity !== undefined) mem.gravity = patch.gravity;
  if (patch.statusId !== undefined) mem.statusId = patch.statusId;
  if (patch.dateRange !== undefined) mem.dateRange = patch.dateRange;
  if (patch.selectedViz !== undefined) mem.selectedViz = patch.selectedViz;
  if (patch.language) mem.language = patch.language;
  if (patch.lastResultRef !== undefined) mem.lastResultRef = patch.lastResultRef;
  if (patch.pendingApproval !== undefined) mem.pendingApproval = patch.pendingApproval;

  mem.filters = {
    district: mem.district || undefined,
    crimeTypeId: mem.crimeType?.id != null ? String(mem.crimeType.id) : undefined,
    crimeTypeName: mem.crimeType?.name || undefined,
    majorHeadId: mem.crimeType?.majorHeadId != null ? String(mem.crimeType.majorHeadId) : undefined,
    gravity: mem.gravity && mem.gravity !== 'all' ? mem.gravity : undefined,
    statusId: mem.statusId != null ? String(mem.statusId) : undefined,
    from: mem.dateRange?.from || undefined,
    to: mem.dateRange?.to || undefined,
  };

  if (patch.outputEntry) {
    // Store ONLY compact, non-sensitive summary metadata
    const e = patch.outputEntry;
    const compact = {
      tool: String(e.tool || ''),
      summary: String(e.summary || '').slice(0, 260),
      count: typeof e.count === 'number' ? e.count : null,
      district: e.district || mem.district || null,
      crimeTypeName: e.crimeTypeName || mem.crimeType?.name || null,
      dateRange: e.dateRange || mem.dateRange || null,
      comparison: e.comparison || null,
      requestId: e.requestId || null,
      timestamp: new Date().toISOString(),
    };
    mem.previousOutputs = [...mem.previousOutputs, compact].slice(-MAX_PREV_OUTPUTS);
  }

  mem.updatedAt = Date.now();
  return mem;
}

function getSanitizedSnapshot(mem) {
  if (!mem) return null;
  return {
    sessionId: mem.sessionId,
    district: mem.district,
    crimeType: mem.crimeType,
    gravity: mem.gravity,
    statusId: mem.statusId,
    dateRange: mem.dateRange,
    filters: mem.filters,
    lastResultRef: mem.lastResultRef
      ? {
          tool: mem.lastResultRef.tool,
          summary: mem.lastResultRef.summary,
          totalCount: mem.lastResultRef.totalCount,
          evidenceCount: Array.isArray(mem.lastResultRef.crimeNos) ? mem.lastResultRef.crimeNos.length : 0,
          hasComparison: Boolean(mem.lastResultRef.comparison),
          requestId: mem.lastResultRef.requestId,
        }
      : null,
    selectedViz: mem.selectedViz,
    language: mem.language,
    previousOutputsCount: mem.previousOutputs.length,
    pendingApproval: mem.pendingApproval,
    updatedAt: new Date(mem.updatedAt).toISOString(),
  };
}

function shiftYearRange(range, deltaYears) {
  if (!range || !range.from || !range.to) return null;
  const fromYear = parseInt(range.from.slice(0, 4), 10);
  const toYear = parseInt(range.to.slice(0, 4), 10);
  if (!Number.isFinite(fromYear) || !Number.isFinite(toYear)) return null;
  const nf = String(fromYear + deltaYears).padStart(4, '0') + range.from.slice(4);
  const nt = String(toYear + deltaYears).padStart(4, '0') + range.to.slice(4);
  return { from: nf, to: nt, label: fromYear === toYear ? String(fromYear + deltaYears) : `${fromYear + deltaYears} to ${toYear + deltaYears}` };
}

function getLastMonthRange(datasetDateRange) {
  // Prefer dataset max month if available so queries against synthetic historical FIRs stay meaningful
  const refStr = datasetDateRange?.max || new Date().toISOString().slice(0, 10);
  const y = parseInt(refStr.slice(0, 4), 10);
  const m = parseInt(refStr.slice(5, 7), 10); // 1..12
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  const mm = String(prevM).padStart(2, '0');
  return {
    from: `${prevY}-${mm}-01`,
    to: `${prevY}-${mm}-${String(lastDay).padStart(2, '0')}`,
    label: `${prevY}-${mm}`,
  };
}

/**
 * Resolves conversational references (that, those cases, previous year, same district,
 * last month, show it, compare them, explain in Kannada) against session memory.
 */
function resolveReferences(question, mem, datasetDateRange = null) {
  const q = String(question || '').trim();
  const lower = q.toLowerCase();

  const hasPrior = Boolean(mem && (mem.lastResultRef || mem.district || mem.crimeType || mem.dateRange));
  const refs = {
    usesAnaphora: /\b(that|those|those cases|these|it|them|same|above|previous results?)\b/i.test(lower),
    previousYear: /\b(previous year|prior year|year before|last year compared|compare.*previous|compare.*last year)\b/i.test(lower),
    sameDistrict: /\bsame district\b/i.test(lower),
    lastMonth: /\blast month\b/i.test(lower),
    compareThem: /\bcompare\b/i.test(lower),
    wantsKannada: /\b(in kannada|kannada)\b/i.test(lower) || /ಕನ್ನಡದಲ್ಲಿ|ಕನ್ನಡ/.test(q),
    wantsExplain: /\b(explain|summarize|translate|describe)\b/i.test(lower) || /ವಿವರಿಸಿ/.test(q),
    wantsMap: /\b(map|heatmap|heat map|hotspots?|spatial)\b/i.test(lower),
    wantsChart: /\b(chart|graph|plot|monthly comparison|visualiz\w*|bar chart|line chart)\b/i.test(lower),
    wantsDashboard: /\b(dashboard|analytics overview)\b/i.test(lower),
    wantsReport: /\b(report|briefing|pdf|export\s+preview|summary\s+report)\b/i.test(lower),
    wantsApproval: /\b(approve|approval|export\s+approval|bulk\s+export|request\s+export)\b/i.test(lower),
  };

  const resolved = {
    district: mem?.district || null,
    crimeType: mem?.crimeType || null,
    gravity: mem?.gravity || 'all',
    statusId: mem?.statusId || null,
    dateRange: mem?.dateRange || null,
    previousPeriod: null,
    usedRefs: [],
  };

  const missingContext = [];

  if (refs.previousYear) {
    if (mem?.dateRange) {
      resolved.previousPeriod = shiftYearRange(mem.dateRange, -1);
      resolved.usedRefs.push('previous_year');
    } else if (refs.usesAnaphora || refs.compareThem) {
      missingContext.push('date range or baseline query to compare against');
    }
  }

  if (refs.lastMonth) {
    resolved.dateRange = getLastMonthRange(datasetDateRange);
    resolved.usedRefs.push('last_month');
  }

  if (refs.sameDistrict) {
    if (mem?.district) resolved.usedRefs.push('same_district');
    else missingContext.push('district from a prior query');
  }

  if (refs.usesAnaphora && !hasPrior && !refs.lastMonth) {
    missingContext.push('prior query result');
  }

  if (refs.usesAnaphora && hasPrior) {
    resolved.usedRefs.push('prior_context');
  }

  // Follow-up requests that strictly require an existing result/filter context
  if ((refs.compareThem && refs.previousYear && !mem?.dateRange) ||
      (refs.wantsExplain && refs.wantsKannada && !mem?.lastResultRef) ||
      (refs.usesAnaphora && refs.wantsMap && !hasPrior) ||
      (refs.usesAnaphora && refs.wantsChart && !hasPrior)) {
    return {
      refs,
      resolved,
      hasPrior,
      needsClarification: true,
      missingContext,
      clarificationMessage: `I need a baseline query first (missing: ${missingContext.join(', ') || 'prior context'}). For example, ask: "How many robbery cases were registered in Bengaluru City during 2025?"`,
    };
  }

  return {
    refs,
    resolved,
    hasPrior,
    needsClarification: missingContext.length > 0 && refs.usesAnaphora && !hasPrior,
    missingContext,
    clarificationMessage: missingContext.length > 0
      ? `Could you clarify what "${q}" refers to? (Missing: ${missingContext.join(', ')}.)`
      : null,
  };
}

module.exports = {
  sanitizeSessionId,
  getSession,
  clearSession,
  updateSession,
  getSanitizedSnapshot,
  shiftYearRange,
  getLastMonthRange,
  resolveReferences,
};
