import React, { useState } from 'react';
import { IconChevronDown } from '../ui/Icons';

const STATE_META = {
  VERIFIED: { label: 'VERIFIED', tone: 'ok' },
  PARTIALLY_VERIFIED: { label: 'PARTIALLY VERIFIED', tone: 'warn' },
  INSUFFICIENT_EVIDENCE: { label: 'INSUFFICIENT EVIDENCE', tone: 'muted' },
  REQUIRES_CLARIFICATION: { label: 'REQUIRES CLARIFICATION', tone: 'muted' },
  ACCESS_RESTRICTED: { label: 'ACCESS RESTRICTED', tone: 'err' },
};

const SENS_TONE = {
  LOW: 'ok',
  MEDIUM: 'info',
  HIGH: 'warn',
  BLOCKED: 'err',
};

export default function VerificationBadge({ verification, policyDecision, auditDigest }) {
  const [open, setOpen] = useState(false);

  if (!verification && !policyDecision) return null;
  const meta = STATE_META[verification?.state] || { label: 'UNVERIFIED', tone: 'muted' };
  const sens = policyDecision?.sensitivity || null;

  return (
    <div className="gov-ver-wrap">
      <div className="gov-ver-strip">
        {verification && (
          <span className={`v2-verify-pill tone-${meta.tone}`}>{meta.label}</span>
        )}
        {sens && (
          <span className={`gov-sens-pill tone-${SENS_TONE[sens] || 'muted'}`} title="Operation sensitivity (not individual dangerousness)">
            Policy: {sens}
          </span>
        )}
        {verification?.sourceTables?.length > 0 && (
          <span className="v2-meta-chip mono">{verification.sourceTables.join(', ')}</span>
        )}
        {auditDigest && (
          <span className="gov-digest-chip mono" title={`Tamper-evident audit digest: ${auditDigest}`}>
            #{auditDigest.slice(0, 8)}
          </span>
        )}
        {verification && (
          <button
            type="button"
            className="v2-tech-toggle"
            onClick={() => setOpen(o => !o)}
            aria-expanded={open}
          >
            <IconChevronDown size={12} className={open ? 'rot' : ''} />
            Evidence Checks
          </button>
        )}
      </div>

      {open && verification && (
        <div className="gov-ver-panel">
          {verification.claims?.length > 0 && (
            <div className="gov-vp-block">
              <div className="ai-sec-label">Claim-to-Source Mapping</div>
              {verification.claims.map((c, idx) => (
                <div key={idx} className="gov-vp-row">
                  <span className="ag-tl-tool mono">{c.sourceTables?.join(', ') || c.tool}</span>
                  <span>{c.claim}</span>
                </div>
              ))}
            </div>
          )}

          {verification.numericalChecks?.length > 0 && (
            <div className="gov-vp-block">
              <div className="ai-sec-label">Deterministic Numerical Checks</div>
              {verification.numericalChecks.map((nc, idx) => (
                <div key={idx} className={`gov-vp-row ${nc.passed ? '' : 'warn'}`}>
                  <span className={`v2-verify-pill tone-${nc.passed ? 'ok' : 'warn'}`}>{nc.passed ? 'PASS' : 'CHECK'}</span>
                  <span>{nc.detail}</span>
                </div>
              ))}
            </div>
          )}

          {verification.coverage && (
            <div className="gov-vp-metrics">
              <div><span>Retrieved Rows</span><strong className="mono">{verification.coverage.retrievedRecords}</strong></div>
              <div><span>Matching Total</span><strong className="mono">{verification.coverage.totalMatchingRecords}</strong></div>
              <div><span>Cited CrimeNos</span><strong className="mono">{verification.coverage.citedEvidenceCount}</strong></div>
              <div><span>Date In Range</span><strong className="mono">{verification.coverage.hasDateCoverage ? 'Yes' : 'No'}</strong></div>
            </div>
          )}

          {verification.contradictions?.length > 0 && (
            <div className="v2-callout warn">
              <strong>Contradictions detected:</strong> {verification.contradictions.join(' ')}
            </div>
          )}
          {verification.missingData?.length > 0 && (
            <div className="v2-callout warn">
              <strong>Data gaps:</strong> {verification.missingData.join(' ')}
            </div>
          )}
          {verification.limitations?.length > 0 && (
            <div className="gov-vp-lim">
              {verification.limitations.join(' ')}
            </div>
          )}
          {verification.responsibleAiNotice?.statement && (
            <div className="gov-vp-rai">
              {verification.responsibleAiNotice.statement}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
