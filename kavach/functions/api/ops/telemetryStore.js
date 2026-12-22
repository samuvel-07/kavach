'use strict';

const fs = require('fs');
const path = require('path');

/**
 * KAVACH 2.0 — Stage 06 Real Runtime Telemetry Store (MLOps / LLMOps)
 *
 * Strictly records ACTUAL measured runtime observations.
 * Returns null for metrics with zero samples so the UI honestly renders
 * "No measurements available" — never fabricates data.
 */

const MAX_SAMPLES = 500;

function pushBounded(arr, val) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return;
  arr.push(val);
  if (arr.length > MAX_SAMPLES) arr.shift();
}

function summarizeNumbers(arr) {
  if (!Array.isArray(arr) || arr.length === 0) {
    return { count: 0, avg: null, p50: null, p95: null, min: null, max: null };
  }
  const sorted = [...arr].sort((a, b) => a - b);
  const sum = sorted.reduce((s, v) => s + v, 0);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    count: sorted.length,
    avg: Number((sum / sorted.length).toFixed(1)),
    p50: Number(pct(50).toFixed(1)),
    p95: Number(pct(95).toFixed(1)),
    min: Number(sorted[0].toFixed(1)),
    max: Number(sorted[sorted.length - 1].toFixed(1)),
  };
}

