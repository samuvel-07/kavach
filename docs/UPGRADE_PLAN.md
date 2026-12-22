# KAVACH 2.0 — Repository Audit & Upgrade Plan

> **Audit Date:** 2026-12-22
> **Vision:** Conversational Intelligence. Verifiable Evidence. Governed Autonomy.
> **Baseline Status:** Audit complete; implementation stages queued below. All findings reference verified files, line numbers, and live command outputs.

---

## 1. Environment Baseline (Verified)

| Component | Detected State | Notes |
|---|---|---|
| OS | Windows (PowerShell 5.1) | Workspace: `D:\HACKATHONS\DATATHON_ZOHO\Kavach` |
| Node.js / npm | `v24.12.0` / `11.6.2` | `kavach/functions/api/catalyst-config.json` set to `"stack": "node24"` for local `catalyst serve` |
| Catalyst CLI | `1.27.0` | Project `kavach` (ID `53222000000013074`, IN region) |
| GPU | **NVIDIA GeForce RTX 4050 Laptop GPU** (`6141 MiB`, driver `621.24`) | Ready for local inference / STT / embeddings once CUDA Python env is configured |
| Python | **3.14.0** (`C:\Python314\python.exe`) | **Python 3.12 not found** via `py -0p`; `torch 2.10.0+cpu` (`cuda: False`). `faster-whisper 1.2.1`, `openai-whisper`, `ctranslate2 4.7.1`, `fastapi 0.128.0`, `uvicorn 0.40.0`, `networkx 3.6.1`, `scikit-learn 1.8.0`, `onnxruntime 1.24.1`, `groq 1.0.0`, `google-genai 2.10.0` are installed |
| Tooling | `ollama 0.17.1`, `uv`, `docker 29.2.0` | Ollama has **`llama3:8b` (`4.7 GB`)** already pulled |
| Env Vars | `GROQ_API_KEY` set (`len=56`) | `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `GEMINI_API_KEY` **not set** in shell environment |

---

## 2. Exhaustive Repository Audit

### 2.1 Working Features (Verified Live)
- **Catalyst local serving:** `catalyst serve` runs both Advanced I/O API (`http://localhost:3000/server/api/`) and React dev client (`http://localhost:3000/app/`).
- **Frontend production build:** `npm run build` in `kavach/kavach/` succeeds (`381.59 kB` gzip JS, `18.04 kB` gzip CSS, 1 ESLint warning).
- **Zoho Auth check:** `GET /server/api/api/me` returns `401 {"error":"Not authenticated"}` when signed out and gates the UI via `LoginGate` (`kavach/kavach/src/App.js`).
- **Health & lookups:** `GET /health` (`200`, `47 ms`), `GET /api/lookups` (`200`, `4 ms`).
- **Geospatial Map (`MapView.js` + `GET /api/map`):** Esri World Dark Gray Base & Reference tiles (`200 OK`, no API key), density-normalized Gaussian heatmap (`Float32Array`), Hybrid/Points modes, Crime Type/District/Status/Gravity/Date filters, telemetry strip, zoom/reset controls. `GET /api/map?crimeType=10` returned `200` (`1907 ms`).
- **Network Intelligence (`NetworkView.js` + `GET /api/network`):** Cytoscape `Link Graph` (`Force`/`Radial`/`Grid`), `Clusters` dossier cards, `Roster` sortable table, neighborhood focus, clickable edges with `sharedCrimes`, resolved `DistrictName` and `PoliceStationName` via `getGeo()`. Verified `4,142` persons, `1,790` links, `326` repeat offenders, `300` cross-district subjects (`GET /api/network?minShared=2` returned `200`, `2014 ms`).
- **Operational Dashboard (`DashboardView.js` + `GET /api/stats`):** Year/District/Gravity cross-filtering, 6 KPIs, monthly velocity chart, status donut, crime category pipeline, clickable district chart, chain snatching seasonality, top 10 stations table, recent FIR ledger, CSV export. Warm `GET /api/stats` returned `200` (`10 ms`).
- **Zoho Zia Audio Transcribe (`POST /api/transcribe` + `Composer.js`):** Verified `200 OK` on 16 kHz mono PCM `.wav` English speech (`"How many robbery cases were registered in 2025?"`, `760 ms`).
- **CSV synthetic dataset (`data_generator/output/`):** All 26 schema CSVs generated and 10 core CSVs bundled in `kavach/functions/api/data/` matching `EXPECTED` counts exactly.

