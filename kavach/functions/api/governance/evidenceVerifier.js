'use strict';

/**
 * KAVACH 2.0 — Stage 05 Evidence Verification Layer
 *
 * Strictly verifies factual claims against authorized retrieved records and
 * deterministic calculations. Never fabricates percentage confidence scores.
 *
 * Response states:
 *   VERIFIED | PARTIALLY_VERIFIED | INSUFFICIENT_EVIDENCE |
 *   REQUIRES_CLARIFICATION | ACCESS_RESTRICTED
 */

const VERIFICATION_STATES = Object.freeze([
  'VERIFIED',
  'PARTIALLY_VERIFIED',
  'INSUFFICIENT_EVIDENCE',
  'REQUIRES_CLARIFICATION',
  'ACCESS_RESTRICTED',
]);

const TOOL_SOURCE_TABLES = {
  search_fir: ['CaseMaster'],
  count_cases: ['CaseMaster'],
  compare_periods: ['CaseMaster'],
  aggregate_by_district: ['CaseMaster'],
  aggregate_by_category: ['CaseMaster'],
  get_case_status: ['CaseMaster'],
  retrieve_evidence: ['CaseMaster', 'Accused', 'Victim', 'ChargesheetDetails', 'ActSectionAssociation'],
  get_documented_relationships: ['CaseMaster', 'Accused'],
  prepare_map_view: ['CaseMaster'],
  prepare_chart: ['CaseMaster'],
  open_dashboard: [],
  prepare_report: ['CaseMaster'],
  request_export_approval: [],
  get_capabilities: [],
};

const RESPONSIBLE_AI_NOTICE = Object.freeze({
  allegationsNotConvictions: true,
  noGuiltInference: true,
  noIdentityMerging: true,
  noIndividualPrediction: true,
  humanDecisionRequired: true,
  syntheticDataMode: true,
  statement:
    'FIR entries reflect registered allegations under synthetic demonstration data, not court convictions. Co-occurrence denotes documented record association only — never guilt or predicted dangerousness. Final decisions remain with authorized officers.',
});

function checkDateCoverage(appliedFilters, datasetDateRange) {
  if (!datasetDateRange || !appliedFilters) return { inRange: true, warning: null };
  const from = appliedFilters.dateFrom || appliedFilters.from || appliedFilters.periodAFrom || null;
  const to = appliedFilters.dateTo || appliedFilters.to || appliedFilters.periodATo || null;
  if (from && datasetDateRange.max && from > datasetDateRange.max) {
    return {
      inRange: false,
      warning: `Requested start date (${from}) is after available dataset coverage (${datasetDateRange.min} to ${datasetDateRange.max}).`,
    };
  }
  if (to && datasetDateRange.min && to < datasetDateRange.min) {
    return {
      inRange: false,
      warning: `Requested end date (${to}) is before available dataset coverage (${datasetDateRange.min} to ${datasetDateRange.max}).`,
    };
  }
  if (appliedFilters.periodBFrom && datasetDateRange.min && appliedFilters.periodBTo < datasetDateRange.min) {
    return {
      inRange: false,
      warning: `Comparison baseline (${appliedFilters.periodBFrom} to ${appliedFilters.periodBTo}) is outside dataset coverage (${datasetDateRange.min} to ${datasetDateRange.max}).`,
    };
  }
  return { inRange: true, warning: null };
}

