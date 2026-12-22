import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, CircleMarker, Popup, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';

const API_BASE = '';

const CRIME_TYPES = {
  '': 'All Crime Types', '1': 'Murder', '2': 'Attempt to Murder', '3': 'Grievous Hurt',
  '4': 'Simple Hurt', '5': 'Robbery', '6': 'Dacoity', '7': 'House Burglary',
  '8': 'Theft', '9': 'Vehicle Theft', '10': 'Chain Snatching', '11': 'Cruelty by Husband',
  '12': 'Molestation', '13': 'Cheating', '14': 'Criminal Breach of Trust',
  '15': 'Online Financial Fraud', '16': 'Identity Theft', '17': 'NDPS Possession',
  '18': 'NDPS Trafficking', '19': 'Rioting', '20': 'Unlawful Assembly',
};

const STATUS_LABELS = {
  1: 'Under Investigation',
  2: 'Charge Sheeted',
  3: 'False Case',
  4: 'Undetected',
  5: 'Trial',
};

const KARNATAKA_CENTER = [15.1, 75.8];
const KARNATAKA_ZOOM = 7;

// Build a smooth translucent thermal ramp (never hits blinding opaque white)
function buildHeatPalette() {
  const stops = [
    [0.00, [0, 0, 0, 0]],
    [0.10, [29, 78, 216, 48]],   // deep cobalt
    [0.28, [14, 116, 144, 108]], // steel cyan
    [0.50, [217, 119, 6, 148]],  // amber
    [0.74, [220, 38, 38, 178]],  // crimson
    [1.00, [248, 113, 113, 200]],// bright coral cap (keeps labels readable)
  ];
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = stops[0], b = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s][0] && t <= stops[s + 1][0]) {
        a = stops[s];
        b = stops[s + 1];
        break;
      }
    }
    const span = b[0] - a[0] || 1;
    const f = (t - a[0]) / span;
    const idx = i * 4;
    lut[idx] = Math.round(a[1][0] + (b[1][0] - a[1][0]) * f);
    lut[idx + 1] = Math.round(a[1][1] + (b[1][1] - a[1][1]) * f);
    lut[idx + 2] = Math.round(a[1][2] + (b[1][2] - a[1][2]) * f);
    lut[idx + 3] = Math.round(a[1][3] + (b[1][3] - a[1][3]) * f);
  }
  return lut;
}

const HEAT_PALETTE = buildHeatPalette();

/* ── Density-Normalized Gaussian Heatmap ──
   Accumulates incident weights into a half-res Float32Array grid,
   auto-normalizes against the 98th percentile density in the viewport,
   and applies a translucent thermal palette so city labels stay legible. */
