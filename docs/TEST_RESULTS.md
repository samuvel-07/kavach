# KAVACH 2.0 — Test & Benchmark Results

> **Policy:** Only executed, verified results are recorded here. Historical artifacts are clearly labeled as historical.

---

## 1. Baseline Build & Unit Tests (2026-12-22)

| Check | Command | Exit Code | Result | Details |
|---|---|---|---|---|
| Production build | `npm run build` (`kavach/kavach/`) | `0` | **PASS (with 1 warning)** | `main.aa51806b.js` `381.59 kB` gzip, `main.e7f4186f.css` `18.04 kB` gzip. Warning: `src/App.js:162` missing `user?.email` dependency in `useCallback`. |
| Unit tests | `CI=true npm test -- --watchAll=false` (`kavach/kavach/`) | `1` | **FAIL** | `1 failed, 0 passed`. Jest fails to parse ESM `node_modules/react-leaflet/lib/index.js` (`SyntaxError: Unexpected token 'export'`). `App.test.js` also contains boilerplate `renders learn react link`, and `@testing-library/react ^11.2.7` is incompatible with `react ^19.2.7`. |

---

## 2. Live Local Backend API Baseline (`http://localhost:3000/server/api`, 2026-12-22)

| Endpoint | Method | HTTP | Latency | Verified Observation |
|---|---|---|---|---|
| `/health` | `GET` | `200` | `47 ms` | `{"ok":true,"app":"KAVACH","version":3}` |
| `/api/me` | `GET` | `401` | `640 ms` | `{"error":"Not authenticated"}` (after null-user guard fix) |
| `/api/lookups` | `GET` | `200` | `4 ms` | Returns static `LOOKUPS` object |
| `/api/audit` | `GET` | `200` | `106 ms` | Returns rows from `AuditLog`; **`sql` is `""` on every row** |
| `/api/map?crimeType=10` | `GET` | `200` | `1907 ms` | Returns Chain Snatching points with `district`, `station`, `statusId` |
| `/api/network?minShared=2` | `GET` | `200` | `2014 ms` | Returns 5-node core syndicate, resolved `districts`, and `sharedCrimes` |
| `/api/network?minShared=1&maxNodes=80` | `GET` | `200` | warm | `80` nodes, `98` edges, `31` districts, `summary: { totalPeople: 4142, totalLinks: 1790, repeatOffenders: 326, highRiskCount: 6, multiDistrictCount: 300, multiCaseLinks: 10 }` |
| `/api/stats` | `GET` | `200` | `10 ms` | Cached response (`3000` FIRs) |
| `/api/stats?year=2025` | `GET` | `200` | warm | `820` FIRs, `116` heinous, `38.7%` CS rate, peak `2025-06` (`83`), top station `Hubballi City PS-3` (`35`) |
| `/api/board` | `POST` | `200` | `407 ms` | Body `{crimeNos:["100010004202500001"]}` → returned **`district: null`, `briefFacts: ""`** |
| `/api/ask` | `POST` | `200` | `3369 ms` | **FAIL (Semantic Bug):** Q `"How many robbery cases were registered in 2025?"` generated `CrimeRegisteredDate >= '2026-01-01' AND CrimeRegisteredDate <= '2026-12-22'` → answered `16` cases in **2026** (caused by `fix_4_dynamic_date.js:55`) |

---

## 3. Voice Transcription Baseline (`POST /server/api/api/transcribe`, 2026-12-22)

| Test Audio | `language` | HTTP | Time | Result |
|---|---|---|---|---|
| No file | — | `400` | fast | `{"error":"No file provided"}` |
| `test.webm` | `en` | `500` | fast | Zia rejected: `INVALID_FILE_EXTENSION` |
| `test.mp4` | `en` | `500` | fast | Zia rejected: `INVALID_FILE_EXTENSION` |
| Silent `16kHz` mono `.wav` | `en` / `kn` / `hi` | `200` | `12–17 ms` | `{"status":"success","text":""}` |
| Synthesized EN speech `16kHz` mono `.wav` | `en` | `200` | `760 ms` | Exact transcript: `"How many robbery cases were registered in 2025?"` |
| Same EN speech `.wav` | `kn` | `200` | `176 ms` | `"how many robbery cases were registered in twenty twenty five"` (real spoken Kannada **not yet tested**) |

---

## 4. Synthetic Dataset Row Counts (`data_generator/output/`, 2026-12-22)

