'use strict';

const EXPECTED = {
  District: 31,
  Unit: 124,
  Employee: 1014,
  CaseMaster: 3000,
  ComplainantDetails: 3000,
  Victim: 3580,
  Accused: 4517,
  ArrestSurrender: 2019,
  ActSectionAssociation: 3545,
  ChargesheetDetails: 1876,
};

const TABLES = Object.keys(EXPECTED);

const ALLOWED_COLUMNS = {
  District: ['ROWID', 'DistrictID', 'DistrictName', 'StateID', 'Active'],
  Unit: ['ROWID', 'UnitID', 'UnitName', 'TypeID', 'ParentUnit', 'NationalityID', 'StateID', 'DistrictID', 'Active'],
  Employee: ['ROWID', 'EmployeeID', 'DistrictID', 'UnitID', 'RankID', 'DesignationID', 'FirstName', 'GenderID', 'BloodGroupID', 'PhysicallyChallenged'],
  CaseMaster: [
    'ROWID', 'CaseMasterID', 'CrimeNo', 'CaseNo', 'CrimeRegisteredDate',
    'PolicePersonID', 'PoliceStationID', 'CaseCategoryID', 'GravityOffenceID',
    'CrimeMajorHeadID', 'CrimeMinorHeadID', 'CaseStatusID', 'CourtID',
    'IncidentFromDate', 'IncidentToDate', 'InfoReceivedPSDate',
    'latitude', 'longitude', 'BriefFacts', 'DistrictID', 'DistrictName', 'PoliceStationName',
  ],
  ComplainantDetails: ['ROWID', 'ComplainantID', 'CaseMasterID', 'ComplainantName', 'AgeYear', 'OccupationID', 'ReligionID', 'CasteID', 'GenderID'],
  Victim: ['ROWID', 'VictimMasterID', 'CaseMasterID', 'VictimName', 'AgeYear', 'GenderID', 'VictimPolice'],
  Accused: ['ROWID', 'AccusedMasterID', 'CaseMasterID', 'AccusedName', 'AgeYear', 'GenderID', 'PersonID'],
  ArrestSurrender: [
    'ROWID', 'ArrestSurrenderID', 'CaseMasterID', 'ArrestSurrenderTypeID',
    'ArrestSurrenderDate', 'ArrestSurrenderStateId', 'ArrestSurrenderDistrictId',
    'PoliceStationID', 'IOID', 'CourtID', 'AccusedMasterID', 'IsAccused', 'IsComplainantAccused',
  ],
  ActSectionAssociation: ['ROWID', 'CaseMasterID', 'ActID', 'SectionID', 'ActOrderID', 'SectionOrderID'],
  ChargesheetDetails: ['ROWID', 'CSID', 'CaseMasterID', 'csdate', 'cstype', 'PolicePersonID'],
};

const INT_COLS = {
  District: ['DistrictID', 'StateID', 'Active'],
  Unit: ['UnitID', 'TypeID', 'ParentUnit', 'NationalityID', 'StateID', 'DistrictID', 'Active'],
  Employee: ['EmployeeID', 'DistrictID', 'UnitID', 'RankID', 'DesignationID', 'GenderID', 'BloodGroupID', 'PhysicallyChallenged'],
  CaseMaster: [
    'CaseMasterID', 'PolicePersonID', 'PoliceStationID', 'CaseCategoryID',
    'GravityOffenceID', 'CrimeMajorHeadID', 'CrimeMinorHeadID',
    'CaseStatusID', 'CourtID', 'DistrictID',
  ],
  ComplainantDetails: ['ComplainantID', 'CaseMasterID', 'AgeYear', 'OccupationID', 'ReligionID', 'CasteID', 'GenderID'],
  Victim: ['VictimMasterID', 'CaseMasterID', 'AgeYear'],
  Accused: ['AccusedMasterID', 'CaseMasterID', 'AgeYear'],
  ArrestSurrender: [
    'ArrestSurrenderID', 'CaseMasterID', 'ArrestSurrenderTypeID',
    'ArrestSurrenderStateId', 'ArrestSurrenderDistrictId',
    'PoliceStationID', 'IOID', 'CourtID', 'AccusedMasterID',
    'IsAccused', 'IsComplainantAccused',
  ],
  ActSectionAssociation: ['CaseMasterID', 'ActOrderID', 'SectionOrderID'],
  ChargesheetDetails: ['CSID', 'CaseMasterID', 'PolicePersonID'],
};

const FLOAT_COLS = { CaseMaster: ['latitude', 'longitude'] };

const LOOKUPS = {
  CaseCategory: { 1: 'FIR', 2: 'UDR', 3: 'PAR', 4: 'Zero FIR' },
  GravityOffence: { 1: 'Heinous', 2: 'Non-Heinous' },
  CaseStatus: {
    1: 'Under Investigation',
    2: 'Charge Sheeted',
    3: 'Closed - False Case',
    4: 'Closed - Undetected',
    5: 'Trial',
  },
  CrimeHead: {
    1: 'Crimes Against Body',
    2: 'Crimes Against Property',
    3: 'Crimes Against Women',
    4: 'Economic Offences',
    5: 'Cyber Crimes',
    6: 'Narcotics',
    7: 'Public Order',
  },
  CrimeSubHead: {
    1: 'Murder', 2: 'Attempt to Murder', 3: 'Grievous Hurt', 4: 'Simple Hurt',
    5: 'Robbery', 6: 'Dacoity', 7: 'House Burglary', 8: 'Theft', 9: 'Vehicle Theft',
    10: 'Chain Snatching', 11: 'Cruelty by Husband', 12: 'Molestation', 13: 'Cheating',
    14: 'Criminal Breach of Trust', 15: 'Online Financial Fraud', 16: 'Identity Theft',
    17: 'NDPS Possession', 18: 'NDPS Trafficking', 19: 'Rioting', 20: 'Unlawful Assembly',
  },
  Occupation: {
    1: 'Farmer', 2: 'Government Employee', 3: 'Private Employee', 4: 'Business',
    5: 'Student', 6: 'Homemaker', 7: 'Driver', 8: 'Daily Wage Worker',
    9: 'Retired', 10: 'Unemployed',
  },
  cstype: { A: 'Chargesheet', B: 'False Case', C: 'Undetected' },
};

const DISTRICT_ALIASES = {
  bangalore: 'Bengaluru City',
  'bengaluru': 'Bengaluru City',
  'ಬೆಂಗಳೂರು': 'Bengaluru City',
  'ಬೆಂಗಳೂರಿ': 'Bengaluru City',
  mysore: 'Mysuru',
  mysuru: 'Mysuru',
  'ಮೈಸೂರು': 'Mysuru',
  'ಮೈಸೂರಿ': 'Mysuru',
  hubli: 'Hubballi City',
  'hubballi': 'Hubballi City',
  'ಹುಬ್ಬಳ್ಳಿ': 'Hubballi City',
  mangalore: 'Dakshina Kannada',
  belgaum: 'Belagavi',
  gulbarga: 'Kalaburagi',
  bijapur: 'Vijayapura',
  bellary: 'Ballari',
  shimoga: 'Shivamogga',
};

function invert(map) {
  return Object.entries(map).map(([id, name]) => `${name}=${id}`).join(', ');
}

module.exports = {
  EXPECTED,
  TABLES,
  ALLOWED_COLUMNS,
  INT_COLS,
  FLOAT_COLS,
  LOOKUPS,
  DISTRICT_ALIASES,
  invert,
};
