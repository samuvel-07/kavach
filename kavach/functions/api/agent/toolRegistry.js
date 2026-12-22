'use strict';

const crypto = require('crypto');
const { LOOKUPS } = require('../lookups');
const { createUiAction } = require('./uiActions');
const { defaultApprovalStore } = require('../governance/policyEngine');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getApproval(id) {
  return defaultApprovalStore.get(id);
}

function resolveApproval(id, { decision, decidedBy, decidedByRole = 'Supervisor', note = '' }) {
  const res = defaultApprovalStore.decide(id, {
    decision,
    supervisor: { email: decidedBy, role: decidedByRole, isSupervisor: true },
    note,
  });
  return res.ok ? res.approval : null;
}

function defaultErrorHandler(toolName) {
  return (err) => ({
    ok: false,
    tool: toolName,
    code: err?.code || 'TOOL_ERROR',
    message: String(err?.message || err || `Tool ${toolName} failed.`),
    retryable: Boolean(err?.retryable),
  });
}

function checkToolPermission(tool, user) {
  if (!user) return { allowed: false, reason: 'Authentication required.' };
  const perms = Array.isArray(tool.permissions) ? tool.permissions : [];
  if (perms.includes('analytics:read') && !user.isSupervisor) {
    return { allowed: false, reason: `Tool "${tool.name}" requires Supervisor access.` };
  }
  return { allowed: true };
}

function filterSummaryLabel(input = {}) {
  const parts = [];
  if (input.crimeTypeName) parts.push(input.crimeTypeName);
  else if (input.crimeTypeId != null) parts.push(LOOKUPS.CrimeSubHead[input.crimeTypeId] || `Type ${input.crimeTypeId}`);
  if (input.district) parts.push(input.district);
  if (input.gravity && input.gravity !== 'all') parts.push(input.gravity);
  if (input.dateFrom && input.dateTo) parts.push(`${input.dateFrom} to ${input.dateTo}`);
  return parts.join(' · ') || 'All FIRs';
}

function summarizeCasesForRows(rows, limit = 15) {
  return rows.slice(0, limit).map(r => ({
    CaseMasterID: Number(r.CaseMasterID),
    CrimeNo: String(r.CrimeNo),
    CrimeRegisteredDate: String(r.CrimeRegisteredDate || ''),
    CrimeMinorHeadID: Number(r.CrimeMinorHeadID || 0),
    CrimeType: LOOKUPS.CrimeSubHead[r.CrimeMinorHeadID] || `Type ${r.CrimeMinorHeadID}`,
    GravityOffenceID: Number(r.GravityOffenceID || 0),
    CaseStatusID: Number(r.CaseStatusID || 0),
    Status: LOOKUPS.CaseStatus[r.CaseStatusID] || 'Unknown',
    DistrictName: r.DistrictName || 'Unknown',
    PoliceStationName: r.PoliceStationName || '',
    latitude: r.latitude,
    longitude: r.longitude,
  }));
}

function buildMonthlyCounts(rows) {
  const counts = Array(12).fill(0);
  for (const r of rows) {
    const m = parseInt(String(r.CrimeRegisteredDate || '').slice(5, 7), 10);
    if (m >= 1 && m <= 12) counts[m - 1] += 1;
  }
  return counts;
}

const FILTER_PROPERTIES = {
  district: { type: 'string', maxLength: 80 },
  crimeTypeId: { type: 'integer', minimum: 1, maximum: 50 },
  crimeTypeName: { type: 'string', maxLength: 80 },
  majorHeadId: { type: 'integer', minimum: 1, maximum: 20 },
  gravity: { type: 'string', enum: ['all', 'heinous', 'standard'] },
  statusId: { type: 'integer', minimum: 1, maximum: 10 },
  dateFrom: { type: 'string', pattern: DATE_RE },
  dateTo: { type: 'string', pattern: DATE_RE },
  crimeNo: { type: 'string', pattern: /^\d{6,24}$/ },
};