### 2.2 Broken Features (Verified)
1. **Critical NL→SQL Date Bug (`kavach/functions/api/fix_4_dynamic_date.js:55`):**
   - Rule reads: `When user says "this year" or "in 2025" → use CrimeRegisteredDate >= '${yearStart}' AND CrimeRegisteredDate <= '${today}'`.
   - **Verified live impact:** Asking `"How many robbery cases were registered in 2025?"` generated `CrimeRegisteredDate >= '2026-01-01' AND CrimeRegisteredDate <= '2026-12-22'` and returned `"16 robbery cases were registered between January 1, 2026, and December 22, 2026."`
2. **Frontend Jest test suite fails (`kavach/kavach/src/App.test.js`):**
   - `npm test -- --watchAll=false` exits `1`: Jest fails to parse ESM `node_modules/react-leaflet/lib/index.js` (`SyntaxError: Unexpected token 'export'`).
   - `App.test.js` still contains CRA boilerplate (`renders learn react link`).
   - Dependency mismatch in `kavach/kavach/package.json`: `@testing-library/react ^11.2.7` paired with `react ^19.2.7` (incompatible).
3. **Audit SQL field dropped (`kavach/functions/api/index.js:336-346`, `1111-1120`):**
   - `writeAudit()` omits the `SQL` column and `GET /api/audit` hardcodes `sql: ''`. Live `AuditLog` rows exist (including a stale `evaluator@demo.com` row from `2026-08-03`) with blank `sql`.
4. **`/api/board` returns missing `district` and `briefFacts` (`kavach/functions/api/index.js:557-568`):**
   - Live probe returned `district: null` and `briefFacts: ""` for CrimeNo `100010004202500001` (even though `CaseMaster.csv` has both populated).

### 2.3 Mocked / Incomplete Implementations
1. **Fake Investigation Workspace (`kavach/kavach/src/services/workspaceService.js:1-78`):**
   - Clicking any evidence chip (`CrimeNo`) opens `InvestigationWorkspace.js`, which displays **100% hardcoded mock data** (`"Rafiq Pasha"`, `"Bawariya Gang"`, `"KA03MX4421"`, `"CCTV 4 Files"`, `"relatedCases: 2344, 1552, 8733"`).
   - `SuggestedActions.js` is static text; `OfficerNotes.js` stores notes only in React state with `'Current User'` hardcoded.
   - `Victims`, `Vehicles`, `Phones`, `Locations`, `Documents` tabs show empty placeholders.
   - `Export Report` button in `InvestigationWorkspace.js:93` has no click handler.
2. **Dead intelligence pipeline:** `useIntelligence.js` and `services/intelligenceService.js` (`POST /api/intelligence`) are never called by `IntelligencePanel.js` (which only reads deterministic inline `msg.insights` from `/api/ask`).
3. **Unused `MapView` / `App.js` / `NetworkView` artifacts:**
   - `App.js:162` ESLint warning (`user?.email` missing from `useCallback` deps).
   - `App.js:186` uses `window.open().document.write(html)` fallback for PDF export.
   - `AuditView.js` uses inline styles rather than the shared design system in `theme.css`.
   - `16` reference CSVs (`Act.csv`, `Section.csv`, `Court.csv`, `CrimeHead.csv`, `CrimeSubHead.csv`, `Rank.csv`, etc.) sit in `data_generator/output/` unbundled from `functions/api/data/`.
   - `benchmark/run_benchmark.js:9` hardcodes the remote Catalyst URL instead of reading an env var.

