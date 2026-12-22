/**
 * KAVACH 2.0 — Shared Real-Time Voice Engine Utilities
 *
 * Powers BOTH voice search surfaces (AI Assistant Composer & Voice Intelligence):
 *   1. Authenticated WebSocket streaming (services/voice-engine — Silero VAD + Faster-Whisper)
 *   2. Real-time adaptive RMS VAD with automatic end-of-speech stop -> Cloud STT
 *      (works on Catalyst Cloud HTTPS where serverless functions cannot host WebSockets)
 *   3. Shared 16 kHz mono PCM / WAV encoding
 */

export const DEFAULT_VOICE_URL = 'http://127.0.0.1:8010';
export const VOICE_URL_KEY = 'kavach_v2_voice_engine_url';
export const VOICE_MODE_KEY = 'kavach_v2_voice_mode'; // 'auto' | 'ws' | 'cloud_vad'

export function isLoopbackHost() {
  if (typeof window === 'undefined') return false;
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1';
}

export function getSavedVoiceEngineUrl() {
  try {
    const raw = (localStorage.getItem(VOICE_URL_KEY) || '').trim().replace(/\/+$/, '');
    return raw || DEFAULT_VOICE_URL;
  } catch (_) {
    return DEFAULT_VOICE_URL;
  }
}

export function saveVoiceEngineUrl(val) {
  const clean = String(val || '').trim().replace(/\/+$/, '');
  try {
    if (clean) localStorage.setItem(VOICE_URL_KEY, clean);
    else localStorage.removeItem(VOICE_URL_KEY);
  } catch (_) {}
  return clean || DEFAULT_VOICE_URL;
}

export function isLoopbackEngineUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(String(url || '').trim())
    || /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

/**
 * Only probe loopback 127.0.0.1:8010 from loopback frontend origins (avoids mixed-content errors
 * on HTTPS Catalyst Cloud). Non-loopback https:// / wss:// custom engines may be probed from anywhere.
 */
export function canProbeVoiceUrl(url) {
  const clean = String(url || '').trim();
  if (!clean) return false;
  if (isLoopbackEngineUrl(clean)) return isLoopbackHost();
  return /^(https|wss):\/\//i.test(clean);
}

export function toHttpBaseUrl(url) {
  return String(url || DEFAULT_VOICE_URL)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/ws\/voice$/i, '')
    .replace(/^wss:/i, 'https:')
    .replace(/^ws:/i, 'http:');
}

export function toWsVoiceUrl(url) {
  const clean = String(url || DEFAULT_VOICE_URL).trim().replace(/\/+$/, '');
  if (/^wss?:\/\//i.test(clean)) {
    return /\/ws\/voice$/i.test(clean) ? clean : `${clean}/ws/voice`;
  }
  return clean.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:') + '/ws/voice';
}

export function float32ToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function downsampleTo16k(input, inputRate) {
  if (!inputRate || inputRate <= 16000) return input;
  const ratio = inputRate / 16000;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) { sum += input[j]; count++; }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

