'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * KAVACH 2.0 — Stage 05 Tamper-Evident Append-Only Audit Trail
 *
 * Uses Node.js built-in SHA-256 + HMAC-SHA256 checkpoints with deterministic
 * canonical serialization and promise-serialized concurrency-safe ordering.
 *
 * Terminology note: Local hash-chained logs provide a TAMPER-EVIDENT audit
 * trail (alterations, deletions, or reordering break verification), NOT
 * independently enforced immutability. True immutability requires external
 * WORM storage / separate-account append-only infrastructure.
 */

const GENESIS_DIGEST = `GENESIS_${'0'.repeat(56)}`;
const SENSITIVE_KEY_RE = /(authorization|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|password|secret|audio|wav|pcm|base64|cookie|victimname|complainantname)/i;

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const out = {};
  for (const k of Object.keys(value).sort()) {
    if (value[k] !== undefined) out[k] = canonicalize(value[k]);
  }
  return out;
}

function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256Hex(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function redactSensitive(value, depth = 0) {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (/Bearer\s+\S+|Zoho-oauthtoken\s+\S+/i.test(value)) return '[REDACTED_TOKEN]';
    return value.slice(0, 240);
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 25).map(v => redactSensitive(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitive(v, depth + 1);
    }
  }
  return out;
}

function computeEventDigest(eventWithoutDigest) {
  const copy = { ...eventWithoutDigest };
  delete copy.digest;
  return sha256Hex(stableStringify(copy));
}

