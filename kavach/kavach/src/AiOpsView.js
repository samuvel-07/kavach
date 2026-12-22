import React, { useState, useEffect, useCallback } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line,
  XAxis, YAxis, Tooltip, CartesianGrid, Cell,
} from 'recharts';
import { SkeletonBlock } from './components/ui/Skeleton';
import { IconRefresh } from './components/ui/Icons';

const API_BASE = '';
const NO_DATA = 'No measurements available';

const DarkTip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tip">
      {label && <div className="chart-tip-label">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="chart-tip-row">
          <span className="chart-tip-dot" style={{ background: p.color || p.fill || '#94a3b8' }} />
          <span>{p.name}:</span>
          <strong>{p.value != null ? String(p.value) : 'N/A'}</strong>
        </div>
      ))}
    </div>
  );
};

function StatCard({ label, value, sub, tone = '' }) {
  const empty = value === null || value === undefined || value === NO_DATA;
  return (
    <div className="ov-health-card">
      <span className="ov-h-label">{label}</span>
      <strong className={`ov-h-val ${empty ? '' : tone}`} style={empty ? { fontSize: 12, color: 'var(--text-muted)', fontWeight: 500 } : undefined}>
        {empty ? NO_DATA : value}
      </strong>
      {sub && <span className="ov-h-sub mono">{sub}</span>}
    </div>
  );
}

function fmtMs(stat) {
  if (!stat || stat.count === 0 || stat.avg === null) return NO_DATA;
  return `${stat.avg} ms`;
}

function fmtPct(val) {
  if (val === null || val === undefined) return NO_DATA;
  return `${val}%`;
}

