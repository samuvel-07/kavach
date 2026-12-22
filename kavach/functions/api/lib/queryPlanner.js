'use strict';

const { TABLES, ALLOWED_COLUMNS, LOOKUPS, DISTRICT_ALIASES } = require('../lookups');
const { config } = require('../config');
const { KavachError } = require('./errors');
const { validateSQL } = require('./sqlGuard');

const ALLOWED_OPS = ['=', '!=', '<', '<=', '>', '>=', 'LIKE', 'IN', 'BETWEEN'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertColumn(table, col) {
  const allowed = ALLOWED_COLUMNS[table];
  if (!allowed || !allowed.includes(col)) {
    throw new KavachError('INVALID_QUESTION', `Invalid column "${col}" for table "${table}".`, { status: 422 });
  }
  return `${table}.${col}`;
}

function formatLiteral(value, col) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? '1' : '0';
  }
  const str = String(value ?? '').trim();
  if (/^-?\d+(\.\d+)?$/.test(str) && !/CrimeNo|CaseNo|ActID|SectionID|Name|Date|BriefFacts/i.test(col)) {
    return str;
  }
  // Strict literal escaping (no comments, no control chars, doubled single quotes avoided)
  const cleaned = str.replace(/[\r\n\0;]/g, '').replace(/'/g, '').slice(0, 120);
  if (/--|\/\*|\*\//.test(cleaned)) {
    throw new KavachError('INVALID_QUESTION', 'Invalid filter value detected.', { status: 422 });
  }
  return `'${cleaned}'`;
}

