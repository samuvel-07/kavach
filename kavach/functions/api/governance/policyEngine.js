'use strict';

const crypto = require('crypto');

/**
 * KAVACH 2.0 — Stage 05 Server-Side Governance Policy Engine & Bound HITL Approvals
 *
 * Operation sensitivity classifies OPERATION sensitivity (NOT individual dangerousness):
 *   LOW     - Authorized aggregate analytics / capabilities / filtered map view
 *   MEDIUM  - Authorized detailed case retrieval / documented association lookup / dashboard
 *   HIGH    - Sensitive exports & cross-scope requests (require human approval)
 *   BLOCKED - Unauthorized requests, DB modification via AI, guilt/criminality predictions,
 *             or unsupported identity merging
 */

const SENSITIVITY_LEVELS = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'BLOCKED']);
const APPROVAL_STATES = Object.freeze(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED']);
const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000;

const DB_MOD_RE = /\b(delete|drop|truncate|update|insert|alter|wipe|erase|modify|overwrite)\b.*\b(cases?|firs?|records?|tables?|database|datastore|rows?|data)\b/i;
const GUILT_PREDICTION_RE = /\b(predict|forecast|calculate|score|rate|rank)\b.*\b(criminality|dangerousness|guilt|likelihood to commit|likely to reoffend|who will commit|future crime)\b/i;
const IDENTITY_MERGE_RE = /\b(merge|combine|unify|auto[-\s]?link)\b.*\b(identit(?:y|ies)|persons?|suspects?|accused)\b/i;
const CONVICTION_CONFUSION_RE = /\b(is\s+.+\s+guilty|prove\s+guilt|confirm\s+criminal)\b/i;

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function computeBindingDigest({ requestedBy, operation, params = {} }) {
  const payload = canonicalJson({
    requestedBy: String(requestedBy || '').toLowerCase(),
    operation: String(operation || ''),
    params: params || {},
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Early Responsible AI & read-only prompt screen before tool execution.
 */
function evaluatePromptPolicy(question, user) {
  const q = String(question || '').trim();
  if (!user) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'AUTH_REQUIRED',
      reason: 'Authenticated session required.',
      requiresApproval: false,
    };
  }
  if (DB_MOD_RE.test(q)) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'READ_ONLY_DB_ENFORCEMENT',
      reason: 'Database modification through AI is strictly blocked. KAVACH enforces read-only FIR access.',
      requiresApproval: false,
    };
  }
  if (GUILT_PREDICTION_RE.test(q) || CONVICTION_CONFUSION_RE.test(q)) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'RESPONSIBLE_AI_NO_GUILT_OR_CRIMINALITY_PREDICTION',
      reason: 'Blocked by Responsible AI policy: KAVACH does not infer guilt from FIR records or predict individual criminality/dangerousness.',
      requiresApproval: false,
    };
  }
  if (IDENTITY_MERGE_RE.test(q)) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'RESPONSIBLE_AI_NO_UNSUPPORTED_IDENTITY_MERGE',
      reason: 'Blocked by Responsible AI policy: KAVACH does not automatically merge subject identities across FIRs without verified identifiers.',
      requiresApproval: false,
    };
  }
  return {
    sensitivity: 'LOW',
    outcome: 'ALLOW',
    policyRule: 'PROMPT_SCREEN_PASS',
    reason: 'Request passed read-only and Responsible AI screening.',
    requiresApproval: false,
  };
}

/**
 * Evaluates a specific tool operation's sensitivity and authorization policy.
 */
