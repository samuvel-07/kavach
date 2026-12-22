import React, { useState, useEffect, useMemo } from 'react';
import { SkeletonBlock } from './components/ui/Skeleton';
import { IconDownload, IconRefresh } from './components/ui/Icons';

const API_BASE = '';

export default function AuditView() {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [note, setNote] = useState(null);
  const [noteDismissed, setNoteDismissed] = useState(false);
  const [counts, setCounts] = useState({ ledger: 0, datastore: 0 });
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState('ALL');

  const fetchLogs = () => {
    setLoading(true);
    setError(null);
    fetch(`${API_BASE}/server/api/api/audit`)
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      })
      .then(data => {
        setLogs(data.logs || []);
        setCounts({ ledger: data.ledgerCount || 0, datastore: data.datastoreCount || 0 });
        if (data.note) setNote(data.note);
        else if (data.sqlColumnAvailable === false) {
          setNote('AuditLog GeneratedSQL column was not readable in Datastore; live Stage 05+ queries are still tracked in the tamper-evident Ledger with digests.');
        } else setNote(null);
        setLoading(false);
      })
      .catch(err => {
        setError(String(err.message || err));
        setLoading(false);
      });
  };

  useEffect(() => { fetchLogs(); }, []);

  const statuses = useMemo(() => [...new Set(logs.map(l => l.status).filter(Boolean))], [logs]);
  const hasSql = useMemo(() => logs.some(l => Boolean(l.sql)), [logs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter(l => {
      if (statusFilter !== 'ALL' && l.status !== statusFilter) return false;
      if (sourceFilter !== 'ALL' && (l.source || 'Datastore') !== sourceFilter) return false;
      if (!q) return true;
      return (l.query || '').toLowerCase().includes(q)
        || (l.user || '').toLowerCase().includes(q)
        || (l.sql || '').toLowerCase().includes(q)
        || (l.digest || '').toLowerCase().includes(q);
    });
  }, [logs, search, statusFilter, sourceFilter]);

  const exportCsv = () => {
    if (!filtered.length) return;
    const header = ['Timestamp', 'Source', 'User', 'Query', 'SQL/Evidence', 'Status', 'Rows', 'Latency', 'Digest'];
    const rows = filtered.map(l => [
      `"${(l.timestamp || '').replace(/"/g, '""')}"`,
      `"${(l.source || 'Datastore')}"`,
      `"${(l.user || '').replace(/"/g, '""')}"`,
      `"${(l.query || '').replace(/"/g, '""')}"`,
      `"${(l.sql || '').replace(/"/g, '""')}"`,
      `"${(l.status || '').replace(/"/g, '""')}"`,
      l.rowCount ?? '',
      `"${l.executionTime || ''}"`,
      `"${l.digest || ''}"`,
    ]);
    const csv = [header.join(','), ...rows.map(r => r.join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kavach-audit-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  if (error) {
    return (
      <div className="page-body v2-scroll-page">
        <div className="v2-page-inner">
          <div className="v2-callout err">
            <strong>Unable to load audit log:</strong> {error}
          </div>
          <button className="btn-ghost" onClick={fetchLogs}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-body dash-page">
      <div className="dash-toolbar">
        <div className="dash-toolbar-title">
          <h2>Audit Log</h2>
          <span className="dash-range">
            {filtered.length} / {logs.length} · Ledger: {counts.ledger} · Datastore: {counts.datastore}
          </span>
        </div>
        <div className="dash-toolbar-controls">
          <input
            type="text"
            className="net-search"
            placeholder="Filter user, query, digest…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            aria-label="Filter audit logs"
          />
          <select
            className="map-select map-select-sm"
            value={sourceFilter}
            onChange={e => setSourceFilter(e.target.value)}
            aria-label="Filter by source"
          >
            <option value="ALL">All Sources</option>
            <option value="Ledger">Live Ledger</option>
            <option value="Datastore">Datastore</option>
          </select>
          <select
            className="map-select map-select-sm"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="ALL">All Statuses</option>
            {statuses.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="btn-ghost" onClick={fetchLogs}>
            <IconRefresh size={13} /> Refresh
          </button>
          <button className="btn-ghost dash-export-btn" onClick={exportCsv} disabled={filtered.length === 0}>
            <IconDownload size={13} /> Export CSV
          </button>
        </div>
      </div>

      <div className="dash-scroll">
        {note && !noteDismissed && (
          <div className="v2-composer-alert info" style={{ maxWidth: '100%', marginBottom: 14 }}>
            <span>{note}</span>
            <button type="button" className="v2-alert-dismiss" onClick={() => setNoteDismissed(true)} aria-label="Dismiss note">×</button>
          </div>
        )}

        {loading ? (
          <div className="dash-card">
            {[...Array(6)].map((_, i) => (
              <div key={i} style={{ marginBottom: 12 }}>
                <SkeletonBlock height={18} />
              </div>
            ))}
          </div>
        ) : (
          <div className="intel-table-wrap" style={{ overflowX: 'auto' }}>
            <table className="intel-table" style={{ width: '100%', minWidth: 820 }}>
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Source</th>
                  <th>User / Actor</th>
                  <th>Query / Action</th>
                  {hasSql && <th>SQL / Evidence</th>}
                  <th>Status</th>
                  <th>Rows</th>
                  <th>Latency</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={hasSql ? 8 : 7} className="txt-muted" style={{ textAlign: 'center', padding: 36 }}>
                      No matching audit entries found.
                    </td>
                  </tr>
                ) : (
                  filtered.map((log, i) => {
                    const isOk = /^(Success|Agent_OK|OK|EXECUTED)/i.test(log.status || '');
                    const isWarn = /Clarification|Empty|Conversational|PENDING/i.test(log.status || '');
                    const isLedger = log.source === 'Ledger';
                    return (
                      <tr key={i}>
                        <td className="mono txt-muted" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>{log.timestamp || 'N/A'}</td>
                        <td>
                          <span className={`gov-sens-pill tone-${isLedger ? 'info' : 'muted'}`}>
                            {log.source || 'Datastore'}
                          </span>
                        </td>
                        <td className="mono" style={{ color: '#38bdf8', fontSize: 11, whiteSpace: 'nowrap' }}>{log.user}</td>
                        <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }} title={log.query}>{log.query}</td>
                        {hasSql && (
                          <td className="mono txt-muted" style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 11 }} title={log.sql}>
                            {log.sql || 'N/A'}
                          </td>
                        )}
                        <td>
                          <span className={`audit-status-pill ${isOk ? 'ok' : isWarn ? 'warn' : 'err'}`}>
                            {log.status}
                          </span>
                        </td>
                        <td className="mono">{log.rowCount ?? 'N/A'}</td>
                        <td className="mono txt-muted" style={{ whiteSpace: 'nowrap' }}>{log.executionTime || 'N/A'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