### 2.4 Critical Security & Credential Issues
1. **Hardcoded secrets in `kavach/functions/api/index.js`:**
   - Line `27`: hardcoded `ADMIN_KEY`.
   - Lines `31-36`: hardcoded QuickML project URL, org ID, `clientId`, `clientSecret`, and `refreshToken` defaults.
   - Line `1292`: hardcoded `CATALYST-ORG` header in `/api/transcribe`.
2. **No server-side auth/RBAC middleware on API endpoints:** Only `/api/me` invokes `getCurrentUser()`. All other routes (`/api/ask`, `/api/intelligence`, `/api/board`, `/api/network`, `/api/map`, `/api/stats`, `/api/audit`, `/api/export-pdf`, `/api/transcribe`, `/api/create-demo-user`) execute without verifying the caller's session or role.
3. **Spoofable audit user (`index.js:352`):** `/api/ask` trusts `req.body.userEmail` before checking `getCurrentUser()`.
4. **Unauthenticated user registration route (`index.js:1084-1101`):** `GET /api/create-demo-user` creates `evaluator@demo.com` without auth.
5. **SQL injection risk in `/api/board` (`index.js:536-546`):** Uses `.replace(/'/g, '')` and interpolates `caseIds` and `accusedNames` directly into ZCQL `IN (...)` / `LIKE '%...%'`.
6. **XSS / HTML injection in `/api/export-pdf` (`index.js:1020-1046`):** Raw interpolation of `title`, `question`, `answer`, `sql`, and `evidence` into HTML passed to SmartBrowz and client `document.write()`.
7. **Incomplete `validateSQL()` (`index.js:218-233`):** Allows SQL comments (`--`, `/*`), lacks subquery depth validation, and does not restrict `FROM` inside nested subqueries beyond basic regex matching.

### 2.5 Voice Pipeline Limitations
- Zoho Zia (`POST /api/transcribe`) rejects `.webm` and `.mp4` (`INVALID_FILE_EXTENSION`); only `.wav` works.
- In-browser `ScriptProcessorNode` (deprecated Web Audio API) records raw PCM and buffers full utterances before sending — no streaming/VAD, no barge-in, no diarization, and no verified Kannada accuracy (`language=kn` returned `200` on English audio but was untested on real Kannada speech).
- TTS (`MessageCard.js:40-87`) relies strictly on browser `window.speechSynthesis`, which lacks consistent high-quality Kannada voices across browsers.
- `getUserMedia` requires a secure context (`localhost` or `https`), blocking plain LAN HTTP URLs.
- Local private STT (`faster-whisper 1.2.1` + `ctranslate2 4.7.1`) is already installed in Python, ready to serve as a private/offline fallback without sending audio externally (after verifying model download and CPU/CUDA speed).

### 2.6 Performance Bottlenecks & Technical Debt
- **Monolithic backend:** `kavach/functions/api/index.js` is `1,309` lines combining OAuth, LLM calls, SQL validation, ETL loader, PDF export, STT proxy, auth, audit, network graph, map, and stats.
- **Cold-start pagination:** `getCases()` and `/api/network` sequentially scan up to `4,517` + `3,000` rows over ZCQL (`~1.9–2.0 s` warm-ish, longer cold). No shared cache layer between `getCases()` and `/api/network`.
- **Single LLM provider lock-in:** Hardcoded to Zoho QuickML GLM with no router, no timeout, no retry/backoff, no structured telemetry, and no private local fallback (Ollama `llama3:8b`).
- **Duplicated lookup tables:** `CrimeSubHead` and `CaseStatus` maps are copy-pasted across `index.js`, `MapView.js`, `NetworkView.js`, `DashboardView.js`, and `ANSWER_SYSTEM_PROMPT`.
- **No cryptographic integrity:** `AuditLog` entries are plain mutable rows without hash-chaining, query/evidence digests, or approval states.
- **Zero agentic orchestration:** No intent planner, multi-step tool loop, verification/critic pass, privacy classifier, or HITL approval workflow.

