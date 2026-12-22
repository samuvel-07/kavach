import React, { useEffect, useState } from 'react';
import {
  IconChat, IconVoice, IconNetwork, IconMap,
  IconAnalytics, IconAudit, IconArrowRight, IconRefresh,
} from './components/ui/Icons';
import { SkeletonBlock } from './components/ui/Skeleton';

const API_BASE = '';

export default function OverviewView({
  user,
  health,
  aiStatus,
  voiceStatus,
  onCheckHealth,
  onNavigate,
  onRunQuery,
  recentQueries = [],
}) {
  const isSupervisor = /supervisor|admin/i.test(user?.role || '');
  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(isSupervisor);

  useEffect(() => {
    if (!isSupervisor) return;
    let active = true;
    setStatsLoading(true);
    fetch(`${API_BASE}/server/api/api/stats`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (active) { setStats(d); setStatsLoading(false); } })
      .catch(() => { if (active) setStatsLoading(false); });
    return () => { active = false; };
  }, [isSupervisor]);

  const firstName = (user?.name || '').split(/\s+/)[0] || 'Officer';
  const workflows = [
    { id: 'chat', title: 'AI Assistant', desc: 'Query FIR records with verified SQL and citations.', icon: IconChat, allowed: true },
    { id: 'voice', title: 'Voice Intelligence', desc: 'Hands-free audio query capture and read-aloud responses.', icon: IconVoice, allowed: true, accent: 'voice' },
    { id: 'network', title: 'Network Analysis', desc: 'Explore documented FIR co-occurrence associations.', icon: IconNetwork, allowed: true },
    { id: 'map', title: 'Geospatial Map', desc: 'Inspect density hotspots and incident records.', icon: IconMap, allowed: true },
    { id: 'dashboard', title: 'Analytics', desc: 'KPI trends, reconciliation, and CSV exports.', icon: IconAnalytics, allowed: isSupervisor },
    { id: 'audit', title: 'Audit Log', desc: 'Review user query executions and statuses.', icon: IconAudit, allowed: isSupervisor },
  ].filter(w => w.allowed);

  const summary = stats?.summary;
  const recon = stats?.statusReconciliation;

  return (
    <div className="page-body v2-scroll-page">
      <div className="v2-page-inner">
        <div className="ov-header">
          <div>
            <h1 className="ov-title">Welcome back, {firstName}</h1>
            <p className="ov-subtitle">
              KAVACH V2.0 operational workspace · Synthetic Karnataka Police FIR dataset · Read-only query governance active
            </p>
          </div>
          <button className="btn-ghost ov-refresh-btn" onClick={onCheckHealth}>
            <IconRefresh size={14} /> Refresh Health
          </button>
        </div>

        {/* Real Service Health Strip */}
        <div className="ov-health-grid">
          <div className="ov-health-card">
            <span className="ov-h-label">API Gateway</span>
            <strong className={`ov-h-val ${health.apiOnline ? 'ok' : 'err'}`}>
              {health.checked ? (health.apiOnline ? 'Online' : 'Offline') : 'Checking…'}
            </strong>
            <span className="ov-h-sub mono">{health.version || '/server/api/health'}</span>
          </div>
          <div className="ov-health-card">
            <span className="ov-h-label">AI Query Engine</span>
            <strong className={`ov-h-val ${aiStatus === 'ready' || aiStatus === 'deterministic' ? 'ok' : aiStatus === 'offline' ? 'err' : 'warn'}`}>
              {aiStatus === 'ready'
                ? `Ready (${health.activeAiProvider || 'LLM'})`
                : aiStatus === 'deterministic'
                  ? 'DB Router Active'
                  : aiStatus === 'offline'
                    ? 'Offline'
                    : 'Checking…'}
            </strong>
            <span className="ov-h-sub mono">
              {aiStatus === 'ready'
                ? (health.activeAiModel || 'Fallback provider active')
                : 'Structured retrieval operational · LLM optional'}
            </span>
          </div>
          <div className="ov-health-card">
            <span className="ov-h-label">Voice STT Service</span>
            <strong className={`ov-h-val ${voiceStatus === 'cloud_ready' || voiceStatus === 'ready' ? 'ok' : voiceStatus === 'offline' ? 'err' : 'warn'}`}>
              {voiceStatus === 'cloud_ready'
                ? 'Cloud API Ready'
                : voiceStatus === 'ready'
                  ? 'Local Engine Ready'
                  : voiceStatus === 'no_mic'
                    ? 'HTTPS / Localhost Req.'
                    : voiceStatus === 'offline'
                      ? 'Offline'
                      : 'STT Unavailable'}
            </strong>
            <span className="ov-h-sub mono">
              {voiceStatus === 'cloud_ready'
                ? `${health.activeSttProvider || 'CLOUD_STT'} · 16 kHz WAV`
                : voiceStatus === 'ready'
                  ? `${health.localVoice?.model || 'base'} · ${health.localVoice?.device || 'cpu'}/${health.localVoice?.computeType || 'int8'}`
                  : 'Configure Zia / Groq key or start local engine'}
            </span>
          </div>
          <div className="ov-health-card">
            <span className="ov-h-label">Auth Session</span>
            <strong className="ov-h-val ok">Authenticated</strong>
            <span className="ov-h-sub">{user?.role || 'Authorized'}</span>
          </div>
        </div>

        {/* Supervisor-only Real Operational Summary */}
        {isSupervisor && (
          <section className="ov-section">
            <div className="ov-sec-head">
              <h3>Live Dataset Snapshot</h3>
              {recon?.reconciled && (
                <span className="reconcile-badge ok">Reconciled: {recon.total.toLocaleString()}</span>
              )}
            </div>
            {statsLoading ? (
              <div className="ov-kpi-grid">
                {[...Array(4)].map((_, i) => (
                  <div key={i} className="kpi-pro">
                    <SkeletonBlock height={10} width="55%" />
                    <div style={{ height: 10 }} />
                    <SkeletonBlock height={24} width="45%" />
                    <div style={{ height: 8 }} />
                    <SkeletonBlock height={10} width="70%" />
                  </div>
                ))}
              </div>
            ) : summary ? (
              <div className="ov-kpi-grid">
                <div className="kpi-pro kpi-tone-amber">
                  <div className="kpi-pro-label">Total FIRs</div>
                  <div className="kpi-pro-val">{stats.total.toLocaleString()}</div>
                  <div className="kpi-pro-sub">{summary.dateRange}</div>
                </div>
                <div className="kpi-pro kpi-tone-emerald">
                  <div className="kpi-pro-label">Chargesheeted / Trial</div>
                  <div className="kpi-pro-val">{summary.chargesheetRate}%</div>
                  <div className="kpi-pro-sub">{summary.csTotal.toLocaleString()} ({summary.chargesheeted} CS · {summary.trialCount} trial)</div>
                </div>
                <div className="kpi-pro kpi-tone-cyan">
                  <div className="kpi-pro-label">Under Investigation</div>
                  <div className="kpi-pro-val">{summary.activeInv.toLocaleString()}</div>
                  <div className="kpi-pro-sub">{summary.pendingRate}% active backlog</div>
                </div>
                <div className="kpi-pro kpi-tone-slate">
                  <div className="kpi-pro-label">Closed (Undetected + False)</div>
                  <div className="kpi-pro-val">{summary.closedUnresolved.toLocaleString()}</div>
                  <div className="kpi-pro-sub">{summary.undetected} undetected · {summary.falseCount} false</div>
                </div>
              </div>
            ) : (
              <div className="ov-empty-box">Dataset snapshot unavailable. Verify API connectivity.</div>
            )}
          </section>
        )}

        {/* Modules & Quick Workflows */}
        <section className="ov-section">
          <div className="ov-sec-head">
            <h3>Available Modules</h3>
          </div>
          <div className="ov-module-grid">
            {workflows.map(wf => {
              const Icon = wf.icon;
              return (
                <button
                  key={wf.id}
                  className={`ov-module-card ${wf.accent === 'voice' ? 'accent-voice' : ''}`}
                  onClick={() => onNavigate(wf.id)}
                >
                  <div className="ov-mod-icon"><Icon size={18} /></div>
                  <div className="ov-mod-text">
                    <strong>{wf.title}</strong>
                    <span>{wf.desc}</span>
                  </div>
                  <IconArrowRight size={14} className="ov-mod-arrow" />
                </button>
              );
            })}
          </div>
        </section>

        {/* Real Recent Queries */}
        <section className="ov-section">
          <div className="ov-sec-head">
            <h3>Recent Session Queries</h3>
          </div>
          {recentQueries.length === 0 ? (
            <div className="ov-empty-box">
              No queries recorded in this browser yet. Open <strong>AI Assistant</strong> or <strong>Voice Intelligence</strong> to begin.
            </div>
          ) : (
            <div className="ov-recent-list">
              {recentQueries.slice(0, 6).map((q, idx) => (
                <button key={idx} className="ov-recent-row" onClick={() => onRunQuery(q.question)}>
                  <span className="ov-recent-q">{q.question}</span>
                  {q.intent && <span className="intent-badge">{q.intent}</span>}
                  <span className="ov-recent-time mono">
                    {q.timestamp ? new Date(q.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