Core 10 tables (also bundled in `kavach/functions/api/data/` and matching `EXPECTED` in `index.js`):
`CaseMaster: 3000`, `ComplainantDetails: 3000`, `Victim: 3580`, `Accused: 4517`, `ArrestSurrender: 2019`, `ActSectionAssociation: 3545`, `ChargesheetDetails: 1876`, `Employee: 1014`, `Unit: 124`, `District: 31`.

Additional 16 lookup/reference CSVs generated in `data_generator/output/` (currently not bundled in `functions/api/data/`):
`Act: 4`, `CaseCategory: 4`, `CaseStatusMaster: 5`, `CasteMaster: 5`, `Court: 31`, `CrimeHead: 7`, `CrimeHeadActSection: 22`, `CrimeSubHead: 20`, `Designation: 4`, `GravityOffence: 2`, `OccupationMaster: 10`, `Rank: 7`, `ReligionMaster: 6`, `Section: 20`, `State: 1`, `UnitType: 2`.

---

## 5. Historical Snapshot (Pre-Audit, NOT Re-Run Today)

From `benchmark/results.json` (file timestamp `2026-07-18`, run against remote Catalyst URL):
- Total: `30`, Passed: `28`, Accuracy: `93.3%`, Avg Latency: `5388 ms`, Self-corrected: `3`.
- Must be re-executed after Stage S1 (`fix_4_dynamic_date.js` fix) and Stage S4 (Agentic Orchestrator) to establish a current verified score.

---

## 6. Stage Regression Log

### Stage 01 Verification (2026-12-22)

| Check | Command / Target | Exit / HTTP | Result | Details |
|---|---|---|---|---|
| Backend regression tests | `node --test tests/stage01.test.js` (`kavach/functions/api`) | `0` | **14 / 14 PASS** (`334 ms`) | Covers all 11 intents (17 prompts incl. `"What's the weather in Bengaluru today?"` & `"show cases"`), `fix_4_dynamic_date` `"in 2025"` fix, `queryPlanner` compilation + allowlist rejections, `sqlGuard` DDL/DML/UNION/comment/JOIN/nested checks, `sanitizeCrimeNoList`/`sanitizeIntIdList`/`sanitizeSearchToken` injection rejection, `escapeHtml`, `requireAuth`/`requireSupervisor`/`requireAdminKey`, `withTimeout` (`DB_TIMEOUT`), `telemetry`, and `CaseMaster.csv` ↔ `ChargesheetDetails.csv` reconciliation (`3000 = 1124+861+177+475+363`, `652 = 475+177`). |
| Secret scan | `Select-String` across `index.js`, `config.js`, `lookups.js`, `fix_4_dynamic_date.js`, `lib/*.js`, `middleware/*.js` | `0` | **0 matches** | No hardcoded OAuth IDs, secrets, refresh tokens, `ADMIN_KEY`, org ID, project ID, or email literals remain in backend source. |
| Frontend production build | `npm run build` (`kavach/kavach`) | `0` | **PASS** | `382.86 kB` gzip JS (`main.13a12c6d.js`), `18.27 kB` gzip CSS (`main.c0c069ae.css`). CRA ESLint cache emitted 1 stale warning for `App.js:162` (`user?.email` is no longer present inside `doSend`). |
| Live `/health` | `GET http://localhost:3000/server/api/health` | `200` | **PASS** | `X-Request-Id: req_460f9896`, `version: "2.0-stage01"`, `aiConfigured: false` (expected until `.env` is populated). |
| Live `/api/lookups` | `GET http://localhost:3000/server/api/api/lookups` | `200` | **PASS** | `X-Request-Id: req_c85a1d56`. |
| Live unauthenticated guards | `GET /api/me`, `POST /api/ask`, `GET /api/stats`, `GET /api/audit` | `401` | **PASS** | All returned `{"code":"UNAUTHORIZED",...}` with `X-Request-Id`. |
| Live disabled/protected endpoints | `GET /api/create-demo-user`, `GET /admin/counts?key=<old>` | `403` | **PASS** | Demo registration disabled; old hardcoded admin key rejected. |
| Live `CaseMaster` vs `ChargesheetDetails` reconciliation | `/api/stats` (pre-Stage-01-auth) + CSV check | `200` | **PASS** | `CaseMaster`: `1=1124, 2=861, 3=177, 4=475, 5=363` (sum `3000`). `ChargesheetDetails`: `A=1224 (861+363), B=177, C=475` (sum `1876`). Closed unresolved = `652` (`475+177`). |
| Live `AuditLog` write check | User browser `POST /api/ask` (observed in `task-149.log`) | — | **Permission Gap** | `[AuditLog] Write skipped: No privileges to perform this action.` Catalyst Datastore table permissions need `Insert` enabled for App User (or admin-scoped write in Stage 05). |

