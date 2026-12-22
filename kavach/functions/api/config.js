'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Resolve .env robustly both when executed directly from kavach/functions/api/
 * AND when executed from Catalyst's local copy kavach/.build/functions/api/.
 * Never overrides variables already set in process.env.
 */
function findEnvCandidates() {
  return [
    path.resolve(__dirname, '.env'),
    path.resolve(__dirname, '..', '..', '..', 'functions', 'api', '.env'),
  ];
}

function isPlaceholder(val) {
  const s = String(val || '').trim();
  if (!s) return true;
  return /^replace_with_/i.test(s) || /<PROJECT_ID>/i.test(s) || /<ENDPOINT_NAME>/i.test(s) || /^your_/i.test(s);
}

function isGenAiEndpointUrl(url) {
  return /\/genai\/endpoints\//i.test(String(url || ''));
}

function inferEndpointModelName(url, fallback) {
  const m = String(url || '').match(/\/genai\/endpoints\/([^/?#]+)/i);
  return m ? decodeURIComponent(m[1]) : fallback;
}

function loadLocalEnv() {
  const loadedFrom = [];
  for (const envPath of findEnvCandidates()) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!(key in process.env) && !isPlaceholder(val)) {
          process.env[key] = val;
        }
      }
      loadedFrom.push(envPath);
    } catch (err) {
      console.warn('[config] Failed to read local .env file:', err.message);
    }
  }
  return loadedFrom;
}

const loadedEnvFiles = loadLocalEnv();

function cleanEnv(key, fallback = '') {
  const v = process.env[key];
  return isPlaceholder(v) ? fallback : String(v).trim();
}