export function encodeWavFromChunks(chunks, inputRate) {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  if (!total) return null;
  const merged = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { merged.set(c, off); off += c.length; }
  const samples = downsampleTo16k(merged, inputRate);
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buf);
  const w = (p, s) => { for (let i = 0; i < s.length; i++) view.setUint8(p + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true);
  w(8, 'WAVE'); w(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  w(36, 'data'); view.setUint32(40, samples.length * 2, true);
  const pcm = float32ToInt16(samples);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([buf], { type: 'audio/wav' });
}

export function computeRms(samples) {
  if (!samples || !samples.length) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Adaptive client-side Voice Activity Detector with pre-roll ring buffer and
 * automatic end-of-speech detection. Used for real-time Cloud STT auto-stop
 * whenever no persistent WebSocket voice server is reachable.
 */
export function createAutoStopVad(options = {}) {
  const {
    calibrationMs = 350,
    minThreshold = 0.015,
    maxThreshold = 0.06,
    thresholdMultiplier = 2.8,
    minSpeechMs = 160,
    endSilenceMs = 1200,
    preRollMs = 420,
    maxUtteranceMs = 20000,
    initialTimeoutMs = 10000,
  } = options;

  let elapsedMs = 0;
  let noiseSamples = [];
  let noiseFloor = 0.004;
  let threshold = minThreshold;
  let preRoll = [];
  let preRollMsTotal = 0;
  let utterance = [];
  let speechActive = false;
  let candidateSpeechMs = 0;
  let utteranceMs = 0;
  let silenceMs = 0;

  function reset() {
    elapsedMs = 0;
    noiseSamples = [];
    noiseFloor = 0.004;
    threshold = minThreshold;
    preRoll = [];
    preRollMsTotal = 0;
    utterance = [];
    speechActive = false;
    candidateSpeechMs = 0;
    utteranceMs = 0;
    silenceMs = 0;
  }

  function resetUtteranceOnly() {
    preRoll = [];
    preRollMsTotal = 0;
    utterance = [];
    speechActive = false;
    candidateSpeechMs = 0;
    utteranceMs = 0;
    silenceMs = 0;
    elapsedMs = Math.max(elapsedMs, calibrationMs);
  }

  function flush() {
    const chunks = speechActive && utterance.length > 0 ? utterance : [...preRoll, ...utterance];
    const hadSpeech = speechActive || utteranceMs >= minSpeechMs;
    resetUtteranceOnly();
    return { chunks, hadSpeech };
  }

  function push(rawSamples, sampleRate) {
    const chunk = new Float32Array(rawSamples);
    const frameMs = sampleRate > 0 ? (chunk.length / sampleRate) * 1000 : 40;
    const energy = computeRms(chunk);
    elapsedMs += frameMs;

    // 1. Maintain pre-roll buffer before speech starts so opening syllables aren't clipped
    if (!speechActive) {
      preRoll.push(chunk);
      preRollMsTotal += frameMs;
      while (preRollMsTotal > preRollMs && preRoll.length > 1) {
        const dropped = preRoll.shift();
        preRollMsTotal -= sampleRate > 0 ? (dropped.length / sampleRate) * 1000 : 40;
      }
    }

    // 2. Calibrate ambient noise floor briefly (still allows loud speech to trigger immediately)
    if (elapsedMs <= calibrationMs && energy < 0.05) {
      noiseSamples.push(energy);
      const avg = noiseSamples.reduce((s, v) => s + v, 0) / noiseSamples.length;
      noiseFloor = Math.max(0.003, avg);
      threshold = Math.min(maxThreshold, Math.max(minThreshold, noiseFloor * thresholdMultiplier));
    } else if (!speechActive && energy < threshold * 0.7) {
      // Slowly adapt ambient noise downward/upward during quiet periods
      noiseFloor = noiseFloor * 0.96 + energy * 0.04;
      threshold = Math.min(maxThreshold, Math.max(minThreshold, noiseFloor * thresholdMultiplier));
    }

    const isVoice = energy >= threshold;

    if (!speechActive) {
      if (isVoice) {
        candidateSpeechMs += frameMs;
        if (candidateSpeechMs >= minSpeechMs) {
          speechActive = true;
          silenceMs = 0;
          utterance = [...preRoll];
          preRoll = [];
          preRollMsTotal = 0;
          utteranceMs = candidateSpeechMs;
          return {
            event: 'speech_start',
            energy,
            threshold,
            speechActive: true,
            speechMs: utteranceMs,
            silenceMs: 0,
            chunks: null,
          };
        }
      } else {
        candidateSpeechMs = Math.max(0, candidateSpeechMs - frameMs * 0.5);
      }

      if (initialTimeoutMs > 0 && elapsedMs >= initialTimeoutMs) {
        return {
          event: 'no_speech_timeout',
          energy,
          threshold,
          speechActive: false,
          speechMs: 0,
          silenceMs: 0,
          chunks: null,
        };
      }

      return {
        event: null,
        energy,
        threshold,
        speechActive: false,
        speechMs: candidateSpeechMs,
        silenceMs: 0,
        chunks: null,
      };
    }

    // Active utterance: append chunk and track trailing silence
    utterance.push(chunk);
    utteranceMs += frameMs;

    if (isVoice) {
      silenceMs = 0;
    } else {
      silenceMs += frameMs;
    }

    if (silenceMs >= endSilenceMs) {
      const chunks = utterance;
      const speechMs = utteranceMs;
      resetUtteranceOnly();
      return {
        event: 'speech_end',
        energy,
        threshold,
        speechActive: false,
        speechMs,
        silenceMs,
        chunks,
      };
    }

    if (utteranceMs >= maxUtteranceMs) {
      const chunks = utterance;
      const speechMs = utteranceMs;
      resetUtteranceOnly();
      return {
        event: 'max_duration',
        energy,
        threshold,
        speechActive: false,
        speechMs,
        silenceMs,
        chunks,
      };
    }

    return {
      event: null,
      energy,
      threshold,
      speechActive: true,
      speechMs: utteranceMs,
      silenceMs,
      chunks: null,
    };
  }

  return { push, reset, resetUtteranceOnly, flush };
}

export async function probeVoiceEngine(engineUrl, timeoutMs = 1500) {
  const httpBase = toHttpBaseUrl(engineUrl);
  if (!canProbeVoiceUrl(httpBase)) return { ok: false, data: null, skipped: true };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const resp = await fetch(`${httpBase}/health`, { cache: 'no-store', signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return { ok: false, data: null };
    const data = await resp.json();
    return { ok: Boolean(data?.ok), data };
  } catch (_) {
    return { ok: false, data: null };
  }
}

export async function getVoiceSessionToken(engineUrl) {
  const httpBase = toHttpBaseUrl(engineUrl);
  let token = '';
  let wsBase = toWsVoiceUrl(engineUrl);

  try {
    const sResp = await fetch('/server/api/api/voice/session', { method: 'POST' });
    if (sResp.ok) {
      const sData = await sResp.json();
      if (sData.configured && sData.token) {
        token = sData.token;
        // Preserve custom remote wss:// base when configured; otherwise use API-returned wsUrl
        wsBase = isLoopbackEngineUrl(httpBase) ? (sData.wsUrl || wsBase) : wsBase;
      }
    }
  } catch (_) {}

  if (!token && isLoopbackEngineUrl(httpBase)) {
    const dResp = await fetch(`${httpBase}/api/dev-session`, { method: 'POST' });
    if (!dResp.ok) throw new Error('Could not obtain local voice session token.');
    const dData = await dResp.json();
    token = dData.token;
    wsBase = dData.wsUrl || wsBase;
  }

  if (!token) throw new Error('Voice WebSocket session token unavailable.');
  return { token, wsBase };
}

export async function openAuthenticatedVoiceWs({ engineUrl, language = 'auto', onMessage, onClose }) {
  const httpBase = toHttpBaseUrl(engineUrl);
  const probe = await probeVoiceEngine(httpBase, 1800);
  if (!probe.ok || !probe.data) {
    throw new Error(`Voice engine unreachable at ${httpBase}`);
  }
  const { token, wsBase } = await getVoiceSessionToken(engineUrl);
  const ws = new WebSocket(`${wsBase}?token=${encodeURIComponent(token)}`);
  ws.binaryType = 'arraybuffer';

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      try { ws.close(); } catch (_) {}
      reject(new Error('WebSocket connection timed out.'));
    }, 5000);
    ws.onopen = () => { clearTimeout(timeout); resolve(); };
    ws.onerror = () => { clearTimeout(timeout); reject(new Error('WebSocket connection failed.')); };
  });

  ws.onmessage = (evt) => {
    let msg;
    try { msg = JSON.parse(evt.data); } catch (_) { return; }
    onMessage?.(msg);
  };
  ws.onclose = (evt) => onClose?.(evt);
  ws.send(JSON.stringify({ type: 'config', language }));

  return { ws, health: probe.data, wsBase };
}

