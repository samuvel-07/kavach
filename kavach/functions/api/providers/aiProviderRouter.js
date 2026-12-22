'use strict';

/**
 * KAVACH 2.0 | Stage 08 Modular Multi-Provider AI Router & Health Monitor
 *
 * Supported providers: ZOHO_QUICKML | GEMINI | GROQ | LOCAL | DETERMINISTIC
 * Provider states:
 *   CONFIGURED | READY | MISSING_CREDENTIALS | INVALID_CREDENTIALS |
 *   RATE_LIMITED | UNREACHABLE | DISABLED | DEGRADED
 *
 * Security:
 * - Never sends sensitive live FIR records to external providers.
 * - Dynamically discovers active chat models on Groq/Gemini/Ollama rather
 *   than hardcoding deprecated model IDs.
 * - Never fakes provider readiness.
 */

const { config, getMissingZohoConfig } = require('../config');
const { KavachError, withTimeout } = require('../lib/errors');

const PROVIDER_STATES = Object.freeze({
  CONFIGURED: 'CONFIGURED',
  READY: 'READY',
  MISSING_CREDENTIALS: 'MISSING_CREDENTIALS',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  RATE_LIMITED: 'RATE_LIMITED',
  UNREACHABLE: 'UNREACHABLE',
  DISABLED: 'DISABLED',
  DEGRADED: 'DEGRADED',
});

let _healthCache = { data: null, exp: 0 };
let _groqModelCache = { model: null, exp: 0 };
let _geminiModelCache = { model: null, exp: 0 };
let _ollamaModelCache = { model: null, exp: 0 };

function classifyHttpStatus(status) {
  if (status === 401 || status === 403) return PROVIDER_STATES.INVALID_CREDENTIALS;
  if (status === 429) return PROVIDER_STATES.RATE_LIMITED;
  if (status >= 500) return PROVIDER_STATES.DEGRADED;
  return PROVIDER_STATES.UNREACHABLE;
}

