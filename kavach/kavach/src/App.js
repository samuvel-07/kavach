import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import './styles/tokens.css';
import './theme.css';
import './styles/v2.css';
import './styles/voice.css';

import Sidebar, { NAV_SECTIONS } from './Sidebar';
import TopBar from './TopBar';
import OverviewView from './OverviewView';
import ChatView from './ChatView';
import VoiceView from './VoiceView';
import NetworkView from './NetworkView';
import MapView from './MapView';
import DashboardView from './DashboardView';
import AiOpsView from './AiOpsView';
import GovernanceView from './GovernanceView';
import AuditView from './AuditView';
import SettingsView from './SettingsView';
import AccessRequestPanel from './components/auth/AccessRequestPanel';
import CommandPalette from './components/ui/CommandPalette';
import ReportPreviewModal from './components/agent/ReportPreviewModal';
import { IconShield } from './components/ui/Icons';
import { dispatchUiAction } from './utils/uiActionDispatcher';
import { useSettings } from './hooks/useSettings';
import { useHealth } from './hooks/useHealth';

const API_BASE = '';
const RECENT_KEY = 'kavach_v2_recent_queries';
const COLLAPSED_KEY = 'kavach_v2_sidebar_collapsed';
const SESSION_KEY = 'kavach_v2_agent_session_id';

function getOrCreateSessionId() {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing && /^[A-Za-z0-9_-]{6,64}$/.test(existing)) return existing;
    const id = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch (_) {
    return `sess_${Date.now().toString(36)}`;
  }
}

function Toast({ text }) {
  return <div className="toast" role="status">{text}</div>;
}

