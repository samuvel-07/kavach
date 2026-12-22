import React from 'react';

export default function EvidenceChips({ evidence, selected, onSelect }) {
  if (!evidence || evidence.length === 0) return null;
  const show = evidence.slice(0, 12);
  const more = evidence.length - show.length;
  return (
    <div className="evidence">
      {show.map((e, i) => (
        <button
          key={i}
          className={`ev-chip btn-ev ${String(selected) === String(e) ? 'active' : ''}`}
          title={`Inspect record ${e}`}
          onClick={() => onSelect?.(e)}
        >
          {e}
        </button>
      ))}
      {more > 0 && <span className="ev-more">+{more} more</span>}
    </div>
  );
}