function createAuditLedger({
  checkpointSecret = process.env.AUDIT_CHECKPOINT_SECRET || '',
  ledgerPath = null,
  checkpointPath = null,
  maxMemoryEvents = 2000,
} = {}) {
  let events = [];
  let verificationHistory = [];
  let checkpoint = null;
  let seqCounter = 0;
  let queue = Promise.resolve();
  const ephemeralCheckpointKey = checkpointSecret || crypto.randomBytes(24).toString('hex');
  const checkpointKeyMode = checkpointSecret ? 'configured_env_secret' : 'process_ephemeral_key';

  // Load persisted JSONL ledger if configured
  if (ledgerPath && fs.existsSync(ledgerPath)) {
    try {
      const lines = fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/).filter(Boolean);
      events = lines.map(l => JSON.parse(l));
      seqCounter = events.length > 0 ? events[events.length - 1].seq : 0;
    } catch (_) {
      events = [];
      seqCounter = 0;
    }
  }
  if (checkpointPath && fs.existsSync(checkpointPath)) {
    try {
      checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
    } catch (_) {
      checkpoint = null;
    }
  }

  function signCheckpoint(lastEvent) {
    const body = {
      checkpointId: `chk_${lastEvent.seq}_${crypto.randomBytes(3).toString('hex')}`,
      lastSeq: lastEvent.seq,
      lastDigest: lastEvent.digest,
      eventCount: events.length,
      timestamp: new Date().toISOString(),
      keyMode: checkpointKeyMode,
    };
    const hmac = crypto
      .createHmac('sha256', ephemeralCheckpointKey)
      .update(stableStringify(body), 'utf8')
      .digest('hex');
    return { ...body, hmac };
  }

  function persistCheckpoint(chk) {
    checkpoint = chk;
    if (checkpointPath) {
      fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
      fs.writeFileSync(checkpointPath, JSON.stringify(chk, null, 2), 'utf8');
    }
  }

  function appendInternal(input = {}) {
    const seq = ++seqCounter;
    const prevDigest = events.length > 0 ? events[events.length - 1].digest : GENESIS_DIGEST;
    const rawRefs = Array.isArray(input.evidenceRefs) ? input.evidenceRefs : [];
    const safeRefs = [...new Set(
      rawRefs.map(r => String(r || '').trim()).filter(r => /^\d{6,24}$/.test(r))
    )].slice(0, 25);

    const actorEmail = input.actorEmail ? String(input.actorEmail).toLowerCase() : '';
    const eventBase = {
      eventId: `evt_${String(seq).padStart(6, '0')}_${crypto.randomBytes(4).toString('hex')}`,
      seq,
      requestId: String(input.requestId || `req_${crypto.randomBytes(4).toString('hex')}`),
      timestamp: new Date().toISOString(),
      actorRole: String(input.actorRole || 'Unknown'),
      actorRef: actorEmail ? sha256Hex(actorEmail).slice(0, 12) : 'anonymous',
      action: String(input.action || 'UNKNOWN_ACTION').slice(0, 80),
      toolName: input.toolName ? String(input.toolName).slice(0, 60) : null,
      policySensitivity: ['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'].includes(input.policySensitivity)
        ? input.policySensitivity
        : 'LOW',
      authorizationOutcome: ['ALLOWED', 'REQUIRE_APPROVAL', 'DENIED'].includes(input.authorizationOutcome)
        ? input.authorizationOutcome
        : 'ALLOWED',
      executionResult: String(input.executionResult || 'OK').slice(0, 40),
      durationMs: Math.max(0, Math.round(Number(input.durationMs) || 0)),
      evidenceRefs: safeRefs,
      meta: redactSensitive(input.meta || {}),
      prevDigest,
    };

    const digest = computeEventDigest(eventBase);
    const fullEvent = { ...eventBase, digest };

    events.push(fullEvent);
    if (!ledgerPath && events.length > maxMemoryEvents) {
      // Keep genesis anchor note transparently when capped in memory
      events = events.slice(-maxMemoryEvents);
    }

    if (ledgerPath) {
      fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
      fs.appendFileSync(ledgerPath, `${JSON.stringify(fullEvent)}\n`, 'utf8');
    }

    if (!checkpoint || events.length === 1 || events.length % 10 === 0) {
      persistCheckpoint(signCheckpoint(fullEvent));
    }

    return fullEvent;
  }

  /**
   * Concurrency-safe serialized append.
   */
  function append(input) {
    const p = queue.then(() => appendInternal(input));
    queue = p.catch(() => {});
    return p;
  }

  function createCheckpoint() {
    if (events.length === 0) return null;
    const chk = signCheckpoint(events[events.length - 1]);
    persistCheckpoint(chk);
    return chk;
  }

  /**
   * Verifies full hash chain continuity, event digest integrity, monotonic seq,
   * and signed checkpoint match. Records result in verificationHistory.
   */
  function verifyIntegrity({ checkedByRole = 'System', tamperCheckEvents = null } = {}) {
    const list = Array.isArray(tamperCheckEvents) ? tamperCheckEvents : events;
    const verifiedAt = new Date().toISOString();
    let valid = true;
    let brokenAtSeq = null;
    let reason = 'All audit event digests and hash links verified intact.';

    for (let i = 0; i < list.length; i++) {
      const ev = list[i];
      const expectedPrev = i === 0 ? GENESIS_DIGEST : list[i - 1].digest;
      if (i > 0 && ev.seq !== list[i - 1].seq + 1) {
        valid = false;
        brokenAtSeq = ev.seq;
        reason = `Sequence gap or reorder detected at seq=${ev.seq} (expected ${list[i - 1].seq + 1}).`;
        break;
      }
      if (ev.prevDigest !== expectedPrev) {
        valid = false;
        brokenAtSeq = ev.seq;
        reason = `Broken hash link at seq=${ev.seq}: prevDigest does not match previous event digest.`;
        break;
      }
      const recomputed = computeEventDigest(ev);
      if (recomputed !== ev.digest) {
        valid = false;
        brokenAtSeq = ev.seq;
        reason = `Payload tampering detected at seq=${ev.seq}: computed digest does not match stored digest.`;
        break;
      }
    }

    let checkpointMatch = null;
    if (checkpoint && !tamperCheckEvents) {
      const chkBody = { ...checkpoint };
      delete chkBody.hmac;
      const expectedHmac = crypto
        .createHmac('sha256', ephemeralCheckpointKey)
        .update(stableStringify(chkBody), 'utf8')
        .digest('hex');
      const sigOk = expectedHmac === checkpoint.hmac;
      const anchored = events.find(e => e.seq === checkpoint.lastSeq);
      const anchorOk = Boolean(anchored && anchored.digest === checkpoint.lastDigest);
      checkpointMatch = sigOk && anchorOk;
      if (valid && !checkpointMatch) {
        valid = false;
        brokenAtSeq = checkpoint.lastSeq;
        reason = !sigOk
          ? 'Checkpoint HMAC signature verification failed.'
          : `Checkpoint mismatch at seq=${checkpoint.lastSeq}.`;
      }
    }

    const report = {
      verificationId: `ver_${crypto.randomBytes(4).toString('hex')}`,
      verifiedAt,
      valid,
      status: valid ? 'INTACT' : 'TAMPER_DETECTED',
      eventCount: list.length,
      chainHeadDigest: list.length > 0 ? list[list.length - 1].digest : GENESIS_DIGEST,
      brokenAtSeq,
      checkpointMatch,
      checkpointKeyMode,
      immutabilityNote: 'Tamper-evident hash chain (not independently enforced WORM immutability).',
      reason,
      checkedByRole: String(checkedByRole || 'Supervisor'),
    };
    if (!tamperCheckEvents) {
      verificationHistory = [report, ...verificationHistory].slice(0, 50);
    }
    return report;
  }

  function list({ sensitivity = 'ALL', outcome = 'ALL', result = 'ALL', role = 'ALL', search = '', limit = 100 } = {}) {
    const q = String(search || '').trim().toLowerCase();
    return [...events]
      .reverse()
      .filter(ev => {
        if (sensitivity !== 'ALL' && ev.policySensitivity !== sensitivity) return false;
        if (outcome !== 'ALL' && ev.authorizationOutcome !== outcome) return false;
        if (result !== 'ALL' && ev.executionResult !== result) return false;
        if (role !== 'ALL' && ev.actorRole !== role) return false;
        if (q) {
          const hay = `${ev.eventId} ${ev.requestId} ${ev.action} ${ev.toolName || ''} ${ev.actorRole} ${ev.evidenceRefs.join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .slice(0, Math.min(200, Math.max(1, Number(limit) || 100)));
  }

  function stats() {
    const bySensitivity = { LOW: 0, MEDIUM: 0, HIGH: 0, BLOCKED: 0 };
    const byOutcome = { ALLOWED: 0, REQUIRE_APPROVAL: 0, DENIED: 0 };
    for (const ev of events) {
      bySensitivity[ev.policySensitivity] = (bySensitivity[ev.policySensitivity] || 0) + 1;
      byOutcome[ev.authorizationOutcome] = (byOutcome[ev.authorizationOutcome] || 0) + 1;
    }
    return {
      totalEvents: events.length,
      chainHeadDigest: events.length > 0 ? events[events.length - 1].digest : GENESIS_DIGEST,
      checkpoint,
      checkpointKeyMode,
      bySensitivity,
      byOutcome,
      lastVerification: verificationHistory[0] || null,
    };
  }

  function getVerificationHistory() {
    return [...verificationHistory];
  }

  // Test-only helper for isolated fixture inspection
  function _getEventsRef() {
    return events;
  }

  return {
    append,
    createCheckpoint,
    verifyIntegrity,
    list,
    stats,
    getVerificationHistory,
    _getEventsRef,
  };
}

const defaultAuditLedger = createAuditLedger();

module.exports = {
  GENESIS_DIGEST,
  stableStringify,
  redactSensitive,
  computeEventDigest,
  createAuditLedger,
  defaultAuditLedger,
};