function runDeterministicNumericalChecks(observations = []) {
  const checks = [];

  for (const obs of observations) {
    if (!obs || !obs.ok || !obs.output) continue;
    const out = obs.output;

    if (obs.tool === 'get_case_status' && Array.isArray(out.breakdown)) {
      const sum = out.breakdown.reduce((s, b) => s + Number(b.count || 0), 0);
      checks.push({
        check: 'status_breakdown_sum',
        expected: out.totalCount,
        actual: sum,
        passed: sum === out.totalCount,
        detail: sum === out.totalCount
          ? `Status counts sum cleanly to ${out.totalCount}.`
          : `Mismatch: status sum (${sum}) != total (${out.totalCount}).`,
      });
    }

    if (obs.tool === 'compare_periods' && out.periodA && out.periodB) {
      const expectedDelta = out.periodA.count - out.periodB.count;
      const deltaOk = out.delta === expectedDelta;
      checks.push({
        check: 'period_delta_arithmetic',
        expected: expectedDelta,
        actual: out.delta,
        passed: deltaOk,
        detail: deltaOk
          ? `Delta ${out.delta} equals ${out.periodA.count} - ${out.periodB.count}.`
          : `Delta mismatch: ${out.delta} != ${expectedDelta}.`,
      });
      if (Array.isArray(out.monthlyComparison)) {
        const sumA = out.monthlyComparison.reduce((s, r) => s + Number(r[out.periodA.label] || 0), 0);
        const sumB = out.monthlyComparison.reduce((s, r) => s + Number(r[out.periodB.label] || 0), 0);
        const monthsOk = sumA === out.periodA.count && sumB === out.periodB.count;
        checks.push({
          check: 'monthly_series_reconciliation',
          expected: `${out.periodA.count}/${out.periodB.count}`,
          actual: `${sumA}/${sumB}`,
          passed: monthsOk,
          detail: monthsOk
            ? `Monthly series reconcile exactly (${sumA} / ${sumB}).`
            : `Monthly sum mismatch: ${sumA}/${sumB} vs ${out.periodA.count}/${out.periodB.count}.`,
        });
      }
    }

    if (obs.tool === 'aggregate_by_district' && Array.isArray(out.groups)) {
      const sum = out.groups.reduce((s, g) => s + Number(g.total || 0), 0);
      const bounded = sum <= out.totalCount;
      checks.push({
        check: 'district_group_bound',
        expected: `<= ${out.totalCount}`,
        actual: sum,
        passed: bounded,
        detail: bounded
          ? `Top district groups account for ${sum} of ${out.totalCount} FIR(s).`
          : `Group sum (${sum}) exceeds total (${out.totalCount}).`,
      });
    }

    if (obs.tool === 'retrieve_evidence' && Array.isArray(out.records)) {
      for (const rec of out.records) {
        if (rec.statusId === 2 && !rec.chargesheet) {
          checks.push({
            check: `chargesheet_consistency:${rec.crimeNo}`,
            expected: 'chargesheet_row_present',
            actual: 'missing',
            passed: false,
            contradiction: true,
            detail: `Case ${rec.crimeNo} is marked Charge Sheeted but has no ChargesheetDetails row.`,
          });
        }
        if (rec.statusId === 4 && rec.chargesheet && rec.chargesheet.cstype === 'A') {
          checks.push({
            check: `undetected_vs_cstype:${rec.crimeNo}`,
            expected: 'cstype C for Undetected',
            actual: `cstype ${rec.chargesheet.cstype}`,
            passed: false,
            contradiction: true,
            detail: `Contradiction: Case ${rec.crimeNo} is Undetected (4) while ChargesheetDetails has cstype 'A'.`,
          });
        }
      }
    }
  }

  return checks;
}

function computeFieldCompleteness(records = []) {
  if (!Array.isArray(records) || records.length === 0) return null;
  const keyFields = ['CrimeNo', 'CrimeRegisteredDate', 'DistrictName', 'CaseStatusID', 'CrimeMinorHeadID'];
  let populated = 0;
  let total = 0;
  for (const r of records) {
    for (const k of keyFields) {
      const val = r[k] ?? r[k[0].toLowerCase() + k.slice(1)];
      total += 1;
      if (val !== undefined && val !== null && val !== '') populated += 1;
    }
  }
  return total > 0 ? Number((populated / total).toFixed(3)) : null;
}

/**
 * Verifies an orchestrator execution result strictly against retrieved records
 * and deterministic checks. Zero fabricated confidence percentages.
 */
