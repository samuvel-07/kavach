import React, { useState, useEffect, useCallback } from 'react';
import { IconLock, IconShield, IconRefresh, IconCheck } from '../ui/Icons';

const SCOPE_LABELS = {
  dashboard: 'Analytics',
  aiops: 'AI Operations',
  governance: 'Governance',
  audit: 'Audit Log',
};

const STATUS_TONE = {
  PENDING: 'warn',
  APPROVED_OTP_SENT: 'info',
  CONSUMED: 'ok',
  REJECTED: 'err',
  EXPIRED: 'muted',
  LOCKED: 'err',
};

export default function AccessRequestPanel({
  user,
  lockedModuleName = null,
  onRefreshUser,
  onExitDemoPreview,
  compact = false,
}) {
  const [gmail, setGmail] = useState('');
  const [reason, setReason] = useState('');
  const [otp, setOtp] = useState('');
  const [reqRecord, setReqRecord] = useState(user?.myAccessRequest || null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const fetchMine = useCallback(async () => {
    try {
      const resp = await fetch('/server/api/api/access-requests/mine', { cache: 'no-store' });
      if (!resp.ok) return;
      const data = await resp.json();
      setReqRecord(data.request || null);
      if (data.request?.targetGmail && !gmail) setGmail(data.request.targetGmail);
      if (data.elevated && !user?.elevated && onRefreshUser) {
        onRefreshUser();
      }
    } catch (_) {}
  }, [gmail, user?.elevated, onRefreshUser]);

  useEffect(() => {
    setReqRecord(user?.myAccessRequest || null);
    if (user?.myAccessRequest?.targetGmail) setGmail(user.myAccessRequest.targetGmail);
  }, [user?.email, user?.myAccessRequest]);

  const handleRequestAccess = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const resp = await fetch('/server/api/api/access-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gmail: gmail.trim(), reason: reason.trim() }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `Request failed (HTTP ${resp.status})`);
      setReqRecord(data.request);
      setNotice('Request submitted to Supervisor. Once approved, enter the 6-digit OTP sent to your Gmail.');
    } catch (err) {
      setError(String(err.message || err));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const resp = await fetch('/server/api/api/access-requests/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: reqRecord?.requestId,
          gmail: (gmail || reqRecord?.targetGmail || '').trim(),
          otp: otp.trim(),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `OTP verification failed (HTTP ${resp.status})`);
      setOtp('');
      setNotice(`Full Supervisor access unlocked until ${new Date(data.elevationExpiresAt).toLocaleTimeString()}.`);
      if (onRefreshUser) await onRefreshUser();
    } catch (err) {
      setError(String(err.message || err));
      fetchMine();
    } finally {
      setBusy(false);
    }
  };

  const isElevated = Boolean(user?.elevated);
  const canVerifyOtp = reqRecord?.status === 'APPROVED_OTP_SENT';
  const isPending = reqRecord?.status === 'PENDING';

  const content = (
    <div className={`ar-card ${compact ? 'ar-compact' : ''}`}>
      <div className="ar-head">
        <div className="ar-title-wrap">
          <span className={`ar-icon ${isElevated ? 'ok' : 'lock'}`}>
            {isElevated ? <IconShield size={18} /> : <IconLock size={18} />}
          </span>
          <div>
            <h3>
              {isElevated
                ? 'Temporary Full Access Active'
                : lockedModuleName
                  ? `${lockedModuleName} Requires Supervisor Approval`
                  : 'Role-Based Access Elevation'}
            </h3>
            <p className="ar-sub">
              {isElevated
                ? `Approved via OTP · expires at ${new Date(user.elevationExpiresAt).toLocaleTimeString()}`
                : 'Your restricted role can use Overview, AI Assistant, Voice Intelligence, Network, and Map. Provide your Gmail to request Supervisor approval & a one-time OTP.'}
            </p>
          </div>
        </div>
        <button type="button" className="btn-ghost" onClick={fetchMine} title="Refresh approval status">
          <IconRefresh size={13} /> Refresh Status
        </button>
      </div>

      {!isElevated && (
        <div className="ar-scopes">
          <span>Restricted Modules:</span>
          {Object.entries(SCOPE_LABELS).map(([k, lbl]) => (
            <span key={k} className="v2-f-chip">{lbl}</span>
          ))}
        </div>
      )}

      {user?.baseIsSupervisor && user?.isDemoPreview && (
        <div className="v2-callout warn" style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span>
            <strong>Demo preview active (Lokesh):</strong> submit your request below, then switch back to Supervisor to approve &amp; view the one-time OTP.
          </span>
          {onExitDemoPreview && (
            <button type="button" className="btn-ghost" onClick={onExitDemoPreview}>
              Switch to Supervisor
            </button>
          )}
        </div>
      )}

      {error && <div className="v2-callout err" role="alert" style={{ marginTop: 12 }}>{error}</div>}
      {notice && <div className="v2-callout ok" style={{ marginTop: 12 }}>{notice}</div>}

      {isElevated ? (
        <div className="ar-elevated-ok">
          <IconCheck size={16} />
          <span>Analytics, AI Operations, Governance, and Audit Log are currently unlocked for this session.</span>
        </div>
      ) : (
        <div className="ar-steps">
          {/* Step 1: Request approval with Gmail */}
          <form className="ar-form" onSubmit={handleRequestAccess}>
            <div className="ar-step-label">1. Request Supervisor Approval</div>
            <div className="ar-form-grid">
              <label className="ar-field">
                <span>Your Gmail Address (for OTP)</span>
                <input
                  type="email"
                  required
                  className="net-search"
                  placeholder="lokesh.analyst@gmail.com"
                  value={gmail}
                  onChange={e => setGmail(e.target.value)}
                  disabled={busy}
                />
              </label>
              <label className="ar-field">
                <span>Reason (optional)</span>
                <input
                  type="text"
                  className="net-search"
                  placeholder="Need Analytics & Audit Log review…"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  disabled={busy}
                  maxLength={240}
                />
              </label>
            </div>
            <div className="ar-form-actions">
              <button type="submit" className="action-cta-btn" disabled={busy || !gmail.trim()}>
                {busy ? 'Submitting…' : isPending || canVerifyOtp ? 'Submit New Request' : 'Request Full Access'}
              </button>
              {reqRecord && (
                <span className={`v2-verify-pill tone-${STATUS_TONE[reqRecord.status] || 'muted'}`}>
                  {reqRecord.requestId} · {reqRecord.status}
                </span>
              )}
            </div>
          </form>

          {/* Step 2: Enter OTP once Supervisor approves */}
          {(canVerifyOtp || isPending) && (
            <form className="ar-form ar-otp-box" onSubmit={handleVerifyOtp}>
              <div className="ar-step-label">
                2. Enter One-Time 6-Digit OTP
                {canVerifyOtp && reqRecord?.otpExpiresAt && (
                  <span className="mono ar-exp">
                    expires {new Date(reqRecord.otpExpiresAt).toLocaleTimeString()}
                  </span>
                )}
              </div>
              {isPending ? (
                <p className="ar-hint">
                  Waiting for Supervisor approval for <strong className="mono">{reqRecord.targetGmail}</strong>. Click <strong>Refresh Status</strong> once approved.
                </p>
              ) : (
                <>
                  <p className="ar-hint">
                    {reqRecord.deliveryChannel === 'catalyst_email'
                      ? `OTP emailed to ${reqRecord.targetGmail}.`
                      : `Supervisor approved request for ${reqRecord.targetGmail}. Enter the 6-digit OTP shared by your Supervisor.`}{' '}
                    ({reqRecord.maxAttempts - (reqRecord.attemptsUsed || 0)} attempts left)
                  </p>
                  <div className="ar-otp-row">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      className="net-search mono ar-otp-input"
                      placeholder="123456"
                      value={otp}
                      onChange={e => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      disabled={busy}
                      aria-label="6-digit OTP"
                    />
                    <button type="submit" className="action-cta-btn" disabled={busy || otp.length !== 6}>
                      Verify OTP &amp; Unlock
                    </button>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      )}
    </div>
  );

  if (compact) return content;

  return (
    <div className="page-body v2-scroll-page">
      <div className="v2-page-inner" style={{ maxWidth: 780 }}>
        {content}
      </div>
    </div>
  );
}