function parseCsvList(value) {
  return String(value || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
}

const config = {
  nodeEnv: cleanEnv('NODE_ENV', 'development'),
  loadedEnvFiles,
  adminKey: cleanEnv('KAVACH_ADMIN_KEY', ''),
  allowAnonDev: process.env.ALLOW_ANON_DEV === 'true' && process.env.NODE_ENV !== 'production',
  supervisorEmails: parseCsvList(process.env.SUPERVISOR_EMAILS),
  restrictedEmails: parseCsvList(process.env.RESTRICTED_EMAILS || 'lokesh.demo@kavach.local'),
  mailFrom: cleanEnv('KAVACH_MAIL_FROM', ''),
  elevationTtlMinutes: Math.min(480, Math.max(5, parseInt(process.env.ELEVATION_TTL_MINUTES || '60', 10) || 60)),
  enableDemoUserEndpoint: process.env.ENABLE_DEMO_USER_ENDPOINT === 'true',
  // Synthetic demo dataset flag: allows authorized fallback providers using existing free quotas
  allowSyntheticExternalFallback: process.env.ALLOW_SYNTHETIC_EXTERNAL_FALLBACK !== 'false',
  // Optional provider priority override (comma-separated)
  providerPriority: parseCsvList(process.env.AI_PROVIDER_PRIORITY || 'zoho_quickml,groq,gemini,local,deterministic')
    .map(s => s.toUpperCase()),

  zoho: {
    clientId: cleanEnv('ZOHO_CLIENT_ID', ''),
    clientSecret: cleanEnv('ZOHO_CLIENT_SECRET', ''),
    refreshToken: cleanEnv('ZOHO_REFRESH_TOKEN', ''),
    orgId: cleanEnv('ZOHO_CATALYST_ORG', ''),
    quickMlUrl: cleanEnv('ZOHO_QUICKML_URL', ''),
    quickMlModel: cleanEnv('ZOHO_QUICKML_MODEL', inferEndpointModelName(cleanEnv('ZOHO_QUICKML_URL', ''), 'crm-di-glm47b_30b_it')),
    quickMlEndpointKey: cleanEnv('ZOHO_QUICKML_ENDPOINT_KEY', ''),
    quickMlEnv: cleanEnv('ZOHO_QUICKML_ENV', 'Development'),
    ziaTranscribeUrl: cleanEnv('ZOHO_ZIA_TRANSCRIBE_URL', 'https://api.catalyst.zoho.in/quickml/api/v1/models/zia/audio/transcribe'),
    oauthTokenUrl: cleanEnv('ZOHO_OAUTH_TOKEN_URL', 'https://accounts.zoho.in/oauth/v2/token'),
  },

  externalProviders: {
    groqApiKey: cleanEnv('GROQ_API_KEY', ''),
    groqModel: cleanEnv('GROQ_MODEL', ''), // Auto-discovered from live /openai/v1/models when blank
    geminiApiKey: cleanEnv('GEMINI_API_KEY', ''),
    geminiModel: cleanEnv('GEMINI_MODEL', ''), // Auto-discovered from live /v1beta/models when blank
    ollamaUrl: cleanEnv('OLLAMA_URL', 'http://127.0.0.1:11434'),
    ollamaModel: cleanEnv('OLLAMA_MODEL', ''), // Auto-discovered from /api/tags when blank
  },

  voiceEngine: {
    url: cleanEnv('VOICE_ENGINE_URL', 'http://127.0.0.1:8010'),
    wsUrl: cleanEnv('VOICE_ENGINE_WS_URL', 'ws://127.0.0.1:8010/ws/voice'),
    sessionSecret: cleanEnv('VOICE_SESSION_SECRET', ''),
    sessionTtlSeconds: Math.max(60, parseInt(process.env.VOICE_SESSION_TTL_S || '600', 10) || 600),
  },

  timeouts: {
    llmMs: Math.max(2000, parseInt(process.env.LLM_TIMEOUT_MS || '25000', 10) || 25000),
    dbMs: Math.max(1000, parseInt(process.env.QUERY_TIMEOUT_MS || '15000', 10) || 15000),
    sttMs: Math.max(2000, parseInt(process.env.STT_TIMEOUT_MS || '25000', 10) || 25000),
  },

  limits: {
    maxRows: Math.min(200, Math.max(10, parseInt(process.env.MAX_QUERY_ROWS || '100', 10) || 100)),
    maxSelfCorrections: 2,
    supportedLanguages: ['en', 'kn'],
  },
};

function getMissingZohoConfig({ requireQuickMl = false } = {}) {
  const missing = [];
  if (!config.zoho.clientId) missing.push('ZOHO_CLIENT_ID');
  if (!config.zoho.clientSecret) missing.push('ZOHO_CLIENT_SECRET');
  if (!config.zoho.refreshToken) missing.push('ZOHO_REFRESH_TOKEN');
  if (!config.zoho.orgId) missing.push('ZOHO_CATALYST_ORG');
  if (requireQuickMl && !config.zoho.quickMlUrl) missing.push('ZOHO_QUICKML_URL');
  if (requireQuickMl && isGenAiEndpointUrl(config.zoho.quickMlUrl) && !config.zoho.quickMlEndpointKey) {
    missing.push('ZOHO_QUICKML_ENDPOINT_KEY');
  }
  return missing;
}

function getSafeEnvReport() {
  const check = (val) => (val ? 'CONFIGURED' : 'MISSING');
  return {
    ZOHO_CLIENT_ID: check(config.zoho.clientId),
    ZOHO_CLIENT_SECRET: check(config.zoho.clientSecret),
    ZOHO_REFRESH_TOKEN: check(config.zoho.refreshToken),
    ZOHO_CATALYST_ORG: check(config.zoho.orgId),
    ZOHO_QUICKML_URL: check(config.zoho.quickMlUrl),
    ZOHO_QUICKML_ENDPOINT_KEY: check(config.zoho.quickMlEndpointKey),
    GROQ_API_KEY: check(config.externalProviders.groqApiKey),
    GEMINI_API_KEY: check(config.externalProviders.geminiApiKey),
    KAVACH_ADMIN_KEY: check(config.adminKey),
    KAVACH_MAIL_FROM: check(config.mailFrom),
    VOICE_SESSION_SECRET: check(config.voiceEngine.sessionSecret),
    AUDIT_CHECKPOINT_SECRET: check(cleanEnv('AUDIT_CHECKPOINT_SECRET', '')),
  };
}

module.exports = { config, getMissingZohoConfig, getSafeEnvReport, findEnvCandidates, isPlaceholder, isGenAiEndpointUrl };