function HeatOverlay({ points }) {
  const map = useMap();

  useEffect(() => {
    if (!map || !points || points.length === 0) return;

    const canvas = document.createElement('canvas');
    canvas.className = 'kavach-heat-canvas';
    canvas.style.pointerEvents = 'none';
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.transformOrigin = '0 0';

    const pane = map.getPane('overlayPane');
    pane.appendChild(canvas);

    function draw() {
      const size = map.getSize();
      if (!size || size.x <= 0 || size.y <= 0) return;

      const scale = 2; // compute density at half-res, stretch smoothly onto full viewport
      const gw = Math.max(1, Math.ceil(size.x / scale));
      const gh = Math.max(1, Math.ceil(size.y / scale));

      canvas.width = gw;
      canvas.height = gh;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      const topLeft = map.containerPointToLayerPoint([0, 0]);
      canvas.style.transform = `translate(${topLeft.x}px, ${topLeft.y}px)`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const zoom = map.getZoom();
      // Crisp, balanced radius proportional to zoom level
      const radiusPx = Math.max(14, Math.min(44, 10 + (zoom - 5) * 3.8));
      const r = Math.max(4, Math.round(radiusPx / scale));
      const sigma = r * 0.44;
      const twoSigmaSq = 2 * sigma * sigma;

      // Precompute symmetric Gaussian kernel
      const kSize = r * 2 + 1;
      const kernel = new Float32Array(kSize * kSize);
      for (let ky = -r; ky <= r; ky++) {
        for (let kx = -r; kx <= r; kx++) {
          const d2 = kx * kx + ky * ky;
          if (d2 <= r * r) {
            kernel[(ky + r) * kSize + (kx + r)] = Math.exp(-d2 / twoSigmaSq);
          }
        }
      }

      const grid = new Float32Array(gw * gh);
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
        const pt = map.latLngToContainerPoint([p.lat, p.lng]);
        const gx = Math.round(pt.x / scale);
        const gy = Math.round(pt.y / scale);
        if (gx < -r || gy < -r || gx >= gw + r || gy >= gh + r) continue;

        const w = p.heinous ? 1.55 : 1.0;
        const y0 = Math.max(0, gy - r);
        const y1 = Math.min(gh - 1, gy + r);
        const x0 = Math.max(0, gx - r);
        const x1 = Math.min(gw - 1, gx + r);

        for (let y = y0; y <= y1; y++) {
          const kRow = (y - gy + r) * kSize;
          const gRow = y * gw;
          for (let x = x0; x <= x1; x++) {
            grid[gRow + x] += kernel[kRow + (x - gx + r)] * w;
          }
        }
      }

      // Auto-normalize using sampled 98.5th percentile of active pixels
      const samples = [];
      const stride = Math.max(1, Math.floor(grid.length / 4000));
      for (let i = 0; i < grid.length; i += stride) {
        if (grid[i] > 0.02) samples.push(grid[i]);
      }
      if (samples.length === 0) {
        ctx.clearRect(0, 0, gw, gh);
        return;
      }
      samples.sort((a, b) => a - b);
      const pHigh = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.985))];
      const maxVal = Math.max(1.2, pHigh);

      const img = ctx.createImageData(gw, gh);
      const data = img.data;
      for (let i = 0; i < grid.length; i++) {
        const raw = grid[i];
        if (raw <= 0.02) continue;
        // Soft power curve gives clear separation across low, medium, and hot clusters
        const norm = Math.min(1, Math.pow(raw / maxVal, 0.72));
        if (norm < 0.06) continue;
        const pIdx = Math.min(255, Math.round(norm * 255)) * 4;
        const oIdx = i * 4;
        data[oIdx] = HEAT_PALETTE[pIdx];
        data[oIdx + 1] = HEAT_PALETTE[pIdx + 1];
        data[oIdx + 2] = HEAT_PALETTE[pIdx + 2];
        data[oIdx + 3] = HEAT_PALETTE[pIdx + 3];
      }
      ctx.putImageData(img, 0, 0);
    }

    draw();
    map.on('moveend zoomend resize', draw);
    return () => {
      map.off('moveend zoomend resize', draw);
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    };
  }, [map, points]);

  return null;
}

function MapController({ resetTick, fitPoints, mapRef }) {
  const map = useMap();

  useEffect(() => {
    mapRef.current = map;
    const raf = requestAnimationFrame(() => map.invalidateSize());
    const container = map.getContainer();
    let observer;
    if (typeof ResizeObserver !== 'undefined' && container) {
      observer = new ResizeObserver(() => map.invalidateSize());
      observer.observe(container);
    }
    return () => {
      cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
    };
  }, [map, mapRef]);

  useEffect(() => {
    if (resetTick > 0) {
      map.setView(KARNATAKA_CENTER, KARNATAKA_ZOOM, { animate: true });
    }
  }, [map, resetTick]);

  useEffect(() => {
    if (!fitPoints || fitPoints.length === 0) return;
    if (fitPoints.length > 2500) return;
    const valid = fitPoints.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (valid.length === 0) return;
    const lats = valid.map(p => p.lat);
    const lngs = valid.map(p => p.lng);
    const bounds = [
      [Math.min(...lats), Math.min(...lngs)],
      [Math.max(...lats), Math.max(...lngs)],
    ];
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 13 });
  }, [map, fitPoints]);

  return null;
}