### 2.7 Reuse Opportunities
- Preserve and wrap existing ZCQL execution, `validateSQL()`, `flattenRows()`, `getGeo()`, `pageAll()`, and `getCases()` as governed **Agent Tools**.
- Reuse `MapView.js`, `NetworkView.js`, `DashboardView.js`, `Composer.js`, and `theme.css` directly.
- Reuse `data_generator/output/` synthetic CSVs (`26` tables, including `BriefFacts`, `Act.csv`, `Section.csv`, `Court.csv`) for real case dossiers, legal-section lookups, and local RAG/benchmarking.
- Reuse `benchmark/questions.json` as the regression harness extended with date-precision, security, voice, and multi-agent checks.

---

## 3. Dependency Map

```mermaid
flowchart LR
  subgraph Client["React 19 Frontend (kavach/kavach/src)"]
    App["App.js"]
    Chat["ChatView + MessageCard + Composer"]
    Map["MapView (Leaflet)"]
    Net["NetworkView (Cytoscape)"]
    Dash["DashboardView (Recharts)"]
    Audit["AuditView"]
    WS["InvestigationWorkspace (CURRENTLY MOCK)"]
  end

  subgraph API["Catalyst Express API (kavach/functions/api)"]
    Idx["index.js (1309 lines)"]
    Date["fix_4_dynamic_date.js (BUG L55)"]
    ZC["zcatalyst-sdk-node"]
  end

  subgraph External["Cloud / Local Services"]
    DS["Catalyst Datastore / ZCQL"]
    Auth["Catalyst Auth"]
    QML["Zoho QuickML GLM"]
    Zia["Zoho Zia Transcribe"]
    SB["Catalyst SmartBrowz"]
    Esri["Esri Dark Gray Tiles"]
  end

  App --> Chat & Map & Net & Dash & Audit
  Chat --> WS
  Chat -->|/api/ask, /api/transcribe, /api/export-pdf| Idx
  Map -->|/api/map| Idx
  Map --> Esri
  Net -->|/api/network| Idx
  Dash -->|/api/stats| Idx
  Audit -->|/api/audit| Idx
  App -->|/api/me| Idx
  Idx --> Date
  Idx --> ZC --> DS & Auth & SB
  Idx --> QML & Zia
```

---

## 4. Phased KAVACH 2.0 Implementation Plan