async function resolveGroqModel() {
  if (config.externalProviders.groqModel) return config.externalProviders.groqModel;
  if (_groqModelCache.model && Date.now() < _groqModelCache.exp) return _groqModelCache.model;

  const resp = await withTimeout(
    fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${config.externalProviders.groqApiKey}` },
    }),
    5000,
    'AI_SERVICE_UNAVAILABLE'
  );
  if (!resp.ok) {
    const err = new Error(`Groq models probe HTTP ${resp.status}`);
    err.httpStatus = resp.status;
    throw err;
  }
  const data = await resp.json();
  const ids = (data.data || []).map(m => String(m.id || '')).filter(Boolean);
  const preferred = [
    'qwen/qwen3.8-27b',
    'openai/gpt-oss-20b',
    'openai/gpt-oss-120b',
  ];
  let chosen = preferred.find(p => ids.includes(p));
  if (!chosen) {
    chosen = ids.find(id => !/whisper|guard|orpheus|safeguard|tts|embed/i.test(id)) || null;
  }
  if (!chosen) throw new Error('No supported chat model found on Groq account.');
  _groqModelCache = { model: chosen, exp: Date.now() + 10 * 60 * 1000 };
  return chosen;
}

async function resolveGeminiModel() {
  if (config.externalProviders.geminiModel) return config.externalProviders.geminiModel;
  if (_geminiModelCache.model && Date.now() < _geminiModelCache.exp) return _geminiModelCache.model;

  const resp = await withTimeout(
    fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(config.externalProviders.geminiApiKey)}`),
    5000,
    'AI_SERVICE_UNAVAILABLE'
  );
  if (!resp.ok) {
    const err = new Error(`Gemini models probe HTTP ${resp.status}`);
    err.httpStatus = resp.status;
    throw err;
  }
  const data = await resp.json();
  const gen = (data.models || [])
    .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map(m => String(m.name || '').replace(/^models\//, ''));
  const chosen = gen.find(n => /flash/i.test(n) && !/thinking|vision|preview/i.test(n)) || gen[0] || null;
  if (!chosen) throw new Error('No generateContent model available on Gemini key.');
  _geminiModelCache = { model: chosen, exp: Date.now() + 10 * 60 * 1000 };
  return chosen;
}

async function resolveOllamaModel() {
  if (config.externalProviders.ollamaModel) return config.externalProviders.ollamaModel;
  if (_ollamaModelCache.model && Date.now() < _ollamaModelCache.exp) return _ollamaModelCache.model;

  const resp = await withTimeout(fetch(`${config.externalProviders.ollamaUrl}/api/tags`), 2000, 'AI_SERVICE_UNAVAILABLE');
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
  const data = await resp.json();
  const models = (data.models || []).map(m => m.name).filter(Boolean);
  const chosen = models[0] || null;
  if (!chosen) throw new Error('Ollama is running but no local models are pulled.');
  _ollamaModelCache = { model: chosen, exp: Date.now() + 60 * 1000 };
  return chosen;
}

async function probeProvider(name) {
  switch (name) {
    case 'ZOHO_QUICKML': {
      const missing = getMissingZohoConfig({ requireQuickMl: true });
      if (missing.length > 0) {
        return {
          name,
          state: PROVIDER_STATES.MISSING_CREDENTIALS,
          model: config.zoho.quickMlModel,
          detail: `Missing: ${missing.join(', ')}`,
          external: false,
        };
      }
      return {
        name,
        state: PROVIDER_STATES.CONFIGURED,
        model: config.zoho.quickMlModel,
        detail: 'Credentials present in environment',
        external: false,
      };
    }
    case 'GROQ': {
      if (!config.allowSyntheticExternalFallback) {
        return { name, state: PROVIDER_STATES.DISABLED, model: null, detail: 'External fallback disabled by policy', external: true };
      }
      if (!config.externalProviders.groqApiKey) {
        return { name, state: PROVIDER_STATES.MISSING_CREDENTIALS, model: null, detail: 'GROQ_API_KEY not set', external: true };
      }
      try {
        const model = await resolveGroqModel();
        return { name, state: PROVIDER_STATES.READY, model, detail: `Verified via live models API (${model})`, external: true };
      } catch (err) {
        return {
          name,
          state: err.httpStatus ? classifyHttpStatus(err.httpStatus) : PROVIDER_STATES.UNREACHABLE,
          model: null,
          detail: String(err.message || err).slice(0, 140),
          external: true,
        };
      }
    }
    case 'GEMINI': {
      if (!config.allowSyntheticExternalFallback) {
        return { name, state: PROVIDER_STATES.DISABLED, model: null, detail: 'External fallback disabled by policy', external: true };
      }
      if (!config.externalProviders.geminiApiKey) {
        return { name, state: PROVIDER_STATES.MISSING_CREDENTIALS, model: null, detail: 'GEMINI_API_KEY not set', external: true };
      }
      try {
        const model = await resolveGeminiModel();
        return { name, state: PROVIDER_STATES.READY, model, detail: `Verified via live models API (${model})`, external: true };
      } catch (err) {
        return {
          name,
          state: err.httpStatus ? classifyHttpStatus(err.httpStatus) : PROVIDER_STATES.UNREACHABLE,
          model: null,
          detail: String(err.message || err).slice(0, 140),
          external: true,
        };
      }
    }
    case 'LOCAL': {
      // Skip local Ollama HTTP probe when running in Catalyst Cloud / production
      if (process.env.NODE_ENV === 'production' || process.env.X_ZOHO_CATALYST_IS_LOCAL === 'false') {
        return { name, state: PROVIDER_STATES.DISABLED, model: null, detail: 'Local Ollama disabled in cloud runtime', external: false };
      }
      try {
        const model = await resolveOllamaModel();
        return { name, state: PROVIDER_STATES.READY, model, detail: `Local Ollama ready (${model})`, external: false };
      } catch (err) {
        return { name, state: PROVIDER_STATES.UNREACHABLE, model: null, detail: `Ollama offline at ${config.externalProviders.ollamaUrl}`, external: false };
      }
    }
    case 'DETERMINISTIC':
      return {
        name,
        state: PROVIDER_STATES.READY,
        model: 'structured-planner-v2',
        detail: 'Read-only deterministic DB router & 14-tool orchestrator always ready',
        external: false,
      };
    default:
      return { name, state: PROVIDER_STATES.DISABLED, model: null, detail: 'Unknown provider', external: false };
  }
}

async function probeAllProviders({ force = false } = {}) {
  if (!force && _healthCache.data && Date.now() < _healthCache.exp) {
    return _healthCache.data;
  }
  const names = ['ZOHO_QUICKML', 'GROQ', 'GEMINI', 'LOCAL', 'DETERMINISTIC'];
  const list = await Promise.all(names.map(probeProvider));
  const byName = Object.fromEntries(list.map(p => [p.name, p]));
  const activeLlm = config.providerPriority.find(
    n => n !== 'DETERMINISTIC' && byName[n] && (byName[n].state === PROVIDER_STATES.READY || byName[n].state === PROVIDER_STATES.CONFIGURED)
  ) || null;

  const result = {
    checkedAt: new Date().toISOString(),
    providers: list,
    activeLlmProvider: activeLlm,
    activeLlmModel: activeLlm ? byName[activeLlm]?.model : null,
    llmAvailable: Boolean(activeLlm),
    syntheticExternalFallback: config.allowSyntheticExternalFallback,
    priority: config.providerPriority,
  };
  _healthCache = { data: result, exp: Date.now() + 20 * 1000 };
  return result;
}

async function callGroq(systemPrompt, userPrompt, maxTokens = 400) {
  const model = await resolveGroqModel();
  const resp = await withTimeout(
    fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.externalProviders.groqApiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        max_tokens: Math.max(128, maxTokens),
        temperature: 0.1,
      }),
    }),
    config.timeouts.llmMs,
    'AI_SERVICE_UNAVAILABLE',
    'Groq model request timed out.'
  );
  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 200);
    throw new KavachError('AI_SERVICE_UNAVAILABLE', `Groq returned HTTP ${resp.status}`, {
      status: 503,
      detail: errText,
      retryable: resp.status >= 500 || resp.status === 429,
    });
  }
  const data = await resp.json();
  const out = String(data.choices?.[0]?.message?.content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  if (!out) throw new Error('Groq returned empty output.');
  return { text: out, provider: 'GROQ', model, usage: data.usage || null };
}

