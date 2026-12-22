import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import cytoscape from 'cytoscape';

const API_BASE = '';

const CRIME_TYPES = {
  1: 'Murder', 2: 'Attempt to Murder', 3: 'Grievous Hurt', 4: 'Simple Hurt',
  5: 'Robbery', 6: 'Dacoity', 7: 'House Burglary', 8: 'Theft', 9: 'Vehicle Theft',
  10: 'Chain Snatching', 11: 'Cruelty by Husband', 12: 'Molestation', 13: 'Cheating',
  14: 'Criminal Breach of Trust', 15: 'Online Financial Fraud', 16: 'Identity Theft',
  17: 'NDPS Possession', 18: 'NDPS Trafficking', 19: 'Rioting', 20: 'Unlawful Assembly'
};

const CASE_STATUS = {
  1: 'Under Investigation',
  2: 'Charge Sheeted',
  3: 'False Case',
  4: 'Undetected',
  5: 'Trial'
};

function riskColor(risk) {
  if (risk > 70) return '#ef4444';
  if (risk >= 40) return '#f59e0b';
  return '#3b82f6';
}

function riskLabel(risk) {
  if (risk > 70) return 'Elevated';
  if (risk >= 40) return 'Moderate';
  return 'Baseline';
}

function getInitials(name) {
  if (!name) return '??';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function computeClusters(nodes, edges) {
  const nodeMap = {};
  nodes.forEach(n => { nodeMap[n.id] = n; });
  const adj = {};
  nodes.forEach(n => { adj[n.id] = []; });
  edges.forEach(e => {
    if (adj[e.source] && adj[e.target]) {
      adj[e.source].push({ id: e.target, edge: e });
      adj[e.target].push({ id: e.source, edge: e });
    }
  });

  const visited = new Set();
  const clusters = [];
  nodes.forEach(n => {
    if (visited.has(n.id)) return;
    const memberIds = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const curr = queue.shift();
      memberIds.push(curr);
      (adj[curr] || []).forEach(nb => {
        if (!visited.has(nb.id)) {
          visited.add(nb.id);
          queue.push(nb.id);
        }
      });
    }
    const idSet = new Set(memberIds);
    const members = memberIds
      .map(id => nodeMap[id])
      .filter(Boolean)
      .sort((a, b) => b.risk - a.risk || b.caseCount - a.caseCount);
    const clusterEdges = edges.filter(e => idSet.has(e.source) && idSet.has(e.target));
    const sharedCases = new Set(clusterEdges.flatMap(e => e.sharedCrimes || []));
    const districts = [...new Set(members.flatMap(m => m.districts || []).filter(Boolean))];
    const heinousSum = members.reduce((s, m) => s + (m.heinousCount || 0), 0);
    const maxRisk = members[0]?.risk || 0;
    const multiLinks = clusterEdges.filter(e => e.weight >= 2).length;
    clusters.push({
      memberIds,
      members,
      edgeCount: clusterEdges.length,
      multiLinks,
      sharedCaseCount: sharedCases.size,
      districts,
      heinousSum,
      maxRisk,
    });
  });

  return clusters
    .filter(c => c.members.length >= 2)
    .sort((a, b) => b.multiLinks - a.multiLinks || b.members.length - a.members.length || b.maxRisk - a.maxRisk)
    .map((c, idx) => ({ ...c, clusterId: `CL-${String(idx + 1).padStart(2, '0')}` }));
}

function getLayoutConfig(layoutName) {
  if (layoutName === 'concentric') {
    return {
      name: 'concentric',
      animate: true,
      animationDuration: 350,
      minNodeSpacing: 36,
      concentric: (node) => node.data('caseCount') || 1,
      levelWidth: () => 2,
    };
  }
  if (layoutName === 'grid') {
    return {
      name: 'grid',
      animate: true,
      animationDuration: 350,
      avoidOverlap: true,
      padding: 40,
    };
  }
  return {
    name: 'cose',
    animate: false,
    nodeDimensionsIncludeLabels: true,
    randomize: true,
    idealEdgeLength: () => 95,
    nodeRepulsion: () => 180000,
    componentSpacing: 85,
    gravity: 0.4,
    padding: 40,
  };
}

