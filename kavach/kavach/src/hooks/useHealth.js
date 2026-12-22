import { useState, useEffect, useCallback } from 'react';

const DEFAULT_VOICE_URL = 'http://127.0.0.1:8010';

export function isLocalOrigin() {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1';
}

export function useHealth(pollMs = 30000) {
  const [health, setHealth] = useState({
    checked: false,
    apiOnline: false,
    aiConfigured: false,
    aiAvailable: false,
    activeAiProvider: 'DETERMINISTIC',
    activeAiModel: '',
    ziaConfigured: false,
    cloudSttAvailable: false,
    activeSttProvider: 'NONE',
    runtime: 'cloud',
    providers: [],
    version: '',
    localVoice: { online: false, asrReady: false, device: '', computeType: '', model: '' },
    lastCheckedAt: null,
  });

  const checkHealth = useCallback(async () => {
    let api = null;
    try {
      const resp = await fetch('/server/api/health', { cache: 'no-store' });
      if (resp.ok) api = await resp.json();
    } catch (_) {
      api = null;
    }

    // Never probe http://127.0.0.1:8010 from deployed HTTPS Catalyst Cloud origins (avoids mixed-content errors)
    let localVoice = { online: false, asrReady: false, device: '', computeType: '', model: '' };
    if (isLocalOrigin()) {
      const voiceUrl = (() => {
        try { return localStorage.getItem('kavach_v2_voice_engine_url') || DEFAULT_VOICE_URL; } catch (_) { return DEFAULT_VOICE_URL; }
      })();
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1600);
        const vr = await fetch(`${voiceUrl}/health`, { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(t);
        if (vr.ok) {
          const vd = await vr.json();
          localVoice = {
            online: Boolean(vd.ok),
            asrReady: Boolean(vd.asr_ready ?? vd.modelLoaded),
            device: vd.device || '',
            computeType: vd.compute_type || vd.computeType || '',
            model: vd.model || vd.asrModel || '',
            vadReady: Boolean(vd.vad_ready ?? vd.vadBackend === 'silero-onnx'),
          };
        }
      } catch (_) {
        localVoice = { online: false, asrReady: false, device: '', computeType: '', model: '' };
      }
    }

    setHealth({
      checked: true,
      apiOnline: Boolean(api?.ok),
      aiConfigured: Boolean(api?.aiConfigured),
      aiAvailable: Boolean(api?.aiAvailable),
      activeAiProvider: api?.activeAiProvider || 'DETERMINISTIC',
      activeAiModel: api?.activeAiModel || '',
      ziaConfigured: Boolean(api?.ziaConfigured),
      cloudSttAvailable: Boolean(api?.cloudSttAvailable || api?.ziaConfigured),
      activeSttProvider: api?.activeSttProvider || (api?.ziaConfigured ? 'ZOHO_ZIA' : 'NONE'),
      runtime: api?.runtime || (isLocalOrigin() ? 'local' : 'cloud'),
      providers: Array.isArray(api?.providers) ? api.providers : [],
      version: api?.version || '',
      localVoice,
      lastCheckedAt: new Date().toISOString(),
    });
  }, []);

  useEffect(() => {
    checkHealth();
    const id = setInterval(checkHealth, pollMs);
    return () => clearInterval(id);
  }, [checkHealth, pollMs]);

  const micAvailable = typeof window !== 'undefined'
    && Boolean(window.isSecureContext)
    && Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  // Cloud-first STT status
  const voiceStatus = !health.checked
    ? 'checking'
    : !micAvailable
      ? 'no_mic'
      : health.cloudSttAvailable
        ? 'cloud_ready'
        : health.localVoice.online
          ? 'ready'
          : health.apiOnline
            ? 'local_offline'
            : 'offline';

  const aiStatus = !health.checked
    ? 'checking'
    : !health.apiOnline
      ? 'offline'
      : health.aiConfigured || health.aiAvailable
        ? 'ready'
        : 'deterministic';

  return { health, aiStatus, voiceStatus, micAvailable, checkHealth };
}