async function callGemini(systemPrompt, userPrompt, maxTokens = 400) {
  const model = await resolveGeminiModel();
  const resp = await withTimeout(
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.externalProviders.geminiApiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: maxTokens },
      }),
    }),
    config.timeouts.llmMs,
    'AI_SERVICE_UNAVAILABLE',
    'Gemini request timed out.'
  );
  if (!resp.ok) {
    const errText = (await resp.text()).slice(0, 200);
    throw new KavachError('AI_SERVICE_UNAVAILABLE', `Gemini returned HTTP ${resp.status}`, {
      status: 503,
      detail: errText,
      retryable: resp.status >= 500 || resp.status === 429,
    });
  }
  const data = await resp.json();
  const out = String(data.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  if (!out) throw new Error('Gemini returned empty output.');
  return { text: out, provider: 'GEMINI', model, usage: data.usageMetadata || null };
}

async function callOllama(systemPrompt, userPrompt, maxTokens = 400) {
  const model = await resolveOllamaModel();
  const resp = await withTimeout(
    fetch(`${config.externalProviders.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        options: { temperature: 0.1, num_predict: maxTokens },
      }),
    }),
    config.timeouts.llmMs,
    'AI_SERVICE_UNAVAILABLE',
    'Local Ollama request timed out.'
  );
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
  const data = await resp.json();
  const out = String(data.message?.content || '').trim();
  if (!out) throw new Error('Ollama returned empty output.');
  return { text: out, provider: 'LOCAL', model, usage: null };
}

/**
 * Invokes the highest-priority available LLM provider.
 * Sensitive non-synthetic prompts MUST pass allowExternal=false.
 */
async function callWithFallback({
  systemPrompt,
  userPrompt,
  maxTokens = 400,
  zohoCall = null,
  allowExternal = config.allowSyntheticExternalFallback,
}) {
  const errors = [];
  for (const provider of config.providerPriority) {
    if (provider === 'DETERMINISTIC') continue;
    try {
      if (provider === 'ZOHO_QUICKML') {
        if (getMissingZohoConfig({ requireQuickMl: true }).length > 0 || !zohoCall) continue;
        const text = await zohoCall(systemPrompt, userPrompt, maxTokens);
        return { text, provider: 'ZOHO_QUICKML', model: config.zoho.quickMlModel, usage: null };
      }
      if (provider === 'GROQ') {
        if (!allowExternal || !config.externalProviders.groqApiKey) continue;
        return await callGroq(systemPrompt, userPrompt, maxTokens);
      }
      if (provider === 'GEMINI') {
        if (!allowExternal || !config.externalProviders.geminiApiKey) continue;
        return await callGemini(systemPrompt, userPrompt, maxTokens);
      }
      if (provider === 'LOCAL') {
        if (process.env.NODE_ENV === 'production' || process.env.X_ZOHO_CATALYST_IS_LOCAL === 'false') continue;
        return await callOllama(systemPrompt, userPrompt, maxTokens);
      }
    } catch (err) {
      errors.push(`${provider}: ${String(err.message || err).slice(0, 140)}`);
    }
  }

  throw new KavachError(
    'AI_SERVICE_UNAVAILABLE',
    errors.length > 0
      ? `No configured AI LLM provider succeeded (${errors.join(' | ')}). Structured database retrieval remains operational.`
      : 'No AI LLM provider is configured. Configure kavach/functions/api/.env (or GROQ_API_KEY / GEMINI_API_KEY / local Ollama). Structured database retrieval remains operational.',
    { status: 503, detail: errors.join(' | '), retryable: errors.length > 0 }
  );
}

module.exports = {
  PROVIDER_STATES,
  probeAllProviders,
  callWithFallback,
};
