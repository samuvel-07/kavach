import React, { useState, useCallback, useMemo } from 'react';
import EvidenceChips from './EvidenceChips';
import ResultsTable from './ResultsTable';
import ExecutionTimeline from './components/agent/ExecutionTimeline';
import AgentChartCard from './components/agent/AgentChartCard';
import VerificationBadge from './components/agent/VerificationBadge';
import { actionLabel } from './utils/uiActionDispatcher';
import {
  IconCopy, IconCheck, IconSpeaker, IconStop, IconRefresh, IconDownload,
  IconMap, IconNetwork, IconAnalytics, IconChevronDown,
} from './components/ui/Icons';

function extractAppliedFilters(sql) {
  if (!sql || typeof sql !== 'string') return [];
  const whereMatch = sql.match(/\bWHERE\s+([\s\S]+?)(?:\bGROUP\s+BY\b|\bHAVING\b|\bORDER\s+BY\b|\bLIMIT\b|$)/i);
  if (!whereMatch) return [];
  return whereMatch[1]
    .split(/\bAND\b/i)
    .map(p => p.trim())
    .filter(Boolean)
    .slice(0, 6);
}

function getVerificationState(msg) {
  if (msg.error) return { label: 'Failed', tone: 'err' };
  if (msg.code === 'EMPTY_RESULTS') return { label: 'No Matching Rows', tone: 'muted' };
  if (msg.degraded) return { label: 'Fallback Summary', tone: 'warn' };
  if (msg.sql && msg.rowCount > 0) return { label: 'Verified from ZCQL', tone: 'ok' };
  if (msg.intent === 'UNSUPPORTED_REQUEST') return { label: 'Read-Only Policy', tone: 'warn' };
  if (msg.intent === 'CLARIFICATION_REQUIRED') return { label: 'Needs Clarification', tone: 'muted' };
  return { label: 'Conversational', tone: 'info' };
}

function SpeakButton({ text }) {
  const [speaking, setSpeaking] = useState(false);

  const speak = useCallback(() => {
    if (!('speechSynthesis' in window) || !text) return;
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const knChars = (text.match(/[\u0C80-\u0CFF]/g) || []).length;
    u.lang = knChars > text.length * 0.15 ? 'kn-IN' : 'en-IN';
    u.rate = 0.96;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  }, [text, speaking]);

  if (!('speechSynthesis' in window)) return null;

  return (
    <button
      className={`v2-icon-action ${speaking ? 'speaking' : ''}`}
      onClick={speak}
      title={speaking ? 'Stop reading' : 'Read aloud'}
      aria-label={speaking ? 'Stop reading answer' : 'Read answer aloud'}
    >
      {speaking ? <IconStop size={13} /> : <IconSpeaker size={13} />}
    </button>
  );
}

function FormattedText({ text }) {
  if (!text) return null;
  const parts = String(text).split('**');
  return (
    <>
      {parts.map((part, i) => (
        i % 2 === 1 ? <strong key={i}>{part}</strong> : <span key={i}>{part}</span>
      ))}
    </>
  );
}

