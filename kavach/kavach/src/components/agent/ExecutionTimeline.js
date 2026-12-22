import React, { useState } from 'react';
import { IconChevronDown } from '../ui/Icons';

const PHASE_LABELS = {
  REQUEST_RECEIVED: 'Request received',
  INTENT_IDENTIFIED: 'Intent identified',
  PERMISSIONS_VALIDATED: 'Permissions validated',
  TOOL_SELECTED: 'Tool selected',
  RECORDS_RETRIEVED: 'Records retrieved',
  CALCULATIONS_COMPLETED: 'Calculations completed',
  EVIDENCE_VERIFIED: 'Evidence verified',
  RESPONSE_PREPARED: 'Response prepared',
};

export default function ExecutionTimeline({ timeline = [], defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);

  if (!Array.isArray(timeline) || timeline.length === 0) return null;

  const totalMs = timeline[timeline.length - 1]?.atMs;

  return (
    <div className="ag-timeline-wrap">
      <button
        type="button"
        className="v2-tech-toggle ag-tl-toggle"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
      >
        <IconChevronDown size={13} className={open ? 'rot' : ''} />
        <span>Execution Timeline ({timeline.length} events)</span>
        {totalMs != null && <span className="mono ag-tl-total">{totalMs} ms</span>}
      </button>

      {open && (
        <ol className="ag-timeline" aria-label="Observable execution events">
          {timeline.map((ev, i) => (
            <li key={i} className={`ag-tl-item tone-${ev.status || 'ok'}`}>
              <span className="ag-tl-dot" aria-hidden="true" />
              <div className="ag-tl-body">
                <div className="ag-tl-top">
                  <strong className="ag-tl-phase">{PHASE_LABELS[ev.phase] || ev.phase}</strong>
                  {ev.tool && <span className="ag-tl-tool mono">{ev.tool}</span>}
                  <span className="ag-tl-time mono">
                    {ev.durationMs != null ? `${ev.durationMs} ms` : `${ev.atMs ?? 0} ms`}
                  </span>
                </div>
                <div className="ag-tl-label">{ev.label}</div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
