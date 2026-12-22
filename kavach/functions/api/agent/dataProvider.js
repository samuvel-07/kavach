'use strict';

const fs = require('fs');
const path = require('path');
const { sanitizeCrimeNoList, sanitizeIntIdList, flattenRows } = require('../lib/sqlGuard');
const { LOOKUPS } = require('../lookups');

function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
      if (c === '\r' && text[i + 1] === '\n') i++;
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift() || [];
  return rows.map(r => Object.fromEntries(header.map((h, idx) => [h, r[idx] ?? ''])));
}

function normalizeDistrictMatch(candidate, filterDistrict) {
  if (!filterDistrict) return true;
  const c = String(candidate || '').toLowerCase();
  const f = String(filterDistrict || '').toLowerCase();
  return c === f || c.includes(f);
}

function applyCaseFilters(allCases, filters = {}) {
  const {
    district,
    crimeTypeId,
    majorHeadId,
    gravity,
    statusId,
    dateFrom,
    dateTo,
    crimeNo,
  } = filters;

  return allCases.filter(r => {
    if (crimeNo && String(r.CrimeNo) !== String(crimeNo)) return false;
    if (district && !normalizeDistrictMatch(r.DistrictName, district)) return false;
    if (crimeTypeId != null && Number(r.CrimeMinorHeadID) !== Number(crimeTypeId)) return false;
    if (majorHeadId != null && Number(r.CrimeMajorHeadID) !== Number(majorHeadId)) return false;
    if (gravity === 'heinous' && Number(r.GravityOffenceID) !== 1) return false;
    if (gravity === 'standard' && Number(r.GravityOffenceID) === 1) return false;
    if (statusId != null && Number(r.CaseStatusID) !== Number(statusId)) return false;
    const d = String(r.CrimeRegisteredDate || '');
    if (dateFrom && d < dateFrom) return false;
    if (dateTo && d > dateTo) return false;
    return true;
  });
}

function computeDatasetRange(allCases) {
  let min = '';
  let max = '';
  for (const r of allCases) {
    const d = String(r.CrimeRegisteredDate || '');
    if (!d) continue;
    if (!min || d < min) min = d;
    if (!max || d > max) max = d;
  }
  return min && max ? { min, max } : null;
}

function formatEvidenceBundle(cases, accused, victims, chargesheets, acts) {
  const byCase = (arr) => {
    const map = {};
    for (const row of arr) {
      const id = String(row.CaseMasterID);
      (map[id] = map[id] || []).push(row);
    }
    return map;
  };
  const accMap = byCase(accused);
  const vicMap = byCase(victims);
  const csMap = byCase(chargesheets);
  const actMap = byCase(acts);

  return cases.map(c => {
    const id = String(c.CaseMasterID);
    const accRows = accMap[id] || [];
    const vicRows = vicMap[id] || [];
    const csRows = csMap[id] || [];
    const actRows = actMap[id] || [];
    return {
      caseMasterId: Number(c.CaseMasterID),
      crimeNo: String(c.CrimeNo),
      date: String(c.CrimeRegisteredDate || ''),
      crimeType: LOOKUPS.CrimeSubHead[c.CrimeMinorHeadID] || `Type ${c.CrimeMinorHeadID}`,
      crimeTypeId: Number(c.CrimeMinorHeadID || 0),
      gravity: Number(c.GravityOffenceID) === 1 ? 'Heinous' : 'Non-Heinous',
      status: LOOKUPS.CaseStatus[c.CaseStatusID] || 'Unknown',
      statusId: Number(c.CaseStatusID || 0),
      district: c.DistrictName || 'Unknown',
      station: c.PoliceStationName || '',
      briefFacts: String(c.BriefFacts || '').slice(0, 320),
      accusedCount: accRows.length,
      accusedNames: accRows.map(a => String(a.AccusedName || '')).filter(Boolean).slice(0, 8),
      victimCount: vicRows.length,
      chargesheet: csRows.length > 0
        ? { csdate: String(csRows[0].csdate || ''), cstype: String(csRows[0].cstype || '') }
        : null,
      sections: actRows.map(a => `${a.ActID}/${a.SectionID}`).slice(0, 8),
    };
  });
}