export default function MessageCard({
  msg,
  onRetry,
  onSend,
  onAction,
  onDispatchUiAction,
  onExport,
  showTraceByDefault = true,
  isSupervisor = false,
}) {
  const [copied, setCopied] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [selectedCrimeNo, setSelectedCrimeNo] = useState(null);

  const appliedFilters = useMemo(() => extractAppliedFilters(msg.sql), [msg.sql]);
  const verify = useMemo(() => getVerificationState(msg), [msg]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(msg.answer || msg.error || '').catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  if (msg.role === 'user') {
    return (
      <div className="v2-msg user" role="listitem">
        <div className="v2-msg-bubble">{msg.text}</div>
      </div>
    );
  }

  if (msg.loading) {
    return (
      <div className="v2-msg assistant" role="listitem">
        <div className="v2-msg-avatar">K</div>
        <div className="v2-resp-card loading">
          <div className="thinking" aria-label="Processing query">
            <div className="think-dot" /><div className="think-dot" /><div className="think-dot" />
          </div>
          <span className="v2-loading-lbl">Classifying intent &amp; executing governed pipeline…</span>
        </div>
      </div>
    );
  }

  if (msg.error) {
    return (
      <div className="v2-msg assistant" role="listitem">
        <div className="v2-msg-avatar err">K</div>
        <div className="v2-resp-card error">
          <div className="v2-resp-top">
            {msg.code && <span className="error-code-pill">{msg.code}</span>}
            {msg.requestId && <span className="trace-id">{msg.requestId}</span>}
            {msg.trace?.timings?.totalMs != null && (
              <span className="trace-timings">{msg.trace.timings.totalMs} ms</span>
            )}
          </div>
          <div className="error-text">{msg.error}</div>
          {(msg.detail || msg.traceSql) && (
            <div className="v2-tech-wrap">
              <button className="v2-tech-toggle" onClick={() => setDetailsOpen(o => !o)}>
                <IconChevronDown size={13} className={detailsOpen ? 'rot' : ''} />
                Technical details
              </button>
              {detailsOpen && (
                <div className="v2-tech-body">
                  {msg.traceSql && <pre className="sql-code">{msg.traceSql}</pre>}
                  {msg.detail && <div className="v2-detail-line mono">{msg.detail}</div>}
                </div>
              )}
            </div>
          )}
          <div className="v2-resp-actions">
            {onRetry && (
              <button className="btn-ghost v2-act-btn" onClick={onRetry}>
                <IconRefresh size={13} /> Retry
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const rows = Array.isArray(msg.rows) ? msg.rows : [];
  const hasGeo = rows.some(r => r.latitude != null || r.DistrictName);
  const hasAccused = rows.some(r => r.AccusedName);
  const isDataResult = Boolean(msg.sql) && rows.length > 0;
  const selectedRow = selectedCrimeNo
    ? rows.find(r => String(r.CrimeNo || r.CaseMasterID) === String(selectedCrimeNo))
    : null;

  const t = msg.trace?.timings;
  const sourceLabel = msg.trace?.querySource === 'deterministic_planner'
    ? 'Structured Plan'
    : msg.trace?.querySource === 'llm_zcql'
      ? 'LLM ZCQL'
      : 'Router';

  const primaryActionLabel = msg.action?.type === 'navigate'
    ? `Open ${msg.action.page === 'map' ? 'Geospatial Map' : msg.action.page === 'network' ? 'Network View' : msg.action.page}`
    : msg.action?.type === 'export_pdf'
      ? 'Generate Report'
      : null;

  return (
    <div className="v2-msg assistant" role="listitem">
      <div className="v2-msg-avatar">K</div>
      <div className="v2-resp-card">
        {/* Header Metadata */}
        <div className="v2-resp-top">
          <span className={`v2-verify-pill tone-${verify.tone}`}>{verify.label}</span>
          {msg.intent && <span className="intent-badge">{msg.intent}</span>}
          <span className="v2-meta-chip">{sourceLabel}</span>
          {msg.selfCorrected && <span className="trace-warn">self-corrected</span>}
          {t?.totalMs != null && <span className="mono v2-dur">{t.totalMs} ms</span>}
          <div className="v2-top-tools">
            <button className="v2-icon-action" onClick={handleCopy} title="Copy answer" aria-label="Copy answer">
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
            </button>
            <SpeakButton text={msg.answer} />
          </div>
        </div>

        {/* Answer */}
        <div className="v2-answer-text">
          <FormattedText text={msg.answer} />
        </div>

        {/* Stage 05 Evidence Verification & Policy Badge (zero fabricated percentages) */}
        <VerificationBadge
          verification={msg.verification}
          policyDecision={msg.policyDecision}
          auditDigest={msg.auditDigest}
        />

        {/* Inline Chart (RENDER_CHART payload) */}
        {msg.chart && <AgentChartCard chart={msg.chart} />}

        {/* Approval Request Status */}
        {msg.approvalRequest && (
          <div className="v2-callout warn">
            <strong>HITL Approval Logged:</strong> <span className="mono">{msg.approvalRequest.approvalId}</span> · Status: <strong>{msg.approvalRequest.status}</strong> ({msg.approvalRequest.recordCount} record(s), {String(msg.approvalRequest.format || 'pdf').toUpperCase()})
          </div>
        )}

        {/* Applied Filters */}
        {appliedFilters.length > 0 && (
          <div className="v2-filters-row">
            <span className="v2-f-label">Filters:</span>
            {appliedFilters.map((f, i) => (
              <span key={i} className="v2-f-chip mono">{f}</span>
            ))}
          </div>
        )}

        {/* Deterministic Insights (only real computed ones) */}
        {Array.isArray(msg.insights) && msg.insights.length > 0 && (
          <div className="v2-insights-row">
            {msg.insights.map((ins, i) => (
              <div key={i} className="v2-ins-card">
                <strong>{ins.title}</strong>
                <span>{ins.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* Expandable Evidence Section */}
        {Array.isArray(msg.evidence) && msg.evidence.length > 0 && (() => {
          const totalEv = msg.evidenceTotal || msg.rowCount || msg.evidence.length;
          const isTruncated = totalEv > msg.evidence.length;
          return (
            <div className="v2-ev-section">
              <div className="v2-ev-head-row">
                <button className="v2-tech-toggle" onClick={() => setEvidenceOpen(o => !o)}>
                  <IconChevronDown size={13} className={evidenceOpen ? 'rot' : ''} />
                  {isTruncated
                    ? `Showing ${msg.evidence.length} of ${totalEv} supporting records`
                    : `Supporting Evidence (${msg.evidence.length} record IDs)`}
                </button>
                {isTruncated && msg.question && totalEv <= 100 && (
                  <button
                    type="button"
                    className="tbl-action-btn"
                    onClick={() => onSend?.(msg.question, { limit: Math.min(100, totalEv) })}
                  >
                    Show All ({totalEv})
                  </button>
                )}
              </div>
              {evidenceOpen && (
                <div className="v2-ev-body">
                  <EvidenceChips
                    evidence={msg.evidence}
                    selected={selectedCrimeNo}
                    onSelect={(id) => setSelectedCrimeNo(prev => (prev === id ? null : id))}
                  />
                  {selectedCrimeNo && (
                    <div className="v2-ev-detail">
                      <div className="v2-ev-det-head">
                        <strong className="mono">{selectedCrimeNo}</strong>
                        <button
                          className="tbl-action-btn"
                          onClick={() => onSend?.(`Show all details of the case with CrimeNo ${selectedCrimeNo}`)}
                        >
                          Query Full Record
                        </button>
                      </div>
                      {selectedRow ? (
                        <div className="v2-ev-kv">
                          {Object.entries(selectedRow)
                            .filter(([, v]) => v != null && v !== '')
                            .slice(0, 8)
                            .map(([k, v]) => (
                              <div key={k}><span>{k}</span><strong className="mono">{String(v)}</strong></div>
                            ))}
                        </div>
                      ) : (
                        <span className="txt-muted">Click “Query Full Record” to fetch database columns for this CrimeNo.</span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
        {msg.retrievalStatus && !msg.error && (
          <div className="v2-retrieval-note">{msg.retrievalStatus}</div>
        )}

        {/* Contextual Actions (strictly allowlisted UI actions + valid links) */}
        <div className="v2-resp-actions">
          {Array.isArray(msg.uiActions) && msg.uiActions
            .filter(a => a.type !== 'RENDER_CHART')
            .map((act, idx) => (
              <button
                key={`${act.type}-${idx}`}
                className={idx === 0 ? 'action-cta-btn' : 'btn-ghost v2-act-btn'}
                onClick={() => onDispatchUiAction ? onDispatchUiAction(act) : onAction?.(act)}
              >
                {actionLabel(act)}
              </button>
            ))}
          {(!msg.uiActions || msg.uiActions.length === 0) && primaryActionLabel && onAction && (
            <button className="action-cta-btn" onClick={() => onAction(msg.action)}>
              {primaryActionLabel}
            </button>
          )}
          {hasGeo && !(msg.uiActions || []).some(a => a.type === 'APPLY_MAP_FILTERS' || a.type === 'OPEN_MAP') && (
            <button className="btn-ghost v2-act-btn" onClick={() => onAction?.({ type: 'navigate', page: 'map' })}>
              <IconMap size={13} /> Open in Map
            </button>
          )}
          {hasAccused && (
            <button className="btn-ghost v2-act-btn" onClick={() => onAction?.({ type: 'navigate', page: 'network' })}>
              <IconNetwork size={13} /> Open in Network
            </button>
          )}
          {isSupervisor && msg.intent === 'ANALYTICS' && !(msg.uiActions || []).some(a => a.type === 'OPEN_DASHBOARD' || a.type === 'APPLY_DASHBOARD_FILTERS') && (
            <button className="btn-ghost v2-act-btn" onClick={() => onAction?.({ type: 'navigate', page: 'dashboard' })}>
              <IconAnalytics size={13} /> Open Analytics
            </button>
          )}
          {isDataResult && onExport && (
            <button className="btn-ghost v2-act-btn" onClick={onExport}>
              <IconDownload size={13} /> Generate Report
            </button>
          )}
          {msg.sql && (
            <button className="v2-tech-toggle right" onClick={() => setDetailsOpen(o => !o)}>
              <IconChevronDown size={13} className={detailsOpen ? 'rot' : ''} />
              Technical Details
            </button>
          )}
        </div>

        {/* Expandable Observable Execution Timeline (no chain-of-thought) */}
        <ExecutionTimeline timeline={msg.timeline} />

        {/* Trace & Technical Details */}
        {(showTraceByDefault && msg.requestId) && (
          <div className="trace-strip">
            <span className="trace-id">{msg.requestId}</span>
            {t && (
              <span className="trace-timings">
                {[
                  t.classifyMs != null && `cls ${t.classifyMs}ms`,
                  t.planMs != null && `plan ${t.planMs}ms`,
                  t.sqlExecMs != null && `db ${t.sqlExecMs}ms`,
                  t.answerMs != null && `ans ${t.answerMs}ms`,
                ].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>
        )}

        {detailsOpen && (
          <div className="v2-tech-body">
            {msg.sql && <pre className="sql-code">{msg.sql}</pre>}
            {rows.length > 0 && <ResultsTable rows={rows} rowCount={msg.rowCount} />}
          </div>
        )}
      </div>
    </div>
  );
}
