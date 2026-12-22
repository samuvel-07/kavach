import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ComposedChart, AreaChart, Area, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceArea,
} from 'recharts';
import { DashboardSkeleton } from './components/ui/Skeleton';

const API_BASE = '';

const STATUS_META = {
  1: { name: 'Under Investigation', color: '#f59e0b' },
  2: { name: 'Charge Sheeted', color: '#10b981' },
  3: { name: 'False Case', color: '#94a3b8' },
  4: { name: 'Undetected', color: '#ef4444' },
  5: { name: 'Trial', color: '#38bdf8' },
};

function fmt(n) { return Number(n || 0).toLocaleString(); }

function KpiCard({ label, value, sub, tone = 'default' }) {
  return (
    <div className={`kpi-pro kpi-tone-${tone}`}>
      <div className="kpi-pro-label">{label}</div>
      <div className="kpi-pro-val">{value}</div>
      {sub && <div className="kpi-pro-sub">{sub}</div>}
    </div>
  );
}

const DarkTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tip">
      {label && <div className="chart-tip-label">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="chart-tip-row">
          <span className="chart-tip-dot" style={{ background: p.color || p.fill || '#94a3b8' }} />
          <span>{p.name}:</span>
          <strong>{fmt(p.value)}</strong>
        </div>
      ))}
    </div>
  );
};