| Stage | Scope | Key Deliverables | Acceptance Criteria |
|---|---|---|---|
| **S1 — Security, Bugs & Baseline Green** | Fix critical defects without breaking UI | Fix `fix_4_dynamic_date.js` (`"in 2025"` bug); modularize env-only config (remove hardcoded secret defaults from code path once env vars confirmed, document `.env.example`); add HTML escaping to `/api/export-pdf`; parameterize/strict-whitelist `/api/board`; harden `validateSQL()`; attach server-side auth helper (with local dev guard); disable unauthenticated `/api/create-demo-user`; fix `App.js:162` warning; fix Jest config + real unit tests; parametrize `benchmark/run_benchmark.js` | `"in 2025"` returns `2025-*` SQL; `npm run build` exits `0` with `0` warnings; `npm test` passes; XSS & SQLi tests pass |
| **S2 — Real Case Workspace & Modular Backend** | Eliminate all mock data & split monolith | Extract `routes/`, `services/`, `tools/`, `lib/` from `index.js`; implement `GET /api/case/:crimeNo` pulling real `CaseMaster`, `Accused`, `Victim`, `ArrestSurrender`, `ChargesheetDetails`, `ActSectionAssociation`, `ComplainantDetails`, `Employee`, plus related cases via shared accused/MO; wire `workspaceService.js` to `/api/case/:crimeNo`; persist `OfficerNotes` cleanly; centralize lookups via `/api/lookups`; upgrade `AuditView.js` to `theme.css` | Clicking any `CrimeNo` loads real DB records (zero hardcoded `"Bawariya Gang"`/`"KA03MX4421"`); `Export Report` works |
| **S3 — Multi-Provider Model Router & Privacy Guard** | Private-by-default AI routing & fallback | Build `services/modelRouter.js` supporting **Privacy Tiers** (`LOCAL_ONLY` → Ollama `llama3:8b`, `SOVEREIGN_CLOUD` → Zoho QuickML GLM, `EXTERNAL_SYNTHETIC` → Groq / Gemini when explicitly allowed for non-sensitive/anonymized tasks); PII redactor before external calls; latency/token/error telemetry; graceful degradation | Queries succeed via QuickML, degrade cleanly to Ollama `llama3:8b` when QuickML is unavailable; PII never leaves to Groq/Gemini |
| **S4 — Agentic Multi-Step Orchestrator** | Governed autonomous investigation engine | Build `POST /api/agent/run` with explicit **Planner → Retriever/SQL/Graph/Geo Tools → Evidence Verifier/Critic → Synthesizer** pipeline; streaming/structured **Execution Trace** UI in `MessageCard` (steps, tools, SQL, verification status, confidence grounded in tool checks); wire **Human-in-the-Loop (HITL)** approval gates for sensitive actions (e.g., export case dossier, flag suspect cluster, escalate alert) | Multi-hop questions (e.g., syndicate + timeline + stations + legal sections) produce grounded evidence-linked traces; HITL actions block until approved |
| **S5 — Verifiable Evidence & Tamper-Evident Audit Chain** | Cryptographic governance & observability | Compute SHA-256 hash chain (`prevHash`, `entryHash`, `sqlHash`, `resultHash`, `actor`, `provider`, `model`, `policyDecision`, `timestamp`) for every query/tool/HITL event; persist locally + Catalyst `AuditLog` (`SQL` column restored); add `GET /api/audit/verify` integrity verifier + UI badge in `AuditView.js` + latency/reliability metrics | Modifying any stored audit row causes `/api/audit/verify` to report exact tampered index |
| **S6 — Voice-First AI Pipeline (Optional Local FastAPI Sidecar)** | Reliable EN/KN voice with offline fallback | Upgrade `Composer.js` to `AudioWorklet`/VAD (auto stop on silence), live audio level meter, continuous voice-agent mode, explicit provider badge (`Zia` / `Local Whisper`); optional Python FastAPI sidecar (`services/voice_ai/`) using already-installed `faster-whisper` for offline/private STT fallback; verify with real speech clips | Clean stop-on-silence UX, EN verified end-to-end, graceful fallback when Zia is unreachable |
| **S7 — Knowledge Graph & Case-RAG Enhancement** | Semantic search + legal grounding | Optional Python FastAPI analytics module (`services/intel_py/`) using `networkx` (centrality, Louvain/community detection, bridge offenders) and local `TF-IDF` / embedding search over `BriefFacts` + `Act.csv`/`Section.csv` (synthetic corpus only); surface centrality/bridge badges in `NetworkView` and semantic similar-case lookup in `InvestigationWorkspace` | Bridge offenders & similar FIRs return real computed scores with cited CrimeNos |
| **S8 — Full QA, Benchmark 2.0 & CTO Demo Polish** | Prove reliability with real numbers | Run expanded benchmark suite (date accuracy, SQLi refusal, multi-hop agent, Kannada, latency p50/p95, fallback test); record real outputs in `docs/TEST_RESULTS.md`; finalize `docs/DEMO_GUIDE.md` | All builds, unit tests, API tests, and security checks pass; zero fabricated metrics |

---

## 5. Stage 01 Completion Note (2026-12-22)
**Stage 01 is complete and verified (`14/14` backend tests pass, `npm run build` passes, `0` hardcoded secrets remain in backend code, server-side `401`/`403` enforcement verified live, dashboard KPI `Closed (Undetected + False)` reconciled to `652 = 475 + 177`).**
Before running Stage 02 (Real Case Dossier API replacing `workspaceService.js` mocks), copy `kavach/functions/api/.env.example` to `.env`, populate **rotated** Zoho OAuth credentials + `KAVACH_ADMIN_KEY` + `SUPERVISOR_EMAILS`, and confirm `AuditLog` insert permissions in Catalyst Console.