*Note: Live authenticated LLM `/api/ask` end-to-end re-benchmarking requires populating `kavach/functions/api/.env` with rotated Zoho OAuth credentials (not available in the current shell environment).*

### Stage 02 Verification (2026-12-22)

| Check | Command / Target | Exit Code | Result | Details |
|---|---|---|---|---|
| Frontend production build | `npm run build` (`kavach/kavach`) | `0` | **PASS (0 errors, 0 warnings)** | `main.b9ce7f78.js` `390.17 kB` gzip (`+7.31 kB`), `main.f879374e.css` `21.48 kB` gzip (`+3.21 kB`). Stale `App.js:162` warning completely cleared. |
| Backend regression tests | `node --test tests/stage01.test.js` (`kavach/functions/api`) | `0` | **14 / 14 PASS** (`328 ms`) | Zero regressions after Stage 02 UI refactor. |
| Live HMR & API health check | `task-149.log` (user browser) | — | **PASS** | Webpack hot-reloaded `v2.css` + all new components cleanly; browser immediately requested `GET /server/api/health` and `GET /server/api/api/me`. |
| Automated multi-viewport Chrome audit (`1920×1080`, `1536×864`, `1366×768`, `1024×768`, `390×844`) | `browser` subagent | — | **BLOCKED** | Chrome remote debugging not active (`DevToolsActivePort` ENOENT). Not claimed as passed; manual resize check required in local Chrome. |

### Stage 03 Voice Engine Verification (2026-12-22)

| Check | Command / Target | Exit / HTTP | Result | Details |
|---|---|---|---|---|
| Isolated venv & dependency install | `uv pip install python-multipart` into `services/voice-engine/.venv` | `0` | **PASS** | Python `3.12.6`, `python-multipart==0.0.37` added to `requirements.txt`. |
| Voice engine unit + integration + WS suite | `.venv\Scripts\python.exe -m pytest tests/test_voice_engine.py -v` (`HF_HUB_OFFLINE=1`) | `0` | **8 / 8 PASS** (`7.16 s`) | Covers 11-state machine valid/illegal transitions, HMAC token sign/verify/tamper/expiry, `/health` (`retainRawAudio: false`), `415` `.webm` rejection & `401` unauth, stateless + stateful streaming `silero-onnx` VAD (speech `> 0.7`, noise `< 0.5`, silence `< 0.3`), WS unauth reject / unsupported language / oversized packet / barge-in (`SPEAKING → INTERRUPTED → LISTENING`), EN short & long commands + noise + silence + CPU `int8` fallback, multi-turn WS streaming (`turnId` increment) & clean disconnect/reconnect (`activeSessions == 0`). |
| Faster-Whisper `base` benchmark | `.venv\Scripts\python.exe benchmark.py` → `services/voice-engine/benchmark_results.json` | `0` | **PASS (CPU `int8`)** | Load `1337 ms`. Short (`3655 ms` audio): `384 ms` → `"How many robbery cases in 2025?"` (`en`, `1.0`). Long (`9580 ms` audio): `490 ms` → `"Show all chain snatching and house burglary cases registered in Bengaluru city and hub alley city during 2025 that are still under investigation."` (note: `"Hubballi"` rendered as `"hub alley"` on `base` TTS). Silence (`2000 ms`): `""` (`373 ms`). Noise (`2000 ms`, σ=`0.015`): `""` (`368 ms`). CUDA `int8_float16` & `float16` honestly recorded as `skipped: true` (`cublas64_12.dll` not installed; optional `requirements-cuda.txt`). |
| Live `uvicorn` HTTP + WebSocket smoke test | `scratch/smoke_voice_live.py` against `127.0.0.1:8010` | `0` | **PASS (`LIVE_SMOKE_OK`)** | `GET /health` → `200`, `vadBackend: "silero-onnx"`, `retainRawAudio: false`, RTX 4050 detected (`6141 MiB` total / `5715 MiB` free). Evil `Origin: https://evil.example` → `403`. Valid `localhost:3000` WS streamed `100 ms` PCM chunks: `107` active VAD frames, states `['LISTENING', 'SPEECH_DETECTED', 'TRANSCRIBING']`, `WS_FINAL`: `"How many robbery cases were registered in 2025?"` (`durationMs: 4352`, `latencyMs: 427`, `device: "cpu"`, `computeType: "int8"`). Post-close `activeSessions: 0`, `modelLoaded: true`, `lastLoadMs: 1335`. (`WS_PARTIALS: []` because chunks streamed faster than wall-clock `1200 ms` partial interval.) |
| Backend Stage 01 regression | `node --test tests/stage01.test.js` (`kavach/functions/api`) | `0` | **14 / 14 PASS** (`319.8 ms`) | Zero regressions in backend API/auth/SQL/date modules. |
| Frontend production build (prior check, unchanged JS/CSS) | `npm run build` (`kavach/kavach`) | `0` | **PASS** | `main.34633f1e.js` `395.31 kB` gzip, `main.4d926866.css` `22 kB` gzip, `0` errors, `0` warnings. |
| Catalyst `/api/voice/session` unauth guard (prior check) | `POST http://localhost:3000/server/api/api/voice/session` | `401` | **PASS** | Returned `401 UNAUTHORIZED` (`req_d7a686b3`). |

