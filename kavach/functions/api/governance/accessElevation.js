'use strict';

/**
 * KAVACH 2.0 — Role-Based Access Elevation & OTP Approval Store
 *
 * Security properties:
 * - Restricted users cannot access Analytics, AI Operations, Governance, or Audit Log.
 * - Elevated access requires explicit Supervisor approval + single-use 6-digit CSPRNG OTP.
 * - Raw OTPs are NEVER persisted or logged; only salted SHA-256 digests are stored and
 *   verified with crypto.timingSafeEqual.
 * - OTPs are bound strictly to (requestId, requesterEmail, targetGmail), expire in 10 min,
 *   lock after 5 failed attempts, and grant time-bound Supervisor access (default 60 min).
 * - Supervisor "Lokesh (Demo)" preview strictly DOWNGRADES an authenticated base Supervisor;
 *   non-supervisors can never activate or exit demo mode.
 */

const crypto = require('crypto');

const DEMO_LOKESH_EMAIL = 'lokesh.demo@kavach.local';
const BASE_PAGES = Object.freeze(['chat', 'network', 'map']);
const FULL_PAGES = Object.freeze(['chat', 'network', 'map', 'dashboard', 'audit', 'governance', 'aiops']);
const RESTRICTED_SCOPES = Object.freeze(['dashboard', 'aiops', 'governance', 'audit']);

const REQUEST_TTL_MS = 15 * 60 * 1000; // 15 min pending request expiry
const OTP_TTL_MS = 10 * 60 * 1000; // 10 min OTP expiry
const MAX_OTP_ATTEMPTS = 5;

const GMAIL_RE = /^[a-z0-9._%+-]+@gmail\.com$/i;

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidGmail(email) {
  const clean = normalizeEmail(email);
  return clean.length <= 254 && GMAIL_RE.test(clean);
}

function hashOtp({ salt, otp, requestId, requesterEmail, targetGmail }) {
  return crypto
    .createHash('sha256')
    .update(`${salt}:${String(otp).trim()}:${requestId}:${normalizeEmail(requesterEmail)}:${normalizeEmail(targetGmail)}`)
    .digest('hex');
}

function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch (_) {
    return false;
  }
}

class AccessElevationStore {
  constructor({ defaultElevationTtlMinutes = 60, now = () => Date.now() } = {}) {
    this._requests = new Map(); // requestId -> internal record
    this._elevations = new Map(); // requesterEmail -> { email, targetGmail, requestId, approvedByRole, grantedAt, expiresAt }
    this._demoPreviews = new Set(); // baseSupervisorEmail currently previewing Lokesh restricted role
    this._defaultTtlMin = Math.min(480, Math.max(5, Number(defaultElevationTtlMinutes) || 60));
    this._now = now;
  }

  _expireIfNeeded(rec) {
    const t = this._now();
    if (rec.status === 'PENDING' && t > rec.requestExpiresAtMs) {
      rec.status = 'EXPIRED';
    } else if (rec.status === 'APPROVED_OTP_SENT' && t > rec.otpExpiresAtMs) {
      rec.status = 'EXPIRED';
      rec.otpHash = null;
      rec.otpSalt = null;
    }
  }

  sanitizeForRequester(rec) {
    if (!rec) return null;
    this._expireIfNeeded(rec);
    return {
      requestId: rec.requestId,
      requesterEmail: rec.requesterEmail,
      requesterName: rec.requesterName,
      targetGmail: rec.targetGmail,
      reason: rec.reason,
      requestedScopes: [...rec.requestedScopes],
      status: rec.status,
      createdAt: rec.createdAt,
      requestExpiresAt: rec.requestExpiresAt,
      otpExpiresAt: rec.otpExpiresAt || null,
      attemptsUsed: rec.attemptsUsed,
      maxAttempts: MAX_OTP_ATTEMPTS,
      deliveryChannel: rec.deliveryChannel || null,
      decidedAt: rec.decidedAt || null,
      decidedByRole: rec.decidedByRole || null,
      decisionNote: rec.decisionNote || '',
      elevationExpiresAt: rec.elevationExpiresAt || null,
    };
  }

