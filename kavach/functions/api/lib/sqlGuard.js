'use strict';

const { TABLES, ALLOWED_COLUMNS } = require('../lookups');
const { config } = require('../config');
const { KavachError } = require('./errors');

const FORBIDDEN_KEYWORDS = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|MERGE|REPLACE|UNION|INTERSECT|EXCEPT|INTO|OUTFILE|DUMPFILE|LOAD_FILE|EXEC|EXECUTE|CALL|PRAGMA|SHUTDOWN|ATTACH|DETACH)\b/i;

function extractSQL(llmText) {
  let s = String(llmText || '').trim();
  const fence = s.match(/```(?:sql|zcql)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  const idx = s.toUpperCase().indexOf('SELECT');
  if (idx > 0) s = s.slice(idx);
  return s;
}

function validateColumnRefs(sql) {
  const refs = [...sql.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\b/g)];
  for (const [, tbl, col] of refs) {
    if (!TABLES.includes(tbl)) continue;
    const allowed = ALLOWED_COLUMNS[tbl] || [];
    if (!allowed.includes(col)) {
      throw new KavachError('INVALID_QUESTION', `Column not permitted: ${tbl}.${col}`, { status: 422 });
    }
  }
}

function validateSQL(sql, { maxRows = config.limits.maxRows } = {}) {
  if (!sql || typeof sql !== 'string') {
    throw new KavachError('INVALID_QUESTION', 'Empty query generated.', { status: 422 });
  }

  let s = sql.trim().replace(/;+\s*$/, '');

  // Block SQL comments to prevent filter bypass or injection
  if (/--|\/\*|\*\//.test(s)) {
    throw new KavachError('INVALID_QUESTION', 'SQL comments are not permitted.', { status: 422 });
  }

  s = s.replace(/COUNT\(\s*\*\s*\)/gi, 'COUNT(ROWID)');

  if (!/^SELECT\b/i.test(s)) {
    throw new KavachError('INVALID_QUESTION', 'Only read-only SELECT queries are permitted.', { status: 422 });
  }

  if (FORBIDDEN_KEYWORDS.test(s)) {
    throw new KavachError('INVALID_QUESTION', 'Query contains a forbidden operation.', { status: 422 });
  }

  if (/\bJOIN\b/i.test(s)) {
    throw new KavachError('INVALID_QUESTION', 'JOINs are not supported in ZCQL — use a single table or one-level subquery.', { status: 422 });
  }

  if (s.includes(';')) {
    throw new KavachError('INVALID_QUESTION', 'Multiple SQL statements are not allowed.', { status: 422 });
  }

  // Allow at most 2 SELECT clauses (1 main query + max 1-level subquery)
  const selectMatches = s.match(/\bSELECT\b/gi) || [];
  if (selectMatches.length > 2) {
    throw new KavachError('INVALID_QUESTION', 'Nested subqueries beyond one level are not permitted.', { status: 422 });
  }

  // Whitelist every table referenced after FROM (main query and subquery)
  const refs = [...s.matchAll(/\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)/gi)].map(m => m[1]);
  if (refs.length === 0) {
    throw new KavachError('INVALID_QUESTION', 'Query must specify an allowed table.', { status: 422 });
  }
  for (const t of refs) {
    if (!TABLES.includes(t)) {
      throw new KavachError('INVALID_QUESTION', `Table not allowed: ${t}`, { status: 422 });
    }
  }

  // Reject comma-joins inside main FROM clause (e.g. FROM CaseMaster, Accused)
  const fromClause = s.match(/\bFROM\s+([^)]+?)(?:\bWHERE\b|\bGROUP\b|\bHAVING\b|\bORDER\b|\bLIMIT\b|$)/i);
  if (fromClause && fromClause[1].includes(',')) {
    throw new KavachError('INVALID_QUESTION', 'Implicit comma JOINs are not permitted.', { status: 422 });
  }

  validateColumnRefs(s);

  // Enforce row limit ceiling
  const safeCap = Math.min(200, Math.max(1, Number(maxRows) || 100));
  const limitMatch = s.match(/\bLIMIT\s+(\d+)\s*$/i);
  if (limitMatch) {
    const requested = parseInt(limitMatch[1], 10);
    if (requested > safeCap) {
      s = s.replace(/\bLIMIT\s+\d+\s*$/i, `LIMIT ${safeCap}`);
    }
  } else {
    const isScalarAggregate = /\b(COUNT|SUM|AVG|MIN|MAX)\s*\(/i.test(s) && !/\bGROUP\s+BY\b/i.test(s);
    if (!isScalarAggregate) {
      s = `${s} LIMIT ${safeCap}`;
    }
  }

  return s;
}

function sanitizeCrimeNoList(crimeNos = [], maxItems = 50) {
  return [...new Set(
    (Array.isArray(crimeNos) ? crimeNos : [])
      .map(c => String(c || '').trim())
      .filter(c => /^\d{6,24}$/.test(c))
  )].slice(0, maxItems);
}

function sanitizeIntIdList(ids = [], maxItems = 60) {
  return [...new Set(
    (Array.isArray(ids) ? ids : [])
      .map(id => String(id ?? '').trim())
      .filter(s => /^\d+$/.test(s))
      .map(s => parseInt(s, 10))
      .filter(id => Number.isInteger(id) && id > 0)
  )].slice(0, maxItems);
}

function sanitizeSearchToken(value) {
  return String(value || '')
    .trim()
    .replace(/--|\/\*|\*\//g, '')
    .replace(/[^A-Za-z0-9\s.'-]/g, '')
    .replace(/'/g, '')
    .slice(0, 60);
}

function flattenRows(raw) {
  return (raw || []).map(r => {
    const flat = {};
    for (const [tbl, cols] of Object.entries(r)) {
      if (cols && typeof cols === 'object') {
        for (const [c, v] of Object.entries(cols)) {
          flat[c in flat ? `${tbl}.${c}` : c] = v;
        }
      } else {
        flat[tbl] = cols;
      }
    }
    return flat;
  });
}

module.exports = {
  extractSQL,
  validateSQL,
  sanitizeCrimeNoList,
  sanitizeIntIdList,
  sanitizeSearchToken,
  flattenRows,
};