export default function AiOpsView() {
  const [tab, setTab] = useState('system'); // system | voice | llm | db | governance | eval
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`${API_BASE}/server/api/api/ops/metrics`);
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(body.error || `HTTP ${resp.status}`);
      setData(body);
    } catch (err) {
      setError(String(err.message || err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, 20000);
    return () => clearInterval(id);
  }, [load]);

  if (error) {
    return (
      <div className="page-body v2-scroll-page">
        <div className="v2-page-inner">
          <div className="v2-callout err"><strong>AI Operations unavailable:</strong> {error}</div>
          <button className="btn-ghost" onClick={load}>Retry</button>
        </div>
      </div>
    );
  }

  const sys = data?.system || {};
  const voice = data?.voice || {};
  const llm = data?.llm || {};
  const db = data?.database || {};
  const gov = data?.governance || {};
  const bench = data?.benchmarkV2 || null;

  const govBarData = [
    { name: 'Authorized', count: gov.authorizedOps ?? 0, color: '#34D399' },
    { name: 'Approval Req.', count: gov.requireApprovalOps ?? 0, color: '#FBBF24' },
    { name: 'Denied', count: gov.deniedOps ?? 0, color: '#F87171' },
  ];

  const verData = Object.entries(gov.verificationStates || {}).map(([name, count]) => ({
    name: name.replace(/_/g, ' '),
    count,
  }));
  const hasVerData = verData.some(d => d.count > 0);

  const gpuData = sys.gpu?.totalMb
    ? [
        { name: 'Used', mb: Math.max(0, sys.gpu.totalMb - (sys.gpu.freeMb || 0)), color: '#F5A623' },
        { name: 'Free', mb: sys.gpu.freeMb || 0, color: '#38BDF8' },
      ]
    : [];

  return (
    <div className="page-body dash-page">
      <div className="dash-toolbar">
        <div className="dash-toolbar-title">
          <h2>AI Operations</h2>
          <span className="dash-range">Live runtime telemetry · Missing metrics stay blank honestly</span>
        </div>
        <div className="dash-toolbar-controls">
          <div className="map-mode-toggle" role="tablist" aria-label="AI Ops tabs">
            {[
              ['system', 'System'],
              ['voice', 'Voice'],
              ['llm', 'LLM'],
              ['db', 'Database'],
              ['governance', 'Governance'],
              ['eval', 'Benchmark V2'],
            ].map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                className={`mode-btn ${tab === id ? 'on' : ''}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <button className="btn-ghost" onClick={load}>
            <IconRefresh size={13} /> Refresh
          </button>
        </div>
      </div>

      <div className="dash-scroll">
        {loading && !data ? (
          <div className="dash-card">
            {[...Array(5)].map((_, i) => <div key={i} style={{ marginBottom: 12 }}><SkeletonBlock height={20} /></div>)}
          </div>
        ) : tab === 'system' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <StatCard label="API Service" value={sys.serviceAvailability?.api || NO_DATA} tone="ok" />
              <StatCard label="AI Provider" value={sys.serviceAvailability?.aiProvider || NO_DATA} tone={sys.serviceAvailability?.aiProvider === 'CONFIGURED' ? 'ok' : 'warn'} />
              <StatCard label="Local Voice Engine" value={sys.serviceAvailability?.voiceEngine || NO_DATA} tone={sys.serviceAvailability?.voiceEngine === 'UP' ? 'ok' : 'warn'} sub={sys.voiceFallbackReason || undefined} />
              <StatCard label="CPU Fallback Active" value={sys.cpuFallbackActive === null || sys.cpuFallbackActive === undefined ? NO_DATA : sys.cpuFallbackActive ? 'Yes (CPU int8)' : 'No (GPU CUDA)'} tone={sys.cpuFallbackActive ? 'warn' : 'ok'} />
            </div>

            <div className="ov-health-grid">
              <StatCard label="Request Volume" value={sys.requestVolume > 0 ? String(sys.requestVolume) : NO_DATA} sub={sys.startedAt ? `Since ${new Date(sys.startedAt).toLocaleTimeString()}` : undefined} />
              <StatCard label="Failure Rate" value={fmtPct(sys.failureRatePct)} tone={sys.failureRatePct > 5 ? 'err' : 'ok'} sub={sys.failureCount ? `${sys.failureCount} failed` : undefined} />
              <StatCard label="P50 Latency" value={sys.latencyMs?.p50 != null ? `${sys.latencyMs.p50} ms` : NO_DATA} sub={sys.latencyMs?.count ? `n=${sys.latencyMs.count}` : undefined} />
              <StatCard label="P95 Latency" value={sys.latencyMs?.p95 != null ? `${sys.latencyMs.p95} ms` : NO_DATA} sub={sys.latencyMs?.count ? `max ${sys.latencyMs.max} ms` : undefined} />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
              <div className="dash-card">
                <div className="dash-card-head"><h3>Recent Request Latency (ms)</h3></div>
                {sys.recentRequests?.length > 0 ? (
                  <div style={{ width: '100%', height: 220 }}>
                    <ResponsiveContainer>
                      <LineChart data={sys.recentRequests}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#223047" />
                        <XAxis dataKey="ts" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                        <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} />
                        <Tooltip content={<DarkTip />} />
                        <Line type="monotone" dataKey="ms" name="Latency (ms)" stroke="#F5A623" strokeWidth={2} dot={{ r: 2 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="ai-recent-empty">{NO_DATA} · submit a query in Chat or Voice to record runtime latency.</div>
                )}
              </div>

              <div className="dash-card">
                <div className="dash-card-head">
                  <h3>GPU Memory (MiB)</h3>
                  {sys.gpu?.gpuName && <span className="dash-range">{sys.gpu.gpuName}</span>}
                </div>
                {gpuData.length > 0 ? (
                  <div style={{ width: '100%', height: 220 }}>
                    <ResponsiveContainer>
                      <BarChart data={gpuData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
                        <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                        <YAxis tick={{ fill: '#94A3B8', fontSize: 11 }} />
                        <Tooltip content={<DarkTip />} />
                        <Bar dataKey="mb" name="MiB" radius={[4, 4, 0, 0]}>
                          {gpuData.map((d, i) => <Cell key={i} fill={d.color} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="ai-recent-empty">{NO_DATA} · start services/voice-engine to report live RTX VRAM usage.</div>
                )}
              </div>
            </div>
          </div>
        ) : tab === 'voice' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <StatCard label="Speech Recognition Latency" value={fmtMs(voice.sttLatencyMs)} sub={voice.sttLatencyMs?.count ? `n=${voice.sttLatencyMs.count} · p95 ${voice.sttLatencyMs.p95}ms` : undefined} />
              <StatCard label="Endpoint Detection Latency" value={fmtMs(voice.endpointDetectionMs)} />
              <StatCard label="Time to First Audio" value={fmtMs(voice.timeToFirstAudioMs)} />
              <StatCard label="Interrupt Response Latency" value={fmtMs(voice.interruptLatencyMs)} />
            </div>
            <div className="ov-health-grid">
              <StatCard label="Word Error Rate (Live)" value={voice.wer?.count ? `${(voice.wer.avg * 100).toFixed(1)}%` : NO_DATA} />
              <StatCard label="Character Error Rate (Live)" value={voice.cer?.count ? `${(voice.cer.avg * 100).toFixed(1)}%` : NO_DATA} />
              <StatCard label="Synth EN Short WER (Bench)" value={bench?.voiceBench ? `${(bench.voiceBench.shortWer * 100).toFixed(1)}%` : NO_DATA} sub={bench?.voiceBench ? `${bench.voiceBench.shortLatencyMs} ms · CPU int8` : undefined} />
              <StatCard label="Synth EN Long WER (Bench)" value={bench?.voiceBench ? `${(bench.voiceBench.longWer * 100).toFixed(1)}%` : NO_DATA} sub={bench?.voiceBench ? `${bench.voiceBench.longLatencyMs} ms · CPU int8` : undefined} />
            </div>
            <div className="dash-card">
              <div className="dash-card-head"><h3>Language-Specific Success Rate (%)</h3></div>
              {voice.languageSuccessRates?.length > 0 ? (
                <div style={{ width: '100%', height: 220 }}>
                  <ResponsiveContainer>
                    <BarChart data={voice.languageSuccessRates}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
                      <XAxis dataKey="language" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fill: '#94A3B8', fontSize: 11 }} />
                      <Tooltip content={<DarkTip />} />
                      <Bar dataKey="successRatePct" name="Success %" fill="#38BDF8" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="ai-recent-empty">{NO_DATA} · complete a voice session to record per-language recognition outcomes.</div>
              )}
            </div>
          </div>
        ) : tab === 'llm' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <StatCard label="Primary Model / Path" value={llm.primaryModel || NO_DATA} />
              <StatCard label="Request Duration" value={fmtMs(llm.requestDurationMs)} />
              <StatCard label="Time to First Token (TTFT)" value={fmtMs(llm.ttftMs)} />
              <StatCard label="Generation Duration" value={fmtMs(llm.generationDurationMs)} />
            </div>
            <div className="ov-health-grid">
              <StatCard label="Tool Selection Success" value={fmtPct(llm.toolSelectionAccuracyPct)} tone="ok" sub={llm.toolSelectionSamples ? `n=${llm.toolSelectionSamples}` : undefined} />
              <StatCard label="Retry Count" value={String(llm.retryCount ?? 0)} />
              <StatCard label="Provider Fallbacks" value={String(llm.providerFallbackCount ?? 0)} />
              <StatCard label="Token Utilization" value={llm.tokenUtilization ? `${llm.tokenUtilization.promptTokens + llm.tokenUtilization.completionTokens} tok` : NO_DATA} />
            </div>
            <div className="dash-card">
              <div className="dash-card-head"><h3>Active Execution Paths / Models</h3></div>
              {llm.activeModels?.length > 0 ? (
                <div style={{ width: '100%', height: 220 }}>
                  <ResponsiveContainer>
                    <BarChart data={llm.activeModels}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
                      <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                      <YAxis allowDecimals={false} tick={{ fill: '#94A3B8', fontSize: 11 }} />
                      <Tooltip content={<DarkTip />} />
                      <Bar dataKey="calls" name="Calls" fill="#F5A623" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="ai-recent-empty">{NO_DATA}</div>
              )}
            </div>
          </div>
        ) : tab === 'db' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <StatCard label="Query Generation Duration" value={fmtMs(db.queryGenDurationMs)} />
              <StatCard label="DB Execution Duration" value={fmtMs(db.execDurationMs)} />
              <StatCard label="Execution Success Rate" value={fmtPct(db.execSuccessRatePct)} tone="ok" sub={db.execSamples ? `n=${db.execSamples}` : undefined} />
              <StatCard label="Semantic Check Pass Rate" value={fmtPct(db.semanticCheckPassRatePct)} tone="ok" sub={db.semanticCheckSamples ? `n=${db.semanticCheckSamples}` : undefined} />
            </div>
            <div className="ov-health-grid">
              <StatCard label="Self-Correction Rate" value={fmtPct(db.selfCorrectionRatePct)} />
              <StatCard label="Empty-Result Frequency" value={fmtPct(db.emptyResultRatePct)} sub={`${db.emptyResults ?? 0} empty query result(s)`} />
            </div>
          </div>
        ) : tab === 'governance' ? (
          <div className="gov-overview">
            <div className="ov-health-grid">
              <StatCard label="Authorized Operations" value={String(gov.authorizedOps ?? 0)} tone="ok" />
              <StatCard label="Denied Operations" value={String(gov.deniedOps ?? 0)} tone={gov.deniedOps > 0 ? 'warn' : 'ok'} />
              <StatCard label="Pending Approvals" value={String(gov.pendingApprovals ?? 0)} tone={gov.pendingApprovals > 0 ? 'warn' : 'ok'} />
              <StatCard label="Audit Verification Status" value={gov.auditStatus || 'NOT_VERIFIED'} tone={gov.auditStatus === 'INTACT' ? 'ok' : gov.auditStatus === 'TAMPER_DETECTED' ? 'err' : 'warn'} sub={`${gov.auditEventsCount ?? 0} event(s)`} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
              <div className="dash-card">
                <div className="dash-card-head"><h3>Authorization Outcomes</h3></div>
                <div style={{ width: '100%', height: 220 }}>
                  <ResponsiveContainer>
                    <BarChart data={govBarData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
                      <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fill: '#94A3B8', fontSize: 11 }} />
                      <Tooltip content={<DarkTip />} />
                      <Bar dataKey="count" name="Events" radius={[4, 4, 0, 0]}>
                        {govBarData.map((d, i) => <Cell key={i} fill={d.color} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="dash-card">
                <div className="dash-card-head"><h3>Evidence Verification Coverage</h3></div>
                {hasVerData ? (
                  <div style={{ width: '100%', height: 220 }}>
                    <ResponsiveContainer>
                      <BarChart data={verData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#223047" vertical={false} />
                        <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 9 }} />
                        <YAxis allowDecimals={false} tick={{ fill: '#94A3B8', fontSize: 11 }} />
                        <Tooltip content={<DarkTip />} />
                        <Bar dataKey="count" name="Responses" fill="#34D399" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="ai-recent-empty">{NO_DATA}</div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="gov-overview">
            {!bench ? (
              <div className="ai-recent-empty">{NO_DATA} · run <code>node benchmark/run_benchmark_v2.js</code>.</div>
            ) : (
              <>
                <div className="v2-callout warn">
                  <strong>Methodology Notice:</strong> Historical 30-case baseline (live remote QuickML LLM), updated 30-case offline run (deterministic orchestrator), and 64-case V2 ground-truth suite are shown separately · never equated as identical benchmarks.
                </div>
                <div className="intel-table-wrap">
                  <table className="intel-table">
                    <thead>
                      <tr>
                        <th>Suite</th>
                        <th>Sample</th>
                        <th>Passed</th>
                        <th>Accuracy</th>
                        <th>Avg Latency</th>
                        <th>P50</th>
                        <th>P95</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bench.baseline30Historical && (
                        <tr>
                          <td>Baseline 30 (2026-07-18, live QuickML LLM)</td>
                          <td className="mono">{bench.baseline30Historical.total}</td>
                          <td className="mono">{bench.baseline30Historical.passed}</td>
                          <td className="mono">{bench.baseline30Historical.accuracy}</td>
                          <td className="mono">{bench.baseline30Historical.avgLatencyMs} ms</td>
                          <td className="mono">{bench.baseline30Historical.p50LatencyMs} ms</td>
                          <td className="mono">{bench.baseline30Historical.p95LatencyMs} ms</td>
                        </tr>
                      )}
                      {bench.updated30Offline && (
                        <tr>
                          <td>Updated 30 (Offline CSV Orchestrator; {bench.updated30Offline.deferredToLlm} deferred to LLM)</td>
                          <td className="mono">{bench.updated30Offline.total}</td>
                          <td className="mono">{bench.updated30Offline.passed}</td>
                          <td className="mono">{bench.updated30Offline.accuracy} ({bench.updated30Offline.handledOnlyAccuracy} handled)</td>
                          <td className="mono">{bench.updated30Offline.avgLatencyMs} ms</td>
                          <td className="mono">{bench.updated30Offline.p50LatencyMs} ms</td>
                          <td className="mono">{bench.updated30Offline.p95LatencyMs} ms</td>
                        </tr>
                      )}
                      {bench.suiteV2 && (
                        <tr>
                          <td><strong>V2 Ground-Truth Suite</strong> (15 categories, real CSVs)</td>
                          <td className="mono">{bench.suiteV2.total}</td>
                          <td className="mono">{bench.suiteV2.passed}</td>
                          <td className="mono txt-success">{bench.suiteV2.accuracy}</td>
                          <td className="mono">{bench.suiteV2.avgLatencyMs} ms</td>
                          <td className="mono">{bench.suiteV2.p50LatencyMs} ms</td>
                          <td className="mono">{bench.suiteV2.p95LatencyMs} ms</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {bench.hardware && (
                  <div className="ov-health-grid">
                    <StatCard label="CPU" value={bench.hardware.cpu} sub={`${bench.hardware.logicalCores} cores · ${bench.hardware.totalRamGb} GB RAM`} />
                    <StatCard label="GPU" value={bench.hardware.gpu} sub={bench.hardware.gpuVramMb ? `${bench.hardware.gpuVramMb} MiB VRAM` : undefined} />
                    <StatCard label="Node Runtime" value={bench.hardware.nodeVersion} />
                    <StatCard label="Suite Run Time" value={new Date(bench.ranAt).toLocaleString()} />
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