  sanitizeForSupervisor(rec) {
    return this.sanitizeForRequester(rec);
  }

  createRequest({ requester, targetGmail, reason = '' }) {
    const email = normalizeEmail(requester?.email);
    const gmail = normalizeEmail(targetGmail);
    if (!email) return { ok: false, code: 'UNAUTHORIZED', error: 'Authenticated requester email required.' };
    if (!isValidGmail(gmail)) {
      return { ok: false, code: 'INVALID_GMAIL', error: 'Provide a valid @gmail.com address to receive your one-time OTP.' };
    }

    // Expire old duplicate pending requests from the same user so queue stays clean
    const t = this._now();
    for (const prev of this._requests.values()) {
      this._expireIfNeeded(prev);
      if (prev.requesterEmail === email && (prev.status === 'PENDING' || prev.status === 'APPROVED_OTP_SENT')) {
        prev.status = 'SUPERSEDED';
        prev.otpHash = null;
        prev.otpSalt = null;
      }
    }

    const requestId = `ar_${crypto.randomBytes(4).toString('hex')}`;
    const rec = {
      requestId,
      requesterEmail: email,
      requesterName: String(requester?.name || email.split('@')[0]).slice(0, 80),
      targetGmail: gmail,
      reason: String(reason || 'Requesting temporary full Supervisor access').trim().slice(0, 240),
      requestedScopes: [...RESTRICTED_SCOPES],
      status: 'PENDING',
      createdAt: new Date(t).toISOString(),
      requestExpiresAtMs: t + REQUEST_TTL_MS,
      requestExpiresAt: new Date(t + REQUEST_TTL_MS).toISOString(),
      otpSalt: null,
      otpHash: null,
      otpExpiresAtMs: 0,
      otpExpiresAt: null,
      attemptsUsed: 0,
      ttlMinutes: this._defaultTtlMin,
      deliveryChannel: null,
      decidedAt: null,
      decidedByRole: null,
      decisionNote: '',
      elevationExpiresAt: null,
    };
    this._requests.set(requestId, rec);
    return { ok: true, request: this.sanitizeForRequester(rec) };
  }

  getLatestForRequester(email) {
    const clean = normalizeEmail(email);
    const items = [...this._requests.values()]
      .filter(r => r.requesterEmail === clean)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return items.length ? this.sanitizeForRequester(items[0]) : null;
  }

  decide(requestId, { decision, supervisor, note = '', ttlMinutes } = {}) {
    if (!supervisor?.isSupervisor && !supervisor?.baseIsSupervisor) {
      return { ok: false, code: 'FORBIDDEN', error: 'Supervisor authorization required.' };
    }
    const rec = this._requests.get(requestId);
    if (!rec) return { ok: false, code: 'NOT_FOUND', error: `Access request ${requestId} not found.` };
    this._expireIfNeeded(rec);

    if (rec.status !== 'PENDING') {
      return { ok: false, code: 'INVALID_STATE', error: `Request is already ${rec.status}.` };
    }

    const t = this._now();
    rec.decidedAt = new Date(t).toISOString();
    rec.decidedByRole = supervisor.role || 'Supervisor';
    rec.decisionNote = String(note || '').trim().slice(0, 200);

    if (decision === 'reject') {
      rec.status = 'REJECTED';
      return { ok: true, request: this.sanitizeForSupervisor(rec), otpForDelivery: null };
    }

    if (decision !== 'approve') {
      return { ok: false, code: 'INVALID_DECISION', error: 'Decision must be "approve" or "reject".' };
    }

    const chosenTtl = Math.min(480, Math.max(5, Number(ttlMinutes) || this._defaultTtlMin));
    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    rec.ttlMinutes = chosenTtl;
    rec.otpSalt = salt;
    rec.otpHash = hashOtp({
      salt,
      otp,
      requestId: rec.requestId,
      requesterEmail: rec.requesterEmail,
      targetGmail: rec.targetGmail,
    });
    rec.otpExpiresAtMs = t + OTP_TTL_MS;
    rec.otpExpiresAt = new Date(t + OTP_TTL_MS).toISOString();
    rec.attemptsUsed = 0;
    rec.status = 'APPROVED_OTP_SENT';

    return {
      ok: true,
      request: this.sanitizeForSupervisor(rec),
      otpForDelivery: otp,
      targetGmail: rec.targetGmail,
      ttlMinutes: chosenTtl,
    };
  }

