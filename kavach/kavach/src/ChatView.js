import React, { useRef, useEffect } from 'react';
import MessageCard from './MessageCard';
import Composer from './Composer';
import {
  IconVoice, IconMap, IconNetwork, IconAnalytics, IconArrowRight, IconDownload,
} from './components/ui/Icons';

const SUGGESTED_QUERIES = [
  'How many robbery cases were registered in 2025?',
  'Which accused persons appear in more than one case?',
  'Show chain snatching cases in Bengaluru City',
  'Which district has the most cases?',
  'Show murder cases under investigation',
  'What is the average age of accused persons?',
];

export default function ChatView({
  user,
  messages,
  input,
  setInput,
  onSend,
  onStop,
  loading,
  language,
  setLanguage,
  onRetry,
  onAction,
  onDispatchUiAction,
  onExport,
  recentQueries = [],
  showTraceByDefault = true,
  isSupervisor = false,
}) {
  const scrollRef = useRef(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const isEmpty = messages.length === 0;
  const firstName = (user?.name || '').split(/\s+/)[0] || 'Officer';

  const workflows = [
    { label: 'Inspect Hotspots', desc: 'Open Geospatial Map density view', page: 'map', icon: IconMap, show: true },
    { label: 'Review Associations', desc: 'Open documented co-occurrence graph', page: 'network', icon: IconNetwork, show: true },
    { label: 'Operational Analytics', desc: 'KPI trends & reconciliation ledger', page: 'dashboard', icon: IconAnalytics, show: isSupervisor },
  ].filter(w => w.show);

  return (
    <div className="page-body ai-page">
      <div className="ai-scroll" ref={scrollRef} role="list" aria-label="Conversation messages">
        {isEmpty ? (
          <div className="ai-landing">
            <div className="ai-hero">
              <div className="ai-hero-kicker">KAVACH V2.0 · Read-Only Governed Assistant</div>
              <h1 className="ai-hero-title">Good to see you, {firstName}.</h1>
              <p className="ai-hero-sub">
                Ask questions over the synthetic Karnataka Police FIR database in English or Kannada.
                Every data response includes its executed ZCQL query, applied filters, verification state, and execution latency.
              </p>
            </div>

            <button
              className="ai-voice-entry"
              onClick={() => onAction?.({ type: 'navigate', page: 'voice' })}
            >
              <span className="ai-ve-icon"><IconVoice size={18} /></span>
              <span className="ai-ve-text">
                <strong>Launch Voice Intelligence</strong>
                <span>Hands-free live streaming &amp; auto-stop voice search (EN / ಕನ್ನಡ)</span>
              </span>
              <IconArrowRight size={15} className="ai-ve-arrow" />
            </button>

            <section className="ai-section">
              <div className="ai-sec-label">Suggested Queries</div>
              <div className="ai-query-grid">
                {SUGGESTED_QUERIES.map((q, idx) => (
                  <button
                    key={idx}
                    className="ai-query-card"
                    onClick={() => onSend(q)}
                    disabled={loading}
                  >
                    <span>{q}</span>
                    <IconArrowRight size={13} />
                  </button>
                ))}
              </div>
            </section>

            <div className="ai-bottom-split">
              <section className="ai-section">
                <div className="ai-sec-label">Analytical Workflows</div>
                <div className="ai-wf-list">
                  {workflows.map(wf => {
                    const Icon = wf.icon;
                    return (
                      <button
                        key={wf.page}
                        className="ai-wf-row"
                        onClick={() => onAction?.({ type: 'navigate', page: wf.page })}
                      >
                        <span className="ai-wf-icon"><Icon size={15} /></span>
                        <span className="ai-wf-copy">
                          <strong>{wf.label}</strong>
                          <span>{wf.desc}</span>
                        </span>
                        <IconArrowRight size={13} />
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="ai-section">
                <div className="ai-sec-label">Recent Conversations</div>
                {recentQueries.length === 0 ? (
                  <div className="ai-recent-empty">
                    No prior queries stored in this browser yet.
                  </div>
                ) : (
                  <div className="ai-wf-list">
                    {recentQueries.slice(0, 4).map((r, i) => (
                      <button key={i} className="ai-recent-item" onClick={() => onSend(r.question)}>
                        <span className="ai-ri-text">{r.question}</span>
                        <span className="ai-ri-meta mono">
                          {r.timestamp ? new Date(r.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : (
          <div className="ai-thread">
            <div className="ai-thread-bar">
              <span>{messages.filter(m => m.role === 'user').length} prompt(s) in active session</span>
              <button className="btn-ghost ai-thread-export" onClick={onExport}>
                <IconDownload size={13} /> Export Conversation
              </button>
            </div>
            {messages.map((msg, i) => (
              <MessageCard
                key={i}
                msg={msg}
                onRetry={msg.error && msg.retryable !== false ? () => onRetry(i) : undefined}
                onSend={onSend}
                onAction={onAction}
                onDispatchUiAction={onDispatchUiAction}
                onExport={onExport}
                chatLoading={loading}
                showTraceByDefault={showTraceByDefault}
                isSupervisor={isSupervisor}
              />
            ))}
          </div>
        )}
      </div>

      <Composer
        value={input}
        onChange={setInput}
        onSend={(overrideText) => onSend(typeof overrideText === 'string' ? overrideText : input)}
        onStop={onStop}
        loading={loading}
        language={language}
        onLang={setLanguage}
      />
    </div>
  );
}