*Explicitly pending / not yet tested:*
- Physical microphone hardware capture & speaker acoustic barge-in.
- Real spoken Kannada (`kn`), Hindi (`hi`), and Tamil (`ta`) audio accuracy.
- Real-time (`1×` speed) partial transcript firing over WebSocket.
- Optional RTX 4050 CUDA 12 acceleration (`services/voice-engine/requirements-cuda.txt`, ~1.2 GB download).
- Authenticated Zoho Catalyst end-to-end `/api/voice/session` → `/api/ask` voice query loop (requires rotated `.env` credentials).
- Minor cosmetic note: `WS_READY` reports pre-load `device: "cuda"` when GPU exists before `ensure_loaded()` resolves `cpu/int8`; `HEALTH_AFTER` reports the true active device + `fallbackReason`.


### Stage 04 Agent Orchestrator Verification (2026-12-22)

| Check | Command / Target | Exit / HTTP | Result | Details |
|---|---|---|---|---|
| Backend Stage 01 + Stage 04 automated tests | `node --test tests/stage01.test.js tests/stage04.test.js` | `0` | **19 / 19 PASS** | Covers all 14 tool definitions & RBAC (`open_dashboard` blocked for Investigators), 6-turn voice workflow on real `3,000`-row `CaseMaster.csv`, clarification on empty session, `retrieve_evidence`, `get_documented_relationships` disclaimer, `request_export_approval` + Supervisor HITL resolution, `last month` (`2026-05` relative to dataset max `2026-06-28`), `same district`, session isolation between users, schema validation, UI action allowlist (rejects `EXECUTE_JS` / `<script>` / `javascript:`), `AbortSignal` cancellation, destructive query blocking. |
| 6-Turn Voice Workflow (real `CaseMaster.csv`) | `runAgentOrchestrator` with `demo_trace_01` | `0` | **PASS** | T1 `"How many robbery cases were registered in Bengaluru City during 2025?"` → `count_cases` = **`5`** (`5` heinous, `59 ms`). T2 `"Compare that with the previous year."` → `compare_periods` = **`2025: 5 vs 2024: 6 (-1, -16.7%)`** (`2 ms`). T3 `"Show that on the map."` → `APPLY_MAP_FILTERS` (`mode,crimeType,district,from,to`, `1 ms`). T4 `"Create a monthly comparison chart."` → `RENDER_CHART` (`bar`, 12 months `2025` vs `2024`, `1 ms`). T5 `"Explain the results in Kannada."` → Kannada summary citing exact `5`, `6`, `1`, `-16.7%` (`0 ms`, zero redundant DB query). T6 `"Generate a report."` → `OPEN_REPORT_PREVIEW` (`4` findings, `5` cited CrimeNos, `1 ms`). |
| Live Catalyst API probes | `http://localhost:3000/server/api` | `200` / `401` | **PASS** | `GET /health` → `200`, `version: "2.0-stage04"`, `agentTools: 14`, `X-Request-Id: req_95ec71ba`. Unauth `GET /api/agent/tools`, `GET /api/agent/session/test123`, `POST /api/agent/approval` → all **`401`**. |
| Frontend production build | `npm run build` (`kavach/kavach`) | `0` | **PASS (0 errors, 0 warnings)** | `main.71875982.js` `403.97 kB` gzip (`+8.65 kB`), `main.339e8e3a.css` `22.45 kB` gzip (`+456 B`). |