export default function DashboardView({ onAskCase, presetFilters = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [year, setYear] = useState('');
  const [district, setDistrict] = useState('');
  const [gravity, setGravity] = useState('all'); // 'all' | 'heinous' | 'standard'
  const [caseSearch, setCaseSearch] = useState('');

  // Apply validated UI action presets dispatched by the Stage 04 Agent Orchestrator
  useEffect(() => {
    if (!presetFilters) return;
    setYear(presetFilters.year || '');
    setDistrict(presetFilters.district || '');
    setGravity(presetFilters.gravity || 'all');
  }, [presetFilters]);

  const fetchStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (year) params.set('year', year);
      if (district) params.set('district', district);
      if (gravity !== 'all') params.set('gravity', gravity);
      const resp = await fetch(`${API_BASE}/server/api/api/stats?${params}`);
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        if (resp.status === 401) throw new Error('Authentication required. Please sign in again.');
        if (resp.status === 403) throw new Error(body.error || 'Supervisor access is required for the Dashboard.');
        throw new Error(body.error || `HTTP ${resp.status}`);
      }
      setData(await resp.json());
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, [year, district, gravity]);

  useEffect(() => { fetchStats(); }, [fetchStats]);

  const exportCsv = () => {
    if (!data?.byDistrictDetailed?.length) return;
    const header = [
      'District', 'Total', 'Heinous', 'Under Investigation',
      'Charge Sheeted', 'Trial', 'Undetected', 'False Case',
      'Closed (Undetected + False)', 'Chargesheet Rate %'
    ];
    const rows = data.byDistrictDetailed.map(d => [
      `"${d.district}"`, d.total, d.heinous, d.underInv,
      d.chargesheeted, d.trial, d.undetected, d.falseCase,
      (d.closedUnresolved != null ? d.closedUnresolved : (d.undetected + d.falseCase)),
      d.csRate
    ]);
    const csv = [header.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kavach-district-summary-${year || 'all'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredRecent = useMemo(() => {
    const list = data?.recentCases || [];
    const q = caseSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(c =>
      String(c.crimeNo).toLowerCase().includes(q) ||
      (c.district || '').toLowerCase().includes(q) ||
      (c.typeName || '').toLowerCase().includes(q) ||
      (c.station || '').toLowerCase().includes(q)
    );
  }, [data, caseSearch]);

  if (loading && !data) {
    return (
      <div className="page-body dash-page">
        <div className="dash-toolbar">
          <div className="dash-toolbar-title"><h2>Operational Intelligence</h2></div>
        </div>
        <DashboardSkeleton />
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-body">
        <div className="placeholder">
          <h3>Dashboard failed to load</h3>
          <p>{error}</p>
          <button className="btn-ghost" onClick={fetchStats}>Retry</button>
        </div>
      </div>
    );
  }

  const {
    total = 0,
    heinousTotal = 0,
    years = [],
    allDistricts = [],
    byStatus = {},
    byMonthDetailed = [],
    byDistrictDetailed = [],
    byTypeDetailed = [],
    byStationTop = [],
    snatchByMonth = {},
    summary = {},
    statusReconciliation = null,
  } = data || {};

  const closedUnresolvedTotal = summary.closedUnresolved != null
    ? summary.closedUnresolved
    : (Number(summary.undetected || 0) + Number(summary.falseCount || 0));

  const statusData = [1, 2, 5, 4, 3]
    .map(id => {
      const value = Number(byStatus[id] || 0);
      return {
        id,
        name: STATUS_META[id].name,
        color: STATUS_META[id].color,
        value,
        pct: total > 0 ? ((value / total) * 100).toFixed(1) : '0.0',
      };
    })
    .filter(s => s.value > 0);

  const topCategories = byTypeDetailed.slice(0, 10).map(t => ({
    ...t,
    other: Math.max(0, t.total - t.chargesheeted - t.underInv),
  }));

  const topDistricts = byDistrictDetailed.slice(0, 10).map(d => ({
    ...d,
    standard: Math.max(0, d.total - d.heinous),
  }));

  const snatchData = Object.entries(snatchByMonth)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([m, c]) => ({ month: m, cases: c }));
  const snatchYears = [...new Set(snatchData.map(d => d.month.slice(0, 4)))];
  const octDecBands = snatchYears.map(y => ({ x1: `${y}-10`, x2: `${y}-12` }));
  const peakSnatch = snatchData.reduce((best, r) => (!best || r.cases > best.cases ? r : best), null);

  const hasFilters = Boolean(year || district || gravity !== 'all');

  return (
    <div className="page-body dash-page">
      {/* Command Filter Bar */}
      <div className="dash-toolbar">
        <div className="dash-toolbar-title">
          <h2>Operational Intelligence</h2>
          <span className="dash-range">{summary.dateRange || 'All Records'}</span>
          {statusReconciliation && (
            <span
              className={`reconcile-badge ${statusReconciliation.reconciled ? 'ok' : 'warn'}`}
              title={`Sum of statuses (${statusReconciliation.statusSum}) vs Total FIRs (${statusReconciliation.total})`}
            >
              {statusReconciliation.reconciled ? `Reconciled: ${fmt(statusReconciliation.total)}` : `Mismatch: ${statusReconciliation.statusSum}/${statusReconciliation.total}`}
            </span>
          )}
        </div>

        <div className="dash-toolbar-controls">
          <select value={year} onChange={e => setYear(e.target.value)} className="map-select map-select-sm" aria-label="Filter by year">
            <option value="">All Years</option>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>

          <select value={district} onChange={e => setDistrict(e.target.value)} className="map-select" aria-label="Filter by district">
            <option value="">All Districts</option>
            {allDistricts.map(d => <option key={d} value={d}>{d}</option>)}
          </select>

          <div className="map-mode-toggle" role="group" aria-label="Offence gravity filter">
            <button className={`mode-btn ${gravity === 'all' ? 'on' : ''}`} onClick={() => setGravity('all')}>All</button>
            <button className={`mode-btn ${gravity === 'heinous' ? 'on mode-btn-danger' : ''}`} onClick={() => setGravity('heinous')}>Heinous</button>
            <button className={`mode-btn ${gravity === 'standard' ? 'on' : ''}`} onClick={() => setGravity('standard')}>Standard</button>
          </div>

          {hasFilters && (
            <button className="btn-ghost map-reset-btn" onClick={() => { setYear(''); setDistrict(''); setGravity('all'); }}>
              Reset
            </button>
          )}

          <button className="btn-ghost dash-export-btn" onClick={exportCsv} title="Download district breakdown CSV">
            Export CSV
          </button>
        </div>
      </div>

      <div className="dash-scroll">
        {/* 6 Executive KPI Cards */}
        <div className="kpi-row-6">
          <KpiCard
            label="Total FIRs"
            value={fmt(total)}
            sub={`${fmt(summary.avgMonthly)} avg / month`}
            tone="amber"
          />
          <KpiCard
            label="Heinous Offences"
            value={fmt(heinousTotal)}
            sub={`${summary.heinousRate ?? 0}% of total`}
            tone="crimson"
          />
          <KpiCard
            label="Chargesheeted / Trial"
            value={`${summary.chargesheetRate ?? 0}%`}
            sub={`${fmt(summary.csTotal)} (${fmt(summary.chargesheeted)} CS · ${fmt(summary.trialCount)} trial)`}
            tone="emerald"
          />
          <KpiCard
            label="Under Investigation"
            value={fmt(summary.activeInv)}
            sub={`${summary.pendingRate ?? 0}% active backlog`}
            tone="cyan"
          />
          <KpiCard
            label="Closed (Undetected + False)"
            value={fmt(closedUnresolvedTotal)}
            sub={`${fmt(summary.undetected)} undetected · ${fmt(summary.falseCount)} false`}
            tone="slate"
          />
          <KpiCard
            label="Peak District"
            value={summary.topDistrict || 'N/A'}
            sub={total > 0 ? `${fmt(summary.topDistrictCount)} FIRs (${((summary.topDistrictCount / total) * 100).toFixed(1)}%)` : 'N/A'}
            tone="default"
          />
        </div>

        {/* Row 1: 2/3 Trend + 1/3 Status Breakdown */}
        <div className="dash-grid-asymmetric">
          <div className="dash-card">
            <div className="dash-card-head-row">
              <div>
                <h4>FIR Registration &amp; Resolution Trend</h4>
                <span className="dash-card-cap">Monthly volume vs chargesheeted and heinous cases</span>
              </div>
              {summary.peakMonth && summary.peakMonth !== 'N/A' && (
                <span className="dash-pill">Peak: {summary.peakMonth} ({fmt(summary.peakCount)})</span>
              )}
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <ComposedChart data={byMonthDetailed} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="kavachTotalGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                <XAxis dataKey="month" tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={{ stroke: '#1e293b' }} minTickGap={24} />
                <YAxis tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                <Tooltip content={<DarkTooltip />} />
                <Area type="monotone" dataKey="total" name="Total FIRs" stroke="#f59e0b" strokeWidth={2} fill="url(#kavachTotalGrad)" />
                <Line type="monotone" dataKey="chargesheeted" name="Chargesheeted + Trial" stroke="#10b981" strokeWidth={1.8} dot={false} />
                <Line type="monotone" dataKey="heinous" name="Heinous" stroke="#ef4444" strokeWidth={1.8} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div className="dash-card">
            <div className="dash-card-head">
              <h4>Case Outcome Breakdown</h4>
              <span className="dash-card-cap">Distribution by current procedural status</span>
            </div>
            <div className="donut-wrap">
              <ResponsiveContainer width="100%" height={175}>
                <PieChart>
                  <Pie
                    data={statusData}
                    cx="50%" cy="50%"
                    innerRadius={52} outerRadius={78}
                    dataKey="value"
                    stroke="#111827"
                    strokeWidth={2}
                    paddingAngle={1.5}
                  >
                    {statusData.map(s => <Cell key={s.id} fill={s.color} />)}
                  </Pie>
                  <Tooltip content={<DarkTooltip />} />
                </PieChart>
              </ResponsiveContainer>
              <div className="donut-center">
                <strong>{fmt(total)}</strong>
                <span>FIRs</span>
              </div>
            </div>
            <div className="status-legend-list">
              {statusData.map(s => (
                <div key={s.id} className="status-legend-row">
                  <span className="sl-dot" style={{ background: s.color }} />
                  <span className="sl-name">{s.name}</span>
                  <span className="sl-val mono">{fmt(s.value)}</span>
                  <span className="sl-pct mono">{s.pct}%</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Row 2: Crime Categories + Districts */}
        <div className="dash-grid">
          <div className="dash-card">
            <div className="dash-card-head-row">
              <div>
                <h4>Top 10 Crime Categories</h4>
                <span className="dash-card-cap">Resolution pipeline by offence head</span>
              </div>
              <div className="inline-key">
                <span><i style={{ background: '#10b981' }} />CS/Trial</span>
                <span><i style={{ background: '#f59e0b' }} />Active</span>
                <span><i style={{ background: '#475569' }} />Other</span>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={topCategories} layout="vertical" margin={{ left: 10, right: 14, top: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" horizontal={false} />
                <XAxis type="number" tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="name" tick={{ fill: '#cbd5e1', fontSize: 11 }} tickLine={false} axisLine={false} width={132} />
                <Tooltip content={<DarkTooltip />} />
                <Bar dataKey="chargesheeted" name="CS / Trial" stackId="a" fill="#10b981" barSize={13} />
                <Bar dataKey="underInv" name="Under Inv." stackId="a" fill="#f59e0b" barSize={13} />
                <Bar dataKey="other" name="Undetected / False" stackId="a" fill="#475569" radius={[0, 3, 3, 0]} barSize={13} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="dash-card">
            <div className="dash-card-head-row">
              <div>
                <h4>Top 10 Districts by Volume</h4>
                <span className="dash-card-cap">Click any district bar to cross-filter dashboard</span>
              </div>
              <div className="inline-key">
                <span><i style={{ background: '#ef4444' }} />Heinous</span>
                <span><i style={{ background: '#3b82f6' }} />Standard</span>
              </div>
            </div>
            <ResponsiveContainer width="100%" height={280}>
              <BarChart
                data={topDistricts}
                layout="vertical"
                margin={{ left: 10, right: 14, top: 4, bottom: 0 }}
                onClick={(state) => {
                  const clicked = state?.activeLabel;
                  if (clicked) setDistrict(prev => (prev === clicked ? '' : clicked));
                }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" horizontal={false} />
                <XAxis type="number" tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="district" tick={{ fill: '#cbd5e1', fontSize: 11 }} tickLine={false} axisLine={false} width={116} />
                <Tooltip content={<DarkTooltip />} />
                <Bar dataKey="heinous" name="Heinous" stackId="d" fill="#ef4444" barSize={13} cursor="pointer" />
                <Bar dataKey="standard" name="Standard" stackId="d" fill="#3b82f6" radius={[0, 3, 3, 0]} barSize={13} cursor="pointer" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Row 3: Chain Snatching Seasonality + Top Police Stations */}
        <div className="dash-grid">
          <div className="dash-card">
            <div className="dash-card-head-row">
              <div>
                <h4>Chain Snatching Seasonal Pattern</h4>
                <span className="dash-card-cap">Shaded windows mark Oct to Dec high-risk season</span>
              </div>
              {peakSnatch && (
                <span className="dash-pill dash-pill-cyan">Peak: {peakSnatch.month} ({peakSnatch.cases})</span>
              )}
            </div>
            <ResponsiveContainer width="100%" height={250}>
              <AreaChart data={snatchData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="kavachSnatchGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.25} />
                    <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                {octDecBands.map((b, i) => (
                  <ReferenceArea key={i} x1={b.x1} x2={b.x2} fill="rgba(239,68,68,0.09)" />
                ))}
                <XAxis dataKey="month" tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} minTickGap={22} />
                <YAxis tick={{ fill: '#64748b', fontSize: 10 }} tickLine={false} axisLine={false} />
                <Tooltip content={<DarkTooltip />} />
                <Area type="monotone" dataKey="cases" name="Chain Snatching" stroke="#38bdf8" strokeWidth={2} fill="url(#kavachSnatchGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div className="dash-card">
            <div className="dash-card-head">
              <h4>Top 10 Police Stations</h4>
              <span className="dash-card-cap">Highest FIR load with chargesheet completion rate</span>
            </div>
            <div className="dash-table-wrap">
              <table className="intel-table compact">
                <thead>
                  <tr>
                    <th>Station</th>
                    <th>District</th>
                    <th>FIRs</th>
                    <th>Heinous</th>
                    <th>CS Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {byStationTop.map((s, i) => (
                    <tr key={`${s.station}-${i}`}>
                      <td><strong>{s.station}</strong></td>
                      <td className="txt-muted">{s.district}</td>
                      <td className="mono">{fmt(s.total)}</td>
                      <td className={`mono ${s.heinous > 0 ? 'txt-danger' : 'txt-muted'}`}>{fmt(s.heinous)}</td>
                      <td>
                        <div className="risk-cell">
                          <div className="risk-mini-bar"><div style={{ width: `${Math.min(100, s.csRate)}%`, background: s.csRate >= 45 ? '#10b981' : '#f59e0b' }} /></div>
                          <span className="mono">{s.csRate}%</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {byStationTop.length === 0 && (
                    <tr><td colSpan={5} className="txt-muted" style={{ textAlign: 'center', padding: 20 }}>No station records for selected filter</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Row 4: Recent FIR Operational Ledger */}
        <div className="dash-card">
          <div className="dash-card-head-row">
            <div>
              <h4>Recent Registered FIRs</h4>
              <span className="dash-card-cap">Latest case filings matching active filters</span>
            </div>
            <input
              type="text"
              placeholder="Filter CrimeNo, offence, district…"
              value={caseSearch}
              onChange={e => setCaseSearch(e.target.value)}
              className="net-search"
              aria-label="Filter recent FIRs"
            />
          </div>
          <div className="dash-table-wrap">
            <table className="intel-table">
              <thead>
                <tr>
                  <th>Crime No</th>
                  <th>Date</th>
                  <th>Offence</th>
                  <th>Gravity</th>
                  <th>District</th>
                  <th>Police Station</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecent.map(c => {
                  const sm = STATUS_META[c.statusId] || { name: c.statusName, color: '#94a3b8' };
                  return (
                    <tr key={c.id}>
                      <td className="mono"><strong>{c.crimeNo}</strong></td>
                      <td className="mono txt-muted">{c.date}</td>
                      <td>{c.typeName}</td>
                      <td>
                        <span className={`sev-badge ${c.heinous ? 'sev-high' : 'sev-low'}`}>
                          {c.heinous ? 'Heinous' : 'Standard'}
                        </span>
                      </td>
                      <td>{c.district}</td>
                      <td className="txt-muted">{c.station || 'N/A'}</td>
                      <td>
                        <span className="status-pill" style={{ color: sm.color, borderColor: `${sm.color}44` }}>
                          {sm.name}
                        </span>
                      </td>
                      <td>
                        {onAskCase && (
                          <button className="tbl-action-btn" onClick={() => onAskCase(c.crimeNo)}>
                            Investigate
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredRecent.length === 0 && (
                  <tr><td colSpan={8} className="txt-muted" style={{ textAlign: 'center', padding: 20 }}>No FIRs match the filter</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