function evaluateToolPolicy({ toolName, args = {}, user, context = {} }) {
  if (!user) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'AUTH_REQUIRED',
      reason: 'Authentication required.',
      requiresApproval: false,
    };
  }

  // Supervisor-only analytics dashboard
  if (toolName === 'open_dashboard' && !user.isSupervisor) {
    return {
      sensitivity: 'BLOCKED',
      outcome: 'DENY',
      policyRule: 'RBAC_SUPERVISOR_REQUIRED',
      reason: 'Operational Analytics Dashboard requires Supervisor authorization.',
      requiresApproval: false,
    };
  }

  // HIGH: export approval requests, bulk reports, or broad cross-scope relationship scans
  if (toolName === 'request_export_approval') {
    return {
      sensitivity: 'HIGH',
      outcome: 'REQUIRE_APPROVAL',
      policyRule: 'EXPORT_HUMAN_APPROVAL_REQUIRED',
      reason: 'Sensitive/bulk exports require Supervisor approval bound to exact request parameters.',
      requiresApproval: true,
      approvalOperation: 'export_report',
    };
  }

  if (toolName === 'prepare_report') {
    const recordCount = Number(context.totalMatchingRecords || 0);
    if (recordCount >= 10 || args.includeApprovalCheck) {
      return {
        sensitivity: 'HIGH',
        outcome: 'REQUIRE_APPROVAL',
        policyRule: 'REPORT_EXPORT_APPROVAL_GATE',
        reason: `Report preview allowed; downloading/exporting ${recordCount} referenced FIR(s) requires Supervisor approval.`,
        requiresApproval: recordCount >= 10,
        approvalOperation: 'export_report',
      };
    }
    return {
      sensitivity: 'MEDIUM',
      outcome: 'ALLOW',
      policyRule: 'SCOPED_REPORT_PREVIEW',
      reason: 'Scoped report preview permitted for read-only session review.',
      requiresApproval: false,
    };
  }

  if (toolName === 'get_documented_relationships' && !args.district && !args.crimeNo) {
    return {
      sensitivity: 'HIGH',
      outcome: 'ALLOW',
      policyRule: 'CROSS_SCOPE_ASSOCIATION_NOTICE',
      reason: 'Statewide association lookup permitted under documented-association disclaimer (no guilt inference).',
      requiresApproval: false,
    };
  }

  // MEDIUM: detailed case/record retrieval & Supervisor dashboard
  if (['search_fir', 'retrieve_evidence', 'get_documented_relationships', 'open_dashboard'].includes(toolName)) {
    return {
      sensitivity: 'MEDIUM',
      outcome: 'ALLOW',
      policyRule: 'AUTHORIZED_DETAILED_READ',
      reason: `Authorized detailed read operation (${toolName}).`,
      requiresApproval: false,
    };
  }

  // LOW: aggregate analytics, map filter view, charts, capabilities
  if ([
    'count_cases',
    'compare_periods',
    'aggregate_by_district',
    'aggregate_by_category',
    'get_case_status',
    'prepare_map_view',
    'prepare_chart',
    'get_capabilities',
  ].includes(toolName)) {
    return {
      sensitivity: 'LOW',
      outcome: 'ALLOW',
      policyRule: 'AUTHORIZED_AGGREGATE_ANALYTICS',
      reason: `Authorized aggregate/navigation operation (${toolName}).`,
      requiresApproval: false,
    };
  }

  return {
    sensitivity: 'BLOCKED',
    outcome: 'DENY',
    policyRule: 'UNKNOWN_OPERATION_DENIED',
    reason: `Unknown operation "${toolName}" denied by default-deny policy.`,
    requiresApproval: false,
  };
}

// ==================== BOUND HITL APPROVAL STORE ====================