*Explicitly pending / not yet tested:*
- End-to-end authenticated browser click-through of `MapView` preset filters, `AgentChartCard`, `ExecutionTimeline`, and `ReportPreviewModal` (`DevToolsActivePort` unavailable in this environment).
- Live LLM structured JSON planning for novel multi-clause queries (requires rotated Zoho credentials in `kavach/functions/api/.env`).
- Persistent Catalyst Datastore storage for `request_export_approval` records (currently process-scoped `Map`; queued for SHA-256 Hash-Chained Audit Ledger stage).


### Stage 05 Enterprise AI Governance Verification (2026-12-22)

| Check | Command / Target | Exit / HTTP | Result | Details |
|---|---|---|---|---|
| Backend Stage 01 + 04 + 05 automated tests | `node --test tests/stage01.test.js tests/stage04.test.js tests/stage05.test.js` | `0` | **25 / 25 PASS** (`351.4 ms`) | Covers 5 verification states (no fabricated confidence %), contradiction & missing-data detection, deterministic numerical checks, `LOW`/`MEDIUM`/`HIGH`/`BLOCKED` policy engine, HITL lifecycle (`PENDING → APPROVED → EXECUTED`, `REJECTED`, `EXPIRED`) with parameter binding + anti-reuse + non-Supervisor block, concurrent SHA-256 audit chain + HMAC checkpoint + payload mutation/deletion tamper detection + token/audio/PII redaction, and Responsible AI prompt blocking (criminality prediction, guilt inference, identity merge, DB edits). |
| Live Catalyst Governance API probes | `http://localhost:3000/server/api` | `200` / `401` | **PASS** | `GET /health` → `200`, `version: "2.0-stage05"`, `governanceEnabled: true`, `agentTools: 14`, `X-Request-Id: req_2970b1fc`. Unauth `GET /api/governance/summary`, `GET /api/governance/approvals`, `GET /api/governance/audit`, `POST /api/governance/audit/verify`, `GET /api/governance/audit/verifications` → all **`401`**. |
| Frontend production build | `npm run build` (`kavach/kavach`) | `0` | **PASS (0 errors, 0 warnings)** | `main.b9dabcab.js` `408.3 kB` gzip (`+4.33 kB`), `main.d06d9fff.css` `22.85 kB` gzip (`+398 B`). |

*Explicitly pending / not yet tested:*
- Authenticated Chrome visual inspection of `GovernanceView` and `VerificationBadge` (`DevToolsActivePort` unavailable in this environment).
- Configuring `AUDIT_CHECKPOINT_SECRET` in `kavach/functions/api/.env` and backing the tamper-evident ledger with external persistent WORM storage (currently in-memory runtime default; file-backed JSONL + separate checkpoint verified in isolated `stage05.test.js`).


### Stage 06 AI Operations & Benchmark V2 Verification (2026-12-22)

| Check | Command / Target | Exit / HTTP | Result | Details |
|---|---|---|---|---|
| Benchmark V2 (64 ground-truth cases, 15 categories) | `node benchmark/run_benchmark_v2.js` | `0` | **64 / 64 (100.0%)** | Independent CSV reference validation across greetings, counts, comparisons, date/district/multi-condition filters, multi-turn follow-ups, ambiguity, empty results, Kannada (`KN1`=`16`, `KN2`=`7`), tool selection, RBAC boundaries, evidence, and Responsible AI blocks. Latency: `p50: 0 ms`, `p95: 2 ms`. Audit chain: `INTACT`. |
| Legacy 30 Offline Run (NOT equated w/ historical live QuickML) | `node benchmark/run_benchmark_v2.js` | `0` | **19 / 30** (`19 / 20` = `95.0%` handled) | `10` cross-table queries cleanly deferred to live LLM→ZCQL; `#2` (`repeat offenders`) handled by `get_documented_relationships` (failed legacy SQL string check only). Original `benchmark/questions.json` & `benchmark/results.json` preserved untouched. |
| Voice ASR WER / CER (from `benchmark_results.json`, CPU `int8`) | `run_benchmark_v2.js` (Levenshtein) | `0` | **PASS (synth EN)** | Short: `384 ms`, `WER 0.0%`, `CER 0.0%`. Long: `490 ms`, `WER 9.1%`, `CER 2.5%` (`"Hubballi"` → `"hub alley"`). Zero silence/noise hallucinations. |
| Kannada & routing regressions fixed | `lookups.js`, `intentRouter.js`, `orchestrator.js` | `0` | **FIXED** | Added inflected Kannada district stems (`ಬೆಂಗಳೂರಿ`, `ಮೈಸೂರಿ`, `ಹುಬ್ಬಳ್ಳಿ`), plural `complainants?` / `victims?` / `arrests?` / `officers?`, Kannada count (`ಎಷ್ಟು`) & list (`ತೋರಿಸಿ`), and `verification` on `AMB1` (`CLARIFICATION_REQUIRED`). |
| `telemetryStore` empty/populated check | inline Node assert | `0` | **PASS (`TELEMETRY_STORE_OK`)** | Missing metrics stay `null` (`ttftMs`, `wer`, `p50`); real samples aggregate accurately. |
| All backend regression suites | `node --test tests/stage01.test.js tests/stage04.test.js tests/stage05.test.js` | `0` | **25 / 25 PASS** (`337.4 ms`) | Zero regressions after Stage 06 updates. |
| Live Catalyst Ops probes | `http://localhost:3000/server/api` | `200` / `401` | **PASS** | `GET /health` → `200` (`version: "2.0-stage06"`, `opsEnabled: true`); unauth `GET /api/ops/metrics`, `GET /api/ops/health-voice`, `POST /api/ops/voice-event` → all **`401`**. |
| Frontend production build | `npm run build` (`kavach/kavach`) | `0` | **PASS (0 errors, 0 warnings)** | `main.48986313.js` `412.11 kB` gzip (`+3.81 kB`), `main.d06d9fff.css` `22.85 kB` gzip. |