export default function MapView({ onAskCase, presetFilters = null }) {
  const mapRef = useRef(null);
  const [points, setPoints] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [mode, setMode] = useState('heat'); // 'heat' | 'both' | 'points'
  const [crimeType, setCrimeType] = useState('');
  const [district, setDistrict] = useState('');
  const [gravity, setGravity] = useState('all'); // 'all' | 'heinous' | 'standard'
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [resetTick, setResetTick] = useState(0);

  // Apply validated UI action presets dispatched by the Stage 04 Agent Orchestrator
  useEffect(() => {
    if (!presetFilters) return;
    if (presetFilters.mode) setMode(presetFilters.mode);
    setCrimeType(presetFilters.crimeType || '');
    setDistrict(presetFilters.district || '');
    setGravity(presetFilters.gravity || 'all');
    setStatus(presetFilters.status || '');
    setFrom(presetFilters.from || '');
    setTo(presetFilters.to || '');
  }, [presetFilters]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (crimeType) params.set('crimeType', crimeType);
      if (district) params.set('district', district);
      if (gravity !== 'all') params.set('gravity', gravity);
      if (status) params.set('status', status);
      if (from) params.set('from', from + '-01');
      if (to) params.set('to', to + '-31');
      const resp = await fetch(`${API_BASE}/server/api/api/map?${params}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const d = await resp.json();
      setPoints(d.points || []);
      setTotal(d.total || 0);
      if (d.districts && d.districts.length > 0) setDistricts(d.districts);
    } catch (e) {
      setError(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, [crimeType, district, gravity, status, from, to]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const stats = useMemo(() => {
    const heinous = points.filter(p => p.heinous).length;
    const distCounts = {};
    points.forEach(p => {
      if (p.district && p.district !== 'Unknown') {
        distCounts[p.district] = (distCounts[p.district] || 0) + 1;
      }
    });
    const sorted = Object.entries(distCounts).sort((a, b) => b[1] - a[1]);
    return {
      heinous,
      heinousPct: total > 0 ? ((heinous / total) * 100).toFixed(1) : '0.0',
      activeDistricts: sorted.length,
      peakDistrict: sorted[0]?.[0] || 'N/A',
      peakCount: sorted[0]?.[1] || 0,
    };
  }, [points, total]);

  const hasFilters = Boolean(crimeType || district || gravity !== 'all' || status || from || to);

  const handleReset = () => {
    setCrimeType('');
    setDistrict('');
    setGravity('all');
    setStatus('');
    setFrom('');
    setTo('');
    setResetTick(t => t + 1);
  };

  // Show at most 1,200 crisp markers in 'both' mode so canvas stays snappy, all in 'points' mode
  const renderedMarkers = useMemo(() => {
    if (mode === 'points') return points;
    if (mode === 'both') return points.filter(p => p.heinous).slice(0, 1200);
    return [];
  }, [mode, points]);

  if (error) {
    return (
      <div className="page-body">
        <div className="placeholder">
          <h3>Failed to load geospatial data</h3>
          <p>{error}</p>
          <button className="btn-ghost" onClick={fetchData}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-body map-page">
      {/* Controls Bar */}
      <div className="map-controls">
        <div className="map-ctrl-left">
          <select
            value={crimeType}
            onChange={e => setCrimeType(e.target.value)}
            className="map-select"
            aria-label="Filter by crime type"
          >
            {Object.entries(CRIME_TYPES).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>

          <select
            value={district}
            onChange={e => setDistrict(e.target.value)}
            className="map-select"
            aria-label="Filter by district"
          >
            <option value="">All Districts</option>
            {districts.map(d => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            value={status}
            onChange={e => setStatus(e.target.value)}
            className="map-select map-select-sm"
            aria-label="Filter by case status"
          >
            <option value="">All Statuses</option>
            {Object.entries(STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>

          <div className="map-mode-toggle" role="group" aria-label="Offence gravity filter">
            <button className={`mode-btn ${gravity === 'all' ? 'on' : ''}`} onClick={() => setGravity('all')}>All</button>
            <button className={`mode-btn ${gravity === 'heinous' ? 'on mode-btn-danger' : ''}`} onClick={() => setGravity('heinous')}>Heinous</button>
          </div>

          <input
            type="month"
            value={from}
            onChange={e => setFrom(e.target.value)}
            className="map-date"
            aria-label="From month"
            title="Start month"
          />
          <input
            type="month"
            value={to}
            onChange={e => setTo(e.target.value)}
            className="map-date"
            aria-label="To month"
            title="End month"
          />

          {hasFilters && (
            <button className="btn-ghost map-reset-btn" onClick={handleReset} title="Clear filters and reset view">
              Reset
            </button>
          )}
        </div>

        <div className="map-ctrl-right">
          <div className="map-mode-toggle" role="group" aria-label="Map layer mode">
            <button className={`mode-btn ${mode === 'heat' ? 'on' : ''}`} onClick={() => setMode('heat')}>Density</button>
            <button className={`mode-btn ${mode === 'both' ? 'on' : ''}`} onClick={() => setMode('both')}>Hybrid</button>
            <button className={`mode-btn ${mode === 'points' ? 'on' : ''}`} onClick={() => setMode('points')}>Points</button>
          </div>
        </div>
      </div>

      {/* Telemetry Strip */}
      <div className="map-telemetry">
        <div className="map-tel-item">
          <span className="map-tel-label">Incidents</span>
          <span className="map-tel-val">{loading ? '…' : total.toLocaleString()}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Heinous</span>
          <span className="map-tel-val map-tel-danger">
            {loading ? '…' : `${stats.heinous.toLocaleString()} (${stats.heinousPct}%)`}
          </span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Districts</span>
          <span className="map-tel-val">{loading ? '…' : stats.activeDistricts}</span>
        </div>
        <div className="map-tel-sep" />
        <div className="map-tel-item">
          <span className="map-tel-label">Peak Hotspot</span>
          <span className="map-tel-val map-tel-accent">
            {loading ? '…' : stats.peakDistrict !== 'N/A' ? `${stats.peakDistrict} (${stats.peakCount})` : 'N/A'}
          </span>
        </div>
      </div>

      <div className="map-container">
        <MapContainer
          center={KARNATAKA_CENTER}
          zoom={KARNATAKA_ZOOM}
          minZoom={5}
          maxZoom={18}
          preferCanvas={true}
          style={{ height: '100%', width: '100%', background: '#0B111C' }}
          zoomControl={false}
        >
          <MapController
            resetTick={resetTick}
            fitPoints={district ? points : null}
            mapRef={mapRef}
          />
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
            attribution='Tiles &copy; <a href="https://www.esri.com/" target="_blank" rel="noreferrer">Esri</a>'
            maxNativeZoom={16}
            maxZoom={18}
          />
          <TileLayer
            url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"
            maxNativeZoom={16}
            maxZoom={18}
          />
          {(mode === 'heat' || mode === 'both') && <HeatOverlay points={points} />}
          {renderedMarkers.map(p => (
            <CircleMarker
              key={p.id}
              center={[p.lat, p.lng]}
              radius={mode === 'both' ? 3.5 : (p.heinous ? 4.5 : 3)}
              pathOptions={{
                color: p.heinous ? '#fca5a5' : '#93c5fd',
                fillColor: p.heinous ? '#dc2626' : '#2563eb',
                fillOpacity: mode === 'both' ? 0.85 : 0.72,
                weight: 0.75,
              }}
            >
              <Popup>
                <div className="map-popup">
                  <div className="map-popup-head">
                    <span className="map-popup-id">{p.crimeNo}</span>
                    <span className={`map-popup-tag ${p.heinous ? 'heinous' : 'standard'}`}>
                      {p.heinous ? 'Heinous' : 'Standard'}
                    </span>
                  </div>
                  <div className="map-popup-crime">{CRIME_TYPES[String(p.type)] || 'Unknown Offence'}</div>
                  <div className="map-popup-meta">
                    <div><span>District</span><strong>{p.district}</strong></div>
                    {p.station && <div><span>Station</span><strong>{p.station}</strong></div>}
                    <div><span>Registered</span><strong>{p.date}</strong></div>
                    {p.statusId > 0 && <div><span>Status</span><strong>{STATUS_LABELS[p.statusId] || 'N/A'}</strong></div>}
                  </div>
                  <button className="map-popup-btn" onClick={() => onAskCase(p.crimeNo)}>
                    Investigate in Chat
                  </button>
                </div>
              </Popup>
            </CircleMarker>
          ))}
        </MapContainer>

        {/* Legend */}
        <div className="map-legend">
          {(mode === 'heat' || mode === 'both') && (
            <div className="map-legend-group">
              <span className="map-legend-title">Incident Density</span>
              <div className="map-legend-bar" />
              <div className="map-legend-scale"><span>Low</span><span>Moderate</span><span>Hotspot</span></div>
            </div>
          )}
          {(mode === 'points' || mode === 'both') && (
            <div className="map-legend-dots">
              <span><i style={{ background: '#dc2626', borderColor: '#fca5a5' }} />Heinous</span>
              {mode === 'points' && <span><i style={{ background: '#2563eb', borderColor: '#93c5fd' }} />Standard</span>}
              {mode === 'both' && <span className="map-legend-note">Heinous pins overlaid</span>}
            </div>
          )}
        </div>

        {/* Floating Zoom & Reset Controls */}
        <div className="map-zoom-controls">
          <button onClick={() => mapRef.current?.zoomIn()} title="Zoom in" aria-label="Zoom in">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
          </button>
          <button onClick={() => mapRef.current?.zoomOut()} title="Zoom out" aria-label="Zoom out">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2"><line x1="5" y1="12" x2="19" y2="12" /></svg>
          </button>
          <button onClick={() => mapRef.current?.setView(KARNATAKA_CENTER, KARNATAKA_ZOOM, { animate: true })} title="Reset map view" aria-label="Reset map view">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}