  recordDeliveryOutcome(requestId, channel) {
    const rec = this._requests.get(requestId);
    if (rec) rec.deliveryChannel = channel;
  }

  verifyOtp({ requester, requestId, targetGmail, otp }) {
    const email = normalizeEmail(requester?.email);
    const gmail = normalizeEmail(targetGmail);
    const code = String(otp || '').trim();

    if (!/^\d{6}$/.test(code)) {
      return { ok: false, code: 'INVALID_OTP_FORMAT', error: 'Enter the 6-digit numeric OTP.' };
    }

    let rec = requestId ? this._requests.get(requestId) : null;
    if (!rec) {
      rec = [...this._requests.values()]
        .filter(r => r.requesterEmail === email && r.status === 'APPROVED_OTP_SENT')
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] || null;
    }

    if (!rec) {
      return { ok: false, code: 'NOT_FOUND', error: 'No approved OTP request found. Submit a new request first.' };
    }

    this._expireIfNeeded(rec);

    if (rec.requesterEmail !== email) {
      return { ok: false, code: 'OTP_USER_MISMATCH', error: 'This OTP belongs to a different user session.' };
    }
    if (gmail && rec.targetGmail !== gmail) {
      return { ok: false, code: 'OTP_GMAIL_MISMATCH', error: 'Gmail address does not match the approved request.' };
    }
    if (rec.status === 'CONSUMED') {
      return { ok: false, code: 'OTP_ALREADY_USED', error: 'This OTP has already been used.' };
    }
    if (rec.status === 'EXPIRED') {
      return { ok: false, code: 'OTP_EXPIRED', error: 'This OTP has expired. Submit a new access request.' };
    }
    if (rec.status === 'LOCKED') {
      return { ok: false, code: 'OTP_LOCKED', error: 'Too many invalid attempts. Submit a new access request.' };
    }
    if (rec.status !== 'APPROVED_OTP_SENT' || !rec.otpHash || !rec.otpSalt) {
      return { ok: false, code: 'OTP_NOT_APPROVED', error: `Request status is ${rec.status}; awaiting Supervisor approval.` };
    }

    const candidateHash = hashOtp({
      salt: rec.otpSalt,
      otp: code,
      requestId: rec.requestId,
      requesterEmail: rec.requesterEmail,
      targetGmail: rec.targetGmail,
    });

    if (!safeHexEqual(candidateHash, rec.otpHash)) {
      rec.attemptsUsed += 1;
      if (rec.attemptsUsed >= MAX_OTP_ATTEMPTS) {
        rec.status = 'LOCKED';
        rec.otpHash = null;
        rec.otpSalt = null;
        return {
          ok: false,
          code: 'OTP_LOCKED',
          error: 'Maximum OTP attempts exceeded. Request locked — submit a new request.',
          attemptsLeft: 0,
        };
      }
      return {
        ok: false,
        code: 'OTP_INVALID',
        error: `Invalid OTP. ${MAX_OTP_ATTEMPTS - rec.attemptsUsed} attempt(s) remaining.`,
        attemptsLeft: MAX_OTP_ATTEMPTS - rec.attemptsUsed,
      };
    }