function verifyEvidence({
  intent = null,
  observations = [],
  appliedFilters = {},
  datasetDateRange = null,
  blockedByPolicy = false,
  needsClarification = false,
  evidenceCrimeNos = [],
  dataSource = 'unknown',
} = {}) {
  const missingData = [];
  const contradictions = [];
  const limitations = [
    'Synthetic FIR dataset used for demonstration; do not use for live operational decisions.',
  ];
  const claims = [];
  const sourceTablesSet = new Set();

  if (blockedByPolicy) {
    return {
      state: 'ACCESS_RESTRICTED',
      claims: [],
      sourceTables: [],
      crimeNoRefs: [],
      appliedFilters,
      numericalChecks: [],
      missingData: [],
      contradictions: [],
      coverage: {
        retrievedRecords: 0,
        citedEvidenceCount: 0,
        totalMatchingRecords: 0,
        hasDateCoverage: true,
        fieldsPopulatedRatio: null,
      },
      limitations: ['Request was restricted by server-side access or Responsible AI policy.'],
      responsibleAiNotice: RESPONSIBLE_AI_NOTICE,
      dataSource,
    };
  }

  if (needsClarification || intent === 'CLARIFICATION_REQUIRED') {
    return {
      state: 'REQUIRES_CLARIFICATION',
      claims: [],
      sourceTables: [],
      crimeNoRefs: [],
      appliedFilters,
      numericalChecks: [],
      missingData: ['Sufficient query scope (district, crime type, date range, or CrimeNo) is required.'],
      contradictions: [],
      coverage: {
        retrievedRecords: 0,
        citedEvidenceCount: 0,
        totalMatchingRecords: 0,
        hasDateCoverage: true,
        fieldsPopulatedRatio: null,
      },
      limitations,
      responsibleAiNotice: RESPONSIBLE_AI_NOTICE,
      dataSource,
    };
  }

  const okObs = observations.filter(o => o && o.ok && o.output);
  const failedObs = observations.filter(o => o && !o.ok);

  if (failedObs.some(o => o.code === 'FORBIDDEN') && okObs.length === 0) {
    return {
      state: 'ACCESS_RESTRICTED',
      claims: [],
      sourceTables: [],
      crimeNoRefs: [],
      appliedFilters,
      numericalChecks: [],
      missingData: [],
      contradictions: [],
      coverage: {
        retrievedRecords: 0,
        citedEvidenceCount: 0,
        totalMatchingRecords: 0,
        hasDateCoverage: true,
        fieldsPopulatedRatio: null,
      },
      limitations: [failedObs.map(o => o.message).join(' ')],
      responsibleAiNotice: RESPONSIBLE_AI_NOTICE,
      dataSource,
    };
  }

  let totalMatchingRecords = 0;
  let retrievedRecords = 0;
  let sampleRowsForCompleteness = [];

  for (const obs of okObs) {
    const tables = TOOL_SOURCE_TABLES[obs.tool] || [];
    tables.forEach(t => sourceTablesSet.add(t));
    const out = obs.output;

    if (typeof out.totalCount === 'number') totalMatchingRecords = Math.max(totalMatchingRecords, out.totalCount);
    if (Array.isArray(out.rows)) {
      retrievedRecords = Math.max(retrievedRecords, out.rows.length);
      if (sampleRowsForCompleteness.length === 0 && out.rows.length > 0 && out.rows[0].CrimeNo) {
        sampleRowsForCompleteness = out.rows;
      }
    }
    if (Array.isArray(out.records)) {
      retrievedRecords = Math.max(retrievedRecords, out.records.length);
      if (out.records.some(r => !r.chargesheet && r.statusId === 2)) {
        missingData.push('One or more Charge Sheeted FIRs lack linked ChargesheetDetails rows.');
      }
    }
    if (obs.tool === 'get_documented_relationships') {
      limitations.push(out.disclaimer || RESPONSIBLE_AI_NOTICE.statement);
    }

    claims.push({
      claim: String(out.summary || `${obs.tool} executed`).slice(0, 260),
      tool: obs.tool,
      sourceTables: tables,
      evidenceRefs: Array.isArray(out.crimeNos) ? out.crimeNos.slice(0, 10) : [],
      deterministic: true,
      status: 'SUPPORTED',
    });
  }

  // Duplicate / conflicting record detection if retrieved records include same CrimeNo with differing status
  const statusByCrimeNo = new Map();
  for (const obs of okObs) {
    const list = obs.output.records || obs.output.rows || [];
    for (const r of list) {
      const cn = r.crimeNo || r.CrimeNo;
      const st = r.statusId ?? r.CaseStatusID;
      if (!cn || st == null) continue;
      if (statusByCrimeNo.has(cn) && statusByCrimeNo.get(cn) !== Number(st)) {
        contradictions.push(`Conflicting status values observed for CrimeNo ${cn}: ${statusByCrimeNo.get(cn)} vs ${st}.`);
      } else {
        statusByCrimeNo.set(cn, Number(st));
      }
    }
  }

  const numericalChecks = runDeterministicNumericalChecks(okObs);
  for (const nc of numericalChecks) {
    if (!nc.passed) {
      contradictions.push(nc.detail);
    }
  }

  const covCheck = checkDateCoverage(appliedFilters, datasetDateRange);
  if (covCheck.warning) {
    missingData.push(covCheck.warning);
  }
  if (datasetDateRange) {
    limitations.push(`Available synthetic FIR coverage: ${datasetDateRange.min} to ${datasetDateRange.max}.`);
  }

  // Check for empty factual query results
  const dataTools = okObs.filter(o =>
    ['search_fir', 'count_cases', 'compare_periods', 'aggregate_by_district', 'aggregate_by_category', 'get_case_status', 'retrieve_evidence'].includes(o.tool)
  );
  const allDataEmpty = dataTools.length > 0 && totalMatchingRecords === 0 && okObs.every(o =>
    !Array.isArray(o.output.records) || o.output.records.length === 0
  ) && !okObs.some(o => o.tool === 'compare_periods' && (o.output.periodA?.count > 0 || o.output.periodB?.count > 0));

  if (allDataEmpty) {
    missingData.push('No matching FIR records were found in the database for the requested filters.');
  }

  const fieldsPopulatedRatio = computeFieldCompleteness(sampleRowsForCompleteness);
  if (fieldsPopulatedRatio !== null && fieldsPopulatedRatio < 1.0) {
    missingData.push(`Some retrieved FIR rows have missing metadata fields (completeness ratio: ${fieldsPopulatedRatio}).`);
  }

  // Determine exact honest verification state (no percentage confidence score!)
  let state = 'VERIFIED';
  if (okObs.length === 0) {
    state = 'INSUFFICIENT_EVIDENCE';
  } else if (contradictions.length > 0) {
    state = 'PARTIALLY_VERIFIED';
  } else if (allDataEmpty || (!covCheck.inRange && totalMatchingRecords === 0)) {
    state = 'INSUFFICIENT_EVIDENCE';
  } else if (missingData.length > 0 || failedObs.length > 0) {
    state = 'PARTIALLY_VERIFIED';
  }

  const safeCrimeRefs = [...new Set(
    (Array.isArray(evidenceCrimeNos) ? evidenceCrimeNos : [])
      .map(c => String(c))
      .filter(c => /^\d{6,24}$/.test(c))
  )].slice(0, 30);

  return {
    state,
    claims,
    sourceTables: [...sourceTablesSet],
    crimeNoRefs: safeCrimeRefs,
    appliedFilters,
    numericalChecks,
    missingData,
    contradictions,
    coverage: {
      retrievedRecords,
      citedEvidenceCount: safeCrimeRefs.length,
      totalMatchingRecords,
      hasDateCoverage: covCheck.inRange,
      fieldsPopulatedRatio,
    },
    limitations,
    responsibleAiNotice: RESPONSIBLE_AI_NOTICE,
    dataSource,
  };
}

module.exports = {
  VERIFICATION_STATES,
  TOOL_SOURCE_TABLES,
  RESPONSIBLE_AI_NOTICE,
  verifyEvidence,
  runDeterministicNumericalChecks,
};
