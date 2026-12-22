/**
 * Pluggable TTS provider abstraction (zero paid APIs required).
 * Detects genuine language voices and refuses to silently misread Kannada
 * with an English voice when no Kannada voice is installed.
 */

function loadVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices() || [];
}

function normalizeLangTag(lang) {
  const l = String(lang || 'en').toLowerCase();
  if (l.startsWith('kn')) return 'kn';
  if (l.startsWith('hi')) return 'hi';
  if (l.startsWith('ta')) return 'ta';
  return 'en';
}

export function detectTextLanguage(text, fallbackLang = 'en') {
  const s = String(text || '');
  if (!s) return normalizeLangTag(fallbackLang);
  const kn = (s.match(/[\u0C80-\u0CFF]/g) || []).length;
  const hi = (s.match(/[\u0900-\u097F]/g) || []).length;
  const ta = (s.match(/[\u0B80-\u0BFF]/g) || []).length;
  const threshold = Math.max(3, s.length * 0.12);
  if (kn >= threshold) return 'kn';
  if (hi >= threshold) return 'hi';
  if (ta >= threshold) return 'ta';
  return normalizeLangTag(fallbackLang);
}

export function findVoiceForLanguage(lang) {
  const target = normalizeLangTag(lang);
  const voices = loadVoices();
  if (!voices.length) return null;

  if (target === 'en') {
    return (
      voices.find(v => /^en[-_]IN/i.test(v.lang)) ||
      voices.find(v => /^en[-_](GB|US)/i.test(v.lang)) ||
      voices.find(v => /^en/i.test(v.lang)) ||
      null
    );
  }
  return voices.find(v => v.lang.toLowerCase().startsWith(target)) || null;
}

export function getTtsCapabilities() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { provider: 'Unavailable', supported: { en: false, kn: false, hi: false, ta: false } };
  }
  return {
    provider: 'Browser SpeechSynthesis',
    supported: {
      en: Boolean(findVoiceForLanguage('en')),
      kn: Boolean(findVoiceForLanguage('kn')),
      hi: Boolean(findVoiceForLanguage('hi')),
      ta: Boolean(findVoiceForLanguage('ta')),
    },
  };
}

export function stopSpeaking() {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function speakWithProvider(text, preferredLang = 'en', { onStart, onEnd, onEnergy } = {}) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { ok: false, provider: 'none', reason: 'Speech synthesis is not supported in this browser.' };
  }

  const detected = detectTextLanguage(text, preferredLang);
  const voice = findVoiceForLanguage(detected);

  // Never silently read Kannada/Hindi/Tamil with an English fallback voice
  if (!voice && detected !== 'en') {
    const names = { kn: 'Kannada', hi: 'Hindi', ta: 'Tamil' };
    return {
      ok: false,
      provider: 'text-only',
      language: detected,
      reason: `No ${names[detected] || detected} TTS voice is installed on this browser/OS · showing verified text response instead.`,
    };
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = voice ? voice.lang : 'en-IN';
  if (voice) utterance.voice = voice;
  utterance.rate = 0.98;
  utterance.pitch = 1.0;

  let pulseTimer = null;
  const clearPulse = () => {
    if (pulseTimer) { clearInterval(pulseTimer); pulseTimer = null; }
    onEnergy?.(0);
  };

  utterance.onstart = () => {
    onStart?.();
    let t = 0;
    pulseTimer = setInterval(() => {
      t += 0.28;
      onEnergy?.(0.32 + Math.abs(Math.sin(t)) * 0.42);
    }, 60);
  };
  utterance.onend = () => { clearPulse(); onEnd?.(); };
  utterance.onerror = () => { clearPulse(); onEnd?.(); };

  window.speechSynthesis.speak(utterance);
  return { ok: true, provider: `Browser SpeechSynthesis (${voice ? voice.name : 'en-IN'})`, language: detected };
}