function buildRelationships(cases, accused, { district = null, crimeNo = null, minShared = 1, maxNodes = 25 } = {}) {
  let scopedCases = cases;
  if (crimeNo) scopedCases = scopedCases.filter(c => String(c.CrimeNo) === String(crimeNo));
  else if (district) scopedCases = scopedCases.filter(c => normalizeDistrictMatch(c.DistrictName, district));

  const caseById = {};
  scopedCases.forEach(c => { caseById[String(c.CaseMasterID)] = c; });

  const byPerson = {};
  for (const a of accused) {
    const cid = String(a.CaseMasterID);
    if (!caseById[cid]) continue;
    const key = `${a.AccusedName}|${a.AgeYear}`;
    if (!byPerson[key]) {
      byPerson[key] = { name: String(a.AccusedName), age: Number(a.AgeYear) || null, caseIds: new Set() };
    }
    byPerson[key].caseIds.add(cid);
  }

  const byCase = {};
  Object.entries(byPerson).forEach(([k, p]) => {
    p.caseIds.forEach(cid => (byCase[cid] = byCase[cid] || []).push(k));
  });

  const edgeMap = {};
  Object.entries(byCase).forEach(([cid, keys]) => {
    const uniq = [...new Set(keys)];
    for (let i = 0; i < uniq.length; i++) {
      for (let j = i + 1; j < uniq.length; j++) {
        const ek = [uniq[i], uniq[j]].sort().join('~~');
        (edgeMap[ek] = edgeMap[ek] || []).push(cid);
      }
    }
  });

  const edges = Object.entries(edgeMap)
    .map(([ek, cids]) => {
      const [a, b] = ek.split('~~');
      const uniqueIds = [...new Set(cids)];
      return {
        subjectA: byPerson[a]?.name || a,
        subjectB: byPerson[b]?.name || b,
        sharedFirCount: uniqueIds.length,
        sharedCrimeNos: uniqueIds.map(id => caseById[id]?.CrimeNo).filter(Boolean).slice(0, 8),
      };
    })
    .filter(e => e.sharedFirCount >= minShared)
    .sort((a, b) => b.sharedFirCount - a.sharedFirCount)
    .slice(0, maxNodes);

  const repeatSubjects = Object.values(byPerson)
    .filter(p => p.caseIds.size >= 2)
    .map(p => ({
      name: p.name,
      age: p.age,
      firCount: p.caseIds.size,
      districts: [...new Set([...p.caseIds].map(id => caseById[id]?.DistrictName).filter(Boolean))],
      crimeNos: [...p.caseIds].map(id => caseById[id]?.CrimeNo).filter(Boolean).slice(0, 6),
    }))
    .sort((a, b) => b.firCount - a.firCount)
    .slice(0, maxNodes);

  return {
    scope: crimeNo ? `CrimeNo ${crimeNo}` : (district || 'All Districts'),
    totalIndexedSubjects: Object.keys(byPerson).length,
    repeatSubjectCount: Object.values(byPerson).filter(p => p.caseIds.size >= 2).length,
    documentedEdges: edges,
    repeatSubjects,
    disclaimer: 'Co-occurrence represents documented FIR associations only and does not imply guilt or predict future conduct.',
  };
}

/**
 * Production Catalyst Datastore data provider.
 */