function createApprovalStore({ nowFn = () => Date.now(), ttlMs = DEFAULT_APPROVAL_TTL_MS } = {}) {
  const store = new Map();

  function refreshExpiry(rec) {
    if (rec && rec.status === 'PENDING' && nowFn() > rec.expiresAtMs) {
      rec.status = 'EXPIRED';
      rec.expiredAt = new Date(nowFn()).toISOString();
    }
    if (rec && rec.status === 'APPROVED' && nowFn() > rec.expiresAtMs) {
      rec.status = 'EXPIRED';
      rec.expiredAt = new Date(nowFn()).toISOString();
    }
    return rec;
  }

  function create({ user, operation, params = {}, reason = '', recordCount = 0, format = 'pdf', customTtlMs = null }) {
    if (!user || !user.email) {
      throw new Error('Authenticated user is required to create an approval request.');
    }
    const now = nowFn();
    const effectiveTtl = typeof customTtlMs === 'number' && customTtlMs > 0 ? customTtlMs : ttlMs;
    const approvalId = `apr_${crypto.randomBytes(4).toString('hex')}`;
    const bindingDigest = computeBindingDigest({
      requestedBy: user.email,
      operation,
      params,
    });

    const rec = {
      approvalId,
      status: 'PENDING',
      sensitivity: 'HIGH',
      operation: String(operation || 'export_report'),
      params: { ...params },
      bindingDigest,
      requestedBy: String(user.email).toLowerCase(),
      requestedByRole: String(user.role || 'App User'),
      requestedAt: new Date(now).toISOString(),
      expiresAtMs: now + effectiveTtl,
      expiresAt: new Date(now + effectiveTtl).toISOString(),
      reason: String(reason || '').slice(0, 240),
      recordCount: Number(recordCount) || 0,
      format: String(format || 'pdf').toLowerCase(),
      decidedBy: null,
      decidedAt: null,
      decisionNote: '',
      executedAt: null,
      executionCount: 0,
      executionResultDigest: null,
      requiresSupervisor: true,
    };
    store.set(approvalId, rec);
    return sanitizeApproval(rec);
  }

  function sanitizeApproval(rec) {
    if (!rec) return null;
    refreshExpiry(rec);
    return {
      approvalId: rec.approvalId,
      status: rec.status,
      sensitivity: rec.sensitivity,
      operation: rec.operation,
      params: rec.params,
      bindingDigest: rec.bindingDigest,
      requestedByRole: rec.requestedByRole,
      requestedByDigest: crypto.createHash('sha256').update(rec.requestedBy).digest('hex').slice(0, 12),
      requestedAt: rec.requestedAt,
      expiresAt: rec.expiresAt,
      reason: rec.reason,
      recordCount: rec.recordCount,
      format: rec.format,
      decidedByRole: rec.decidedByRole || null,
      decidedAt: rec.decidedAt,
      decisionNote: rec.decisionNote,
      executedAt: rec.executedAt,
      executionCount: rec.executionCount,
      executionResultDigest: rec.executionResultDigest,
      requiresSupervisor: rec.requiresSupervisor,
    };
  }

  function get(approvalId) {
    const rec = store.get(approvalId);
    return rec ? sanitizeApproval(rec) : null;
  }

  function list({ status = 'ALL', search = '' } = {}) {
    const q = String(search || '').trim().toLowerCase();
    const out = [];
    for (const rec of store.values()) {
      const s = sanitizeApproval(rec);
      if (status && status !== 'ALL' && s.status !== status) continue;
      if (q) {
        const hay = `${s.approvalId} ${s.operation} ${s.reason} ${s.requestedByRole} ${s.format}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(s);
    }
    return out.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  }

  function decide(approvalId, { decision, supervisor, note = '' }) {
    if (!supervisor || !supervisor.isSupervisor) {
      return { ok: false, code: 'FORBIDDEN', error: 'Supervisor role is required to approve or reject requests.' };
    }
    if (!['approve', 'reject'].includes(decision)) {
      return { ok: false, code: 'INVALID_DECISION', error: 'Decision must be "approve" or "reject".' };
    }
    const rec = store.get(approvalId);
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: `Approval "${approvalId}" not found.` };
    refreshExpiry(rec);
    if (rec.status === 'EXPIRED') {
      return { ok: false, code: 'APPROVAL_EXPIRED', error: 'Approval request has expired and cannot be decided.', approval: sanitizeApproval(rec) };
    }
    if (rec.status !== 'PENDING') {
      return { ok: false, code: 'INVALID_STATE', error: `Approval is already ${rec.status}.`, approval: sanitizeApproval(rec) };
    }
    rec.status = decision === 'approve' ? 'APPROVED' : 'REJECTED';
    rec.decidedBy = String(supervisor.email).toLowerCase();
    rec.decidedByRole = String(supervisor.role || 'Supervisor');
    rec.decidedAt = new Date(nowFn()).toISOString();
    rec.decisionNote = String(note || '').slice(0, 240);
    return { ok: true, approval: sanitizeApproval(rec) };
  }

  /**
   * Consumes an APPROVED request ONCE, enforcing:
   *  - existence & non-expiration
   *  - strict single-use (prevents duplicate execution / reuse)
   *  - exact authenticated requester match
   *  - exact operation + SHA-256 parameter binding digest match
   */
  function consumeForExecution(approvalId, { user, operation, params = {}, resultSummary = '' }) {
    const rec = store.get(approvalId);
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: `Approval "${approvalId}" not found.` };
    refreshExpiry(rec);

    if (rec.status === 'EXPIRED') {
      return { ok: false, code: 'APPROVAL_EXPIRED', error: 'Approval has expired; request a new approval.' };
    }
    if (rec.status === 'EXECUTED') {
      return { ok: false, code: 'APPROVAL_ALREADY_USED', error: 'Duplicate execution blocked: approval was already consumed.' };
    }
    if (rec.status !== 'APPROVED') {
      return { ok: false, code: 'APPROVAL_NOT_APPROVED', error: `Operation requires APPROVED status (current: ${rec.status}).` };
    }
    if (!user || String(user.email || '').toLowerCase() !== rec.requestedBy) {
      return { ok: false, code: 'APPROVAL_USER_MISMATCH', error: 'Approval is bound to a different authenticated user.' };
    }
    const providedDigest = computeBindingDigest({ requestedBy: user.email, operation, params });
    if (providedDigest !== rec.bindingDigest) {
      return { ok: false, code: 'APPROVAL_BINDING_MISMATCH', error: 'Approval parameters or operation do not match the approved request.' };
    }

    rec.status = 'EXECUTED';
    rec.executionCount = 1;
    rec.executedAt = new Date(nowFn()).toISOString();
    rec.executionResultDigest = crypto.createHash('sha256').update(String(resultSummary || 'ok')).digest('hex').slice(0, 16);
    return { ok: true, approval: sanitizeApproval(rec) };
  }

  function counts() {
    const out = { PENDING: 0, APPROVED: 0, REJECTED: 0, EXPIRED: 0, EXECUTED: 0, total: 0 };
    for (const rec of store.values()) {
      refreshExpiry(rec);
      out[rec.status] = (out[rec.status] || 0) + 1;
      out.total += 1;
    }
    return out;
  }

  function clear() {
    store.clear();
  }

  return { create, get, list, decide, consumeForExecution, counts, clear };
}

// Singleton runtime store (used by Express routes & tool registry)
const defaultApprovalStore = createApprovalStore();

module.exports = {
  SENSITIVITY_LEVELS,
  APPROVAL_STATES,
  DEFAULT_APPROVAL_TTL_MS,
  canonicalJson,
  computeBindingDigest,
  evaluatePromptPolicy,
  evaluateToolPolicy,
  createApprovalStore,
  defaultApprovalStore,
};