export async function transcribeWavCloud(wavBlob, language = 'en') {
  const fd = new FormData();
  fd.append('file', wavBlob, 'recording.wav');
  fd.append('language', language === 'kn' ? 'kn' : 'en');
  const t0 = performance.now();
  const resp = await fetch('/server/api/api/transcribe', { method: 'POST', body: fd });
  const data = await resp.json().catch(() => ({}));
  const latencyMs = Math.round(performance.now() - t0);
  if (!resp.ok) {
    const prefix = data.code ? `[${data.code}] ` : '';
    throw new Error(`${prefix}${data.error || `STT HTTP ${resp.status}`}`);
  }
  return {
    text: String(data.text || data.transcription || data.transcript || '').trim(),
    language: data.language || language,
    provider: data.provider || 'CLOUD_STT',
    latencyMs,
  };
}

export async function transcribeWavLocal(wavBlob, language = 'en', engineUrl = DEFAULT_VOICE_URL) {
  const httpBase = toHttpBaseUrl(engineUrl);
  const { token } = await getVoiceSessionToken(engineUrl);
  const fd = new FormData();
  fd.append('file', wavBlob, 'recording.wav');
  fd.append('language', language === 'kn' ? 'kn' : 'en');
  const t0 = performance.now();
  const resp = await fetch(`${httpBase}/api/transcribe-wav`, {
    method: 'POST',
    headers: { 'X-Voice-Token': token },
    body: fd,
  });
  const data = await resp.json().catch(() => ({}));
  const latencyMs = Math.round(performance.now() - t0);
  if (!resp.ok) throw new Error(data.detail || `Local STT HTTP ${resp.status}`);
  return {
    text: String(data.text || '').trim(),
    language: data.language || language,
    provider: 'LOCAL_WHISPER',
    latencyMs: data.latencyMs ?? latencyMs,
  };
}