function LoginGate() {
  return (
    <div className="login-gate">
      <div className="login-card">
        <div className="login-brand">
          <div className="v2-login-logo"><IconShield size={26} /></div>
          <h1>KAVACH <span>V2.0</span></h1>
          <p>Voice-First Crime Intelligence Platform</p>
        </div>
        <div className="login-body">
          <h2>Authorized Access Only</h2>
          <p>Karnataka State Police | Governed Intelligence Workspace</p>
          <p className="login-sub">
            Sign in with your authorized department credentials to access read-only FIR analytics, geospatial hotspots, and association intelligence.
          </p>
          <a href="/__catalyst/auth/login" className="login-btn">
            Sign in with Zoho
          </a>
          <div className="login-footer">
            Protected by Zoho Catalyst Authentication
          </div>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const { settings, updateSetting } = useSettings();
  const { health, aiStatus, voiceStatus, checkHealth } = useHealth(60000);

  const [authState, setAuthState] = useState('loading');
  const [user, setUser] = useState(null);
  const [page, setPage] = useState('overview');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [language, setLanguage] = useState(settings.defaultLanguage || 'en');
  const [toast, setToast] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sessionId] = useState(getOrCreateSessionId);
  const [mapPreset, setMapPreset] = useState(null);
  const [dashboardPreset, setDashboardPreset] = useState(null);
  const [reportPreview, setReportPreview] = useState(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch (_) { return false; }
  });

  const [recentQueries, setRecentQueries] = useState(() => {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  });

  const abortRef = useRef(null);

  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, sidebarCollapsed ? 'true' : 'false'); } catch (_) {}
  }, [sidebarCollapsed]);

  useEffect(() => {
    setLanguage(settings.defaultLanguage || 'en');
  }, [settings.defaultLanguage]);

  const refreshMe = useCallback(async () => {
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/me`, { cache: 'no-store' });
      if (resp.ok) {
        const data = await resp.json();
        setUser(data);
        setAuthState('authenticated');
        return data;
      }
      setAuthState('unauthenticated');
      return null;
    } catch (_) {
      setAuthState('unauthenticated');
      return null;
    }
  }, []);

  useEffect(() => {
    refreshMe();
  }, [refreshMe]);

  const switchDemoPersona = useCallback(async (persona) => {
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/demo/persona`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ persona }),
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        setToast(d.error || 'Persona switch denied.');
        setTimeout(() => setToast(null), 2600);
        return;
      }
      const nextUser = await refreshMe();
      setToast(persona === 'lokesh' ? 'Previewing as Lokesh (Restricted Role)' : 'Returned to Supervisor mode');
      setTimeout(() => setToast(null), 2600);
      if (persona === 'lokesh' && nextUser && !nextUser.isSupervisor) {
        setPage(p => (['dashboard', 'aiops', 'governance', 'audit'].includes(p) ? 'overview' : p));
      }
    } catch (_) {
      setToast('Failed to switch preview persona');
      setTimeout(() => setToast(null), 2600);
    }
  }, [refreshMe]);

  // Global Ctrl+K / Cmd+K command palette shortcut
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showToast = useCallback((text) => {
    setToast(text);
    setTimeout(() => setToast(null), 2600);
  }, []);

  const pushRecent = useCallback((question, intent = null) => {
    setRecentQueries(prev => {
      const deduped = prev.filter(r => r.question !== question);
      const next = [{ question, intent, timestamp: new Date().toISOString() }, ...deduped].slice(0, 12);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (_) {}
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setRecentQueries([]);
    try { localStorage.removeItem(RECENT_KEY); } catch (_) {}
    showToast('Local session history cleared');
  }, [showToast]);

  const handleNav = useCallback((id) => {
    setPage(id);
    setNavOpen(false);
  }, []);

  const handleStop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setLoading(false);
    setMessages(prev => {
      const next = [...prev];
      if (next.length && next[next.length - 1].loading) {
        next[next.length - 1] = {
          role: 'assistant',
          code: 'CANCELLED',
          error: 'Generation stopped by user.',
          retryable: true,
          question: next.length >= 2 ? next[next.length - 2].text : '',
        };
      }
      return next;
    });
  }, []);

  const doSend = useCallback(async (text, opts = {}) => {
    const q = (typeof text === 'string' ? text : input).trim();
    if (!q || loading) return;
    setInput('');
    setLoading(true);
    setPage('chat');

    const history = messages
      .filter(m => m.role === 'assistant' && m.sql)
      .slice(-6)
      .map(m => ({ question: m.question, sql: m.sql }));

    setMessages(prev => [
      ...prev,
      { role: 'user', text: q },
      { role: 'assistant', loading: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const bodyPayload = { question: q, history, language, sessionId };
      if (opts && Number.isFinite(Number(opts.limit))) bodyPayload.limit = Number(opts.limit);
      const resp = await fetch(`${API_BASE}/server/api/api/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });
      const data = await resp.json().catch(() => ({}));

      if (resp.status === 401) {
        setAuthState('unauthenticated');
      }

      pushRecent(q, data.intent || data.trace?.intent || null);

      setMessages(prev => {
        const next = [...prev];
        if (!resp.ok) {
          next[next.length - 1] = {
            role: 'assistant',
            code: data.code || `HTTP_${resp.status}`,
            error: data.error || `Server error ${resp.status}`,
            detail: data.detail,
            retryable: data.retryable !== false,
            requestId: data.requestId || data.trace?.requestId,
            traceSql: data.trace?.sql || data.trace?.rawSQL,
            trace: data.trace || null,
            question: q,
          };
        } else {
          next[next.length - 1] = {
            role: 'assistant',
            question: q,
            answer: data.answer,
            code: data.code || null,
            intent: data.intent || data.trace?.intent || null,
            action: data.action || null,
            uiActions: Array.isArray(data.uiActions) ? data.uiActions : [],
            chart: data.chart || null,
            reportPreview: data.reportPreview || null,
            approvalRequest: data.approvalRequest || null,
            toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
            timeline: Array.isArray(data.timeline) ? data.timeline : [],
            verification: data.verification || null,
            policyDecision: data.policyDecision || null,
            auditEventId: data.auditEventId || null,
            auditDigest: data.auditDigest || null,
            degraded: Boolean(data.degraded),
            sql: data.sql,
            rows: data.rows,
            rowCount: data.rowCount,
            evidence: data.evidence,
            evidenceTotal: data.evidenceTotal,
            evidenceTruncated: data.evidenceTruncated,
            retrievalStatus: data.retrievalStatus || null,
            insights: data.insights,
            requestId: data.requestId || data.trace?.requestId,
            trace: data.trace || null,
            selfCorrected: data.trace?.selfCorrected || false,
          };
        }
        return next;
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setMessages(prev => {
        const next = [...prev];
        next[next.length - 1] = {
          role: 'assistant',
          code: 'NETWORK_ERROR',
          error: 'Network interruption · check your connection or local server.',
          retryable: true,
          question: q,
        };
        return next;
      });
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  }, [input, loading, messages, language, sessionId, pushRecent]);

  const handleRetry = useCallback((idx) => {
    const msg = messages[idx];
    if (!msg?.question) return;
    setMessages(prev => prev.filter((_, i) => i !== idx));
    doSend(msg.question);
  }, [messages, doSend]);

  const doExport = useCallback(async () => {
    if (messages.length === 0) {
      showToast('No conversation history to export');
      return;
    }
    showToast('Generating report…');
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/export-pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, title: 'KAVACH V2.0 Intelligence Report' }),
      });
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('application/pdf')) {
        const blob = await resp.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'KAVACH-report.pdf';
        a.click();
        window.URL.revokeObjectURL(url);
      } else if (resp.ok) {
        const html = await resp.text();
        const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'KAVACH-report.html';
        a.click();
        window.URL.revokeObjectURL(url);
        showToast('Downloaded printable HTML report');
      } else {
        const errData = await resp.json().catch(() => ({}));
        showToast(errData.error || 'Export failed');
      }
    } catch (_) {
      showToast('Export failed');
    }
  }, [messages, showToast]);

  const isSupervisor = Boolean(user?.isSupervisor) || /supervisor|admin/i.test(user?.role || '');

  const handleDispatchUiAction = useCallback((uiAction) => {
    const res = dispatchUiAction(uiAction, {
      navigate: handleNav,
      setMapPreset,
      setDashboardPreset,
      onOpenReportPreview: setReportPreview,
      onShowEvidence: ({ crimeNos, title }) => {
        if (crimeNos?.length) showToast(`${title}: ${crimeNos.slice(0, 3).join(', ')}`);
      },
      onChart: () => showToast('Chart rendered inline'),
      isSupervisor,
      showToast,
    });
    if (!res.ok && res.reason && res.reason !== 'FORBIDDEN') {
      showToast(`Action blocked: ${res.reason}`);
    }
    return res;
  }, [handleNav, isSupervisor, showToast]);

  const handleApprovalDecision = useCallback(async (approvalId, decision, note) => {
    const resp = await fetch(`${API_BASE}/server/api/api/agent/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId, decision, note }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.approval) {
      showToast(`Approval ${data.approval.status.toLowerCase()}`);
      return data.approval;
    }
    showToast(data.error || 'Approval update failed');
    return null;
  }, [showToast]);

  const handleAction = useCallback((action) => {
    if (!action) return;
    if (action.type === 'navigate' && action.page) {
      handleNav(action.page);
    } else if (action.type === 'export_pdf') {
      doExport();
    } else if (action.type === 'report_preview' && action.payload) {
      setReportPreview(action.payload);
    } else if (action.payload) {
      handleDispatchUiAction(action);
    }
  }, [handleNav, doExport, handleDispatchUiAction]);

  const permittedNavFlat = useMemo(() => {
    const out = [];
    NAV_SECTIONS.forEach(sec => {
      sec.items.forEach(item => {
        if (item.supervisorOnly && user?.pages && !user.pages.includes(item.id)) return;
        out.push({ id: item.id, label: item.label, section: sec.title });
      });
    });
    return out;
  }, [user]);

  const currentMeta = useMemo(() => {
    for (const sec of NAV_SECTIONS) {
      const hit = sec.items.find(i => i.id === page);
      if (hit) return { sectionTitle: sec.title, pageLabel: hit.label };
    }
    return { sectionTitle: 'Workspace', pageLabel: 'Overview' };
  }, [page]);

  if (authState === 'loading') {
    return (
      <div className="login-gate">
        <div className="login-card">
          <div className="login-brand">
            <div className="v2-login-logo"><IconShield size={24} /></div>
            <h1>KAVACH <span>V2.0</span></h1>
            <p>Crime Intelligence Platform</p>
          </div>
          <div className="login-body">
            <div className="thinking" aria-label="Authenticating">
              <div className="think-dot" /><div className="think-dot" /><div className="think-dot" />
            </div>
            <p>Verifying department session…</p>
          </div>
        </div>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return <LoginGate />;
  }

  const lastAssistantMsg = [...messages].reverse().find(m => m.role === 'assistant' && !m.loading && !m.error);
  const chatRows = lastAssistantMsg?.rows || null;

  return (
    <div className="app-shell">
      {navOpen && <div className="sidebar-overlay" onClick={() => setNavOpen(false)} />}
      <Sidebar
        active={page}
        onNav={handleNav}
        allowedPages={user?.pages}
        open={navOpen}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
        onNavClick={() => setNavOpen(false)}
        user={user}
      />

      <div className="main-area">
        <TopBar
          sectionTitle={currentMeta.sectionTitle}
          pageLabel={currentMeta.pageLabel}
          onOpenNav={() => setNavOpen(o => !o)}
          onOpenPalette={() => setPaletteOpen(true)}
          aiStatus={aiStatus}
          voiceStatus={voiceStatus}
          user={user}
          onExport={doExport}
          canExport={messages.length > 0}
          onExitDemoPreview={() => switchDemoPersona('supervisor')}
        />

        {page === 'overview' ? (
          <OverviewView
            user={user}
            health={health}
            aiStatus={aiStatus}
            voiceStatus={voiceStatus}
            onCheckHealth={checkHealth}
            onNavigate={handleNav}
            onRunQuery={(q) => doSend(q)}
            recentQueries={recentQueries}
          />
        ) : page === 'chat' ? (
          <ChatView
            user={user}
            messages={messages}
            input={input}
            setInput={setInput}
            onSend={doSend}
            onStop={handleStop}
            loading={loading}
            language={language}
            setLanguage={setLanguage}
            onRetry={handleRetry}
            onAction={handleAction}
            onDispatchUiAction={handleDispatchUiAction}
            onExport={doExport}
            recentQueries={recentQueries}
            showTraceByDefault={settings.showTraceByDefault}
            isSupervisor={isSupervisor}
          />
        ) : page === 'voice' ? (
          <VoiceView
            language={language}
            setLanguage={setLanguage}
            voiceStatus={voiceStatus}
            autoSpeak={settings.autoReadAloud}
            reducedMotion={settings.reducedMotion}
            sessionId={sessionId}
            onDispatchUiAction={handleDispatchUiAction}
            onOpenChatWithQuery={(q) => doSend(q)}
          />
        ) : page === 'network' ? (
          <NetworkView
            chatRows={chatRows}
            onAskCase={(crimeNo) => doSend(`Show all details of the case with CrimeNo ${crimeNo}`)}
          />
        ) : page === 'map' ? (
          <MapView
            presetFilters={mapPreset}
            onAskCase={(crimeNo) => doSend(`Show all details of the case with CrimeNo ${crimeNo}`)}
          />
        ) : page === 'dashboard' ? (
          isSupervisor ? (
            <DashboardView
              presetFilters={dashboardPreset}
              onAskCase={(crimeNo) => doSend(`Show all details of the case with CrimeNo ${crimeNo}`)}
            />
          ) : (
            <AccessRequestPanel
              user={user}
              lockedModuleName="Analytics"
              onRefreshUser={refreshMe}
              onExitDemoPreview={user?.baseIsSupervisor ? () => switchDemoPersona('supervisor') : undefined}
            />
          )
        ) : page === 'aiops' ? (
          isSupervisor ? <AiOpsView /> : (
            <AccessRequestPanel
              user={user}
              lockedModuleName="AI Operations"
              onRefreshUser={refreshMe}
              onExitDemoPreview={user?.baseIsSupervisor ? () => switchDemoPersona('supervisor') : undefined}
            />
          )
        ) : page === 'governance' ? (
          isSupervisor ? <GovernanceView /> : (
            <AccessRequestPanel
              user={user}
              lockedModuleName="Governance"
              onRefreshUser={refreshMe}
              onExitDemoPreview={user?.baseIsSupervisor ? () => switchDemoPersona('supervisor') : undefined}
            />
          )
        ) : page === 'audit' ? (
          isSupervisor ? <AuditView /> : (
            <AccessRequestPanel
              user={user}
              lockedModuleName="Audit Log"
              onRefreshUser={refreshMe}
              onExitDemoPreview={user?.baseIsSupervisor ? () => switchDemoPersona('supervisor') : undefined}
            />
          )
        ) : (
          <SettingsView
            settings={settings}
            updateSetting={updateSetting}
            user={user}
            health={health}
            onCheckHealth={checkHealth}
            onClearHistory={clearHistory}
            historyCount={recentQueries.length}
            onRefreshUser={refreshMe}
            onSwitchDemoPersona={switchDemoPersona}
          />
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        navItems={permittedNavFlat}
        onNavigate={handleNav}
        onRunQuery={(q) => doSend(q)}
        onExport={doExport}
        onToggleSidebar={() => setSidebarCollapsed(c => !c)}
        recentQueries={recentQueries}
      />

      <ReportPreviewModal
        report={reportPreview}
        onClose={() => setReportPreview(null)}
        onExport={doExport}
        isSupervisor={isSupervisor}
        onApprovalDecision={handleApprovalDecision}
      />

      {toast && <Toast text={toast} />}
    </div>
  );
}
