import React from 'react';

export function SkeletonBlock({ height = 16, width = '100%', radius = 6, className = '' }) {
  return (
    <div
      className={`ui-skeleton ${className}`.trim()}
      style={{ height, width, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

export function DashboardSkeleton() {
  return (
    <div className="dash-scroll" aria-label="Loading analytics dashboard">
      <div className="kpi-row-6">
        {[...Array(6)].map((_, i) => (
          <div key={i} className="kpi-pro">
            <SkeletonBlock height={10} width="60%" />
            <div style={{ height: 10 }} />
            <SkeletonBlock height={24} width="45%" />
            <div style={{ height: 8 }} />
            <SkeletonBlock height={10} width="75%" />
          </div>
        ))}
      </div>
      <div className="dash-grid-asymmetric">
        <div className="dash-card"><SkeletonBlock height={260} radius={8} /></div>
        <div className="dash-card"><SkeletonBlock height={260} radius={8} /></div>
      </div>
      <div className="dash-grid">
        <div className="dash-card"><SkeletonBlock height={240} radius={8} /></div>
        <div className="dash-card"><SkeletonBlock height={240} radius={8} /></div>
      </div>
    </div>
  );
}
