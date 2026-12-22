import React from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line,
  XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts';

const DEFAULT_COLORS = ['#F5A623', '#38BDF8', '#34D399', '#F87171'];

const AgentChartTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tip">
      {label && <div className="chart-tip-label">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="chart-tip-row">
          <span className="chart-tip-dot" style={{ background: p.color || p.fill || '#94a3b8' }} />
          <span>{p.name}:</span>
          <strong>{Number(p.value || 0).toLocaleString()}</strong>
        </div>
      ))}
    </div>
  );
};

export default function AgentChartCard({ chart, height = 220 }) {
  if (!chart || !Array.isArray(chart.data) || chart.data.length === 0) return null;
  const series = Array.isArray(chart.series) ? chart.series : [];
  const xKey = chart.xKey || 'month';
  const isLine = chart.chartType === 'line';

  return (
    <div className="ag-chart-card">
      <div className="ag-chart-head">
        <div>
          <strong className="ag-chart-title">{chart.title}</strong>
          {chart.subtitle && <div className="ag-chart-sub">{chart.subtitle}</div>}
        </div>
        <span className="v2-meta-chip mono">{isLine ? 'LINE' : 'BAR'} · LIVE</span>
      </div>
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer>
          {isLine ? (
            <LineChart data={chart.data} margin={{ top: 8, right: 14, left: -12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#223047" />
              <XAxis dataKey={xKey} tick={{ fill: '#94A3B8', fontSize: 11 }} axisLine={{ stroke: '#223047' }} tickLine={false} />
              <YAxis allowDecimals={false} tick={{ fill: '#94A3B8', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip content={<AgentChartTooltip />} />
              <Legend wrapperStyle={{ fontSize: 11, color: '#94A3B8' }} />
              {series.map((s, idx) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label || s.key}
                  stroke={s.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length]}
                  strokeWidth={2}
                  dot={{ r: 2.5 }}
                />
              ))}
            </LineChart>
          ) : (
            <BarChart data={chart.data} margin={{ top: 8, right: 14, left: -12, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
              <XAxis dataKey={xKey} tick={{ fill: '#94A3B8', fontSize: 10 }} axisLine={{ stroke: '#223047' }} tickLine={false} />
              <YAxis allowDecimals={false} tick={{ fill: '#94A3B8', fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip content={<AgentChartTooltip />} />
              <Legend wrapperStyle={{ fontSize: 11, color: '#94A3B8' }} />
              {series.map((s, idx) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label || s.key}
                  fill={s.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length]}
                  radius={[4, 4, 0, 0]}
                />
              ))}
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}
