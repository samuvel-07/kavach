import React, { useState, useEffect, useCallback } from 'react';
import { SkeletonBlock } from './components/ui/Skeleton';
import { IconRefresh, IconShield, IconChevronDown } from './components/ui/Icons';

const API_BASE = '';

const SENS_TONE = {
  LOW: 'ok',
  MEDIUM: 'info',
  HIGH: 'warn',
  BLOCKED: 'err',
};

const APR_TONE = {
  PENDING: 'warn',
  APPROVED: 'ok',
  REJECTED: 'err',
  EXPIRED: 'muted',
  EXECUTED: 'info',
};

export default function GovernanceView() {
  const [tab, setTab] = useState('overview'); // overview | roles | approvals | audit | verifications
  const [summary, setSummary] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [accessRequests, setAccessRequests] = useState([]);
  const [activeElevations, setActiveElevations] = useState([]);
  const [mailConfigured, setMailConfigured] = useState(false);
  const [issuedOtpInfo, setIssuedOtpInfo] = useState(null); // { requestId, gmail, otp, reason }
  const [events, setEvents] = useState([]);
  const [verifications, setVerifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [bannerMsg, setBannerMsg] = useState(null);
  const [expandedEventId, setExpandedEventId] = useState(null);
  const [notes, setNotes] = useState({});
  const [arStatus, setArStatus] = useState('ALL');
  const [arSearch, setArSearch] = useState('');

  // Filters
  const [aprStatus, setAprStatus] = useState('ALL');
  const [aprSearch, setAprSearch] = useState('');
  const [audSens, setAudSens] = useState('ALL');
  const [audOutcome, setAudOutcome] = useState('ALL');
  const [audSearch, setAudSearch] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const aprParams = new URLSearchParams({ status: aprStatus, search: aprSearch });
      const audParams = new URLSearchParams({ sensitivity: audSens, outcome: audOutcome, search: audSearch });
      const arParams = new URLSearchParams({ status: arStatus, search: arSearch });

      const [sumRes, aprRes, audRes, verRes, arRes] = await Promise.all([
        fetch(`${API_BASE}/server/api/api/governance/summary`),
        fetch(`${API_BASE}/server/api/api/governance/approvals?${aprParams}`),
        fetch(`${API_BASE}/server/api/api/governance/audit?${audParams}`),
        fetch(`${API_BASE}/server/api/api/governance/audit/verifications`),
        fetch(`${API_BASE}/server/api/api/governance/access-requests?${arParams}`),
      ]);

      if (sumRes.status === 401 || sumRes.status === 403) {
        const b = await sumRes.json().catch(() => ({}));
        throw new Error(b.error || 'Supervisor access required for Governance console.');
      }

      const [sumData, aprData, audData, verData, arData] = await Promise.all([
        sumRes.json(),
        aprRes.json(),
        audRes.json(),
        verRes.json(),
        arRes.json().catch(() => ({})),
      ]);

      setSummary(sumData);
      setApprovals(aprData.approvals || []);
      setEvents(audData.events || []);
      setVerifications(verData.history || []);
      setAccessRequests(arData.requests || []);
      setActiveElevations(arData.activeElevations || []);
      setMailConfigured(Boolean(arData.mailConfigured));
    } catch (err) {
      setError(String(err.message || err));
    } finally {
      setLoading(false);
    }
  }, [aprStatus, aprSearch, audSens, audOutcome, audSearch, arStatus, arSearch]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const handleVerifyIntegrity = async () => {
    setVerifying(true);
    setBannerMsg(null);
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/governance/audit/verify`, { method: 'POST' });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setBannerMsg({
        tone: data.report?.valid ? 'ok' : 'err',
        text: `${data.report?.status}: ${data.report?.reason} (${data.report?.eventCount ?? 0} events checked)`,
      });
      await loadAll();
    } catch (err) {
      setBannerMsg({ tone: 'err', text: String(err.message || err) });
    } finally {
      setVerifying(false);
    }
  };

  const handleDecision = async (approvalId, decision) => {
    setBannerMsg(null);
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/governance/approvals/${approvalId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: notes[approvalId] || '' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setBannerMsg({
        tone: 'ok',
        text: `Approval ${approvalId} marked ${data.approval?.status}.`,
      });
      await loadAll();
    } catch (err) {
      setBannerMsg({ tone: 'err', text: String(err.message || err) });
    }
  };

  const handleAccessDecision = async (requestId, decision) => {
    setBannerMsg(null);
    setIssuedOtpInfo(null);
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/governance/access-requests/${requestId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: notes[requestId] || '' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      if (decision === 'approve' && data.oneTimeOtp) {
        setIssuedOtpInfo({
          requestId,
          gmail: data.request?.targetGmail || '',
          otp: data.oneTimeOtp,
          reason: data.delivery?.reason || '',
        });
      }
      setBannerMsg({
        tone: 'ok',
        text: decision === 'approve'
          ? (data.delivery?.sent ? data.delivery.reason : `OTP generated for ${data.request?.targetGmail}. See Supervisor OTP box below.`)
          : `Access request ${requestId} rejected.`,
      });
      await loadAll();
    } catch (err) {
      setBannerMsg({ tone: 'err', text: String(err.message || err) });
    }
  };

  const handleRevokeElevation = async (email) => {
    setBannerMsg(null);
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/governance/access-elevations/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setBannerMsg({ tone: 'ok', text: `Elevated access revoked for ${email}.` });
      await loadAll();
    } catch (err) {
      setBannerMsg({ tone: 'err', text: String(err.message || err) });
    }
  };

  if (error) {
    return (
      <div className="page-body v2-scroll-page">
        <div className="v2-page-inner">
          <div className="v2-callout err"><strong>Governance console unavailable:</strong> {error}</div>
          <button className="btn-ghost" onClick={loadAll}>Retry</button>
        </div>
      </div>
    );
  }

  const lastVer = summary?.audit?.lastVerification;
  const bySens = summary?.audit?.bySensitivity || { LOW: 0, MEDIUM: 0, HIGH: 0, BLOCKED: 0 };
  const aprCounts = summary?.approvals || { PENDING: 0, APPROVED: 0, REJECTED: 0, EXPIRED: 0, EXECUTED: 0, total: 0 };
  const arCounts = summary?.accessRequests || { PENDING: 0, activeElevations: 0 };

  return (
    <div className="page-body dash-page">
      <div className="dash-toolbar">
        <div className="dash-toolbar-title">
          <h2>AI Governance</h2>
          <span className="dash-range">Tamper-Evident Audit Trail · Bound HITL Approvals</span>
        </div>
        <div className="dash-toolbar-controls">
          <div className="map-mode-toggle" role="tablist" aria-label="Governance tabs">
            {[
              ['overview', 'Overview'],
              ['roles', `Role Requests (${arCounts.PENDING || 0})`],
              ['approvals', `Approvals (${aprCounts.PENDING || 0})`],
              ['audit', `Audit Events (${summary?.audit?.totalEvents || 0})`],
              ['verifications', 'Verifications'],
            ].map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                className={`mode-btn ${tab === id ? 'on' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn-ghost" onClick={loadAll}>
            <IconRefresh size={13} /> Refresh
          </button>
          <button className="action-cta-btn" onClick={handleVerifyIntegrity} disabled={verifying}>
            <IconShield size={13} /> {verifying ? 'Verifying…' : 'Verify Integrity'}
          </button>
        </div>
      </div>

      <div className="dash-scroll">
        {bannerMsg && (
          <div className={`v2-callout ${bannerMsg.tone === 'ok' ? 'ok' : 'err'}`} style={{ marginBottom: 14 }}>
            {bannerMsg.text}
          </div>
        )}

        {loading && !summary ? (
          <div className="dash-card">
            {[...Array(5)].map((_, i) => <div key={i} style={{ marginBottom: 12 }}><SkeletonBlock height={20} /></div>)}
          </div>
        ) : tab === 'overview' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <div className="ov-health-card">
                <span className="ov-h-label">Tamper-Evident Chain</span>
                <strong className={`ov-h-val ${lastVer ? (lastVer.valid ? 'ok' : 'err') : ''}`}>
                  {lastVer ? lastVer.status : 'Not Checked'}
                </strong>
                <span className="ov-h-sub mono">{summary?.audit?.totalEvents || 0} linked event(s)</span>
              </div>
              <div className="ov-health-card">
                <span className="ov-h-label">Pending Approvals</span>
                <strong className={`ov-h-val ${aprCounts.PENDING > 0 ? 'warn' : 'ok'}`}>
                  {aprCounts.PENDING || 0}
                </strong>
                <span className="ov-h-sub mono">{aprCounts.EXECUTED || 0} executed · {aprCounts.EXPIRED || 0} expired</span>
              </div>
              <div className="ov-health-card">
                <span className="ov-h-label">Blocked Policy Events</span>
                <strong className={`ov-h-val ${bySens.BLOCKED > 0 ? 'warn' : 'ok'}`}>
                  {bySens.BLOCKED || 0}
                </strong>
                <span className="ov-h-sub mono">DB writes / unauthorized / RAI</span>
              </div>
              <div className="ov-health-card">
                <span className="ov-h-label">Checkpoint Mode</span>
                <strong className="ov-h-val">{summary?.audit?.checkpointKeyMode === 'configured_env_secret' ? 'HMAC Env Key' : 'Ephemeral Key'}</strong>
                <span className="ov-h-sub mono">
                  Head: {(summary?.audit?.chainHeadDigest || '').slice(0, 12)}…
                </span>
              </div>
            </div>

            <div className="dash-card">
              <div className="dash-card-head">
                <h3>Operation Sensitivity Distribution</h3>
                <span className="dash-range">Measures operation risk, never individual dangerousness</span>
              </div>
              <div className="gov-sens-grid">
                {['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'].map(lvl => (
                  <div key={lvl} className="gov-sens-box">
                    <span className={`gov-sens-pill tone-${SENS_TONE[lvl]}`}>{lvl}</span>
                    <strong className="mono">{bySens[lvl] || 0}</strong>
                  </div>
                ))}
              </div>
            </div>

            <div className="dash-card">
              <div className="dash-card-head">
                <h3>Responsible AI &amp; Integrity Notice</h3>
              </div>
              <ul className="gov-rai-list">
                <li>Distinguishes registered FIR allegations from court convictions.</li>
                <li>Never infers guilt from co-occurrence graph associations or predicts individual criminality.</li>
                <li>Blocks automatic identity merging across records without verified identifiers.</li>
                <li>Preserves human decision-making with single-use, parameter-bound Supervisor approvals.</li>
                <li>Uses a <strong>tamper-evident hash chain</strong> (SHA-256 + HMAC checkpoints) · not independently enforced WORM immutability.</li>
                <li>Redacts raw audio, access tokens, secrets, and unnecessary personal identifiers before logging.</li>
                <li>Operates strictly on synthetic FIR demonstration records.</li>
              </ul>
            </div>
          </div>
        ) : tab === 'roles' ? (
          <div className="gov-tab-body">
            {issuedOtpInfo && (
              <div className="v2-callout ok" style={{ marginBottom: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <strong>One-Time OTP Issued ({issuedOtpInfo.requestId})</strong>
                    <div style={{ fontSize: 12, marginTop: 4 }}>{issuedOtpInfo.reason}</div>
                    <div className="mono" style={{ fontSize: 22, fontWeight: 700, letterSpacing: 6, color: 'var(--accent-voice)', marginTop: 6 }}>
                      {issuedOtpInfo.otp}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => navigator.clipboard?.writeText(issuedOtpInfo.otp).catch(() => {})}
                    >
                      Copy OTP
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setIssuedOtpInfo(null)}>
                      Hide
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="gov-filter-bar">
              <input
                type="text"
                className="net-search"
                placeholder="Search user, Gmail, request ID…"
                value={arSearch}
                onChange={e => setArSearch(e.target.value)}
              />
              <select className="map-select map-select-sm" value={arStatus} onChange={e => setArStatus(e.target.value)}>
                <option value="ALL">All States</option>
                {['PENDING', 'APPROVED_OTP_SENT', 'CONSUMED', 'REJECTED', 'EXPIRED', 'LOCKED'].map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <span className="dash-range">
                Mail Delivery: {mailConfigured ? 'Catalyst Mail Active' : 'Manual Supervisor OTP (set KAVACH_MAIL_FROM for auto-email)'}
              </span>
            </div>

            <div className="intel-table-wrap">
              <table className="intel-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Status</th>
                    <th>Requester</th>
                    <th>Target Gmail</th>
                    <th>Reason</th>
                    <th>Expires / Attempts</th>
                    <th>Controls</th>
                  </tr>
                </thead>
                <tbody>
                  {accessRequests.length === 0 ? (
                    <tr><td colSpan={7} className="txt-muted" style={{ textAlign: 'center', padding: 32 }}>No role elevation requests yet.</td></tr>
                  ) : accessRequests.map(r => (
                    <tr key={r.requestId}>
                      <td className="mono">{r.requestId}</td>
                      <td><span className={`v2-verify-pill tone-${r.status === 'PENDING' ? 'warn' : r.status === 'APPROVED_OTP_SENT' ? 'info' : r.status === 'CONSUMED' ? 'ok' : r.status === 'REJECTED' || r.status === 'LOCKED' ? 'err' : 'muted'}`}>{r.status}</span></td>
                      <td><div>{r.requesterName}</div><div className="mono txt-muted" style={{ fontSize: 11 }}>{r.requesterEmail}</div></td>
                      <td className="mono">{r.targetGmail}</td>
                      <td>{r.reason || 'N/A'}</td>
                      <td className="mono txt-muted">
                        {r.otpExpiresAt ? new Date(r.otpExpiresAt).toLocaleTimeString() : new Date(r.requestExpiresAt).toLocaleTimeString()}
                        {r.attemptsUsed > 0 ? ` · ${r.attemptsUsed}/${r.maxAttempts}` : ''}
                      </td>
                      <td>
                        {r.status === 'PENDING' ? (
                          <div className="gov-apr-actions">
                            <input
                              type="text"
                              className="net-search"
                              style={{ width: 110 }}
                              placeholder="Note…"
                              value={notes[r.requestId] || ''}
                              onChange={e => setNotes(prev => ({ ...prev, [r.requestId]: e.target.value }))}
                            />
                            <button className="tbl-action-btn" onClick={() => handleAccessDecision(r.requestId, 'approve')}>Approve &amp; OTP</button>
                            <button className="tbl-action-btn" style={{ color: 'var(--color-error)' }} onClick={() => handleAccessDecision(r.requestId, 'reject')}>Reject</button>
                          </div>
                        ) : (
                          <span className="txt-muted mono">{r.deliveryChannel || r.decidedByRole || r.status}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {activeElevations.length > 0 && (
              <div className="dash-card" style={{ marginTop: 14 }}>
                <div className="dash-card-head">
                  <h3>Active Temporary Elevations ({activeElevations.length})</h3>
                </div>
                <div className="intel-table-wrap">
                  <table className="intel-table">
                    <thead>
                      <tr><th>User</th><th>Verified Gmail</th><th>Granted</th><th>Expires</th><th>Action</th></tr>
                    </thead>
                    <tbody>
                      {activeElevations.map(el => (
                        <tr key={el.email}>
                          <td><div>{el.requesterName}</div><div className="mono txt-muted" style={{ fontSize: 11 }}>{el.email}</div></td>
                          <td className="mono">{el.targetGmail}</td>
                          <td className="mono txt-muted">{new Date(el.grantedAt).toLocaleTimeString()}</td>
                          <td className="mono">{new Date(el.expiresAt).toLocaleTimeString()}</td>
                          <td>
                            <button className="tbl-action-btn" style={{ color: 'var(--color-error)' }} onClick={() => handleRevokeElevation(el.email)}>
                              Revoke
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : tab === 'approvals' ? (
          <div className="gov-tab-body">
            <div className="gov-filter-bar">
              <input
                type="text"
                className="net-search"
                placeholder="Search approval ID, operation, reason…"
                value={aprSearch}
                onChange={e => setAprSearch(e.target.value)}
              />
              <select className="map-select map-select-sm" value={aprStatus} onChange={e => setAprStatus(e.target.value)}>
                <option value="ALL">All States</option>
                {['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'EXECUTED'].map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>

            <div className="intel-table-wrap">
              <table className="intel-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Status</th>
                    <th>Sensitivity</th>
                    <th>Operation</th>
                    <th>Records</th>
                    <th>Expires</th>
                    <th>Binding Digest</th>
                    <th>Controls</th>
                  </tr>
                </thead>
                <tbody>
                  {approvals.length === 0 ? (
                    <tr><td colSpan={8} className="txt-muted" style={{ textAlign: 'center', padding: 32 }}>No approval requests match the current filter.</td></tr>
                  ) : approvals.map(a => (
                    <tr key={a.approvalId}>
                      <td className="mono">{a.approvalId}</td>
                      <td><span className={`v2-verify-pill tone-${APR_TONE[a.status] || 'muted'}`}>{a.status}</span></td>
                      <td><span className={`gov-sens-pill tone-${SENS_TONE[a.sensitivity] || 'warn'}`}>{a.sensitivity}</span></td>
                      <td>{a.operation} ({String(a.format || 'pdf').toUpperCase()})</td>
                      <td className="mono">{a.recordCount}</td>
                      <td className="mono txt-muted">{a.expiresAt ? new Date(a.expiresAt).toLocaleTimeString() : 'N/A'}</td>
                      <td className="mono txt-muted" title={a.bindingDigest}>{(a.bindingDigest || '').slice(0, 10)}…</td>
                      <td>
                        {a.status === 'PENDING' ? (
                          <div className="gov-apr-actions">
                            <input
                              type="text"
                              className="net-search"
                              style={{ width: 120 }}
                              placeholder="Note…"
                              value={notes[a.approvalId] || ''}
                              onChange={e => setNotes(prev => ({ ...prev, [a.approvalId]: e.target.value }))}
                            />
                            <button className="tbl-action-btn" onClick={() => handleDecision(a.approvalId, 'approve')}>Approve</button>
                            <button className="tbl-action-btn" style={{ color: 'var(--color-error)' }} onClick={() => handleDecision(a.approvalId, 'reject')}>Reject</button>
                          </div>
                        ) : (
                          <span className="txt-muted mono">{a.decidedByRole || a.status}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : tab === 'audit' ? (
          <div className="gov-tab-body">
            <div className="gov-filter-bar">
              <input
                type="text"
                className="net-search"
                placeholder="Search event ID, request ID, tool, CrimeNo…"
                value={audSearch}
                onChange={e => setAudSearch(e.target.value)}
              />
              <select className="map-select map-select-sm" value={audSens} onChange={e => setAudSens(e.target.value)}>
                <option value="ALL">All Sensitivity</option>
                {['LOW', 'MEDIUM', 'HIGH', 'BLOCKED'].map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <select className="map-select map-select-sm" value={audOutcome} onChange={e => setAudOutcome(e.target.value)}>
                <option value="ALL">All Outcomes</option>
                {['ALLOWED', 'REQUIRE_APPROVAL', 'DENIED'].map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </div>

            <div className="intel-table-wrap">
              <table className="intel-table">
                <thead>
                  <tr>
                    <th>Seq</th>
                    <th>Timestamp</th>
                    <th>Role</th>
                    <th>Action / Tool</th>
                    <th>Sensitivity</th>
                    <th>Outcome</th>
                    <th>Result</th>
                    <th>Duration</th>
                    <th>Digest</th>
                  </tr>
                </thead>
                <tbody>
                  {events.length === 0 ? (
                    <tr><td colSpan={9} className="txt-muted" style={{ textAlign: 'center', padding: 32 }}>No tamper-evident audit events recorded yet.</td></tr>
                  ) : events.map(ev => {
                    const isExp = expandedEventId === ev.eventId;
                    return (
                      <React.Fragment key={ev.eventId}>
                        <tr
                          style={{ cursor: 'pointer' }}
                          onClick={() => setExpandedEventId(isExp ? null : ev.eventId)}
                        >
                          <td className="mono">
                            <IconChevronDown size={11} className={isExp ? 'rot' : ''} /> {ev.seq}
                          </td>
                          <td className="mono txt-muted">{new Date(ev.timestamp).toLocaleTimeString()}</td>
                          <td>{ev.actorRole}</td>
                          <td className="mono">{ev.action}{ev.toolName ? ` · ${ev.toolName}` : ''}</td>
                          <td><span className={`gov-sens-pill tone-${SENS_TONE[ev.policySensitivity] || 'muted'}`}>{ev.policySensitivity}</span></td>
                          <td>{ev.authorizationOutcome}</td>
                          <td><span className={`audit-status-pill ${ev.executionResult === 'OK' || ev.executionResult === 'EXECUTED' ? 'ok' : ev.executionResult === 'BLOCKED' ? 'err' : 'warn'}`}>{ev.executionResult}</span></td>
                          <td className="mono">{ev.durationMs} ms</td>
                          <td className="mono txt-muted" title={ev.digest}>{(ev.digest || '').slice(0, 10)}…</td>
                        </tr>
                        {isExp && (
                          <tr>
                            <td colSpan={9} className="gov-ev-detail-cell">
                              <div className="gov-ev-detail-grid mono">
                                <div><span>Event ID:</span> {ev.eventId}</div>
                                <div><span>Request ID:</span> {ev.requestId}</div>
                                <div><span>Actor Ref (SHA):</span> {ev.actorRef}</div>
                                <div><span>Prev Digest:</span> {ev.prevDigest}</div>
                                <div><span>Current Digest:</span> {ev.digest}</div>
                                <div><span>Evidence CrimeNos:</span> {ev.evidenceRefs?.length ? ev.evidenceRefs.join(', ') : 'None'}</div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="intel-table-wrap">
            <table className="intel-table">
              <thead>
                <tr>
                  <th>Verification ID</th>
                  <th>Timestamp</th>
                  <th>Status</th>
                  <th>Checked Events</th>
                  <th>Checkpoint</th>
                  <th>Broken Seq</th>
                  <th>Role</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {verifications.length === 0 ? (
                  <tr><td colSpan={8} className="txt-muted" style={{ textAlign: 'center', padding: 32 }}>Click “Verify Integrity” to run your first cryptographic chain check.</td></tr>
                ) : verifications.map(v => (
                  <tr key={v.verificationId}>
                    <td className="mono">{v.verificationId}</td>
                    <td className="mono txt-muted">{new Date(v.verifiedAt).toLocaleString()}</td>
                    <td><span className={`v2-verify-pill tone-${v.valid ? 'ok' : 'err'}`}>{v.status}</span></td>
                    <td className="mono">{v.eventCount}</td>
                    <td className="mono">{v.checkpointMatch == null ? 'N/A' : v.checkpointMatch ? 'MATCH' : 'MISMATCH'}</td>
                    <td className="mono">{v.brokenAtSeq ?? 'N/A'}</td>
                    <td>{v.checkedByRole}</td>
                    <td>{v.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
