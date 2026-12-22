import React, { useState, useRef, useCallback, useEffect } from 'react';
import AudioOrb from './components/voice/AudioOrb';
import ExecutionTimeline from './components/agent/ExecutionTimeline';
import AgentChartCard from './components/agent/AgentChartCard';
import VerificationBadge from './components/agent/VerificationBadge';
import { actionLabel } from './utils/uiActionDispatcher';
import {
  speakWithProvider,
  stopSpeaking,
  getTtsCapabilities,
} from './services/ttsProvider';
import {
  VOICE_MODE_KEY,
  canProbeVoiceUrl,
  createAutoStopVad,
  downsampleTo16k,
  encodeWavFromChunks,
  float32ToInt16,
  getSavedVoiceEngineUrl,
  isLoopbackHost,
  openAuthenticatedVoiceWs,
  probeVoiceEngine,
  saveVoiceEngineUrl as persistVoiceEngineUrl,
  transcribeWavCloud,
} from './utils/liveVoice';
import {
  IconVoice, IconStop, IconCopy, IconCheck, IconSpeaker,
} from './components/ui/Icons';

const MAX_RECONNECT_ATTEMPTS = 3;

export default function VoiceView({
  language,
  setLanguage,
  voiceStatus,
  autoSpeak = true,
  reducedMotion = false,
  sessionId = null,
  onDispatchUiAction,
  onOpenChatWithQuery,
}) {
  const [state, setState] = useState('IDLE');
  const [connStatus, setConnStatus] = useState('Checking…');
  const [wsEngineReady, setWsEngineReady] = useState(false);
  const [voiceMode, setVoiceMode] = useState(() => {
    try {
      const saved = localStorage.getItem(VOICE_MODE_KEY);
      return saved === 'ws' || saved === 'cloud_vad' || saved === 'auto' ? saved : 'auto';
    } catch (_) {
      return 'auto';
    }
  });
  const [allowBrowserSpeech, setAllowBrowserSpeech] = useState(false);
  const [activeProviderLabel, setActiveProviderLabel] = useState('Auto (Live WS / Cloud VAD)');
  const [retryDelayMs, setRetryDelayMs] = useState(0);
  const [engineUrl, setEngineUrl] = useState(getSavedVoiceEngineUrl);
  const [selectedLang, setSelectedLang] = useState('auto'); // auto | en | kn | hi | ta
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [muted, setMuted] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [activeTransport, setActiveTransport] = useState(null); // null | 'local_ws' | 'cloud_vad' | 'browser_speech' | 'text_only'

  const [partialText, setPartialText] = useState('');
  const [draftTranscript, setDraftTranscript] = useState('');
  const [detectedLang, setDetectedLang] = useState('');
  const [autoSubmit, setAutoSubmit] = useState(true);
  const [turns, setTurns] = useState([]);
  const [error, setError] = useState('');
  const [ttsNotice, setTtsNotice] = useState('');
  const [copiedIdx, setCopiedIdx] = useState(-1);
  const [textOnlyInput, setTextOnlyInput] = useState('');

  // Real measured telemetry only
  const [telemetry, setTelemetry] = useState({
    asrModel: 'N/A',
    computeMode: 'N/A',
    vadBackend: 'N/A',
    ttsProvider: getTtsCapabilities().provider,
    sttLatencyMs: null,
    responseLatencyMs: null,
  });

  const energyRef = useRef(0);
  const wsRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const procRef = useRef(null);
  const srcRef = useRef(null);
  const gainRef = useRef(null);
  const browserRecRef = useRef(null);
  const probeTimerRef = useRef(null);
  const backoffAttemptRef = useRef(0);
  const mutedRef = useRef(false);
  const speakingGuardRef = useRef(false); // Prevents Cloud VAD from transcribing KAVACH's own TTS
  const busyTranscribingRef = useRef(false);
  const cloudVadRef = useRef(null);
  const cloudSampleRateRef = useRef(16000);
  const turnIdRef = useRef(0);
  const askAbortRef = useRef(null);
  const reconnectCountRef = useRef(0);
  const intentionalCloseRef = useRef(false);
  const historyRef = useRef([]);
  const sessionActiveRef = useRef(false);
  const activeTransportRef = useRef(null);
  const submitQueryRef = useRef(null);

  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => { sessionActiveRef.current = sessionActive; }, [sessionActive]);
  useEffect(() => { activeTransportRef.current = activeTransport; }, [activeTransport]);

  const isLocalHost = isLoopbackHost();
  const canProbeCurrentUrl = canProbeVoiceUrl(engineUrl);
  const cloudSttReady = voiceStatus === 'cloud_ready' || voiceStatus === 'fallback_zia';

  const handleModeChange = (nextMode) => {
    setVoiceMode(nextMode);
    try { localStorage.setItem(VOICE_MODE_KEY, nextMode); } catch (_) {}
  };

  // Enumerate microphone devices safely
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices()
      .then(list => setDevices(list.filter(d => d.kind === 'audioinput')))
      .catch(() => {});
  }, [sessionActive]);

  const saveEngineUrl = (val) => {
    const clean = persistVoiceEngineUrl(val);
    setEngineUrl(clean);
  };

  const releaseMedia = useCallback(() => {
    if (procRef.current) {
      procRef.current.onaudioprocess = null;
      try { procRef.current.disconnect(); } catch (_) {}
      procRef.current = null;
    }
    if (srcRef.current) { try { srcRef.current.disconnect(); } catch (_) {} srcRef.current = null; }
    if (gainRef.current) { try { gainRef.current.disconnect(); } catch (_) {} gainRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      const c = audioCtxRef.current;
      audioCtxRef.current = null;
      if (c.state !== 'closed') c.close().catch(() => {});
    }
    cloudVadRef.current = null;
    speakingGuardRef.current = false;
    busyTranscribingRef.current = false;
    energyRef.current = 0;
  }, []);

  const sendWsState = useCallback((nextState, turnId = turnIdRef.current) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'client_state', state: nextState, turnId }));
    }
  }, []);

  const resumeCloudListening = useCallback(() => {
    speakingGuardRef.current = false;
    busyTranscribingRef.current = false;
    if (cloudVadRef.current) cloudVadRef.current.resetUtteranceOnly();
    if (sessionActiveRef.current && activeTransportRef.current === 'cloud_vad') {
      setState('LISTENING');
    }
  }, []);

  const endSession = useCallback(() => {
    intentionalCloseRef.current = true;
    stopSpeaking();
    if (browserRecRef.current) {
      try { browserRecRef.current.stop(); } catch (_) {}
      browserRecRef.current = null;
    }
    if (askAbortRef.current) { askAbortRef.current.abort(); askAbortRef.current = null; }
    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'end' }));
        }
        wsRef.current.close();
      } catch (_) {}
      wsRef.current = null;
    }
    releaseMedia();
    setSessionActive(false);
    setActiveTransport(null);
    setPartialText('');
    setConnStatus(wsEngineReady ? 'WS Engine Ready' : cloudSttReady ? 'Cloud Auto-Stop Ready' : 'Offline');
    setState('IDLE');
  }, [releaseMedia, wsEngineReady, cloudSttReady]);

  const probeEngine = useCallback(async () => {
    if (voiceMode === 'cloud_vad' || !canProbeCurrentUrl) {
      setWsEngineReady(false);
      if (!sessionActiveRef.current) {
        if (cloudSttReady) {
          setConnStatus('Cloud Auto-Stop Ready');
          setActiveProviderLabel('Live Auto-Stop · Cloud STT');
        } else if (!isLocalHost && voiceMode === 'auto') {
          setConnStatus('Cloud STT Needs Env');
        } else {
          setConnStatus('WS Engine Offline');
        }
      }
      return false;
    }

    const res = await probeVoiceEngine(engineUrl, 1800);
    if (res.ok && res.data) {
      const hData = res.data;
      setWsEngineReady(true);
      backoffAttemptRef.current = 0;
      setRetryDelayMs(0);
      setConnStatus(prev => (prev.startsWith('Connected') ? prev : 'WS Engine Ready'));
      setActiveProviderLabel(`Live WS · Faster-Whisper (${hData.model || hData.asrModel || 'base'})`);
      setTelemetry(prev => ({
        ...prev,
        asrModel: hData.model || hData.asrModel || 'base',
        computeMode: `${hData.device || 'cpu'} / ${hData.compute_type || hData.computeType || 'int8'}`,
        vadBackend: hData.vadBackend || 'silero-onnx',
      }));
      setError(prev => (prev.includes('Voice engine unreachable') ? '' : prev));
      setState(prev => (prev === 'ERROR' && !sessionActiveRef.current ? 'IDLE' : prev));
      return true;
    }

    setWsEngineReady(false);
    if (!sessionActiveRef.current) {
      setConnStatus(cloudSttReady && voiceMode === 'auto' ? 'Cloud Auto-Stop Ready' : 'WS Engine Offline');
      if (cloudSttReady && voiceMode === 'auto') setActiveProviderLabel('Live Auto-Stop · Cloud STT');
    }
    return false;
  }, [engineUrl, voiceMode, canProbeCurrentUrl, cloudSttReady, isLocalHost]);

  // Bounded exponential backoff auto-detection for local or custom wss:// voice engine
  useEffect(() => {
    let active = true;
    const schedule = () => {
      if (!active) return;
      const attempt = Math.min(backoffAttemptRef.current, 4);
      const delay = wsEngineReady ? 20000 : Math.min(30000, 2000 * Math.pow(2, attempt));
      setRetryDelayMs(canProbeCurrentUrl && voiceMode !== 'cloud_vad' ? delay : 0);
      probeTimerRef.current = setTimeout(async () => {
        if (!active) return;
        const ok = await probeEngine();
        if (!ok) backoffAttemptRef.current += 1;
        schedule();
      }, delay);
    };

    probeEngine().then(() => schedule());
    return () => {
      active = false;
      if (probeTimerRef.current) clearTimeout(probeTimerRef.current);
    };
  }, [probeEngine, wsEngineReady, voiceMode, canProbeCurrentUrl]);

  const handleManualRetry = async () => {
    backoffAttemptRef.current = 0;
    setConnStatus('Checking…');
    if (!canProbeCurrentUrl && voiceMode !== 'cloud_vad') {
      setConnStatus(cloudSttReady ? 'Cloud Auto-Stop Ready' : 'Cloud STT Needs Env');
      setError(
        cloudSttReady
          ? ''
          : 'No HTTPS/WSS voice engine configured and Cloud STT is offline. Enter a wss:// Voice Engine URL or configure ZOHO_*/GROQ_API_KEY.'
      );
      return;
    }
    const ok = await probeEngine();
    if (!ok && voiceMode === 'ws') {
      setError(`Voice engine unreachable at ${engineUrl}. Run services/voice-engine/start.ps1 or switch Live Mode to Auto / Cloud Auto-Stop.`);
    }
  };

  useEffect(() => () => endSession(), [endSession]);

  const handleInterrupt = useCallback(() => {
    const t0 = performance.now();
    turnIdRef.current += 1;
    stopSpeaking();
    speakingGuardRef.current = false;
    busyTranscribingRef.current = false;
    if (askAbortRef.current) { askAbortRef.current.abort(); askAbortRef.current = null; }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'interrupt', turnId: turnIdRef.current }));
    }
    if (cloudVadRef.current) cloudVadRef.current.resetUtteranceOnly();
    setPartialText('');
    setState(sessionActiveRef.current ? 'LISTENING' : 'IDLE');
    const intMs = Math.round(performance.now() - t0);
    fetch('/server/api/api/ops/voice-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interruptLatencyMs: intMs }),
    }).catch(() => {});
  }, []);

  const submitQuery = useCallback(async (transcript, langCode, sttLatencyMs = null) => {
    const clean = String(transcript || '').trim();
    if (!clean) return;

    const myTurn = ++turnIdRef.current;
    if (askAbortRef.current) askAbortRef.current.abort();
    const controller = new AbortController();
    askAbortRef.current = controller;

    speakingGuardRef.current = true;
    setError('');
    setTtsNotice('');
    setState('UNDERSTANDING');
    sendWsState('UNDERSTANDING', myTurn);

    const t0 = performance.now();
    try {
      const apiLang = langCode === 'kn' ? 'kn' : 'en';
      setState('RETRIEVING');
      sendWsState('RETRIEVING', myTurn);

      const resp = await fetch('/server/api/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: clean,
          history: historyRef.current.slice(-4),
          language: apiLang,
          sessionId,
        }),
        signal: controller.signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (myTurn !== turnIdRef.current) return; // Stale turn invalidated by barge-in / interrupt

      setState('VERIFYING');
      sendWsState('VERIFYING', myTurn);

      const responseMs = Math.round(performance.now() - t0);
      setTelemetry(prev => ({
        ...prev,
        sttLatencyMs: sttLatencyMs != null ? sttLatencyMs : prev.sttLatencyMs,
        responseLatencyMs: responseMs,
      }));

      if (!resp.ok) {
        throw new Error(`${data.code ? `[${data.code}] ` : ''}${data.error || `HTTP ${resp.status}`}`);
      }

      if (data.sql) {
        historyRef.current = [...historyRef.current, { question: clean, sql: data.sql }].slice(-6);
      }

      const entry = {
        id: data.requestId || `t-${Date.now()}`,
        question: clean,
        answer: data.answer,
        intent: data.intent,
        language: langCode || apiLang,
        evidence: data.evidence || [],
        sql: data.sql,
        uiActions: Array.isArray(data.uiActions) ? data.uiActions : [],
        chart: data.chart || null,
        timeline: Array.isArray(data.timeline) ? data.timeline : [],
        verification: data.verification || null,
        policyDecision: data.policyDecision || null,
        auditDigest: data.auditDigest || null,
        sttLatencyMs,
        responseLatencyMs: responseMs,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setTurns(prev => [entry, ...prev]);
      setDraftTranscript('');
      setPartialText('');

      if (onDispatchUiAction && Array.isArray(data.uiActions)) {
        for (const act of data.uiActions) {
          if (act.type === 'OPEN_REPORT_PREVIEW') onDispatchUiAction(act);
        }
      }

      if (autoSpeak && data.answer) {
        const res = speakWithProvider(data.answer, langCode || apiLang, {
          onStart: () => {
            if (myTurn === turnIdRef.current) {
              speakingGuardRef.current = true;
              setState('SPEAKING');
              sendWsState('SPEAKING', myTurn);
            }
          },
          onEnd: () => {
            if (myTurn === turnIdRef.current) {
              resumeCloudListening();
              const next = sessionActiveRef.current ? 'LISTENING' : 'IDLE';
              setState(next);
              sendWsState(next, myTurn);
            }
          },
          onEnergy: (e) => { energyRef.current = e; },
        });
        if (!res.ok) {
          setTtsNotice(res.reason);
          setTelemetry(prev => ({ ...prev, ttsProvider: 'Text-only fallback' }));
          resumeCloudListening();
        } else {
          setTelemetry(prev => ({ ...prev, ttsProvider: res.provider }));
        }
      } else {
        resumeCloudListening();
        const next = sessionActiveRef.current ? 'LISTENING' : 'IDLE';
        setState(next);
        sendWsState(next, myTurn);
      }
    } catch (err) {
      if (err.name === 'AbortError' || myTurn !== turnIdRef.current) return;
      setError(String(err.message || err));
      speakingGuardRef.current = false;
      busyTranscribingRef.current = false;
      if (cloudVadRef.current) cloudVadRef.current.resetUtteranceOnly();
      setState('ERROR');
    } finally {
      if (myTurn === turnIdRef.current) askAbortRef.current = null;
    }
  }, [autoSpeak, sendWsState, sessionId, onDispatchUiAction, resumeCloudListening]);

  useEffect(() => { submitQueryRef.current = submitQuery; }, [submitQuery]);

  const transcribeCloudChunks = useCallback(async (chunks, sampleRate) => {
    if (busyTranscribingRef.current || !chunks?.length) return;
    const wav = encodeWavFromChunks(chunks, sampleRate);
    if (!wav || wav.size < 4000) {
      resumeCloudListening();
      return;
    }

    busyTranscribingRef.current = true;
    speakingGuardRef.current = true;
    setState('TRANSCRIBING');
    setPartialText('');

    try {
      const langParam = selectedLang === 'kn' ? 'kn' : 'en';
      const result = await transcribeWavCloud(wav, langParam);
      setDetectedLang(result.language || langParam);
      setTelemetry(prev => ({
        ...prev,
        sttLatencyMs: result.latencyMs,
        asrModel: result.provider === 'ZOHO_ZIA' ? 'Zoho Zia STT' : 'Groq Whisper Turbo',
      }));

      if (!result.text) {
        resumeCloudListening();
        return;
      }

      setDraftTranscript(result.text);
      if (autoSubmit && submitQueryRef.current) {
        fetch('/server/api/api/ops/voice-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sttLatencyMs: result.latencyMs, language: result.language || langParam, ok: true }),
        }).catch(() => {});
        await submitQueryRef.current(result.text, result.language || langParam, result.latencyMs);
      } else {
        resumeCloudListening();
      }
    } catch (err) {
      setError(String(err.message || err));
      speakingGuardRef.current = false;
      busyTranscribingRef.current = false;
      if (cloudVadRef.current) cloudVadRef.current.resetUtteranceOnly();
      setState('ERROR');
    }
  }, [selectedLang, autoSubmit, resumeCloudListening]);

  const startMicPipeline = useCallback(async (mode, ws) => {
    const constraints = {
      audio: {
        deviceId: selectedDeviceId ? { exact: selectedDeviceId } : undefined,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(2048, 1, 1);
    const zeroGain = audioCtx.createGain();
    zeroGain.gain.value = 0;

    const rate = audioCtx.sampleRate || 48000;
    cloudSampleRateRef.current = rate;

    if (mode === 'cloud_vad') {
      cloudVadRef.current = createAutoStopVad({
        endSilenceMs: 1200,
        minSpeechMs: 160,
        maxUtteranceMs: 20000,
        initialTimeoutMs: 0, // Continuous conversation mode
      });
    }

    processor.onaudioprocess = (e) => {
      if (mutedRef.current) { energyRef.current = 0; return; }
      const raw = e.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < raw.length; i++) sumSq += raw[i] * raw[i];
      energyRef.current = Math.sqrt(sumSq / raw.length);

      if (mode === 'local_ws' && ws && ws.readyState === WebSocket.OPEN) {
        const pcm16 = float32ToInt16(downsampleTo16k(raw, rate));
        ws.send(pcm16.buffer);
      } else if (mode === 'cloud_vad' && cloudVadRef.current) {
        if (speakingGuardRef.current || busyTranscribingRef.current) return;
        const ev = cloudVadRef.current.push(raw, rate);
        if (ev.event === 'speech_start') {
          setState('SPEECH_DETECTED');
        } else if (ev.event === 'speech_end' || ev.event === 'max_duration') {
          transcribeCloudChunks(ev.chunks, rate);
        }
      }
    };

    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(audioCtx.destination);

    streamRef.current = stream;
    audioCtxRef.current = audioCtx;
    srcRef.current = source;
    procRef.current = processor;
    gainRef.current = zeroGain;
  }, [selectedDeviceId, transcribeCloudChunks]);

  const flushCloudVadNow = useCallback(async () => {
    if (!cloudVadRef.current || busyTranscribingRef.current) return;
    const { chunks, hadSpeech } = cloudVadRef.current.flush();
    if (hadSpeech && chunks.length) {
      await transcribeCloudChunks(chunks, cloudSampleRateRef.current);
    } else {
      resumeCloudListening();
    }
  }, [transcribeCloudChunks, resumeCloudListening]);

  const connectWsEngine = useCallback(async () => {
    const { ws, health: hData } = await openAuthenticatedVoiceWs({
      engineUrl,
      language: selectedLang,
      onMessage: (msg) => {
        if (msg.type === 'session_ready') {
          setTelemetry(prev => ({
            ...prev,
            asrModel: msg.model || prev.asrModel,
            computeMode: `${msg.device || 'auto'} / ${msg.computeType || 'auto'}`,
            vadBackend: msg.vadBackend || prev.vadBackend,
          }));
        } else if (msg.type === 'state') {
          setState(msg.state);
        } else if (msg.type === 'vad') {
          energyRef.current = msg.energy || 0;
        } else if (msg.type === 'barge_in') {
          turnIdRef.current += 1;
          stopSpeaking();
          if (askAbortRef.current) { askAbortRef.current.abort(); askAbortRef.current = null; }
          setPartialText('');
        } else if (msg.type === 'partial') {
          setPartialText(msg.text || '');
          if (msg.language) setDetectedLang(msg.language);
        } else if (msg.type === 'final') {
          setPartialText('');
          setDraftTranscript(msg.text || '');
          setDetectedLang(msg.language || '');
          setTelemetry(prev => ({
            ...prev,
            sttLatencyMs: msg.latencyMs ?? prev.sttLatencyMs,
            computeMode: `${msg.device || 'N/A'} / ${msg.computeType || 'N/A'}`,
            asrModel: msg.model || prev.asrModel,
          }));
          if (msg.text && autoSubmit && submitQueryRef.current) {
            fetch('/server/api/api/ops/voice-event', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sttLatencyMs: msg.latencyMs, language: msg.language || selectedLang, ok: true }),
            }).catch(() => {});
            submitQueryRef.current(msg.text, msg.language || selectedLang, msg.latencyMs);
          }
        } else if (msg.type === 'error') {
          setError(`[${msg.code}] ${msg.message}`);
          if (msg.code === 'SESSION_TIMEOUT') endSession();
        }
      },
      onClose: () => {
        if (intentionalCloseRef.current) return;
        if (reconnectCountRef.current < MAX_RECONNECT_ATTEMPTS && sessionActiveRef.current) {
          reconnectCountRef.current += 1;
          setConnStatus(`Reconnecting (${reconnectCountRef.current}/${MAX_RECONNECT_ATTEMPTS})…`);
          setTimeout(() => {
            if (!intentionalCloseRef.current && sessionActiveRef.current) {
              connectWsEngine().catch(() => setConnStatus('Disconnected'));
            }
          }, 1200 * reconnectCountRef.current);
        } else {
          setConnStatus('Disconnected');
          setState('IDLE');
          setSessionActive(false);
          releaseMedia();
        }
      },
    });

    wsRef.current = ws;
    reconnectCountRef.current = 0;
    setConnStatus('Connected (Live WS)');
    setActiveTransport('local_ws');
    setActiveProviderLabel(`Live WS · Faster-Whisper (${hData.model || hData.asrModel || 'base'})`);
    setTelemetry(prev => ({
      ...prev,
      asrModel: hData.model || hData.asrModel || 'base',
      computeMode: hData.computeType !== 'unloaded' ? `${hData.device} / ${hData.computeType || hData.compute_type}` : (hData.device || 'auto'),
      vadBackend: hData.vadBackend || 'silero-onnx',
    }));

    await startMicPipeline('local_ws', ws);
    setSessionActive(true);
    setState('LISTENING');
  }, [engineUrl, selectedLang, autoSubmit, endSession, releaseMedia, startMicPipeline]);

  const startCloudVadSession = useCallback(async () => {
    setActiveTransport('cloud_vad');
    setConnStatus('Live Auto-Stop (Cloud)');
    setActiveProviderLabel('Live Auto-Stop · Cloud STT');
    setTelemetry(prev => ({
      ...prev,
      asrModel: 'Cloud Zia / Whisper',
      computeMode: 'Online API (Auto-Stop WAV)',
      vadBackend: 'Adaptive RMS VAD (1.2s)',
    }));
    await startMicPipeline('cloud_vad', null);
    setSessionActive(true);
    setState('LISTENING');
  }, [startMicPipeline]);

  const startBrowserSpeechFallback = useCallback(() => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return false;
    const rec = new SpeechRec();
    rec.lang = selectedLang === 'kn' ? 'kn-IN' : 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    rec.onstart = () => {
      setSessionActive(true);
      setActiveTransport('browser_speech');
      setConnStatus('Fallback: Browser Speech');
      setActiveProviderLabel('Browser SpeechRecognition');
      setState('LISTENING');
    };
    rec.onresult = (event) => {
      let interim = '';
      let finalTxt = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (res.isFinal) finalTxt += res[0].transcript;
        else interim += res[0].transcript;
      }
      if (interim) setPartialText(interim);
      if (finalTxt.trim()) {
        setPartialText('');
        setDraftTranscript(finalTxt.trim());
        setDetectedLang(selectedLang === 'auto' ? 'en' : selectedLang);
        if (autoSubmit && submitQueryRef.current) {
          submitQueryRef.current(finalTxt.trim(), selectedLang === 'auto' ? 'en' : selectedLang);
        }
      }
    };
    rec.onerror = (e) => {
      setError(`[BROWSER_SPEECH_ERROR] ${e.error || 'Speech recognition failed.'}`);
      setState('ERROR');
      setSessionActive(false);
    };
    rec.onend = () => {
      browserRecRef.current = null;
      setSessionActive(false);
      setState(prev => (prev === 'LISTENING' ? 'IDLE' : prev));
    };
    browserRecRef.current = rec;
    rec.start();
    return true;
  }, [selectedLang, autoSubmit]);

  const startSession = async () => {
    setError('');
    setTtsNotice('');
    intentionalCloseRef.current = false;

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('[MIC_PERMISSION_DENIED] Voice requires http://localhost:3000 or HTTPS. Use text-only input on the right.');
      setActiveTransport('text_only');
      setState('ERROR');
      return;
    }

    setState('CONNECTING');
    setConnStatus('Connecting…');

    // Explicit Cloud Auto-Stop VAD mode
    if (voiceMode === 'cloud_vad') {
      if (!cloudSttReady) {
        setError('Cloud STT is not configured. Configure ZOHO_* or GROQ_API_KEY, or switch Live Mode to Auto / WebSocket.');
        setState('IDLE');
        setConnStatus('Cloud STT Needs Env');
        return;
      }
      try {
        await startCloudVadSession();
        return;
      } catch (micErr) {
        setError(`[MIC_PERMISSION_DENIED] ${micErr.message}`);
        setState('ERROR');
        setConnStatus('Mic Denied');
        return;
      }
    }

    // Priority 1 (auto or ws): Authenticated Live WebSocket Streaming (Silero VAD + Faster-Whisper)
    if (canProbeCurrentUrl || voiceMode === 'ws') {
      try {
        await connectWsEngine();
        setWsEngineReady(true);
        return;
      } catch (wsErr) {
        if (voiceMode === 'ws') {
          setActiveTransport('text_only');
          setConnStatus('WS Engine Offline');
          setError(`Live WebSocket unreachable at ${engineUrl} (${wsErr.message}). Start services/voice-engine/start.ps1 or switch Live Mode to Auto.`);
          setState('IDLE');
          return;
        }
      }
    }

    // Priority 2 (auto fallback): Real-time Cloud Auto-Stop VAD (works on Catalyst Cloud HTTPS!)
    if (cloudSttReady) {
      try {
        await startCloudVadSession();
        return;
      } catch (micErr) {
        setError(`[MIC_PERMISSION_DENIED] ${micErr.message}`);
        setState('ERROR');
        setConnStatus('Mic Denied');
        return;
      }
    }

    // Priority 3: Opt-in Browser SpeechRecognition fallback
    if (allowBrowserSpeech && startBrowserSpeechFallback()) {
      setTtsNotice('WS engine and Cloud STT offline · using Browser Speech Recognition.');
      return;
    }

    setActiveTransport('text_only');
    setConnStatus('Offline');
    setActiveProviderLabel('Manual Text Input');
    setError('No live voice backend available. Start services/voice-engine/start.ps1 locally, configure Cloud STT env vars, enable Browser Speech fallback, or use text input.');
    setState('IDLE');
  };

  const handleLangChange = (val) => {
    setSelectedLang(val);
    if (val === 'en' || val === 'kn') setLanguage(val);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'config', language: val }));
    }
  };

  const handleCopy = (idx, text) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(-1), 1500);
  };

  const handleReplay = (text, lang) => {
    const res = speakWithProvider(text, lang, { onEnergy: (e) => { energyRef.current = e; } });
    if (!res.ok) setTtsNotice(res.reason);
  };

  const hasBrowserSpeech = typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const connTone = (connStatus.startsWith('Connected') || connStatus === 'WS Engine Ready' || connStatus === 'Cloud Auto-Stop Ready' || connStatus.startsWith('Live Auto-Stop'))
    ? 'ok'
    : (connStatus.startsWith('Fallback') || connStatus.startsWith('Checking'))
      ? 'warn'
      : 'err';

  return (
    <div className="page-body vw-page">
      <div className="vw-layout">
        {/* CENTER: Audio-Reactive Orb Stage + Normal-Flow Alerts + Controls + Tech Panel */}
        <div className="vw-center">
          <div className="vw-head">
            <div>
              <h2>Voice Intelligence</h2>
              <span className="vw-sub">Real-time hands-free speaking · Auto-stops on pause &amp; searches · Zero raw audio retention</span>
            </div>
            <div className="vw-status-group">
              <span className={`v2-status-dot-pill tone-${connTone}`} title="Voice backend connection status">
                <i />
                <span>{connStatus}</span>
              </span>
              <button type="button" className="btn-ghost vw-retry-btn" onClick={handleManualRetry}>
                Retry Connection
              </button>
            </div>
          </div>

          <div className="vw-orb-stage">
            <AudioOrb state={state} energyRef={energyRef} reducedMotion={reducedMotion} size={210} />
            <div className="vw-state-row">
              <span className="vw-state-pill mono">State: {state}</span>
              <span className="vw-provider-pill mono">Mode: {activeProviderLabel}</span>
            </div>
            {partialText && <div className="vw-partial">“{partialText}”</div>}
          </div>

          {/* Dedicated normal-flow alert container · NEVER overlaps buttons or orb */}
          {(error || ttsNotice || (!wsEngineReady && retryDelayMs > 0 && voiceMode === 'ws')) && (
            <div className="vw-alerts">
              {activeTransport === 'browser_speech' && (
                <div className="v2-callout warn vw-alert-box">
                  <span>Using Browser Speech Recognition (live interim captions).</span>
                </div>
              )}
              {ttsNotice && (
                <div className="v2-callout warn vw-alert-box">
                  <span>{ttsNotice}</span>
                  <button type="button" className="v2-alert-dismiss" onClick={() => setTtsNotice('')} aria-label="Dismiss notice">×</button>
                </div>
              )}
              {error && (
                <div className="v2-callout err vw-alert-box" role="alert">
                  <span>{error}</span>
                  <button type="button" className="v2-alert-dismiss" onClick={() => setError('')} aria-label="Dismiss error">×</button>
                </div>
              )}
              {!wsEngineReady && voiceMode === 'ws' && !error && !sessionActive && retryDelayMs > 0 && (
                <div className="v2-callout warn vw-alert-box">
                  <span>Voice WebSocket engine offline ({engineUrl}). Auto-retrying in {Math.round(retryDelayMs / 1000)}s · switch Live Mode to Auto for Cloud Auto-Stop VAD.</span>
                </div>
              )}
            </div>
          )}

          {/* Bottom Controls */}
          <div className="vw-controls">
            {!sessionActive ? (
              <button className="vw-btn primary" onClick={startSession}>
                <IconVoice size={16} /> Start Live Session
              </button>
            ) : (
              <>
                {activeTransport === 'cloud_vad' && (
                  <button
                    className="vw-btn primary"
                    onClick={flushCloudVadNow}
                    disabled={state !== 'SPEECH_DETECTED'}
                    title="Send the current utterance immediately instead of waiting for silence"
                  >
                    <IconStop size={15} /> Send Now
                  </button>
                )}
                <button className="vw-btn" onClick={() => setMuted(m => {
                  const next = !m;
                  if (wsRef.current?.readyState === WebSocket.OPEN) {
                    wsRef.current.send(JSON.stringify({ type: 'mute', muted: next }));
                  }
                  if (next && cloudVadRef.current) cloudVadRef.current.resetUtteranceOnly();
                  return next;
                })}>
                  {muted ? 'Unmute' : 'Mute'}
                </button>
              </>
            )}

            <button
              className="vw-btn"
              onClick={handleInterrupt}
              disabled={!sessionActive && state !== 'SPEAKING'}
              title="Stop playback and cancel active response"
            >
              Interrupt
            </button>

            <button
              className="vw-btn danger"
              onClick={endSession}
              disabled={!sessionActive && connStatus === 'Disconnected'}
            >
              End Session
            </button>

            <select
              className="map-select map-select-sm"
              value={selectedLang}
              onChange={e => handleLangChange(e.target.value)}
              aria-label="Recognition language"
            >
              <option value="auto">Auto Detect</option>
              <option value="en">English (en)</option>
              <option value="kn">Kannada (kn)</option>
              <option value="hi">Hindi (hi)</option>
              <option value="ta">Tamil (ta)</option>
            </select>

            {devices.length > 0 && (
              <select
                className="map-select"
                value={selectedDeviceId}
                onChange={e => setSelectedDeviceId(e.target.value)}
                aria-label="Microphone device"
              >
                <option value="">Default Microphone</option>
                {devices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Technical Measurements Panel (Real metrics only) */}
          <div className="vw-tech-panel">
            <div><span>ASR Model</span><strong className="mono">{telemetry.asrModel}</strong></div>
            <div><span>Compute Mode</span><strong className="mono">{telemetry.computeMode}</strong></div>
            <div><span>VAD Backend</span><strong className="mono">{telemetry.vadBackend}</strong></div>
            <div><span>TTS Provider</span><strong className="mono">{telemetry.ttsProvider}</strong></div>
            <div><span>STT Latency</span><strong className="mono">{telemetry.sttLatencyMs != null ? `${telemetry.sttLatencyMs} ms` : 'N/A'}</strong></div>
            <div><span>Response Latency</span><strong className="mono">{telemetry.responseLatencyMs != null ? `${telemetry.responseLatencyMs} ms` : 'N/A'}</strong></div>
          </div>

          {/* Engine Mode + Endpoint Config */}
          <div className="vw-config-row">
            <label className="vw-cfg-lbl">
              <span>Live Mode</span>
              <select
                className="map-select map-select-sm"
                value={voiceMode}
                onChange={e => handleModeChange(e.target.value)}
                disabled={sessionActive}
                aria-label="Voice transport mode"
              >
                <option value="auto">Auto (Live WS → Cloud VAD)</option>
                <option value="cloud_vad">Cloud Auto-Stop VAD</option>
                <option value="ws">Live WebSocket (ws:// / wss://)</option>
              </select>
            </label>

            {voiceMode !== 'cloud_vad' && (
              <label className="vw-cfg-lbl">
                <span>WS Voice Engine</span>
                <input
                  type="text"
                  value={engineUrl}
                  onChange={e => saveEngineUrl(e.target.value)}
                  placeholder={isLocalHost ? 'http://127.0.0.1:8010' : 'wss://your-voice-engine'}
                  className="net-search"
                  aria-label="Voice engine URL"
                />
              </label>
            )}

            <label className="vw-cfg-check">
              <input type="checkbox" checked={autoSubmit} onChange={e => setAutoSubmit(e.target.checked)} />
              Auto-search on pause
            </label>

            {hasBrowserSpeech && (
              <label className="vw-cfg-check" title="Opt-in live browser captions when WS engine and Cloud STT are unavailable">
                <input type="checkbox" checked={allowBrowserSpeech} onChange={e => setAllowBrowserSpeech(e.target.checked)} />
                Browser Speech fallback
              </label>
            )}
          </div>
        </div>

        {/* RIGHT PANEL: Editable Transcript + History + Evidence */}
        <aside className="vw-right">
          <div className="vw-draft-card">
            <div className="vw-draft-head">
              <strong>Live / Editable Transcript</strong>
              {detectedLang && <span className="intent-badge">{detectedLang.toUpperCase()}</span>}
            </div>
            <textarea
              value={draftTranscript || textOnlyInput}
              onChange={e => {
                if (draftTranscript) setDraftTranscript(e.target.value);
                else setTextOnlyInput(e.target.value);
              }}
              placeholder="Speech transcript appears here · edit before submitting or type a text-only fallback query…"
              rows={3}
            />
            <button
              className="action-cta-btn"
              onClick={() => submitQuery(draftTranscript || textOnlyInput, detectedLang || language)}
              disabled={!(draftTranscript || textOnlyInput).trim()}
            >
              Run Governed Query
            </button>
          </div>

          <div className="vw-history">
            <div className="vw-draft-head">
              <strong>Conversation History ({turns.length})</strong>
            </div>
            {turns.length === 0 ? (
              <div className="ai-recent-empty">Start a live session and speak naturally · KAVACH stops on pause and searches automatically.</div>
            ) : (
              turns.map((t, i) => (
                <div key={t.id} className="voice-turn-card">
                  <div className="vt-q-row">
                    <span className="vt-q">“{t.question}”</span>
                    <span className="mono vt-time">{t.time}</span>
                  </div>
                  <div className="vt-a">{t.answer}</div>
                  <VerificationBadge
                    verification={t.verification}
                    policyDecision={t.policyDecision}
                    auditDigest={t.auditDigest}
                  />
                  {t.chart && <AgentChartCard chart={t.chart} height={180} />}
                  {Array.isArray(t.uiActions) && t.uiActions.filter(a => a.type !== 'RENDER_CHART').length > 0 && (
                    <div className="vw-ev-chips" style={{ marginTop: 6 }}>
                      {t.uiActions.filter(a => a.type !== 'RENDER_CHART').map((act, aIdx) => (
                        <button
                          key={`${act.type}-${aIdx}`}
                          className="tbl-action-btn"
                          onClick={() => onDispatchUiAction?.(act)}
                        >
                          {actionLabel(act)}
                        </button>
                      ))}
                    </div>
                  )}
                  <ExecutionTimeline timeline={t.timeline} />
                  {t.evidence?.length > 0 && (
                    <div className="vw-ev-chips">
                      {t.evidence.slice(0, 5).map(cn => (
                        <span key={cn} className="v2-f-chip mono">{cn}</span>
                      ))}
                    </div>
                  )}
                  <div className="vt-foot">
                    {t.intent && <span className="intent-badge">{t.intent}</span>}
                    {t.sttLatencyMs != null && <span className="mono trace-timings">stt {t.sttLatencyMs}ms</span>}
                    <span className="mono trace-timings">api {t.responseLatencyMs}ms</span>
                    <div className="vt-actions">
                      <button className="tbl-action-btn" onClick={() => handleReplay(t.answer, t.language)} title="Replay TTS">
                        <IconSpeaker size={12} />
                      </button>
                      <button className="tbl-action-btn" onClick={() => handleCopy(i, t.answer)} title="Copy answer">
                        {copiedIdx === i ? <IconCheck size={12} /> : <IconCopy size={12} />}
                      </button>
                      {onOpenChatWithQuery && (
                        <button className="tbl-action-btn" onClick={() => onOpenChatWithQuery(t.question)}>
                          Assistant
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