    // Consume OTP immediately (single-use) and grant time-bound elevation
    const t = this._now();
    const expiresAtMs = t + rec.ttlMinutes * 60 * 1000;
    const expiresAt = new Date(expiresAtMs).toISOString();
    rec.status = 'CONSUMED';
    rec.otpHash = null;
    rec.otpSalt = null;
    rec.elevationExpiresAt = expiresAt;

    const elevation = {
      email,
      requesterName: rec.requesterName,
      targetGmail: rec.targetGmail,
      requestId: rec.requestId,
      approvedByRole: rec.decidedByRole || 'Supervisor',
      grantedAt: new Date(t).toISOString(),
      expiresAtMs,
      expiresAt,
      scopes: [...FULL_PAGES],
    };
    this._elevations.set(email, elevation);

    return { ok: true, request: this.sanitizeForRequester(rec), elevation: this._sanitizeElevation(elevation) };
  }

  _sanitizeElevation(el) {
    return {
      email: el.email,
      requesterName: el.requesterName,
      targetGmail: el.targetGmail,
      requestId: el.requestId,
      approvedByRole: el.approvedByRole,
      grantedAt: el.grantedAt,
      expiresAt: el.expiresAt,
      scopes: Array.isArray(el.scopes) ? [...el.scopes] : [...FULL_PAGES],
    };
  }

  getActiveElevation(email) {
    const clean = normalizeEmail(email);
    const el = this._elevations.get(clean);
    if (!el) return null;
    if (this._now() > el.expiresAtMs) {
      this._elevations.delete(clean);
      return null;
    }
    return this._sanitizeElevation(el);
  }

  listActiveElevations() {
    const out = [];
    for (const email of [...this._elevations.keys()]) {
      const active = this.getActiveElevation(email);
      if (active) out.push(active);
    }
    return out;
  }

  revokeElevation(email) {
    const clean = normalizeEmail(email);
    const existed = this._elevations.delete(clean);
    return { ok: true, revoked: existed, email: clean };
  }

  setDemoPreview(baseSupervisorEmail, enabled) {
    const clean = normalizeEmail(baseSupervisorEmail);
    if (!clean) return false;
    if (enabled) this._demoPreviews.add(clean);
    else this._demoPreviews.delete(clean);
    return this._demoPreviews.has(clean);
  }

  isDemoPreviewActive(baseSupervisorEmail) {
    return this._demoPreviews.has(normalizeEmail(baseSupervisorEmail));
  }

  listRequests({ status = 'ALL', search = '' } = {}) {
    const st = String(status || 'ALL').toUpperCase();
    const q = String(search || '').trim().toLowerCase();
    const rows = [];
    for (const rec of this._requests.values()) {
      const view = this.sanitizeForSupervisor(rec);
      if (st !== 'ALL' && view.status !== st) continue;
      if (q && !`${view.requestId} ${view.requesterEmail} ${view.requesterName} ${view.targetGmail} ${view.reason}`.toLowerCase().includes(q)) continue;
      rows.push(view);
    }
    return rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  counts() {
    const c = { PENDING: 0, APPROVED_OTP_SENT: 0, CONSUMED: 0, REJECTED: 0, EXPIRED: 0, LOCKED: 0, total: 0 };
    for (const rec of this._requests.values()) {
      this._expireIfNeeded(rec);
      if (rec.status === 'SUPERSEDED') continue;
      c[rec.status] = (c[rec.status] || 0) + 1;
      c.total += 1;
    }
    c.activeElevations = this.listActiveElevations().length;
    return c;
  }
}

const defaultAccessElevationStore = new AccessElevationStore({
  defaultElevationTtlMinutes: parseInt(process.env.ELEVATION_TTL_MINUTES || '60', 10) || 60,
});

module.exports = {
  AccessElevationStore,
  defaultAccessElevationStore,
  DEMO_LOKESH_EMAIL,
  BASE_PAGES,
  FULL_PAGES,
  RESTRICTED_SCOPES,
  isValidGmail,
  MAX_OTP_ATTEMPTS,
};
