import React from 'react';

export default function Badge({ children, tone = 'neutral', mono = false, className = '', title }) {
  return (
    <span
      className={`ui-badge ui-badge-${tone} ${mono ? 'mono' : ''} ${className}`.trim()}
      title={title}
    >
      {children}
    </span>
  );
}