function compileFilter(table, f) {
  if (!f || typeof f !== 'object') {
    throw new KavachError('INVALID_QUESTION', 'Malformed query filter.', { status: 422 });
  }
  const colRef = assertColumn(table, f.column);
  const op = String(f.op || '=').toUpperCase();
  if (!ALLOWED_OPS.includes(op)) {
    throw new KavachError('INVALID_QUESTION', `Unsupported filter operator: ${op}`, { status: 422 });
  }

  if (op === 'BETWEEN') {
    if (!Array.isArray(f.value) || f.value.length !== 2) {
      throw new KavachError('INVALID_QUESTION', 'BETWEEN filter requires exactly two bounds.', { status: 422 });
    }
    const [lo, hi] = f.value;
    if (typeof lo === 'string' && /Date/i.test(f.column) && !DATE_RE.test(lo)) {
      throw new KavachError('INVALID_QUESTION', `Invalid date bound: ${lo}`, { status: 422 });
    }
    if (typeof hi === 'string' && /Date/i.test(f.column) && !DATE_RE.test(hi)) {
      throw new KavachError('INVALID_QUESTION', `Invalid date bound: ${hi}`, { status: 422 });
    }
    return `${colRef} BETWEEN ${formatLiteral(lo, f.column)} AND ${formatLiteral(hi, f.column)}`;
  }

  if (op === 'IN') {
    if (!Array.isArray(f.value) || f.value.length === 0 || f.value.length > 50) {
      throw new KavachError('INVALID_QUESTION', 'IN filter requires 1 to 50 values.', { status: 422 });
    }
    const items = f.value.map(v => formatLiteral(v, f.column)).join(', ');
    return `${colRef} IN (${items})`;
  }

  if (op === 'LIKE') {
    const token = String(f.value ?? '').replace(/[\r\n\0;'%_]/g, '').trim().slice(0, 80);
    if (!token) throw new KavachError('INVALID_QUESTION', 'Empty LIKE filter value.', { status: 422 });
    return `${colRef} LIKE '%${token}%'`;
  }

  return `${colRef} ${op} ${formatLiteral(f.value, f.column)}`;
}

/**
 * Compile a validated JSON query plan into safe read-only ZCQL.
 */
function compileQueryPlan(plan) {
  if (!plan || typeof plan !== 'object') {
    throw new KavachError('INVALID_QUESTION', 'Query plan must be an object.', { status: 422 });
  }
  const table = String(plan.table || '');
  if (!TABLES.includes(table)) {
    throw new KavachError('INVALID_QUESTION', `Table not permitted: ${table}`, { status: 422 });
  }

  const operation = String(plan.operation || 'list').toLowerCase();
  const filters = Array.isArray(plan.filters) ? plan.filters : [];
  const whereClauses = filters.map(f => compileFilter(table, f));
  const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
  const limit = Math.min(config.limits.maxRows, Math.max(1, parseInt(plan.limit || config.limits.maxRows, 10) || config.limits.maxRows));

  let sql = '';

  if (operation === 'count') {
    sql = `SELECT COUNT(ROWID) FROM ${table}${whereSql}`;
  } else if (operation === 'avg' || operation === 'sum' || operation === 'min' || operation === 'max') {
    const metricRef = assertColumn(table, plan.metricColumn);
    sql = `SELECT ${operation.toUpperCase()}(${metricRef}) FROM ${table}${whereSql}`;
  } else if (operation === 'group_count') {
    const groupRef = assertColumn(table, plan.groupBy);
    const countRef = plan.countColumn ? assertColumn(table, plan.countColumn) : `${table}.ROWID`;
    let havingSql = '';
    if (Number.isFinite(Number(plan.havingGt)) && plan.havingGt != null) {
      havingSql = ` HAVING COUNT(${countRef}) > ${Math.floor(Number(plan.havingGt))}`;
    }
    const dir = String(plan.orderDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    sql = `SELECT ${groupRef}, COUNT(${countRef}) FROM ${table}${whereSql} GROUP BY ${groupRef}${havingSql} ORDER BY COUNT(${countRef}) ${dir} LIMIT ${limit}`;
  } else if (operation === 'list') {
    const cols = Array.isArray(plan.selectCols) && plan.selectCols.length > 0
      ? plan.selectCols.map(c => assertColumn(table, c))
      : [`${table}.CaseMasterID`, `${table}.CrimeNo`];
    let orderSql = '';
    if (plan.orderBy) {
      const orderRef = assertColumn(table, plan.orderBy);
      const dir = String(plan.orderDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      orderSql = ` ORDER BY ${orderRef} ${dir}`;
    }
    sql = `SELECT ${cols.join(', ')} FROM ${table}${whereSql}${orderSql} LIMIT ${limit}`;
  } else {
    throw new KavachError('INVALID_QUESTION', `Unsupported query operation: ${operation}`, { status: 422 });
  }

  return validateSQL(sql, { maxRows: limit });
}

function findCrimeSubHead(lower) {
  const entries = Object.entries(LOOKUPS.CrimeSubHead)
    .map(([id, name]) => [Number(id), name.toLowerCase()])
    .sort((a, b) => b[1].length - a[1].length);
  const found = [];
  for (const [id, name] of entries) {
    if (lower.includes(name)) found.push(id);
  }
  // Common phrasing aliases
  if (lower.includes('cyber crime') || lower.includes('cybercrime') || lower.includes('cyber fraud')) {
    return { majorHeadId: 5, minorIds: [] };
  }
  if (lower.includes('snatching') && !found.includes(10)) found.push(10);
  if (lower.includes('burglary') && !found.includes(7)) found.push(7);
  return { majorHeadId: null, minorIds: [...new Set(found)] };
}

function findDistrict(lower, knownDistricts = []) {
  for (const [alias, canonical] of Object.entries(DISTRICT_ALIASES)) {
    if (lower.includes(alias)) return canonical;
  }
  const sorted = [...knownDistricts].sort((a, b) => b.length - a.length);
  for (const d of sorted) {
    if (d && lower.includes(d.toLowerCase())) return d;
  }
  return null;
}

/**
 * Deterministic structured planner for unambiguous single-table FIR questions.
 * Returns null if the question requires cross-table reasoning, Kannada parsing,
 * or LLM planning.
 */
function buildDeterministicPlan(question, { knownDistricts = [], dateRange = null } = {}) {
  const text = String(question || '').trim();
  const lower = text.toLowerCase();

  // Defer non-ASCII (e.g. Kannada) and multi-clause/cross-table questions to the LLM
  if (/[\u0C80-\u0CFF]/.test(text)) return null;
  if (/\b(with accused|where the victim|older than|younger than|complainant|farmer|arrests?|chargesheet.*officer|investigating officer|ioid)\b/i.test(lower)) {
    return null;
  }

  // Exact CrimeNo lookup (10+ digit structured number)
  const crimeNoMatch = text.match(/\b(\d{10,22})\b/);
  if (crimeNoMatch) {
    return {
      table: 'CaseMaster',
      operation: 'list',
      selectCols: [
        'CaseMasterID', 'CrimeNo', 'CrimeRegisteredDate', 'CrimeMinorHeadID',
        'GravityOffenceID', 'CaseStatusID', 'DistrictName', 'PoliceStationName', 'BriefFacts',
      ],
      filters: [{ column: 'CrimeNo', op: '=', value: crimeNoMatch[1] }],
      limit: 5,
      source: 'deterministic_planner',
    };
  }

  // Repeat offenders
  if (/\b(repeat offenders?|more than one case|multiple cases)\b/i.test(lower) && /\b(accused|who|person|offender)/i.test(lower)) {
    return {
      table: 'Accused',
      operation: 'group_count',
      groupBy: 'AccusedName',
      countColumn: 'CaseMasterID',
      havingGt: 1,
      orderDir: 'DESC',
      limit: 25,
      source: 'deterministic_planner',
    };
  }

  // Average age of accused
  if (/\baverage age\b/i.test(lower) && /\baccused\b/i.test(lower)) {
    return {
      table: 'Accused',
      operation: 'avg',
      metricColumn: 'AgeYear',
      filters: [],
      source: 'deterministic_planner',
    };
  }

  // District ranking
  if (/\bwhich district has the most\b/i.test(lower) && !/\b(murder|robbery|theft|burglary|molestation|snatching|fraud|ndps|dacoity)\b/i.test(lower)) {
    return {
      table: 'CaseMaster',
      operation: 'group_count',
      groupBy: 'DistrictName',
      countColumn: 'ROWID',
      orderDir: 'DESC',
      limit: 10,
      source: 'deterministic_planner',
    };
  }

  // Station ranking
  if (/\bwhich police station\b/i.test(lower) && /\bmost\b/i.test(lower)) {
    return {
      table: 'CaseMaster',
      operation: 'group_count',
      groupBy: 'PoliceStationName',
      countColumn: 'ROWID',
      orderDir: 'DESC',
      limit: 10,
      source: 'deterministic_planner',
    };
  }

  const filters = [];
  const { majorHeadId, minorIds } = findCrimeSubHead(lower);
  if (minorIds.length === 1) {
    filters.push({ column: 'CrimeMinorHeadID', op: '=', value: minorIds[0] });
  } else if (minorIds.length > 1) {
    filters.push({ column: 'CrimeMinorHeadID', op: 'IN', value: minorIds });
  } else if (majorHeadId) {
    filters.push({ column: 'CrimeMajorHeadID', op: '=', value: majorHeadId });
  }

  const district = findDistrict(lower, knownDistricts);
  if (district) {
    filters.push({ column: 'DistrictName', op: 'LIKE', value: district });
  }

  // Explicit gravity
  if (/\bheinous\b/i.test(lower) && !/\bnon[-\s]?heinous\b/i.test(lower)) {
    filters.push({ column: 'GravityOffenceID', op: '=', value: 1 });
  } else if (/\bnon[-\s]?heinous\b/i.test(lower)) {
    filters.push({ column: 'GravityOffenceID', op: '=', value: 2 });
  }

  // Case category
  if (/\bzero fir\b/i.test(lower)) {
    filters.push({ column: 'CaseCategoryID', op: '=', value: 4 });
  }

  // Case status
  if (/\bunder investigation\b/i.test(lower)) {
    filters.push({ column: 'CaseStatusID', op: '=', value: 1 });
  } else if (/\b(charge\s*sheeted|chargesheeted)\b/i.test(lower)) {
    filters.push({ column: 'CaseStatusID', op: '=', value: 2 });
  } else if (/\bfalse cases?\b/i.test(lower)) {
    filters.push({ column: 'CaseStatusID', op: '=', value: 3 });
  } else if (/\bundetected\b/i.test(lower)) {
    filters.push({ column: 'CaseStatusID', op: '=', value: 4 });
  } else if (/\bpending trial\b/i.test(lower) || /\bin trial\b/i.test(lower)) {
    filters.push({ column: 'CaseStatusID', op: '=', value: 5 });
  }

  // Explicit year / date rules
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const today = now.toISOString().split('T')[0];
  const explicitYear = lower.match(/\b(20\d{2})\b/);
  if (explicitYear && !/\bafter\b|\bbefore\b|\bsince\b/i.test(lower)) {
    const y = explicitYear[1];
    filters.push({ column: 'CrimeRegisteredDate', op: 'BETWEEN', value: [`${y}-01-01`, `${y}-12-31`] });
  } else if (/\bthis year\b/i.test(lower)) {
    filters.push({ column: 'CrimeRegisteredDate', op: 'BETWEEN', value: [`${currentYear}-01-01`, today] });
  } else if (/\blast year\b/i.test(lower)) {
    filters.push({ column: 'CrimeRegisteredDate', op: 'BETWEEN', value: [`${currentYear - 1}-01-01`, `${currentYear - 1}-12-31`] });
  } else if (/\b(after|before|since)\b/i.test(lower)) {
    return null; // Let LLM handle nuanced relative dates
  }

  // Require at least one concrete filter or explicit grouping to avoid blind full-table dumps
  const groupByDistrict = /\bby district\b/i.test(lower);
  const groupByStatus = /\bby status\b/i.test(lower);
  const isCount = /\b(how many|count|number of|total)\b/i.test(lower);
  const isList = /\b(show|list|find|get|display|fetch)\b/i.test(lower);

  if (filters.length === 0 && !groupByDistrict && !groupByStatus) {
    return null;
  }

  if (groupByDistrict) {
    return {
      table: 'CaseMaster',
      operation: 'group_count',
      groupBy: 'DistrictName',
      countColumn: 'ROWID',
      filters,
      orderDir: 'DESC',
      limit: 35,
      source: 'deterministic_planner',
      dateRange,
    };
  }
  if (groupByStatus) {
    return {
      table: 'CaseMaster',
      operation: 'group_count',
      groupBy: 'CaseStatusID',
      countColumn: 'ROWID',
      filters,
      orderDir: 'DESC',
      limit: 10,
      source: 'deterministic_planner',
      dateRange,
    };
  }
  if (isCount) {
    return {
      table: 'CaseMaster',
      operation: 'count',
      filters,
      source: 'deterministic_planner',
      dateRange,
    };
  }
  if (isList) {
    return {
      table: 'CaseMaster',
      operation: 'list',
      selectCols: [
        'CaseMasterID', 'CrimeNo', 'CrimeRegisteredDate', 'CrimeMinorHeadID',
        'GravityOffenceID', 'CaseStatusID', 'DistrictName', 'PoliceStationName',
      ],
      filters,
      orderBy: 'CrimeRegisteredDate',
      orderDir: 'DESC',
      limit: 50,
      source: 'deterministic_planner',
      dateRange,
    };
  }

  return null;
}

module.exports = { compileQueryPlan, buildDeterministicPlan };