function createCatalystDataProvider(catalystApp, helpers) {
  return {
    source: 'catalyst_datastore',
    async getDistricts() {
      const geo = await helpers.getGeo(catalystApp);
      return geo.districts || [];
    },
    async getDatasetDateRange() {
      return helpers.getDatasetDateRange(catalystApp);
    },
    async filterCases(filters = {}) {
      const all = await helpers.getCases(catalystApp);
      return applyCaseFilters(all, filters);
    },
    async getCaseEvidence(crimeNos = []) {
      const safe = sanitizeCrimeNoList(crimeNos, 10);
      if (safe.length === 0) return [];
      const inList = safe.map(c => `'${c}'`).join(',');
      const cmRaw = await helpers.zcql(
        catalystApp,
        `SELECT CaseMasterID, CrimeNo, CrimeRegisteredDate, CrimeMinorHeadID, GravityOffenceID, CaseStatusID, DistrictName, PoliceStationName, PoliceStationID, BriefFacts FROM CaseMaster WHERE CrimeNo IN (${inList}) LIMIT 10`
      );
      const cases = flattenRows(cmRaw);
      const geo = await helpers.getGeo(catalystApp);
      cases.forEach(c => {
        if (!c.DistrictName && c.PoliceStationID) c.DistrictName = geo.unitToDistrict[c.PoliceStationID] || 'Unknown';
        if (!c.PoliceStationName && c.PoliceStationID) c.PoliceStationName = geo.unitNames[c.PoliceStationID] || '';
      });
      const ids = sanitizeIntIdList(cases.map(c => c.CaseMasterID), 10);
      if (ids.length === 0) return [];
      const idList = ids.join(',');
      const [accR, vicR, csR, actR] = await Promise.all([
        helpers.zcql(catalystApp, `SELECT CaseMasterID, AccusedName, AgeYear FROM Accused WHERE CaseMasterID IN (${idList}) LIMIT 100`),
        helpers.zcql(catalystApp, `SELECT CaseMasterID, VictimName FROM Victim WHERE CaseMasterID IN (${idList}) LIMIT 100`),
        helpers.zcql(catalystApp, `SELECT CaseMasterID, csdate, cstype FROM ChargesheetDetails WHERE CaseMasterID IN (${idList}) LIMIT 50`),
        helpers.zcql(catalystApp, `SELECT CaseMasterID, ActID, SectionID FROM ActSectionAssociation WHERE CaseMasterID IN (${idList}) LIMIT 100`),
      ]);
      return formatEvidenceBundle(cases, flattenRows(accR), flattenRows(vicR), flattenRows(csR), flattenRows(actR));
    },
    async getRelationships(opts = {}) {
      const [cases, accRaw] = await Promise.all([
        helpers.getCases(catalystApp),
        helpers.pageAll(catalystApp, 'Accused', 'AccusedName, AgeYear, CaseMasterID'),
      ]);
      return buildRelationships(cases, accRaw, opts);
    },
  };
}

/**
 * Local synthetic CSV data provider (used for automated tests & offline verification ONLY).
 * Reads the real synthetic FIR CSVs in kavach/functions/api/data/ with zero mock figures.
 */
function createCsvDataProvider(dataDir = path.resolve(__dirname, '..', 'data')) {
  let cache = null;
  function load() {
    if (cache) return cache;
    const read = (name) => parseCSV(fs.readFileSync(path.join(dataDir, name), 'utf8'));
    const districts = read('District.csv');
    const units = read('Unit.csv');
    const dName = {};
    districts.forEach(d => { dName[d.DistrictID] = d.DistrictName; });
    const unitToDistrict = {};
    const unitNames = {};
    units.forEach(u => {
      unitToDistrict[u.UnitID] = dName[u.DistrictID] || `District ${u.DistrictID}`;
      unitNames[u.UnitID] = u.UnitName;
    });

    const cases = read('CaseMaster.csv').map(c => ({
      ...c,
      CaseMasterID: Number(c.CaseMasterID),
      CrimeMajorHeadID: Number(c.CrimeMajorHeadID),
      CrimeMinorHeadID: Number(c.CrimeMinorHeadID),
      GravityOffenceID: Number(c.GravityOffenceID),
      CaseStatusID: Number(c.CaseStatusID),
      latitude: parseFloat(c.latitude),
      longitude: parseFloat(c.longitude),
      DistrictName: c.DistrictName || unitToDistrict[c.PoliceStationID] || 'Unknown',
      PoliceStationName: c.PoliceStationName || unitNames[c.PoliceStationID] || '',
    }));

    cache = {
      cases,
      accused: read('Accused.csv'),
      victims: read('Victim.csv'),
      chargesheets: read('ChargesheetDetails.csv'),
      acts: read('ActSectionAssociation.csv'),
      districtNames: Object.values(dName).sort(),
      dateRange: computeDatasetRange(cases),
    };
    return cache;
  }

  return {
    source: 'synthetic_csv_local',
    async getDistricts() {
      return load().districtNames;
    },
    async getDatasetDateRange() {
      return load().dateRange;
    },
    async filterCases(filters = {}) {
      return applyCaseFilters(load().cases, filters);
    },
    async getCaseEvidence(crimeNos = []) {
      const safe = sanitizeCrimeNoList(crimeNos, 10);
      if (safe.length === 0) return [];
      const db = load();
      const set = new Set(safe);
      const matched = db.cases.filter(c => set.has(String(c.CrimeNo)));
      return formatEvidenceBundle(matched, db.accused, db.victims, db.chargesheets, db.acts);
    },
    async getRelationships(opts = {}) {
      const db = load();
      return buildRelationships(db.cases, db.accused, opts);
    },
  };
}

module.exports = {
  createCatalystDataProvider,
  createCsvDataProvider,
  applyCaseFilters,
  computeDatasetRange,
};
