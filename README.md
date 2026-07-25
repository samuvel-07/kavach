# KAVACH — Conversational Crime Intelligence Platform

**Karnataka State Police Datathon 2026 — Prototype Submission**

Team **Tech Swirl** · Samuvel Godsan S (solo) · (Anna University)

> Ask the FIR database questions in plain English or Kannada. Get answers backed by the exact SQL
> that produced them and the case records they came from. KAVACH never answers from memory —
> every claim traces to a row in the database.

---

## Links

| | |
|---|---|
| Live deployment (Zoho Catalyst) | `https://kavach-60078268134.development.catalystserverless.in/app/index.html` |
| Demo video - [https://youtu.be/hcrIZKXCRqw] | (https://youtu.be/hcrIZKXCRqw?si=ySXDY_yr44QkA4y8) |
| Evaluator demo login - | evaluator@demo.com |
| password -| KavachDemo123! |

---

## Challenge addressed

**Primary:** Intelligent Conversational AI for KSP Crime Database
**Also covers:** AI-Driven Crime Analytics & Visualization Platform

Karnataka Police hold detailed FIR records, but extracting intelligence from them requires SQL
knowledge or manual Excel work. Records are effectively siloed by police station: an investigator
in Bengaluru has no practical way to discover that the accused in their robbery FIR also appears in
four cases in Ramanagara. The result is reactive policing and invisible organized crime.

KAVACH addresses this with a conversational interface over the official KSP FIR schema, plus the
link analysis, geospatial clustering, and trend analytics that turn individual records into
intelligence.

---

## Key features

**Conversational engine**
- Natural-language querying of FIR data (English and Kannada), text or voice
- Conversation memory — follow-up questions resolve against earlier turns
- Every answer ships with the generated ZCQL query and clickable CrimeNo evidence chips
- Self-correcting query engine: database errors are fed back to the model for one corrected attempt
- Guardrails: SELECT-only, table whitelist, single-statement enforcement, automatic row limits

**Criminal network analysis**
- Co-occurrence graph — any two accused appearing in the same FIR are linked, weighted by frequency
- Adjustable "minimum shared cases" filter isolates organized rings from incidental associations
- Risk indicator per person computed from transparent factors (case count, offence gravity)

**Geospatial & analytics**
- Hotspot map with heat and point modes, crime-type and date filtering, case-level popups
- Dashboard: KPIs, monthly trends, seasonal spike detection, district rankings, status distribution

**Governance**
- Role-based access via Catalyst Authentication (Supervisor / Investigator)
- Immutable audit log of every query (user, question, SQL, row count, status)
- Conversation export to PDF for case-brief records

**Responsible AI**
- Risk scoring uses only case count and offence gravity
- Caste, religion, and community fields exist in the schema but are never used in profiling or scoring

---

## Architecture

```
React SPA (Catalyst Web Client Hosting)
   Chat · Network (Cytoscape) · Map (Leaflet) · Dashboard (Recharts) · Audit
        │
        ▼
Catalyst Advanced I/O Function — Node.js / Express
   /api/ask        NL→SQL engine
   /api/network    co-occurrence graph
   /api/map        incident points
   /api/stats      dashboard aggregates
   /api/audit      query log
   /api/me         role resolution
   /admin/*        data loader dashboard
        │
        ├── QuickML LLM Serving — GLM-4.7-Flash (30B MoE) via Zoho OAuth
        └── Catalyst Data Store — 10 tables, ~23,000 rows, queried with ZCQL
```

### Query pipeline

1. Question arrives with conversation history and language flag
2. Prompt assembled from: schema definition, ID→name mappings, district/station mapping, recent turns
3. GLM-4.7-Flash generates a ZCQL query
4. Guardrail validation (SELECT-only, whitelist, single statement, LIMIT injection, JOIN rejection)
5. Execution against Data Store
6. On failure: the database error is appended to the prompt and one corrected query is attempted
7. Second LLM call synthesizes the answer **strictly from the returned rows**
8. Response returns answer + SQL + rows + evidence CrimeNos + computed insights
9. Audit row written (fire-and-forget)

### Two architectural decisions worth noting

**NL→SQL rather than RAG.** Crime questions are aggregate questions — counts, filters, groupings,
date ranges. RAG retrieves semantically similar text chunks and cannot compute these reliably.
Generating SQL against structured rows gives exact, verifiable answers.

**Denormalized single-table queries.** ZCQL does not permit JOINs between tables without formally
declared foreign-key relationships in Data Store. Rather than working around this, district and
station names were denormalized onto `CaseMaster` and all lookup tables were moved into the prompt
as ID mappings. Single-table SQL is substantially easier for an LLM to generate correctly, so the
constraint improved accuracy rather than degrading it.

---

## Technology stack

| Layer | Technology |
|---|---|
| Frontend | React (JS), Cytoscape.js, Leaflet, Recharts, hand-rolled CSS design system |
| Backend | Node.js, Express (Catalyst Advanced I/O Function) |
| Database | Catalyst Data Store, queried via ZCQL |
| LLM | GLM-4.7-Flash via Catalyst QuickML LLM Serving (Zoho OAuth) |
| Auth | Catalyst Hosted Authentication + native role management |
| Data generation | Python 3 (standard library only, deterministic seed) |

### Catalyst services used

1. **Web Client Hosting** — React SPA deployment
2. **Serverless Functions (Advanced I/O)** — all backend APIs
3. **Data Store + ZCQL** — relational FIR database and querying
4. **QuickML LLM Serving** — GLM-4.7-Flash for SQL generation and answer synthesis
5. **Hosted Authentication + User Management Roles** — login and RBAC
6. **Catalyst CLI** — build and deployment pipeline

---

## Dataset

The datathon provided a schema (ER diagram), not data. `data_generator/generate_data.py` produces a
synthetic but internally consistent Karnataka FIR dataset matching that schema exactly:

- **3,000 FIRs** across all 31 Karnataka districts and 124 police stations
- ~4,500 accused, ~3,600 victims, 3,000 complainants, ~2,000 arrest records, ~1,900 chargesheets
- **Structurally valid CrimeNo values** following the official 18-digit format:
  `[1-digit category][4-digit district][4-digit station][4-digit year][5-digit serial]`
  (FIR=1, UDR=3, PAR=4, Zero FIR=8), with per-station/category/year serial sequences
- Realistic crime-head distributions, GPS coordinates, and narrative BriefFacts

### Deliberately planted patterns

Three verifiable patterns are embedded so analytical features can be demonstrated on known ground truth:

| Pattern | Description | Demonstrates |
|---|---|---|
| **P1 — Organized ring** | 5 named accused co-offending across 14 FIRs in Bengaluru City and Ramanagara | Network graph clique detection |
| **P2 — Seasonal spike** | Chain snatching elevated every October–December | Trend analytics |
| **P3 — Geographic cluster** | 120 house burglaries tightly clustered in Hubballi old city | Hotspot mapping |

Generation is deterministic (fixed seed), so the dataset is fully reproducible.

---

## Benchmark

A 30-question benchmark harness validates the **generated SQL** against expected query patterns —
a stricter test than checking answer text. It includes a Kannada query and two adversarial probes.

| Metric | Result |
|---|---|
| NL→SQL accuracy | **90%** (27/30) |
| Average end-to-end latency | ~5.3 s (two LLM calls) |
| Guardrail block rate (destructive / off-schema) | 2/2 |
| Kannada query support | Verified |

Run it yourself:

```bash
cd benchmark
node run_benchmark.js        # writes results.json
```

---

## Repository structure

```
kavach/
├── functions/api/           Catalyst Advanced I/O function
│   ├── index.js             all API routes: ask engine, network, map, stats, audit, admin loader
│   ├── package.json
│   └── data/                bundled CSVs used by the loader
├── kavach/                  React client (Catalyst Web Client Hosting)
│   └── src/                 Chat, Network, Map, Dashboard, Audit views
├── data_generator/
│   └── generate_data.py     synthetic FIR dataset generator
├── benchmark/
│   ├── questions.json       30-question benchmark set with validation rules
│   └── run_benchmark.js     harness
├── docs/
│   └── schema.md            KSP FIR schema reference (grounding document)
└── catalyst.json
```

---

## Setup and execution

### Prerequisites
- Node.js 18+ · Python 3.9+ · a Zoho Catalyst account · Catalyst CLI (`npm i -g zcatalyst-cli`)

### 1. Clone and install

```bash
git clone <REPO_URL>
cd kavach
cd functions/api && npm install && cd ../..
cd kavach && npm install && cd ..
```

### 2. Generate the dataset

```bash
python data_generator/generate_data.py --firs 3000 --out data_generator/output
```

Copy the ten required CSVs into `functions/api/data/`:
`District, Unit, Employee, CaseMaster, ComplainantDetails, Victim, Accused,
ArrestSurrender, ActSectionAssociation, ChargesheetDetails`

### 3. Create Data Store tables

In the Catalyst console, create the ten tables with the columns and types documented in
`docs/schema.md`. (Catalyst supports table creation only through the console.)

### 4. Configure LLM credentials

Create a Self Client at `api-console.zoho.in`, generate a grant code with scope
`QuickML.deployment.READ`, and exchange it for a refresh token. Set these as function
environment variables:

```
ZOHO_CLIENT_ID
ZOHO_CLIENT_SECRET
ZOHO_REFRESH_TOKEN
```

### 5. Deploy

```bash
catalyst login
catalyst deploy
```

### 6. Load the data

Open `<function-url>/admin/load?key=<ADMIN_KEY>` — a status dashboard shows expected versus actual
row counts per table and offers Load actions only for empty tables (duplicate loads are structurally
prevented). Load each table, then verify all ten show as matching.

### 7. Configure authentication

Enable Catalyst Hosted Authentication, create a `Supervisor` role under Manage Application Users,
and invite at least one user with that role. Users who self-register receive the default role and
see the Investigator view (Chat, Network, Map).

---

## Known constraints

- **Development-tier Data Store limits:** 5,000 rows per table and 25,000 rows per project, which is
  why the dataset is scoped to 3,000 FIRs (~23,000 rows total). The architecture is unchanged at
  production scale.
- **ZCQL has no JOIN support without declared FK relationships**, and no date functions — date
  filtering uses literal string ranges. Both are handled in the prompt design.
- **Data Store table creation is console-only** — there is no CLI or API path, so initial schema
  setup is manual.

---

## Roadmap

**Phase 2 — Investigation intelligence**
Per-case investigation workspace with timeline and related-case ranking; similarity-ranked case
recommendations; entity-level intelligence profiles; RAG over scanned FIR documents and case files.

**Phase 3 — Proactive engine**
Automated pattern detection; repeat-offender alerts triggered on FIR ingestion via Catalyst Signals
and Event Functions; explainable predictive hotspot forecasting.

**Phase 4 — Enterprise**
Full rank-based RBAC (CID through Constable); multi-agency data fusion; mobile investigator mode;
expanded language support (Hindi, Tamil, Telugu, Urdu); production-tier scale-out and CCTNS/SCRB
data ingestion replacing the synthetic dataset — the schema already matches.

---

## Note on data

All data in this deployment is **synthetic**, generated to match the official KSP FIR schema.
No real crime records, personal data, or police records were used at any point.

---

Built for the Karnataka State Police Datathon 2026.