*Explicitly pending / not yet tested:*
- Expanding Suite V2 from `64` toward the `200`-case target.
- Live remote QuickML LLM re-evaluation on the 30-case baseline and cross-table queries (requires rotated Zoho `.env` credentials).
- Live streaming TTFT, token utilization, endpoint detection latency, and real microphone WER/CER (honestly displayed as `"No measurements available"` until live sessions produce them).
- Authenticated Chrome visual check of `AiOpsView` (`DevToolsActivePort` unavailable).


### Stage 08 Service Recovery Verification (2026-12-22)

| Check | Command / Target | Result | Details |
|---|---|---|---|
| Safe env loader & diagnostic | `kavach/functions/api/check-env.js` | **PASS** | Resolves `.env` in both source and Catalyst `.build/functions/api/`; ignores template placeholders; `.env` confirmed gitignored (`git check-ignore`). Only `GROQ_API_KEY` is configured (`ZOHO_*` & `GEMINI_API_KEY` honestly reported `MISSING`). |
| Live Groq provider fallback | `callWithFallback` (`aiProviderRouter.js`) | **PASS** | Auto-discovered `qwen/qwen3.8-27b` via live `GET /openai/v1/models` (zero deprecated hardcoded models) → returned `"OK"`. `ZOHO_QUICKML:MISSING_CREDENTIALS`, `GROQ:READY`, `GEMINI:MISSING_CREDENTIALS`, `LOCAL:UNREACHABLE`, `DETERMINISTIC:READY`. |
| Local Voice Engine daemon (`127.0.0.1:8010`) | `services/voice-engine/start.ps1` + `verify_live_daemon.py` | **PASS** | Live `GET /health` returns `status: "ready"`, `asr_ready: true`, `vad_ready: true`, `model: "base"`, `device: "cpu"`, `compute_type: "int8"`, `lastLoadMs: 2557`, `retainRawAudio: false`, `access-control-allow-origin: http://localhost:3000`; evil `Origin` returns `403`. Live STT + WebSocket verified. |
| Evidence count pagination (`Show chain snatching cases in Bengaluru City`) | `orchestrator.js` + `toolRegistry.js` | **PASS** | Default returns `25 of 26` (`truncated=true`, `"Showing 25 of 26 supporting records"`, `Show All` button); `requestedLimit: 100` returns `26 of 26` (`truncated=false`). `retrievalStatus: "Answered using structured database retrieval."`. |
| Backend regressions & voice pytest | `node --test tests/stage01,04,05` + `pytest` | **PASS** | Node: **25 / 25 PASS** (`314.8 ms`). Voice pytest: **8 / 8 PASS** (`7.15 s`). |
| React production build | `npm run build` (`kavach/kavach`) | **PASS** | **0 errors, 0 warnings** (`main.4441f60e.js` `414.33 kB` gzip, `main.a01b9e31.css` `23.13 kB` gzip). |
| One-click scripts | `start-voice.ps1`, `start-kavach.ps1`, `start-all.ps1`, `check-health.ps1` | **PASS** | `check-health.ps1` executed cleanly with sanitized output. |