const TOOLS = [
  {
    name: 'search_fir',
    description: 'Search and retrieve read-only FIR records matching validated district, crime category, gravity, status, date range, or CrimeNo filters.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...FILTER_PROPERTIES, limit: { type: 'integer', minimum: 1, maximum: 100 } },
    },
    outputSchema: {
      type: 'object',
      required: ['totalCount', 'rows', 'crimeNos', 'appliedFilters'],
      properties: {
        totalCount: { type: 'integer' },
        rows: { type: 'array' },
        crimeNos: { type: 'array' },
        appliedFilters: { type: 'object' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: true,
    auditCategory: 'DATA_READ',
    errorHandler: defaultErrorHandler('search_fir'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const sorted = [...matched].sort((a, b) => String(b.CrimeRegisteredDate || '').localeCompare(String(a.CrimeRegisteredDate || '')));
      const limit = Math.min(100, Math.max(1, input.limit || 25));
      const rows = summarizeCasesForRows(sorted, limit);
      const crimeNos = rows.map(r => r.CrimeNo).filter(Boolean).slice(0, 100);
      const truncated = matched.length > crimeNos.length;
      return {
        totalCount: matched.length,
        displayedCount: crimeNos.length,
        truncated,
        rows,
        crimeNos,
        appliedFilters: { ...input, limit },
        summary: truncated
          ? `Found ${matched.length} FIR(s) for ${filterSummaryLabel(input)} (showing ${crimeNos.length} of ${matched.length}).`
          : `Found ${matched.length} FIR(s) for ${filterSummaryLabel(input)}.`,
        sql: ctx.buildDisplaySql('list', input, limit),
      };
    },
  },
  {
    name: 'count_cases',
    description: 'Count matching FIR cases for validated district, crime category, gravity, status, and date range filters.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...FILTER_PROPERTIES },
    },
    outputSchema: {
      type: 'object',
      required: ['totalCount', 'heinousCount', 'statusBreakdown', 'appliedFilters'],
      properties: {
        totalCount: { type: 'integer' },
        heinousCount: { type: 'integer' },
        statusBreakdown: { type: 'object' },
        appliedFilters: { type: 'object' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 10000,
    auditRequired: true,
    auditCategory: 'DATA_READ',
    errorHandler: defaultErrorHandler('count_cases'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const heinousCount = matched.filter(r => Number(r.GravityOffenceID) === 1).length;
      const statusBreakdown = {};
      for (const r of matched) {
        const label = LOOKUPS.CaseStatus[r.CaseStatusID] || 'Unknown';
        statusBreakdown[label] = (statusBreakdown[label] || 0) + 1;
      }
      const sampleRows = summarizeCasesForRows(
        [...matched].sort((a, b) => String(b.CrimeRegisteredDate || '').localeCompare(String(a.CrimeRegisteredDate || ''))),
        10
      );
      return {
        totalCount: matched.length,
        heinousCount,
        statusBreakdown,
        rows: sampleRows,
        crimeNos: sampleRows.map(r => r.CrimeNo).filter(Boolean),
        appliedFilters: { ...input },
        summary: `${matched.length} FIR(s) matched ${filterSummaryLabel(input)} (${heinousCount} heinous).`,
        sql: ctx.buildDisplaySql('count', input),
      };
    },
  },
  {
    name: 'compare_periods',
    description: 'Compare FIR counts and monthly distributions between two date periods under the same crime/district filters.',
    inputSchema: {
      type: 'object',
      required: ['periodAFrom', 'periodATo', 'periodBFrom', 'periodBTo'],
      additionalProperties: false,
      properties: {
        district: FILTER_PROPERTIES.district,
        crimeTypeId: FILTER_PROPERTIES.crimeTypeId,
        crimeTypeName: FILTER_PROPERTIES.crimeTypeName,
        majorHeadId: FILTER_PROPERTIES.majorHeadId,
        gravity: FILTER_PROPERTIES.gravity,
        statusId: FILTER_PROPERTIES.statusId,
        periodALabel: { type: 'string', maxLength: 40 },
        periodAFrom: { type: 'string', pattern: DATE_RE },
        periodATo: { type: 'string', pattern: DATE_RE },
        periodBLabel: { type: 'string', maxLength: 40 },
        periodBFrom: { type: 'string', pattern: DATE_RE },
        periodBTo: { type: 'string', pattern: DATE_RE },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['periodA', 'periodB', 'delta', 'monthlyComparison'],
      properties: {
        periodA: { type: 'object' },
        periodB: { type: 'object' },
        delta: { type: 'integer' },
        monthlyComparison: { type: 'array' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: true,
    auditCategory: 'ANALYTICS',
    errorHandler: defaultErrorHandler('compare_periods'),
    async execute(input, ctx) {
      const base = {
        district: input.district,
        crimeTypeId: input.crimeTypeId,
        majorHeadId: input.majorHeadId,
        gravity: input.gravity,
        statusId: input.statusId,
      };
      const [rowsA, rowsB] = await Promise.all([
        ctx.dataProvider.filterCases({ ...base, dateFrom: input.periodAFrom, dateTo: input.periodATo }),
        ctx.dataProvider.filterCases({ ...base, dateFrom: input.periodBFrom, dateTo: input.periodBTo }),
      ]);
      const labelA = input.periodALabel || input.periodAFrom.slice(0, 4);
      const labelB = input.periodBLabel || input.periodBFrom.slice(0, 4);
      const countA = rowsA.length;
      const countB = rowsB.length;
      const delta = countA - countB;
      const pctChange = countB > 0 ? Number(((delta / countB) * 100).toFixed(1)) : null;
      const direction = delta > 0 ? 'increase' : delta < 0 ? 'decrease' : 'unchanged';

      const mA = buildMonthlyCounts(rowsA);
      const mB = buildMonthlyCounts(rowsB);
      const monthlyComparison = MONTH_NAMES.map((month, i) => ({
        month,
        [labelA]: mA[i],
        [labelB]: mB[i],
        delta: mA[i] - mB[i],
      }));

      const pctNote = pctChange != null ? `, ${delta >= 0 ? '+' : ''}${pctChange}%` : '';
      return {
        periodA: { label: labelA, from: input.periodAFrom, to: input.periodATo, count: countA },
        periodB: { label: labelB, from: input.periodBFrom, to: input.periodBTo, count: countB },
        delta,
        pctChange,
        direction,
        monthlyComparison,
        rows: monthlyComparison,
        crimeNos: rowsA.slice(0, 15).map(r => String(r.CrimeNo)),
        summary: `${labelA}: ${countA} vs ${labelB}: ${countB} (${delta >= 0 ? '+' : ''}${delta}${pctNote}) for ${filterSummaryLabel(base)}.`,
        sql: ctx.buildDisplaySql('compare', input),
      };
    },
  },
  {
    name: 'aggregate_by_district',
    description: 'Group and rank FIR counts by Karnataka district with heinous and chargesheeted totals.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...FILTER_PROPERTIES, limit: { type: 'integer', minimum: 1, maximum: 35 } },
    },
    outputSchema: {
      type: 'object',
      required: ['totalCount', 'groups'],
      properties: { totalCount: { type: 'integer' }, groups: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: true,
    auditCategory: 'ANALYTICS',
    errorHandler: defaultErrorHandler('aggregate_by_district'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const map = {};
      for (const r of matched) {
        const d = r.DistrictName || 'Unknown';
        const g = map[d] || (map[d] = { district: d, total: 0, heinous: 0, chargesheeted: 0 });
        g.total++;
        if (Number(r.GravityOffenceID) === 1) g.heinous++;
        if (Number(r.CaseStatusID) === 2 || Number(r.CaseStatusID) === 5) g.chargesheeted++;
      }
      const limit = Math.min(35, Math.max(1, input.limit || 12));
      const groups = Object.values(map).sort((a, b) => b.total - a.total).slice(0, limit);
      const top = groups[0];
      return {
        totalCount: matched.length,
        groups,
        rows: groups,
        summary: top
          ? `Top district: ${top.district} (${top.total} of ${matched.length} FIRs).`
          : 'No district records matched.',
        sql: ctx.buildDisplaySql('group_district', input, limit),
      };
    },
  },
  {
    name: 'aggregate_by_category',
    description: 'Group and rank FIR counts by crime category (CrimeMinorHeadID).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...FILTER_PROPERTIES, limit: { type: 'integer', minimum: 1, maximum: 25 } },
    },
    outputSchema: {
      type: 'object',
      required: ['totalCount', 'groups'],
      properties: { totalCount: { type: 'integer' }, groups: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: true,
    auditCategory: 'ANALYTICS',
    errorHandler: defaultErrorHandler('aggregate_by_category'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const map = {};
      for (const r of matched) {
        const id = Number(r.CrimeMinorHeadID || 0);
        const name = LOOKUPS.CrimeSubHead[id] || `Type ${id}`;
        const g = map[id] || (map[id] = { crimeTypeId: id, category: name, total: 0, heinous: 0 });
        g.total++;
        if (Number(r.GravityOffenceID) === 1) g.heinous++;
      }
      const limit = Math.min(25, Math.max(1, input.limit || 12));
      const groups = Object.values(map).sort((a, b) => b.total - a.total).slice(0, limit);
      const top = groups[0];
      return {
        totalCount: matched.length,
        groups,
        rows: groups,
        summary: top
          ? `Top category: ${top.category} (${top.total} of ${matched.length} FIRs).`
          : 'No crime categories matched.',
        sql: ctx.buildDisplaySql('group_category', input, limit),
      };
    },
  },
  {
    name: 'get_case_status',
    description: 'Return reconciled case status counts (Under Investigation, Charge Sheeted, Trial, Undetected, False Case) or status of a specific CrimeNo.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...FILTER_PROPERTIES },
    },
    outputSchema: {
      type: 'object',
      required: ['totalCount', 'reconciled', 'breakdown'],
      properties: {
        totalCount: { type: 'integer' },
        reconciled: { type: 'boolean' },
        breakdown: { type: 'array' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 10000,
    auditRequired: true,
    auditCategory: 'DATA_READ',
    errorHandler: defaultErrorHandler('get_case_status'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const r of matched) {
        const st = Number(r.CaseStatusID || 0);
        counts[st] = (counts[st] || 0) + 1;
      }
      const breakdown = [1, 2, 5, 4, 3].map(id => ({
        statusId: id,
        status: LOOKUPS.CaseStatus[id],
        count: counts[id] || 0,
      }));
      const sum = breakdown.reduce((s, b) => s + b.count, 0);
      const closedUnresolved = (counts[4] || 0) + (counts[3] || 0);
      return {
        totalCount: matched.length,
        reconciled: sum === matched.length,
        closedUnresolved,
        breakdown,
        rows: input.crimeNo ? summarizeCasesForRows(matched, 5) : breakdown,
        crimeNos: matched.slice(0, 10).map(r => String(r.CrimeNo)),
        summary: input.crimeNo && matched[0]
          ? `Case ${matched[0].CrimeNo}: ${LOOKUPS.CaseStatus[matched[0].CaseStatusID] || 'Unknown'} (${matched[0].DistrictName}).`
          : `Status breakdown across ${matched.length} FIR(s): ${counts[1]} under investigation, ${counts[2]} charge sheeted, ${counts[5]} trial, ${closedUnresolved} closed (undetected + false).`,
        sql: ctx.buildDisplaySql('status', input),
      };
    },
  },
  {
    name: 'retrieve_evidence',
    description: 'Fetch verified multi-table evidence bundles (FIR metadata, chargesheet, legal sections, accused/victim counts) for specific CrimeNos.',
    inputSchema: {
      type: 'object',
      required: ['crimeNos'],
      additionalProperties: false,
      properties: {
        crimeNos: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: { type: 'string', pattern: /^\d{6,24}$/ },
        },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['evidenceCount', 'records'],
      properties: { evidenceCount: { type: 'integer' }, records: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: true,
    auditCategory: 'EVIDENCE_READ',
    errorHandler: defaultErrorHandler('retrieve_evidence'),
    async execute(input, ctx) {
      const records = await ctx.dataProvider.getCaseEvidence(input.crimeNos);
      const uiAction = createUiAction('SHOW_EVIDENCE', {
        crimeNos: records.map(r => r.crimeNo).slice(0, 25),
        title: `Verified Evidence (${records.length} FIR${records.length === 1 ? '' : 's'})`,
      });
      return {
        evidenceCount: records.length,
        records,
        crimeNos: records.map(r => r.crimeNo),
        uiActions: [uiAction],
        summary: `Retrieved verified evidence records for ${records.length} FIR(s).`,
      };
    },
  },
  {
    name: 'get_documented_relationships',
    description: 'Inspect documented FIR co-occurrence associations among accused records. Never implies guilt or predicts dangerousness.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        district: { type: 'string', maxLength: 80 },
        crimeNo: { type: 'string', pattern: /^\d{6,24}$/ },
        minShared: { type: 'integer', minimum: 1, maximum: 5 },
        maxNodes: { type: 'integer', minimum: 1, maximum: 25 },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['scope', 'documentedEdges', 'repeatSubjects', 'disclaimer'],
      properties: {
        scope: { type: 'string' },
        documentedEdges: { type: 'array' },
        repeatSubjects: { type: 'array' },
        disclaimer: { type: 'string' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 15000,
    auditRequired: true,
    auditCategory: 'GRAPH_READ',
    errorHandler: defaultErrorHandler('get_documented_relationships'),
    async execute(input, ctx) {
      const rel = await ctx.dataProvider.getRelationships(input);
      return {
        ...rel,
        summary: `Indexed ${rel.totalIndexedSubjects} subject record(s) in ${rel.scope}; ${rel.repeatSubjectCount} appear in 2+ documented FIRs.`,
      };
    },
  },
  {
    name: 'prepare_map_view',
    description: 'Prepare typed, allowlisted map filter payload to open the Geospatial Map focused on the active FIR filters.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...FILTER_PROPERTIES,
        mode: { type: 'string', enum: ['heat', 'both', 'points'] },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['matchedCount', 'uiActions'],
      properties: { matchedCount: { type: 'integer' }, uiActions: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 10000,
    auditRequired: false,
    auditCategory: 'UI_ACTION',
    errorHandler: defaultErrorHandler('prepare_map_view'),
    async execute(input, ctx) {
      const matched = await ctx.dataProvider.filterCases(input);
      const payload = { mode: input.mode || 'heat' };
      if (input.crimeTypeId != null) payload.crimeType = String(input.crimeTypeId);
      if (input.district) payload.district = input.district;
      if (input.gravity && input.gravity !== 'all') payload.gravity = input.gravity;
      if (input.statusId != null) payload.status = String(input.statusId);
      if (input.dateFrom) payload.from = input.dateFrom.slice(0, 7);
      if (input.dateTo) payload.to = input.dateTo.slice(0, 7);

      const hasFilters = Object.keys(payload).length > 1;
      const action = hasFilters
        ? createUiAction('APPLY_MAP_FILTERS', payload)
        : createUiAction('OPEN_MAP', { mode: payload.mode, reason: 'Inspect spatial FIR distribution' });

      return {
        matchedCount: matched.length,
        appliedFilters: payload,
        uiActions: [action],
        summary: `Prepared Geospatial Map view with ${matched.length} matching FIR(s) (${filterSummaryLabel(input)}).`,
      };
    },
  },
  {
    name: 'prepare_chart',
    description: 'Generate real structured chart series (monthly comparison, district ranking, or category breakdown) and a RENDER_CHART UI action.',
    inputSchema: {
      type: 'object',
      required: ['chartKind'],
      additionalProperties: false,
      properties: {
        chartKind: { type: 'string', enum: ['monthly_comparison', 'monthly_trend', 'by_district', 'by_category'] },
        ...FILTER_PROPERTIES,
        periodALabel: { type: 'string', maxLength: 40 },
        periodAFrom: { type: 'string', pattern: DATE_RE },
        periodATo: { type: 'string', pattern: DATE_RE },
        periodBLabel: { type: 'string', maxLength: 40 },
        periodBFrom: { type: 'string', pattern: DATE_RE },
        periodBTo: { type: 'string', pattern: DATE_RE },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['chart', 'uiActions'],
      properties: { chart: { type: 'object' }, uiActions: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 12000,
    auditRequired: false,
    auditCategory: 'VISUALIZATION',
    errorHandler: defaultErrorHandler('prepare_chart'),
    async execute(input, ctx) {
      let chart;
      if (input.chartKind === 'monthly_comparison' && input.periodAFrom && input.periodBFrom) {
        const base = {
          district: input.district,
          crimeTypeId: input.crimeTypeId,
          majorHeadId: input.majorHeadId,
          gravity: input.gravity,
          statusId: input.statusId,
        };
        const [rowsA, rowsB] = await Promise.all([
          ctx.dataProvider.filterCases({ ...base, dateFrom: input.periodAFrom, dateTo: input.periodATo }),
          ctx.dataProvider.filterCases({ ...base, dateFrom: input.periodBFrom, dateTo: input.periodBTo }),
        ]);
        const labelA = input.periodALabel || input.periodAFrom.slice(0, 4);
        const labelB = input.periodBLabel || input.periodBFrom.slice(0, 4);
        const mA = buildMonthlyCounts(rowsA);
        const mB = buildMonthlyCounts(rowsB);
        chart = {
          chartType: 'bar',
          title: `Monthly Comparison: ${filterSummaryLabel(base)}`,
          subtitle: `${labelA} (${rowsA.length} total) vs ${labelB} (${rowsB.length} total)`,
          xKey: 'month',
          series: [
            { key: labelA, label: labelA, color: '#F5A623' },
            { key: labelB, label: labelB, color: '#38BDF8' },
          ],
          data: MONTH_NAMES.map((month, i) => ({ month, [labelA]: mA[i], [labelB]: mB[i] })),
        };
      } else if (input.chartKind === 'by_district') {
        const matched = await ctx.dataProvider.filterCases(input);
        const map = {};
        for (const r of matched) {
          const d = r.DistrictName || 'Unknown';
          map[d] = (map[d] || 0) + 1;
        }
        const data = Object.entries(map)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([label, count]) => ({ label, count }));
        chart = {
          chartType: 'bar',
          title: `Top Districts: ${filterSummaryLabel(input)}`,
          subtitle: `${matched.length} total matching FIRs`,
          xKey: 'label',
          series: [{ key: 'count', label: 'FIRs', color: '#F5A623' }],
          data,
        };
      } else if (input.chartKind === 'by_category') {
        const matched = await ctx.dataProvider.filterCases(input);
        const map = {};
        for (const r of matched) {
          const name = LOOKUPS.CrimeSubHead[r.CrimeMinorHeadID] || `Type ${r.CrimeMinorHeadID}`;
          map[name] = (map[name] || 0) + 1;
        }
        const data = Object.entries(map)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([label, count]) => ({ label, count }));
        chart = {
          chartType: 'bar',
          title: `Top Crime Categories: ${filterSummaryLabel(input)}`,
          subtitle: `${matched.length} total matching FIRs`,
          xKey: 'label',
          series: [{ key: 'count', label: 'FIRs', color: '#38BDF8' }],
          data,
        };
      } else {
        const matched = await ctx.dataProvider.filterCases(input);
        const counts = buildMonthlyCounts(matched);
        chart = {
          chartType: 'line',
          title: `Monthly FIR Trend: ${filterSummaryLabel(input)}`,
          subtitle: `${matched.length} total matching FIRs`,
          xKey: 'month',
          series: [{ key: 'count', label: 'FIRs', color: '#F5A623' }],
          data: MONTH_NAMES.map((month, i) => ({ month, count: counts[i] })),
        };
      }

      const action = createUiAction('RENDER_CHART', chart);
      return {
        chart,
        uiActions: [action],
        summary: `Prepared ${chart.chartType} chart: ${chart.title}.`,
      };
    },
  },
  {
    name: 'open_dashboard',
    description: 'Open the Supervisor Operational Analytics Dashboard with optional validated year/district/gravity filters.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        year: { type: 'string', pattern: /^\d{4}$/ },
        district: { type: 'string', maxLength: 80 },
        gravity: { type: 'string', enum: ['all', 'heinous', 'standard'] },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['uiActions'],
      properties: { uiActions: { type: 'array' } },
    },
    permissions: ['analytics:read'],
    timeoutMs: 3000,
    auditRequired: false,
    auditCategory: 'UI_ACTION',
    errorHandler: defaultErrorHandler('open_dashboard'),
    async execute(input) {
      const payload = {};
      if (input.year) payload.year = input.year;
      if (input.district) payload.district = input.district;
      if (input.gravity && input.gravity !== 'all') payload.gravity = input.gravity;
      const action = Object.keys(payload).length > 0
        ? createUiAction('APPLY_DASHBOARD_FILTERS', payload)
        : createUiAction('OPEN_DASHBOARD', { reason: 'Supervisor requested analytics overview' });
      return {
        appliedFilters: payload,
        uiActions: [action],
        summary: 'Prepared Operational Analytics Dashboard view.',
      };
    },
  },
  {
    name: 'prepare_report',
    description: 'Assemble a structured intelligence report preview from verified session context and accumulated evidence.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', maxLength: 140 },
        includeApprovalCheck: { type: 'boolean' },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['reportPreview', 'uiActions'],
      properties: { reportPreview: { type: 'object' }, uiActions: { type: 'array' } },
    },
    permissions: ['fir:read'],
    timeoutMs: 8000,
    auditRequired: true,
    auditCategory: 'REPORT_PREVIEW',
    errorHandler: defaultErrorHandler('prepare_report'),
    async execute(input, ctx) {
      const mem = ctx.memory;
      const prev = mem?.previousOutputs || [];
      const metrics = [];
      if (mem?.lastResultRef?.totalCount != null) {
        metrics.push({ label: 'Active Matched FIRs', value: String(mem.lastResultRef.totalCount) });
      }
      if (mem?.lastResultRef?.comparison) {
        const cmp = mem.lastResultRef.comparison;
        metrics.push({ label: cmp.periodA.label, value: String(cmp.periodA.count) });
        metrics.push({ label: cmp.periodB.label, value: String(cmp.periodB.count) });
        metrics.push({
          label: 'Period Delta',
          value: `${cmp.delta >= 0 ? '+' : ''}${cmp.delta}${cmp.pctChange != null ? ` (${cmp.pctChange}%)` : ''}`,
        });
      }
      const evidenceCrimeNos = (mem?.lastResultRef?.crimeNos || []).filter(c => /^\d{6,24}$/.test(String(c))).slice(0, 25);
      const findings = prev.slice(-5).map(p => ({
        tool: p.tool,
        summary: p.summary,
        timestamp: p.timestamp,
      }));
      const scopeParts = [];
      if (mem?.crimeType?.name) scopeParts.push(mem.crimeType.name);
      if (mem?.district) scopeParts.push(mem.district);
      if (mem?.dateRange?.label) scopeParts.push(mem.dateRange.label);
      const scope = scopeParts.join(' · ') || 'Active Session Queries';

      const reportPreview = {
        title: input.title || `KAVACH Intelligence Brief — ${scope}`,
        generatedAt: new Date().toISOString(),
        scope,
        summary: mem?.lastResultRef?.summary || 'Generated from verified read-only session findings.',
        filters: mem?.filters || {},
        metrics,
        findings,
        evidenceCrimeNos,
        disclaimer: 'Synthetic FIR dataset preview. Co-occurrence denotes documented association only, not guilt or risk prediction.',
        approvalRequired: Boolean(input.includeApprovalCheck && evidenceCrimeNos.length >= 10),
        approvalId: mem?.pendingApproval?.approvalId || null,
      };

      const action = createUiAction('OPEN_REPORT_PREVIEW', reportPreview);
      return {
        reportPreview,
        uiActions: [action],
        summary: `Prepared intelligence report preview (${findings.length} finding(s), ${evidenceCrimeNos.length} cited CrimeNo(s)).`,
      };
    },
  },
  {
    name: 'request_export_approval',
    description: 'Create a human-in-the-loop Supervisor export approval gate before releasing bulk or sensitive FIR reports.',
    inputSchema: {
      type: 'object',
      required: ['reason'],
      additionalProperties: false,
      properties: {
        reason: { type: 'string', minLength: 3, maxLength: 240 },
        recordCount: { type: 'integer', minimum: 0, maximum: 5000 },
        format: { type: 'string', enum: ['pdf', 'csv', 'html'] },
      },
    },
    outputSchema: {
      type: 'object',
      required: ['approvalId', 'status', 'requiresSupervisor'],
      properties: {
        approvalId: { type: 'string' },
        status: { type: 'string' },
        requiresSupervisor: { type: 'boolean' },
      },
    },
    permissions: ['fir:read'],
    timeoutMs: 3000,
    auditRequired: true,
    auditCategory: 'GOVERNANCE_HITL',
    errorHandler: defaultErrorHandler('request_export_approval'),
    async execute(input, ctx) {
      const store = ctx.approvalStore || defaultApprovalStore;
      const recordCount = input.recordCount || (ctx.memory?.lastResultRef?.totalCount ?? 0);
      const format = input.format || 'pdf';
      const scope = ctx.memory?.filters || {};
      const rec = store.create({
        user: ctx.user,
        operation: 'export_report',
        params: { format, scope, recordCount },
        reason: input.reason,
        recordCount,
        format,
      });
      return {
        ...rec,
        summary: `Export approval request ${rec.approvalId} logged as PENDING Supervisor review (${rec.recordCount} record(s), ${rec.format.toUpperCase()}).`,
      };
    },
  },
  {
    name: 'get_capabilities',
    description: 'Return factual read-only KAVACH 2.0 capabilities and tools permitted for the authenticated user role.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { language: { type: 'string', enum: ['en', 'kn'] } },
    },
    outputSchema: {
      type: 'object',
      required: ['availableTools', 'readOnly', 'languages'],
      properties: {
        availableTools: { type: 'array' },
        readOnly: { type: 'boolean' },
        languages: { type: 'array' },
      },
    },
    permissions: [],
    timeoutMs: 2000,
    auditRequired: false,
    auditCategory: 'INFO',
    errorHandler: defaultErrorHandler('get_capabilities'),
    async execute(input, ctx) {
      const permitted = TOOLS.filter(t => checkToolPermission(t, ctx.user).allowed).map(t => t.name);
      return {
        availableTools: permitted,
        readOnly: true,
        languages: ['en', 'kn'],
        summary: input.language === 'kn'
          ? `ನಾನು KAVACH — ಕರ್ನಾಟಕ ರಾಜ್ಯ ಪೊಲೀಸ್ ಓದುವ-ಮಾತ್ರ (read-only) ಗುಪ್ತಚರ ಸಹಾಯಕ. ನಿಮ್ಮ ಪಾತ್ರಕ್ಕೆ ${permitted.length} ಪರಿಕರಗಳು ಲಭ್ಯವಿವೆ: ಪ್ರಕರಣ ಎಣಿಕೆ, ಅವಧಿ ಹೋಲಿಕೆ, ಜಿಲ್ಲಾವಾರು ವಿಶ್ಲೇಷಣೆ, ನಕ್ಷೆ, ಚಾರ್ಟ್ ಮತ್ತು ವರದಿ ಪೂರ್ವವೀಕ್ಷಣೆ.`
          : `KAVACH operates strictly read-only with ${permitted.length} authorized tools for your role (${ctx.user.role}): FIR search & counts, period comparisons, district/category aggregations, case status reconciliation, evidence retrieval, documented association lookup, filtered Map/Dashboard navigation, chart rendering, and governed report preview.`,
      };
    },
  },
];

const TOOL_MAP = Object.fromEntries(TOOLS.map(t => [t.name, t]));

function getTool(name) {
  return TOOL_MAP[name] || null;
}

function getPublicToolCatalog(user) {
  return TOOLS.map(t => ({
    name: t.name,
    description: t.description,
    permissions: t.permissions,
    permitted: checkToolPermission(t, user).allowed,
    timeoutMs: t.timeoutMs,
    auditRequired: t.auditRequired,
    auditCategory: t.auditCategory,
    inputSchema: t.inputSchema,
  }));
}

module.exports = {
  TOOLS,
  getTool,
  getPublicToolCatalog,
  checkToolPermission,
  getApproval,
  resolveApproval,
};
