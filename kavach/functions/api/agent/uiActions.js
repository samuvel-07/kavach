'use strict';

const { validateSchema } = require('./schemaValidator');

const ALLOWED_UI_ACTIONS = Object.freeze([
  'OPEN_MAP',
  'APPLY_MAP_FILTERS',
  'OPEN_DASHBOARD',
  'APPLY_DASHBOARD_FILTERS',
  'RENDER_CHART',
  'SHOW_EVIDENCE',
  'OPEN_REPORT_PREVIEW',
]);

const DATE_OR_MONTH = /^\d{4}-\d{2}(-\d{2})?$/;

const ACTION_PAYLOAD_SCHEMAS = {
  OPEN_MAP: {
    type: 'object',
    additionalProperties: false,
    properties: {
      mode: { type: 'string', enum: ['heat', 'both', 'points'] },
      reason: { type: 'string', maxLength: 160 },
    },
  },
  APPLY_MAP_FILTERS: {
    type: 'object',
    additionalProperties: false,
    properties: {
      crimeType: { type: 'string', maxLength: 8 },
      district: { type: 'string', maxLength: 80 },
      gravity: { type: 'string', enum: ['all', 'heinous', 'standard'] },
      status: { type: 'string', maxLength: 4 },
      from: { type: 'string', pattern: DATE_OR_MONTH },
      to: { type: 'string', pattern: DATE_OR_MONTH },
      mode: { type: 'string', enum: ['heat', 'both', 'points'] },
    },
  },
  OPEN_DASHBOARD: {
    type: 'object',
    additionalProperties: false,
    properties: {
      reason: { type: 'string', maxLength: 160 },
    },
  },
  APPLY_DASHBOARD_FILTERS: {
    type: 'object',
    additionalProperties: false,
    properties: {
      year: { type: 'string', pattern: /^\d{4}$/ },
      district: { type: 'string', maxLength: 80 },
      gravity: { type: 'string', enum: ['all', 'heinous', 'standard'] },
    },
  },
  RENDER_CHART: {
    type: 'object',
    required: ['chartType', 'title', 'series', 'data'],
    additionalProperties: false,
    properties: {
      chartType: { type: 'string', enum: ['bar', 'line', 'composed'] },
      title: { type: 'string', minLength: 1, maxLength: 140 },
      subtitle: { type: 'string', maxLength: 200 },
      xKey: { type: 'string', minLength: 1, maxLength: 40 },
      series: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: {
          type: 'object',
          required: ['key', 'label'],
          additionalProperties: false,
          properties: {
            key: { type: 'string', maxLength: 40 },
            label: { type: 'string', maxLength: 60 },
            color: { type: 'string', pattern: /^#[0-9A-Fa-f]{6}$/ },
          },
        },
      },
      data: { type: 'array', maxItems: 60 },
    },
  },
  SHOW_EVIDENCE: {
    type: 'object',
    required: ['crimeNos'],
    additionalProperties: false,
    properties: {
      crimeNos: {
        type: 'array',
        maxItems: 25,
        items: { type: 'string', pattern: /^\d{6,24}$/ },
      },
      title: { type: 'string', maxLength: 140 },
    },
  },
  OPEN_REPORT_PREVIEW: {
    type: 'object',
    required: ['title', 'generatedAt'],
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 140 },
      generatedAt: { type: 'string', maxLength: 40 },
      scope: { type: 'string', maxLength: 240 },
      summary: { type: 'string', maxLength: 1000 },
      filters: { type: 'object' },
      metrics: { type: 'array', maxItems: 12 },
      findings: { type: 'array', maxItems: 12 },
      evidenceCrimeNos: {
        type: 'array',
        maxItems: 30,
        items: { type: 'string', pattern: /^\d{6,24}$/ },
      },
      disclaimer: { type: 'string', maxLength: 300 },
      approvalRequired: { type: 'boolean' },
      approvalId: { type: 'string', maxLength: 40, nullable: true },
    },
  },
};

const DANGEROUS_STR_RE = /<\s*script|javascript:|onerror\s*=|onload\s*=/i;

function hasUnsafeString(value) {
  if (typeof value === 'string') return DANGEROUS_STR_RE.test(value);
  if (Array.isArray(value)) return value.some(hasUnsafeString);
  if (value && typeof value === 'object') {
    return Object.values(value).some(hasUnsafeString);
  }
  return false;
}

/**
 * Validates and creates a strictly typed, allowlisted UI action.
 * Throws if action type is not allowlisted or payload fails schema/safety checks.
 */
function createUiAction(type, payload = {}) {
  if (!ALLOWED_UI_ACTIONS.includes(type)) {
    throw new Error(`UI action not allowlisted: ${type}`);
  }
  const schema = ACTION_PAYLOAD_SCHEMAS[type];
  const check = validateSchema(payload, schema, `uiAction.${type}`);
  if (!check.valid) {
    throw new Error(`Invalid UI action payload for ${type}: ${check.errors.join('; ')}`);
  }
  if (hasUnsafeString(payload)) {
    throw new Error(`Unsafe content rejected in UI action ${type}`);
  }
  return {
    type,
    payload,
    validated: true,
  };
}

function validateUiActionList(actions) {
  if (!Array.isArray(actions)) return [];
  const safe = [];
  for (const act of actions.slice(0, 8)) {
    if (!act || typeof act !== 'object') continue;
    try {
      safe.push(createUiAction(act.type, act.payload || {}));
    } catch (_) {
      // Silently drop invalid/unallowlisted UI actions rather than risking arbitrary navigation
    }
  }
  return safe;
}

module.exports = {
  ALLOWED_UI_ACTIONS,
  ACTION_PAYLOAD_SCHEMAS,
  createUiAction,
  validateUiActionList,
};
