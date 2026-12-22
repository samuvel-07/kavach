import React, { useRef, useCallback, useState, useEffect } from 'react';
import { IconVoice, IconSend, IconStop } from './components/ui/Icons';
import {
  canProbeVoiceUrl,
  createAutoStopVad,
  downsampleTo16k,
  encodeWavFromChunks,
  float32ToInt16,
  getSavedVoiceEngineUrl,
  openAuthenticatedVoiceWs,
  transcribeWavCloud,
  transcribeWavLocal,
} from './utils/liveVoice';

export default function Composer({ value, onChange, onSend, onStop, loading, language, onLang }) {
  const taRef = useRef(null);
  const [listening, setListening] = useState(false);
  const [speechActive, setSpeechActive] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transportLabel, setTransportLabel] = useState(''); // 'Live WS' | 'Live Auto-Stop'
  const [partialText, setPartialText] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [voiceError, setVoiceError] = useState('');

  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const processorRef = useRef(null);
  const sourceRef = useRef(null);
  const gainRef = useRef(null);
  const wsRef = useRef(null);
  const vadRef = useRef(null);
  const modeRef = useRef(null); // 'ws' | 'cloud_vad'
  const sampleRateRef = useRef(16000);
  const errorTimerRef = useRef(null);
  const submittedRef = useRef(false);
  const intentionalCloseRef = useRef(false);
  const levelRafRef = useRef(0);
  const rawEnergyRef = useRef(0);
  const transcribingRef = useRef(false);

  const resize = useCallback(() => {
    const el = taRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 148) + 'px';
    }
  }, []);

  useEffect(() => { resize(); }, [value, resize]);
  useEffect(() => { transcribingRef.current = transcribing; }, [transcribing]);

  const showVoiceError = useCallback((msg) => {
    setVoiceError(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setVoiceError(''), 7000);
  }, []);

  const stopMeterLoop = useCallback(() => {
    if (levelRafRef.current) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = 0;
    }
    rawEnergyRef.current = 0;
    setMicLevel(0);
  }, []);

  const startMeterLoop = useCallback(() => {
    stopMeterLoop();
    const tick = () => {
      const scaled = Math.min(100, Math.round(rawEnergyRef.current * 420));
      setMicLevel(scaled);
      levelRafRef.current = requestAnimationFrame(tick);
    };
    levelRafRef.current = requestAnimationFrame(tick);
  }, [stopMeterLoop]);

  const releaseAll = useCallback(({ closeWs = true } = {}) => {
    stopMeterLoop();
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try { processorRef.current.disconnect(); } catch (_) {}
      processorRef.current = null;
    }
    if (sourceRef.current) { try { sourceRef.current.disconnect(); } catch (_) {} sourceRef.current = null; }
    if (gainRef.current) { try { gainRef.current.disconnect(); } catch (_) {} gainRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx.state !== 'closed') ctx.close().catch(() => {});
    }
    if (closeWs && wsRef.current) {
      intentionalCloseRef.current = true;
      const ws = wsRef.current;
      wsRef.current = null;
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'end' }));
        ws.close();
      } catch (_) {}
    }
    vadRef.current = null;
    modeRef.current = null;
    setListening(false);
    setSpeechActive(false);
  }, [stopMeterLoop]);

  useEffect(() => () => {
    releaseAll();
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
  }, [releaseAll]);

  const finalizeAndSearch = useCallback((text) => {
    const clean = String(text || '').trim();
    if (!clean || submittedRef.current) return;
    submittedRef.current = true;
    setPartialText('');
    onChange(clean);
    requestAnimationFrame(() => {
      resize();
      onSend(clean);
    });
  }, [onChange, onSend, resize]);

  const transcribeChunksAndSearch = useCallback(async (chunks, inputSampleRate) => {
    if (submittedRef.current || transcribingRef.current) return;
    releaseAll();
    const wavBlob = encodeWavFromChunks(chunks, inputSampleRate);
    if (!wavBlob || wavBlob.size < 4000) {
      showVoiceError('No speech detected. Speak clearly and try again.');
      return;
    }

    setTranscribing(true);
    setPartialText('');
    const engineUrl = getSavedVoiceEngineUrl();
    try {
      let result;
      try {
        result = await transcribeWavCloud(wavBlob, language === 'kn' ? 'kn' : 'en');
      } catch (cloudErr) {
        if (canProbeVoiceUrl(engineUrl)) {
          result = await transcribeWavLocal(wavBlob, language === 'kn' ? 'kn' : 'en', engineUrl);
        } else {
          throw cloudErr;
        }
      }
      if (!result.text) {
        showVoiceError('No speech detected. Speak clearly and try again.');
        return;
      }
      finalizeAndSearch(result.text);
    } catch (err) {
      showVoiceError(`${err.message || 'Voice transcription failed.'} You can also type your question below.`);
    } finally {
      setTranscribing(false);
      setTransportLabel('');
    }
  }, [language, releaseAll, finalizeAndSearch, showVoiceError]);

  const attachMicStream = useCallback(async (onAudioChunk) => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      stream.getTracks().forEach(t => t.stop());
      throw new Error('Audio recording is not supported in this browser.');
    }
    const audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const source = audioCtx.createMediaStreamSource(stream);
    const processor = audioCtx.createScriptProcessor(2048, 1, 1);
    const zeroGain = audioCtx.createGain();
    zeroGain.gain.value = 0;

    sampleRateRef.current = audioCtx.sampleRate || 48000;
    processor.onaudioprocess = (e) => {
      const raw = e.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < raw.length; i++) sumSq += raw[i] * raw[i];
      rawEnergyRef.current = Math.sqrt(sumSq / raw.length);
      onAudioChunk(raw, sampleRateRef.current);
    };

    source.connect(processor);
    processor.connect(zeroGain);
    zeroGain.connect(audioCtx.destination);

    streamRef.current = stream;
    audioCtxRef.current = audioCtx;
    sourceRef.current = source;
    processorRef.current = processor;
    gainRef.current = zeroGain;
  }, []);

  const startLiveVoice = useCallback(async () => {
    setVoiceError('');
    setPartialText('');
    submittedRef.current = false;
    intentionalCloseRef.current = false;

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      showVoiceError('[MIC_PERMISSION_DENIED] Microphone requires http://localhost:3000 or HTTPS.');
      return;
    }

    const engineUrl = getSavedVoiceEngineUrl();

    // Tier 1: Real-time WebSocket streaming (Silero VAD + Faster-Whisper + live partial text)
    if (canProbeVoiceUrl(engineUrl)) {
      try {
        const { ws } = await openAuthenticatedVoiceWs({
          engineUrl,
          language: language === 'kn' ? 'kn' : 'auto',
          onMessage: (msg) => {
            if (msg.type === 'vad') {
              rawEnergyRef.current = Math.max(rawEnergyRef.current, msg.energy || 0);
              setSpeechActive(Boolean(msg.active));
            } else if (msg.type === 'state') {
              if (msg.state === 'SPEECH_DETECTED') setSpeechActive(true);
              if (msg.state === 'TRANSCRIBING') {
                setSpeechActive(false);
                setTranscribing(true);
              }
            } else if (msg.type === 'partial') {
              if (msg.text) {
                setPartialText(msg.text);
                onChange(msg.text);
              }
            } else if (msg.type === 'final') {
              setTranscribing(false);
              releaseAll();
              if (msg.text) {
                setTransportLabel('');
                finalizeAndSearch(msg.text);
              } else {
                setTransportLabel('');
                showVoiceError('No speech detected. Speak clearly and try again.');
              }
            } else if (msg.type === 'error') {
              setTranscribing(false);
              releaseAll();
              setTransportLabel('');
              showVoiceError(`[${msg.code || 'VOICE_ERROR'}] ${msg.message || 'Voice stream failed.'}`);
            }
          },
          onClose: () => {
            if (intentionalCloseRef.current) return;
            if (modeRef.current === 'ws') {
              releaseAll({ closeWs: false });
              setTranscribing(false);
              setTransportLabel('');
            }
          },
        });

        wsRef.current = ws;
        modeRef.current = 'ws';
        setTransportLabel('Live WS · Silero VAD');
        await attachMicStream((raw, rate) => {
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            const pcm16 = float32ToInt16(downsampleTo16k(raw, rate));
            wsRef.current.send(pcm16.buffer);
          }
        });
        setListening(true);
        startMeterLoop();
        return;
      } catch (_) {
        // Gracefully fall through to Cloud Auto-Stop VAD when WS engine isn't online
        if (wsRef.current) {
          intentionalCloseRef.current = true;
          try { wsRef.current.close(); } catch (_) {}
          wsRef.current = null;
        }
      }
    }

    // Tier 2: Real-time adaptive VAD auto-stop -> Cloud STT (Zoho Zia / Groq Whisper)
    const vad = createAutoStopVad({
      endSilenceMs: 1200,
      minSpeechMs: 160,
      maxUtteranceMs: 20000,
      initialTimeoutMs: 10000,
    });
    vadRef.current = vad;
    modeRef.current = 'cloud_vad';
    setTransportLabel('Live Auto-Stop · Cloud STT');

    try {
      await attachMicStream((raw, rate) => {
        if (!vadRef.current || submittedRef.current) return;
        const ev = vadRef.current.push(raw, rate);
        if (ev.event === 'speech_start') {
          setSpeechActive(true);
        } else if (ev.event === 'speech_end' || ev.event === 'max_duration') {
          setSpeechActive(false);
          transcribeChunksAndSearch(ev.chunks, rate);
        } else if (ev.event === 'no_speech_timeout') {
          releaseAll();
          setTransportLabel('');
          showVoiceError('No speech detected. Click the mic when you are ready to speak.');
        }
      });
      setListening(true);
      startMeterLoop();
    } catch (err) {
      releaseAll();
      setTransportLabel('');
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        showVoiceError('[MIC_PERMISSION_DENIED] Microphone access denied. Allow mic permission in browser settings.');
      } else if (err.name === 'NotFoundError') {
        showVoiceError('No microphone detected on this device.');
      } else if (err.name === 'NotReadableError') {
        showVoiceError('Microphone is currently in use by another app.');
      } else {
        showVoiceError(err.message || 'Could not start microphone.');
      }
    }
  }, [language, onChange, attachMicStream, startMeterLoop, releaseAll, finalizeAndSearch, transcribeChunksAndSearch, showVoiceError]);

  const toggleMic = async () => {
    if (transcribing || loading) return;
    if (listening) {
      if (modeRef.current === 'ws' && wsRef.current?.readyState === WebSocket.OPEN) {
        if (speechActive || partialText) {
          wsRef.current.send(JSON.stringify({ type: 'commit' }));
          setTranscribing(true);
          setSpeechActive(false);
        } else {
          releaseAll();
          setTransportLabel('');
        }
        return;
      }
      if (modeRef.current === 'cloud_vad' && vadRef.current) {
        const { chunks, hadSpeech } = vadRef.current.flush();
        if (hadSpeech && chunks.length) {
          await transcribeChunksAndSearch(chunks, sampleRateRef.current);
        } else {
          releaseAll();
          setTransportLabel('');
        }
        return;
      }
      releaseAll();
      setTransportLabel('');
      return;
    }
    await startLiveVoice();
  };

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!loading && !listening && !transcribing && value.trim()) onSend();
    }
  };

  const placeholder = transcribing
    ? (language === 'kn' ? 'ಲಿಪ್ಯಂತರ ಮತ್ತು ಹುಡುಕಾಟ…' : 'Transcribing & searching…')
    : listening
      ? speechActive
        ? (language === 'kn' ? 'ಕೇಳುತ್ತಿದೆ… ನಿಲ್ಲಿಸಿದಾಗ ತಾನಾಗಿಯೇ ಹುಡುಕುತ್ತದೆ' : 'Hearing you… pause to search automatically')
        : (language === 'kn' ? 'ಮಾತನಾಡಿ… (ತಾನಾಗಿಯೇ ನಿಂತು ಹುಡುಕುತ್ತದೆ)' : 'Speak now… auto-stops & searches when you pause')
      : 'Ask about FIR records, CrimeNo, districts, or trends…';

  return (
    <div className="v2-composer-wrap">
      {voiceError && (
        <div className="v2-composer-alert" role="alert">
          <span>{voiceError}</span>
          <button type="button" className="v2-alert-dismiss" onClick={() => setVoiceError('')} aria-label="Dismiss error">×</button>
        </div>
      )}
      <div className={`v2-composer-box ${listening ? 'recording' : ''} ${speechActive ? 'speech-active' : ''}`}>
        <textarea
          ref={taRef}
          value={value}
          onChange={(e) => { onChange(e.target.value); resize(); }}
          onKeyDown={handleKey}
          placeholder={placeholder}
          rows={1}
          disabled={loading || transcribing}
          aria-label="Question input"
        />
        <div className="v2-composer-actions">
          <div className="v2-lang-seg" role="group" aria-label="Query language">
            <button
              className={`v2-lang-pill ${language === 'en' ? 'on' : ''}`}
              onClick={() => onLang('en')}
              type="button"
            >EN</button>
            <button
              className={`v2-lang-pill ${language === 'kn' ? 'on' : ''}`}
              onClick={() => onLang('kn')}
              type="button"
            >ಕನ್ನಡ</button>
          </div>

          <button
            type="button"
            className={`v2-mic-btn ${listening ? 'listening' : ''} ${speechActive ? 'speech' : ''} ${transcribing ? 'busy' : ''}`}
            onClick={toggleMic}
            disabled={loading || transcribing}
            title={transcribing ? 'Transcribing…' : listening ? 'Click to stop & search now (or pause speaking)' : `Live voice search (${language === 'kn' ? 'Kannada' : 'English'})`}
            aria-label={transcribing ? 'Transcribing audio' : listening ? 'Stop voice search' : 'Start live voice search'}
          >
            {listening ? <IconStop size={14} /> : <IconVoice size={16} />}
          </button>

          {loading ? (
            <button
              type="button"
              className="v2-stop-btn"
              onClick={onStop}
              title="Stop generation"
              aria-label="Stop generation"
            >
              <IconStop size={14} />
            </button>
          ) : (
            <button
              type="button"
              className="v2-send-btn"
              onClick={() => onSend(value)}
              disabled={!value.trim() || listening || transcribing}
              title="Send (Enter)"
              aria-label="Send message"
            >
              <IconSend size={15} />
            </button>
          )}
        </div>
      </div>

      <div className="v2-composer-foot">
        {(listening || transcribing) ? (
          <div className="v2-c-live-row" role="status">
            <span className={`v2-c-status ${listening ? 'voice' : ''}`}>
              {transcribing
                ? `${transportLabel ? `${transportLabel} · ` : ''}Transcribing & searching…`
                : speechActive
                  ? `${transportLabel} · Speaking detected · pause to auto-search`
                  : `${transportLabel} · Listening · speak naturally`}
            </span>
            {listening && (
              <span className="v2-mic-level" aria-hidden="true">
                <span className={`v2-mic-level-fill ${speechActive ? 'active' : ''}`} style={{ width: `${micLevel}%` }} />
              </span>
            )}
          </div>
        ) : (
          <span className="v2-c-hints">
            <kbd>Enter</kbd> send · <kbd>Shift+Enter</kbd> newline · <kbd>Ctrl+K</kbd> commands · Mic auto-stops &amp; searches on pause
          </span>
        )}
      </div>
    </div>
  );
}