export default function NetworkView({ onAskCase, chatRows }) {
  const cyRef = useRef(null);
  const containerRef = useRef(null);
  const [graphData, setGraphData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [viewMode, setViewMode] = useState('graph'); // 'graph' | 'clusters' | 'roster'
  const [minShared, setMinShared] = useState(1);
  const [maxNodes, setMaxNodes] = useState(80);
  const [districtFilter, setDistrictFilter] = useState('');
  const [minRisk, setMinRisk] = useState(0);
  const [layoutName, setLayoutName] = useState('cose');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [selectedNode, setSelectedNode] = useState(null);
  const [selectedEdge, setSelectedEdge] = useState(null);
  const [sortCol, setSortCol] = useState('risk');
  const [sortDir, setSortDir] = useState('desc');
  const [pendingFocusIds, setPendingFocusIds] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const chatHighlightSet = useMemo(() => {
    const set = new Set();
    if (!Array.isArray(chatRows)) return set;
    chatRows.forEach(r => {
      if (r.AccusedName) set.add(String(r.AccusedName).toLowerCase());
      if (r.CrimeNo) set.add(String(r.CrimeNo).toLowerCase());
    });
    return set;
  }, [chatRows]);

  const fetchGraph = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        minShared: String(minShared),
        minCases: '2',
        minRisk: String(minRisk),
        maxNodes: String(maxNodes),
        showIsolated: 'false',
        search: debouncedSearch.trim(),
      });
      if (districtFilter) params.set('district', districtFilter);
      const resp = await fetch(`${API_BASE}/server/api/api/network?${params}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();
      setGraphData(d);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, [minShared, maxNodes, minRisk, districtFilter, debouncedSearch]);

  useEffect(() => { fetchGraph(); }, [fetchGraph]);

  const nodeMap = useMemo(() => {
    const map = {};
    (graphData?.nodes || []).forEach(n => { map[n.id] = n; });
    return map;
  }, [graphData]);

  const associatesByNode = useMemo(() => {
    const map = {};
    (graphData?.edges || []).forEach(e => {
      (map[e.source] = map[e.source] || []).push({ id: e.target, weight: e.weight, sharedCrimes: e.sharedCrimes || [] });
      (map[e.target] = map[e.target] || []).push({ id: e.source, weight: e.weight, sharedCrimes: e.sharedCrimes || [] });
    });
    Object.values(map).forEach(arr => arr.sort((a, b) => b.weight - a.weight));
    return map;
  }, [graphData]);

  const clusters = useMemo(() => {
    if (!graphData?.nodes) return [];
    return computeClusters(graphData.nodes, graphData.edges || []);
  }, [graphData]);

  const sortedRoster = useMemo(() => {
    const list = [...(graphData?.nodes || [])];
    const dir = sortDir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      let va, vb;
      if (sortCol === 'name') { va = a.name || ''; vb = b.name || ''; return va.localeCompare(vb) * dir; }
      if (sortCol === 'age') { va = Number(a.age || 0); vb = Number(b.age || 0); }
      else if (sortCol === 'caseCount') { va = a.caseCount || 0; vb = b.caseCount || 0; }
      else if (sortCol === 'heinousCount') { va = a.heinousCount || 0; vb = b.heinousCount || 0; }
      else if (sortCol === 'links') { va = (associatesByNode[a.id] || []).length; vb = (associatesByNode[b.id] || []).length; }
      else { va = a.risk || 0; vb = b.risk || 0; }
      return (va - vb) * dir;
    });
    return list;
  }, [graphData, sortCol, sortDir, associatesByNode]);

  // Initialize Cytoscape graph
  useEffect(() => {
    if (viewMode !== 'graph' || !graphData || !containerRef.current) return;

    const elements = [
      ...graphData.nodes.map(n => {
        const isChatHit = chatHighlightSet.has((n.name || '').toLowerCase()) ||
          (n.crimeNos || []).some(cn => chatHighlightSet.has(String(cn).toLowerCase()));
        const sz = Math.max(24, Math.min(54, 18 + n.caseCount * 3.5 + (n.degree || 0) * 2));
        return {
          data: {
            ...n,
            id: n.id,
            label: `${n.name} (${n.caseCount})`,
            shortLabel: n.name,
            size: sz,
            color: riskColor(n.risk),
            isHub: (n.degree || 0) >= 3 || n.risk > 70 || isChatHit,
            isChatHit,
          },
        };
      }),
      ...graphData.edges.map((e, i) => ({
        data: {
          id: `e-${i}`,
          source: e.source,
          target: e.target,
          weight: e.weight,
          sharedCrimes: e.sharedCrimes || [],
          width: Math.max(1.2, Math.min(5.5, 0.8 + e.weight * 1.1)),
          edgeColor: e.weight >= 3 ? '#ef4444' : e.weight === 2 ? '#f59e0b' : 'rgba(148,163,184,0.42)',
        },
      })),
    ];

    if (cyRef.current) cyRef.current.destroy();

    const cy = cytoscape({
      container: containerRef.current,
      elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': '#111827',
            'border-width': 2.5,
            'border-color': 'data(color)',
            'width': 'data(size)',
            'height': 'data(size)',
            'label': '',
            'overlay-opacity': 0,
            'transition-property': 'opacity, border-width, border-color',
            'transition-duration': '150ms',
          },
        },
        {
          selector: 'node[?isChatHit]',
          style: {
            'border-color': '#22d3ee',
            'border-width': 3.5,
            'background-color': '#0f2937',
          },
        },
        {
          selector: 'node.show-label',
          style: {
            'label': 'data(shortLabel)',
            'font-size': '10px',
            'font-weight': 600,
            'color': '#e2e8f0',
            'text-background-color': '#0b111c',
            'text-background-opacity': 0.88,
            'text-background-padding': '3px',
            'text-background-shape': 'roundrectangle',
            'font-family': 'Inter, sans-serif',
            'text-valign': 'bottom',
            'text-margin-y': 5,
          },
        },
        {
          selector: 'node.hub-label',
          style: {
            'label': 'data(label)',
            'font-size': '10px',
            'font-weight': 600,
            'color': '#f1f5f9',
            'text-background-color': '#0b111c',
            'text-background-opacity': 0.9,
            'text-background-padding': '3px',
            'text-background-shape': 'roundrectangle',
            'font-family': 'Inter, sans-serif',
            'text-valign': 'bottom',
            'text-margin-y': 5,
          },
        },
        {
          selector: 'edge',
          style: {
            'width': 'data(width)',
            'line-color': 'data(edgeColor)',
            'curve-style': 'bezier',
            'overlay-opacity': 0,
            'transition-property': 'opacity, line-color, width',
            'transition-duration': '150ms',
          },
        },
        {
          selector: 'edge[weight >= 2]',
          style: {
            'label': 'data(weight)',
            'font-size': '9px',
            'color': '#fbbf24',
            'text-background-color': '#0b111c',
            'text-background-opacity': 0.9,
            'text-background-padding': '2px',
            'font-family': 'JetBrains Mono, monospace',
          },
        },
        {
          selector: '.dimmed',
          style: { 'opacity': 0.16 },
        },
        {
          selector: 'node.focused',
          style: {
            'border-color': '#22d3ee',
            'border-width': 3.5,
            'opacity': 1,
          },
        },
        {
          selector: 'edge.focused',
          style: {
            'line-color': '#22d3ee',
            'opacity': 1,
          },
        },
        {
          selector: 'node.search-match',
          style: {
            'border-color': '#f5a623',
            'border-width': 4,
            'opacity': 1,
          },
        },
      ],
      layout: getLayoutConfig(layoutName),
      minZoom: 0.18,
      maxZoom: 3.5,
    });

    const updateLabels = () => {
      const z = cy.zoom();
      cy.nodes().forEach(n => {
        if (z > 0.85) n.addClass('show-label');
        else n.removeClass('show-label');
        if (n.data('isHub') && z > 0.42) n.addClass('hub-label');
        else n.removeClass('hub-label');
      });
    };
    cy.on('zoom', updateLabels);
    updateLabels();

    cy.on('tap', 'node', (evt) => {
      const node = evt.target;
      const d = node.data();
      setSelectedEdge(null);
      setSelectedNode(nodeMap[d.id] || d);
      const neighborhood = node.closedNeighborhood();
      cy.elements().removeClass('focused dimmed');
      cy.elements().not(neighborhood).addClass('dimmed');
      neighborhood.addClass('focused');
    });

    cy.on('tap', 'edge', (evt) => {
      const edge = evt.target;
      const d = edge.data();
      setSelectedNode(null);
      setSelectedEdge({
        source: d.source,
        target: d.target,
        weight: d.weight,
        sharedCrimes: d.sharedCrimes || [],
      });
      cy.elements().removeClass('focused dimmed');
      const group = edge.connectedNodes().union(edge);
      cy.elements().not(group).addClass('dimmed');
      group.addClass('focused');
    });

    cy.on('tap', (evt) => {
      if (evt.target === cy) {
        setSelectedNode(null);
        setSelectedEdge(null);
        cy.elements().removeClass('focused dimmed');
      }
    });

    cyRef.current = cy;

    if (pendingFocusIds && pendingFocusIds.length > 0) {
      const idSet = new Set(pendingFocusIds);
      const targets = cy.nodes().filter(n => idSet.has(n.id()));
      if (targets.length > 0) {
        const grp = targets.closedNeighborhood();
        cy.elements().not(grp).addClass('dimmed');
        grp.addClass('focused');
        cy.fit(targets, 70);
      }
      setPendingFocusIds(null);
    }

    return () => {
      if (cyRef.current) {
        cyRef.current.destroy();
        cyRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphData, viewMode, layoutName, chatHighlightSet]);

  // Live search highlighting
  useEffect(() => {
    if (viewMode !== 'graph' || !cyRef.current) return;
    const cy = cyRef.current;
    cy.nodes().removeClass('search-match');
    const q = search.trim().toLowerCase();
    if (!q) return;
    const matches = cy.nodes().filter(n =>
      (n.data('name') || '').toLowerCase().includes(q) ||
      (n.data('crimeNos') || []).some(cn => String(cn).toLowerCase().includes(q))
    );
    matches.addClass('search-match');
    if (matches.length > 0 && matches.length <= 20) {
      cy.animate({ fit: { eles: matches.closedNeighborhood(), padding: 80 }, duration: 350 });
    }
  }, [search, viewMode]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setSelectedNode(null);
        setSelectedEdge(null);
        if (cyRef.current) cyRef.current.elements().removeClass('focused dimmed');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const focusNode = useCallback((nodeId) => {
    const target = nodeMap[nodeId];
    if (!target) return;
    setSelectedEdge(null);
    setSelectedNode(target);
    if (viewMode !== 'graph') {
      setPendingFocusIds([nodeId]);
      setViewMode('graph');
      return;
    }
    const cy = cyRef.current;
    if (!cy) return;
    const n = cy.getElementById(nodeId);
    if (n && n.length > 0) {
      const grp = n.closedNeighborhood();
      cy.elements().removeClass('focused dimmed');
      cy.elements().not(grp).addClass('dimmed');
      grp.addClass('focused');
      cy.animate({ fit: { eles: grp, padding: 90 }, duration: 350 });
    }
  }, [nodeMap, viewMode]);

  const focusCluster = useCallback((memberIds) => {
    setSelectedNode(null);
    setSelectedEdge(null);
    setPendingFocusIds(memberIds);
    setViewMode('graph');
  }, []);

  const handleClosePanel = () => {
    setSelectedNode(null);
    setSelectedEdge(null);
    if (cyRef.current) cyRef.current.elements().removeClass('focused dimmed');
  };

  const handleSort = (col) => {
    if (sortCol === col) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortCol(col); setSortDir(col === 'name' ? 'asc' : 'desc'); }
  };

  const summary = graphData?.summary || {};
  const allDistricts = graphData?.allDistricts || [];

  if (loading && !graphData) {
    return (
      <div className="page-body">
        <div className="placeholder">
          <div className="thinking" aria-label="Loading network">
            <div className="think-dot" /><div className="think-dot" /><div className="think-dot" />
          </div>
          <p>Indexing co-accused link graph…</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-body">
        <div className="placeholder">
          <h3>Failed to load network intelligence</h3>
          <p>{error}</p>
          <button className="btn-ghost" onClick={fetchGraph}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-body net-page">
      {/* Unified Controls Bar */}
      <div className="net-controls">
        <div className="net-ctrl-left">
          <div className="net-view-toggles" role="tablist" aria-label="Network view mode">
            <button className={`net-view-btn ${viewMode === 'graph' ? 'active' : ''}`} onClick={() => setViewMode('graph')}>
              Link Graph
            </button>
            <button className={`net-view-btn ${viewMode === 'clusters' ? 'active' : ''}`} onClick={() => setViewMode('clusters')}>
              Clusters ({clusters.length})
            </button>
            <button className={`net-view-btn ${viewMode === 'roster' ? 'active' : ''}`} onClick={() => setViewMode('roster')}>
              Roster ({graphData?.nodes?.length || 0})
            </button>
          </div>

          <input
            type="text"
            placeholder="Search accused or CrimeNo…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="net-search"
            aria-label="Search accused by name or crime number"
          />

          <select
            value={minShared}
            onChange={e => setMinShared(Number(e.target.value))}
            className="map-select map-select-sm"
            aria-label="Minimum shared cases"
          >
            <option value={1}>Shared: 1+ cases</option>
            <option value={2}>Shared: 2+ cases</option>
            <option value={3}>Shared: 3+ cases</option>
          </select>

          <select
            value={districtFilter}
            onChange={e => setDistrictFilter(e.target.value)}
            className="map-select map-select-sm"
            aria-label="Filter by district"
          >
            <option value="">All Districts</option>
            {allDistricts.map(d => <option key={d} value={d}>{d}</option>)}
          </select>

          <select
            value={minRisk}
            onChange={e => setMinRisk(Number(e.target.value))}
            className="map-select map-select-sm"
            aria-label="Filter by association tier"
          >
            <option value={0}>All Tiers</option>
            <option value={40}>Index 40+ (Mod/Elev.)</option>
            <option value={71}>Index 71+ (Elevated)</option>
          </select>

          <select
            value={maxNodes}
            onChange={e => setMaxNodes(Number(e.target.value))}
            className="map-select map-select-sm"
            aria-label="Maximum nodes displayed"
          >
            <option value={40}>Top 40 subjects</option>
            <option value={80}>Top 80 subjects</option>
            <option value={150}>Top 150 subjects</option>
          </select>
        </div>

        <div className="net-ctrl-right">
          {viewMode === 'graph' && (
            <select
              value={layoutName}
              onChange={e => setLayoutName(e.target.value)}
              className="map-select map-select-sm"
              aria-label="Graph layout"
            >
              <option value="cose">Force Layout</option>
              <option value="concentric">Radial Layout</option>
              <option value="grid">Grid Layout</option>
            </select>
          )}
        </div>
      </div>

      {/* Telemetry Strip */}
      <div className="map-telemetry">
        <div className="map-tel-item">
          <span className="map-tel-label">Indexed Persons</span>
          <span className="map-tel-val">{(summary.totalPeople || graphData?.totals?.people || 0).toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Shared-FIR Links</span>
          <span className="map-tel-val">{(summary.totalLinks || graphData?.totals?.links || 0).toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Multi-FIR Subjects</span>
          <span className="map-tel-val map-tel-accent">{(summary.repeatOffenders || 0).toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Elevated Index (&gt;70)</span>
          <span className="map-tel-val map-tel-danger">{(summary.highRiskCount || 0).toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Cross-District</span>
          <span className="map-tel-val">{(summary.multiDistrictCount || 0).toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Showing</span>
          <span className="map-tel-val">
            {loading ? '…' : `${graphData?.nodes?.length || 0} nodes · ${graphData?.edges?.length || 0} edges`}
          </span>
        </div>
      </div>

      {/* Documented Association Notice */}
      <div className="net-ethics-note" role="note">
        Documented FIR co-occurrence associations only · does not establish criminal guilt or predict individual conduct.
      </div>

      {/* Main Workspace */}
      <div className="net-stage">
        {viewMode === 'graph' && (
          <>
            <div className="net-canvas" ref={containerRef} />

            {graphData?.nodes?.length === 0 && (
              <div className="net-empty-overlay">
                <h3>No matching subjects</h3>
                <p>Relax the shared-case, district, or risk filters to display co-accused links.</p>
                <button className="btn-ghost" onClick={() => { setMinShared(1); setDistrictFilter(''); setMinRisk(0); setSearch(''); }}>
                  Reset Filters
                </button>
              </div>
            )}

            {/* Graph Legend */}
            <div className="net-graph-legend" aria-label="Association tier legend">
              <span className="net-gl-item"><i style={{ borderColor: '#ef4444' }} />Elevated (&gt;70)</span>
              <span className="net-gl-item"><i style={{ borderColor: '#f59e0b' }} />Moderate (40 to 70)</span>
              <span className="net-gl-item"><i style={{ borderColor: '#3b82f6' }} />Baseline (&lt;40)</span>
              {chatHighlightSet.size > 0 && (
                <span className="net-gl-item"><i style={{ borderColor: '#22d3ee' }} />Chat Context</span>
              )}
              <span className="net-gl-hint">Click node or link to inspect documented records</span>
            </div>

            {/* Graph Zoom/Fit Controls */}
            <div className="map-zoom-controls">
              <button onClick={() => cyRef.current?.zoom({ level: cyRef.current.zoom() * 1.25 })} title="Zoom in" aria-label="Zoom in">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
              </button>
              <button onClick={() => cyRef.current?.zoom({ level: cyRef.current.zoom() * 0.8 })} title="Zoom out" aria-label="Zoom out">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2"><line x1="5" y1="12" x2="19" y2="12" /></svg>
              </button>
              <button onClick={() => cyRef.current?.animate({ fit: { padding: 40 }, duration: 300 })} title="Fit graph" aria-label="Fit graph">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
              </button>
            </div>
          </>
        )}

        {viewMode === 'clusters' && (
          <div className="net-scroll-pane">
            {clusters.length === 0 ? (
              <div className="placeholder">
                <h3>No multi-person clusters in current filter</h3>
                <p>Lower the minimum shared-case count or clear the district filter.</p>
              </div>
            ) : (
              <div className="cluster-grid">
                {clusters.map(cl => (
                  <div key={cl.clusterId} className="cluster-card">
                    <div className="cluster-head">
                      <div>
                        <span className="cluster-id">{cl.clusterId}</span>
                        <h4>{cl.members[0]?.name} &amp; Shared-FIR Group</h4>
                      </div>
                      <span className="risk-pill" style={{ borderColor: riskColor(cl.maxRisk), color: riskColor(cl.maxRisk) }}>
                        Top Index {cl.maxRisk}
                      </span>
                    </div>

                    <div className="cluster-metrics">
                      <div><span>Subjects</span><strong>{cl.members.length}</strong></div>
                      <div><span>Links</span><strong>{cl.edgeCount}</strong></div>
                      <div><span>Shared FIRs</span><strong>{cl.sharedCaseCount || cl.edgeCount}</strong></div>
                      <div><span>Heinous</span><strong className={cl.heinousSum > 0 ? 'txt-danger' : ''}>{cl.heinousSum}</strong></div>
                    </div>

                    {cl.districts.length > 0 && (
                      <div className="cluster-districts">
                        {cl.districts.slice(0, 4).map(d => (
                          <span key={d} className="district-tag">{d}</span>
                        ))}
                        {cl.districts.length > 4 && <span className="district-tag">+{cl.districts.length - 4}</span>}
                      </div>
                    )}

                    <div className="cluster-members">
                      {cl.members.slice(0, 5).map(m => (
                        <button key={m.id} className="cluster-member-row" onClick={() => focusNode(m.id)}>
                          <span className="cm-avatar" style={{ borderColor: riskColor(m.risk) }}>{getInitials(m.name)}</span>
                          <span className="cm-name">{m.name}</span>
                          <span className="cm-meta">{m.caseCount} cases</span>
                          <span className="cm-risk" style={{ color: riskColor(m.risk) }}>{m.risk}</span>
                        </button>
                      ))}
                      {cl.members.length > 5 && (
                        <div className="cluster-more">+{cl.members.length - 5} additional associates</div>
                      )}
                    </div>

                    <div className="cluster-foot">
                      <button className="btn-ghost cluster-focus-btn" onClick={() => focusCluster(cl.memberIds)}>
                        Focus in Graph
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {viewMode === 'roster' && (
          <div className="net-scroll-pane">
            <div className="intel-table-wrap">
              <table className="intel-table">
                <thead>
                  <tr>
                    <th onClick={() => handleSort('name')}>Subject {sortCol === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th onClick={() => handleSort('age')}>Age {sortCol === 'age' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th onClick={() => handleSort('caseCount')}>Cases {sortCol === 'caseCount' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th onClick={() => handleSort('heinousCount')}>Heinous {sortCol === 'heinousCount' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th onClick={() => handleSort('links')}>Links {sortCol === 'links' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th>Districts</th>
                    <th onClick={() => handleSort('risk')}>Assoc. Index {sortCol === 'risk' ? (sortDir === 'asc' ? '↑' : '↓') : ''}</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRoster.map(n => (
                    <tr key={n.id} className={selectedNode?.id === n.id ? 'row-selected' : ''} onClick={() => setSelectedNode(n)}>
                      <td>
                        <div className="tbl-subject">
                          <span className="cm-avatar cm-avatar-sm" style={{ borderColor: riskColor(n.risk) }}>{getInitials(n.name)}</span>
                          <strong>{n.name}</strong>
                        </div>
                      </td>
                      <td className="mono">{n.age || 'N/A'}</td>
                      <td className="mono">{n.caseCount}</td>
                      <td className={`mono ${n.heinousCount > 0 ? 'txt-danger' : 'txt-muted'}`}>{n.heinousCount}</td>
                      <td className="mono">{(associatesByNode[n.id] || []).length}</td>
                      <td className="txt-muted">{n.districts?.length ? n.districts.slice(0, 2).join(', ') + (n.districts.length > 2 ? ` +${n.districts.length - 2}` : '') : 'N/A'}</td>
                      <td>
                        <div className="risk-cell">
                          <div className="risk-mini-bar"><div style={{ width: `${n.risk}%`, background: riskColor(n.risk) }} /></div>
                          <span className="mono" style={{ color: riskColor(n.risk) }}>{n.risk}</span>
                        </div>
                      </td>
                      <td>
                        <button className="tbl-action-btn" onClick={(e) => { e.stopPropagation(); focusNode(n.id); }}>
                          Graph
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Subject Dossier Panel */}
        {selectedNode && (
          <div className="net-panel" role="dialog" aria-label={`Dossier for ${selectedNode.name}`}>
            <div className="net-panel-head">
              <div className="dossier-title">
                <span className="dossier-avatar" style={{ borderColor: riskColor(selectedNode.risk) }}>
                  {getInitials(selectedNode.name)}
                </span>
                <div>
                  <h3>{selectedNode.name}</h3>
                  <span className="dossier-sub">
                    Age {selectedNode.age || 'N/A'} · <strong style={{ color: riskColor(selectedNode.risk) }}>{riskLabel(selectedNode.risk)} Co-Occur.</strong>
                  </span>
                </div>
              </div>
              <button className="net-close" onClick={handleClosePanel} aria-label="Close panel">×</button>
            </div>

            <div className="net-panel-body">
              <div className="dossier-kpi-grid">
                <div><span>FIRs</span><strong>{selectedNode.caseCount || 0}</strong></div>
                <div><span>Heinous</span><strong className={selectedNode.heinousCount > 0 ? 'txt-danger' : ''}>{selectedNode.heinousCount || 0}</strong></div>
                <div><span>Associations</span><strong>{(associatesByNode[selectedNode.id] || []).length}</strong></div>
                <div><span>Assoc. Index</span><strong style={{ color: riskColor(selectedNode.risk) }}>{selectedNode.risk}/100</strong></div>
              </div>

              <div className="net-risk-bar-bg">
                <div className="net-risk-bar-fill" style={{ width: `${selectedNode.risk}%`, background: riskColor(selectedNode.risk) }} />
              </div>

              {selectedNode.districts?.length > 0 && (
                <div className="net-section">
                  <span className="net-section-label">Active Jurisdictions</span>
                  <div className="net-chips">
                    {selectedNode.districts.map((d, i) => (
                      <span key={i} className="district-tag">{d}</span>
                    ))}
                  </div>
                </div>
              )}

              {(associatesByNode[selectedNode.id] || []).length > 0 && (
                <div className="net-section">
                  <span className="net-section-label">Documented FIR Associations ({associatesByNode[selectedNode.id].length})</span>
                  <div className="dossier-associates">
                    {associatesByNode[selectedNode.id].map(a => {
                      const peer = nodeMap[a.id];
                      if (!peer) return null;
                      return (
                        <button key={a.id} className="associate-row" onClick={() => focusNode(a.id)}>
                          <span>{peer.name}</span>
                          <span className="mono assoc-weight">{a.weight} shared</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectedNode.cases?.length > 0 && (
                <div className="net-section">
                  <span className="net-section-label">FIR Chronology ({selectedNode.cases.length})</span>
                  <div className="timeline">
                    {selectedNode.cases.map((c, i) => (
                      <div key={i} className="timeline-item">
                        <div className={`timeline-dot ${c.heinous ? 'heinous' : ''}`} />
                        <div className="timeline-date">
                          {c.date} · {CASE_STATUS[c.statusId] || 'Active'}
                        </div>
                        <div className="timeline-title mono">{c.crimeNo}</div>
                        <div className="timeline-meta">
                          {CRIME_TYPES[c.typeId] || `Type ${c.typeId}`} · {c.district}
                          {c.station ? ` (${c.station})` : ''}
                        </div>
                        <button className="ev-chip ev-chip-btn dossier-ask-btn" onClick={() => onAskCase(c.crimeNo)}>
                          Investigate in Chat
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Edge Link Inspector Panel */}
        {selectedEdge && (
          <div className="net-panel" role="dialog" aria-label="Documented FIR link details">
            <div className="net-panel-head">
              <div>
                <h3>Documented FIR Link</h3>
                <span className="dossier-sub">{selectedEdge.weight} shared FIR{selectedEdge.weight !== 1 ? 's' : ''}</span>
              </div>
              <button className="net-close" onClick={handleClosePanel} aria-label="Close panel">×</button>
            </div>
            <div className="net-panel-body">
              <div className="link-pair">
                <button className="link-subject-btn" onClick={() => focusNode(selectedEdge.source)}>
                  {nodeMap[selectedEdge.source]?.name || selectedEdge.source}
                </button>
                <span className="link-connector">linked via {selectedEdge.weight} case{selectedEdge.weight !== 1 ? 's' : ''}</span>
                <button className="link-subject-btn" onClick={() => focusNode(selectedEdge.target)}>
                  {nodeMap[selectedEdge.target]?.name || selectedEdge.target}
                </button>
              </div>

              <div className="net-section">
                <span className="net-section-label">Shared Crime Numbers</span>
                <div className="net-chips">
                  {(selectedEdge.sharedCrimes || []).map((cn, i) => (
                    <button key={i} className="ev-chip ev-chip-btn" onClick={() => onAskCase(cn)}>
                      {cn}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
