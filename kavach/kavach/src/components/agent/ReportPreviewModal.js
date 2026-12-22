import React, { useState } from 'react';
import { IconDownload } from '../ui/Icons';

export default function ReportPreviewModal({
  report,
  onClose,
  onExport,
  isSupervisor = false,
  onApprovalDecision,
}) {
  const [deciding, setDeciding] = useState(false);
  const [decisionNote, setDecisionNote] = useState('');
  const [approvalStatus, setApprovalStatus] = useState(report?.approvalStatus || null);

  if (!report) return null;

  const handleDecision = async (decision) => {
    if (!report.approvalId || !onApprovalDecision) return;
    setDeciding(true);
    try {
      const updated = await onApprovalDecision(report.approvalId, decision, decisionNote);
      if (updated?.status) setApprovalStatus(updated.status);
    } finally {
      setDeciding(false);
    }
  };

  return (
    <div className="cmd-backdrop" role="dialog" aria-modal="true" aria-label="Report preview" onClick={onClose}>
      <div className="ag-report-modal" onClick={e => e.stopPropagation()}>
        <div className="ag-rep-head">
          <div>
            <div className="ai-hero-kicker">Intelligence Report Preview</div>
            <h3>{report.title}</h3>
            <span className="ag-rep-meta mono">
              Scope: {report.scope || 'Active Session'} · Generated: {report.generatedAt ? new Date(report.generatedAt).toLocaleString() : 'Now'}
            </span>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="Close report preview">Close</button>
        </div>

        <div className="ag-rep-body">
          <div className="ag-rep-summary">
            <div className="ai-sec-label">Verified Executive Summary</div>
            <p>{report.summary}</p>
          </div>

          {Array.isArray(report.metrics) && report.metrics.length > 0 && (
            <div className="ag-rep-metrics">
              {report.metrics.map((m, i) => (
                <div key={i} className="ag-rep-metric-card">
                  <span>{m.label}</span>
                  <strong className="mono">{m.value}</strong>
                </div>
              ))}
            </div>
          )}

          {Array.isArray(report.findings) && report.findings.length > 0 && (
            <div className="ag-rep-section">
              <div className="ai-sec-label">Accumulated Tool Findings</div>
              <div className="ag-rep-findings">
                {report.findings.map((f, i) => (
                  <div key={i} className="ag-rep-finding-row">
                    <span className="ag-tl-tool mono">{f.tool}</span>
                    <span>{f.summary}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {Array.isArray(report.evidenceCrimeNos) && report.evidenceCrimeNos.length > 0 && (
            <div className="ag-rep-section">
              <div className="ai-sec-label">Cited Crime Numbers ({report.evidenceCrimeNos.length})</div>
              <div className="vw-ev-chips">
                {report.evidenceCrimeNos.map(cn => (
                  <span key={cn} className="v2-f-chip mono">{cn}</span>
                ))}
              </div>
            </div>
          )}

          {report.approvalRequired && (
            <div className="v2-callout warn">
              <strong>Supervisor Export Approval Gate</strong> — This preview cites {report.evidenceCrimeNos?.length || 0} record IDs.
              {approvalStatus && <span className="mono"> Status: {approvalStatus}</span>}
              {isSupervisor && report.approvalId && !approvalStatus && (
                <div className="ag-rep-apr-row">
                  <input
                    type="text"
                    className="net-search"
                    placeholder="Optional supervisor review note…"
                    value={decisionNote}
                    onChange={e => setDecisionNote(e.target.value)}
                  />
                  <button className="action-cta-btn" disabled={deciding} onClick={() => handleDecision('approve')}>Approve</button>
                  <button className="vw-btn danger" disabled={deciding} onClick={() => handleDecision('reject')}>Reject</button>
                </div>
              )}
            </div>
          )}

          {report.disclaimer && (
            <div className="ag-rep-disclaimer">{report.disclaimer}</div>
          )}
        </div>

        <div className="ag-rep-foot">
          <button type="button" className="btn-ghost" onClick={onClose}>Close Preview</button>
          {onExport && (
            <button type="button" className="action-cta-btn" onClick={onExport}>
              <IconDownload size={14} /> Export PDF / HTML
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