function createTelemetryStore() {
  const voice = {
    sttLatencyMs: [],
    endpointDetectionMs: [],
    wer: [],
    cer: [],
    timeToFirstAudioMs: [],
    interruptLatencyMs: [],
    byLanguage: {}, // { en: { ok, total }, kn: { ok, total } }
  };

  const llm = {
    modelCounts: {},
    requestDurationsMs: [],
    ttftMs: [],
    generationDurationsMs: [],
    toolSelectionOk: 0,
    toolSelectionTotal: 0,
    retries: 0,
    providerFallbacks: 0,
    promptTokens: 0,
    completionTokens: 0,
    tokenSamples: 0,
  };

  const db = {
    queryGenDurationsMs: [],
    execDurationsMs: [],
    execOk: 0,
    execTotal: 0,
    semanticChecksPassed: 0,
    semanticChecksTotal: 0,
    selfCorrections: 0,
    emptyResults: 0,
  };

  const gov = {
    verificationStates: {
      VERIFIED: 0,
      PARTIALLY_VERIFIED: 0,
      INSUFFICIENT_EVIDENCE: 0,
      REQUIRES_CLARIFICATION: 0,
      ACCESS_RESTRICTED: 0,
    },
  };

  const system = {
    requestVolume: 0,
    failureCount: 0,
    latenciesMs: [],
    recentRequests: [], // compact ring for latency time-series chart
    startedAt: new Date().toISOString(),
  };

  function recordAskOutcome(payload = {}, { ok = true, durationMs = 0, modelName = null } = {}) {
    system.requestVolume += 1;
    if (!ok) system.failureCount += 1;
    pushBounded(system.latenciesMs, durationMs);
    system.recentRequests.push({
      ts: new Date().toISOString().slice(11, 19),
      ms: Math.max(0, Math.round(Number(durationMs) || 0)),
      ok: Boolean(ok),
      source: payload?.trace?.querySource || 'api',
    });
    if (system.recentRequests.length > 60) system.recentRequests.shift();

    const timings = payload?.trace?.timings || {};
    if (timings.planMs != null) pushBounded(db.queryGenDurationsMs, timings.planMs);
    if (timings.sqlExecMs != null) pushBounded(db.execDurationsMs, timings.sqlExecMs);
    if (timings.answerMs != null) {
      pushBounded(llm.generationDurationsMs, timings.answerMs);
      pushBounded(llm.requestDurationsMs, timings.answerMs);
    }

    if (modelName) {
      llm.modelCounts[modelName] = (llm.modelCounts[modelName] || 0) + 1;
    }
    if (payload?.trace?.selfCorrected) {
      db.selfCorrections += 1;
      llm.retries += 1;
    }
    if (payload?.degraded) {
      llm.providerFallbacks += 1;
    }
    if (payload?.sql || (Array.isArray(payload?.toolCalls) && payload.toolCalls.length > 0)) {
      db.execTotal += 1;
      if (ok && !(payload?.toolCalls || []).every(t => t.status === 'error')) {
        db.execOk += 1;
      }
      if (payload?.code === 'EMPTY_RESULTS' || (payload?.rowCount === 0 && payload?.sql)) {
        db.emptyResults += 1;
      }
    }
    if (Array.isArray(payload?.toolCalls) && payload.toolCalls.length > 0) {
      llm.toolSelectionTotal += payload.toolCalls.length;
      llm.toolSelectionOk += payload.toolCalls.filter(t => t.status === 'ok').length;
    }
    if (payload?.verification?.state) {
      const st = payload.verification.state;
      if (st in gov.verificationStates) gov.verificationStates[st] += 1;
      const checks = payload.verification.numericalChecks || [];
      if (checks.length > 0) {
        db.semanticChecksTotal += checks.length;
        db.semanticChecksPassed += checks.filter(c => c.passed).length;
      }
    }
  }

  function recordVoiceEvent(ev = {}) {
    if (ev.sttLatencyMs != null) pushBounded(voice.sttLatencyMs, Number(ev.sttLatencyMs));
    if (ev.endpointDetectionMs != null) pushBounded(voice.endpointDetectionMs, Number(ev.endpointDetectionMs));
    if (ev.timeToFirstAudioMs != null) pushBounded(voice.timeToFirstAudioMs, Number(ev.timeToFirstAudioMs));
    if (ev.interruptLatencyMs != null) pushBounded(voice.interruptLatencyMs, Number(ev.interruptLatencyMs));
    if (ev.wer != null) pushBounded(voice.wer, Number(ev.wer));
    if (ev.cer != null) pushBounded(voice.cer, Number(ev.cer));
    if (ev.language) {
      const lang = String(ev.language).toLowerCase().slice(0, 8);
      const bucket = voice.byLanguage[lang] || (voice.byLanguage[lang] = { ok: 0, total: 0 });
      bucket.total += 1;
      if (ev.ok !== false) bucket.ok += 1;
    }
  }

  function recordLlmCall({ model = 'unknown', durationMs, ttftMs = null, promptTokens = null, completionTokens = null, fallback = false, retry = false }) {
    llm.modelCounts[model] = (llm.modelCounts[model] || 0) + 1;
    if (durationMs != null) pushBounded(llm.requestDurationsMs, durationMs);
    if (ttftMs != null) pushBounded(llm.ttftMs, ttftMs);
    if (promptTokens != null || completionTokens != null) {
      llm.promptTokens += Number(promptTokens) || 0;
      llm.completionTokens += Number(completionTokens) || 0;
      llm.tokenSamples += 1;
    }
    if (fallback) llm.providerFallbacks += 1;
    if (retry) llm.retries += 1;
  }

  function snapshot({ auditStats = null, approvalCounts = null, voiceHealth = null, benchmarkV2 = null, aiConfigured = false } = {}) {
    const langRates = Object.entries(voice.byLanguage).map(([lang, b]) => ({
      language: lang,
      ok: b.ok,
      total: b.total,
      successRatePct: b.total > 0 ? Number(((b.ok / b.total) * 100).toFixed(1)) : null,
    }));
    const lat = summarizeNumbers(system.latenciesMs);
    const totalModels = Object.entries(llm.modelCounts).sort((a, b) => b[1] - a[1]);

    return {
      generatedAt: new Date().toISOString(),
      startedAt: system.startedAt,
      voice: {
        sttLatencyMs: summarizeNumbers(voice.sttLatencyMs),
        endpointDetectionMs: summarizeNumbers(voice.endpointDetectionMs),
        wer: summarizeNumbers(voice.wer),
        cer: summarizeNumbers(voice.cer),
        timeToFirstAudioMs: summarizeNumbers(voice.timeToFirstAudioMs),
        interruptLatencyMs: summarizeNumbers(voice.interruptLatencyMs),
        languageSuccessRates: langRates,
      },
      llm: {
        activeModels: totalModels.map(([name, calls]) => ({ name, calls })),
        primaryModel: totalModels[0]?.[0] || (aiConfigured ? 'zoho-quickml' : null),
        requestDurationMs: summarizeNumbers(llm.requestDurationsMs),
        ttftMs: summarizeNumbers(llm.ttftMs),
        generationDurationMs: summarizeNumbers(llm.generationDurationsMs),
        toolSelectionAccuracyPct: llm.toolSelectionTotal > 0
          ? Number(((llm.toolSelectionOk / llm.toolSelectionTotal) * 100).toFixed(1))
          : null,
        toolSelectionSamples: llm.toolSelectionTotal,
        retryCount: llm.retries,
        providerFallbackCount: llm.providerFallbacks,
        tokenUtilization: llm.tokenSamples > 0
          ? { promptTokens: llm.promptTokens, completionTokens: llm.completionTokens, samples: llm.tokenSamples }
          : null,
      },
      database: {
        queryGenDurationMs: summarizeNumbers(db.queryGenDurationsMs),
        execDurationMs: summarizeNumbers(db.execDurationsMs),
        execSuccessRatePct: db.execTotal > 0 ? Number(((db.execOk / db.execTotal) * 100).toFixed(1)) : null,
        execSamples: db.execTotal,
        semanticCheckPassRatePct: db.semanticChecksTotal > 0
          ? Number(((db.semanticChecksPassed / db.semanticChecksTotal) * 100).toFixed(1))
          : null,
        semanticCheckSamples: db.semanticChecksTotal,
        selfCorrectionRatePct: db.execTotal > 0 ? Number(((db.selfCorrections / db.execTotal) * 100).toFixed(1)) : null,
        emptyResultRatePct: db.execTotal > 0 ? Number(((db.emptyResults / db.execTotal) * 100).toFixed(1)) : null,
        emptyResults: db.emptyResults,
      },
      governance: {
        authorizedOps: auditStats?.byOutcome?.ALLOWED ?? 0,
        requireApprovalOps: auditStats?.byOutcome?.REQUIRE_APPROVAL ?? 0,
        deniedOps: auditStats?.byOutcome?.DENIED ?? 0,
        pendingApprovals: approvalCounts?.PENDING ?? 0,
        verificationStates: { ...gov.verificationStates },
        auditStatus: auditStats?.lastVerification?.status || 'NOT_VERIFIED',
        auditEventsCount: auditStats?.totalEvents ?? 0,
      },
      system: {
        serviceAvailability: {
          api: 'UP',
          aiProvider: aiConfigured ? 'CONFIGURED' : 'UNCONFIGURED',
          voiceEngine: voiceHealth?.reachable ? 'UP' : 'OFFLINE',
        },
        requestVolume: system.requestVolume,
        failureCount: system.failureCount,
        failureRatePct: system.requestVolume > 0
          ? Number(((system.failureCount / system.requestVolume) * 100).toFixed(1))
          : null,
        latencyMs: lat,
        recentRequests: system.recentRequests.slice(-30),
        gpu: voiceHealth?.gpu || null,
        cpuFallbackActive: voiceHealth?.reachable
          ? (voiceHealth.device === 'cpu' ? true : voiceHealth.device === 'cuda' ? false : null)
          : null,
        voiceFallbackReason: voiceHealth?.fallbackReason || null,
      },
      benchmarkV2,
    };
  }

  return { recordAskOutcome, recordVoiceEvent, recordLlmCall, snapshot };
}

function loadBenchmarkV2Safe() {
  try {
    const p = path.resolve(__dirname, '..', '..', '..', '..', 'benchmark', 'results_v2.json');
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      ranAt: raw.ranAt,
      hardware: raw.hardware,
      baseline30Historical: raw.baseline30Historical?.summary || null,
      updated30Offline: raw.updated30Offline?.summary || null,
      suiteV2: raw.suiteV2?.summary || null,
      voiceBench: raw.voiceBench?.summary || null,
    };
  } catch (_) {
    return null;
  }
}

const defaultTelemetryStore = createTelemetryStore();

module.exports = {
  createTelemetryStore,
  defaultTelemetryStore,
  summarizeNumbers,
  loadBenchmarkV2Safe,
};
