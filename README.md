# KAVACH | Crime Intelligence Platform

**KAVACH** is an AI-powered crime intelligence platform built for the **Karnataka State Police** on **Zoho Catalyst**. It lets investigators and supervisors query structured FIR records in natural language (**English** and **Kannada**), inspect criminal networks, analyze spatial hotspots, monitor operational KPIs, and audit query activity, all from one dark command-center interface.

---

## Features

### 1. Conversational FIR Assistant (`Chat`)
- **Natural Language → ZCQL:** Translates English and Kannada questions into safe, single-table `SELECT` queries for Zoho Catalyst Datastore via **Zoho QuickML (GLM)** with multi-turn conversation history.
- **Self-Correction Loop:** Automatically feeds database errors back to the LLM to repair invalid ZCQL before returning results.
- **Explainable Responses:** Synthesizes grounded answers with clickable **CrimeNo** evidence chips, collapsible SQL view, raw result tables, and investigation workspace drawers.
- **Voice Input & Read-Aloud:** Captures **16 kHz mono PCM WAV** in the browser via the Web Audio API and transcribes through `POST /server/api/api/transcribe` (**Zoho Zia Audio Transcribe**).
- **PDF / Report Export:** Compiles chat history and evidence into an exportable report via `/server/api/api/export-pdf`.

### 2. Criminal Network Intelligence (`Network`)
- Built directly on live co-accused relationships across the FIR database (`4,142` indexed persons, `1,790` co-accused links, `326` repeat offenders, `300` cross-district subjects).
- **Three analysis modes:**
  - **Link Graph:** Interactive Cytoscape graph with risk-colored rings (`Low <40`, `Med 40 to 70`, `High >70`), neighborhood dimming, **Force / Radial / Grid** layouts, zoom/fit controls, and clickable edges revealing shared Crime Numbers.
  - **Clusters:** Connected-component syndicate cards (`CL-01`, etc.) summarizing peak risk, shared FIRs, heinous count, districts, and members with **Focus in Graph**.
  - **Roster:** Sortable, filterable suspect intelligence table with risk bars and quick graph focus.
- **Dossier & Link Inspector Panel:** Displays subject metrics, active jurisdictions, clickable linked co-accused, and reverse-chronological FIR history wired straight to Chat.
- **Filters:** Search by accused name or Crime No, minimum shared cases (`1+`, `2+`, `3+`), district, minimum risk, and node cap (`40` / `80` / `150`).

### 3. Geospatial Crime Map (`Map`)
- Powered by **Leaflet** + **React Leaflet** over **Esri World Dark Gray Base & Reference** tiles (no API key required).
- **Three layer modes:**
  - **Density:** Density-normalized Gaussian heatmap (`Float32Array` accumulator scaled to the 98.5th percentile in viewport) using a translucent cobalt → cyan → amber → crimson ramp that preserves city and road labels.
  - **Hybrid:** Heatmap combined with heinous incident markers.
  - **Points:** Interactive circle markers with popups displaying Crime No, gravity, district, police station, registration date, status, and **Investigate in Chat**.
- **Filters & Telemetry:** Filter by crime type, district, status, gravity (`All` / `Heinous`), and month range, paired with a live telemetry strip (`Incidents`, `Heinous %`, `Districts`, `Peak Hotspot`), legend, and floating zoom/reset controls.

### 4. Operational Intelligence Dashboard (`Dashboard`)
- **Cross-filtering command bar:** Filter by **Year**, **District**, and **Offence Gravity** (`All` / `Heinous` / `Standard`), plus **Reset** and **Export CSV** (district breakdown).
- **6 KPI cards:** Total FIRs, Heinous Offences (% share), Chargesheet Rate, Under Investigation backlog, Undetected / False cases, and Peak District.
- **Visualizations & tables:**
  - Monthly FIR registration, chargesheeted/trial, and heinous trends
  - Case outcome donut chart with centered total and exact count/% legend
  - Top 10 crime categories resolution pipeline
  - Top 10 districts by volume (click any bar to cross-filter)
  - Chain snatching seasonal pattern (Oct to Dec high-risk bands highlighted)
  - Top 10 police stations ranked table with chargesheet rate bars
  - Searchable **Recent Registered FIRs** ledger with **Investigate** buttons linked to Chat

### 5. Authentication & Audit (`Audit`)
- **Zoho Catalyst Authentication** (`/__catalyst/auth/login`) gates access and resolves role permissions via `/server/api/api/me`.
- **Role-based navigation:** Supervisors have access to `Chat`, `Network`, `Map`, `Dashboard`, and `Audit`; standard investigators access `Chat`, `Network`, and `Map`.
- Query activity is logged to the `AuditLog` Datastore table (best-effort) and viewable in **Audit**.

---

## Tech Stack

- **Frontend:** React 19, Create React App (`react-scripts` 5), Cytoscape, Leaflet / React Leaflet, Recharts
- **Backend:** Node.js, Express 4, Multer, `zcatalyst-sdk-node` (Catalyst Advanced I/O function)
- **Cloud & AI Services:** Zoho Catalyst (Datastore, ZCQL, Authentication, Serverless Functions), Zoho QuickML GLM (NL→SQL & answer synthesis), Zoho Zia Audio Transcribe (STT)
- **Map Tiles:** Esri World Dark Gray Base & Reference
- **Data & Benchmarking:** Python synthetic data generator (`data_generator/`), Node benchmark suite (`benchmark/`)

---

## Repository Structure

```text
Kavach/
├── kavach/                        # Zoho Catalyst project root
│   ├── catalyst.json              # Catalyst client & function config
│   ├── .catalystrc                # Catalyst project/environment binding
│   ├── functions/api/             # Catalyst Advanced I/O Express backend
│   │   ├── index.js               # All API routes, NL→SQL engine, Zia STT
│   │   ├── fix_4_dynamic_date.js  # Dynamic date context helper for prompts
│   │   ├── catalyst-config.json   # Function stack & entry config
│   │   └── package.json
│   └── kavach/                    # React frontend (zcatalyst-cli-plugin-react)
│       ├── public/
│       └── src/
│           ├── App.js             # Auth gate, routing, chat orchestration
│           ├── ChatView.js        # Conversational interface
│           ├── Composer.js        # Text & 16kHz WAV voice input
│           ├── MessageCard.js     # Answer cards, SQL block, TTS, evidence
│           ├── MapView.js         # Gaussian heatmap & geospatial filters
│           ├── NetworkView.js     # Link Graph, Clusters, Roster & Dossier
│           ├── DashboardView.js   # Operational KPIs, charts, FIR ledger
│           ├── AuditView.js       # Audit log viewer
│           ├── Sidebar.js         # Navigation shell
│           ├── theme.css          # Dark command-center design system
│           ├── components/        # Intelligence & investigation panels
│           ├── hooks/             # Custom React hooks
│           └── services/          # Intelligence & workspace services
├── data_generator/
│   ├── generate_data.py           # Synthetic Karnataka FIR dataset generator
│   └── output/                    # Generated CSV datasets
├── benchmark/
│   ├── questions.json             # 30-question NL→SQL evaluation set
│   ├── run_benchmark.js           # Benchmark runner
│   └── results.json               # Recorded benchmark results
├── docs/
│   └── schema.md                  # KSP FIR database schema grounding doc
└── test-ask.ps1                   # Quick PowerShell smoke test for /api/ask
```

---

## API Routes

All routes are served under `/server/api`:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Service health check |
| `GET` | `/api/me` | Authenticated user profile & role-gated pages (`401` when signed out) |
| `POST` | `/api/ask` | NL→ZCQL execution, self-correction loop, and grounded answer synthesis |
| `POST` | `/api/intelligence` | Follow-up intelligence insights for query results |
| `POST` | `/api/board` | Chat-context accused/victim investigation board payload |
| `GET` | `/api/network` | Co-accused graph, resolved districts, shared FIRs, filters (`minShared`, `district`, `minRisk`, `maxNodes`, `search`) |
| `GET` | `/api/map` | Geospatial FIR points & filters (`crimeType`, `district`, `gravity`, `status`, `from`, `to`) |
| `GET` | `/api/stats` | Aggregated dashboard analytics, top stations, recent FIRs, and filters (`year`, `district`, `gravity`) |
| `GET` | `/api/lookups` | Static code-to-label lookup maps |
| `POST` | `/api/transcribe` | Audio transcription proxy to Zoho Zia (`audio/wav` supported) |
| `POST` | `/api/export-pdf` | Export chat conversation report |
| `GET` | `/api/audit` | Latest 100 entries from `AuditLog` |
| `GET` | `/admin/*` | Dataset loader, clear, row counts, and file checks (key-protected) |

---

## Local Development

### Prerequisites
- **Node.js** matching [catalyst-config.json](kavach/functions/api/catalyst-config.json) (`"stack": "node24"` for local Node v24; switch back to `"node22"` before deploying if your Catalyst region targets Node 22).
- **Zoho Catalyst CLI:** `npm install -g zcatalyst-cli` (tested with `1.27.0`).
- Access to the configured Zoho Catalyst project (`kavach`) and valid OAuth credentials.

### Environment Variables (Backend)
Configure these in your Catalyst function environment (do not commit real secrets):
- `ZOHO_CLIENT_ID`
- `ZOHO_CLIENT_SECRET`
- `ZOHO_REFRESH_TOKEN`

### Run Locally
1. Install dependencies (if not already installed):
   ```powershell
   cd kavach/functions/api
   npm install

   cd ../../kavach
   npm install
   ```
2. Start both the React frontend and the Catalyst Advanced I/O API from the Catalyst root (`kavach/`):
   ```powershell
   cd kavach
   catalyst serve
   ```
3. Open **http://localhost:3000/app/** in your browser and sign in with **Zoho**.

> **Note on microphone access:** Browsers restrict `getUserMedia` to secure contexts. Use `http://localhost:3000/app/` (or HTTPS in deployment): microphone recording will be blocked on plain `http://<LAN-IP>:3000`.

### Build for Production
```powershell
cd kavach/kavach
npm run build
```

---

## Database Schema & Benchmark

- **Schema:** See [docs/schema.md](docs/schema.md) for the full 10-table Karnataka Police FIR schema (`CaseMaster`, `District`, `Unit`, `Employee`, `ComplainantDetails`, `Victim`, `Accused`, `ArrestSurrender`, `ActSectionAssociation`, `ChargesheetDetails`), including the 18-digit `CrimeNo` convention and `cstype` rules.
- **Data Scale:** `3,000` FIRs across `31` districts (`124` units), `4,517` accused records (`4,142` unique name/age subjects), `3,580` victims, `2,019` arrests/surrenders, `3,545` act/section links, and `1,876` chargesheets.
- **Recorded NL→SQL Benchmark (`benchmark/results.json`):** `28 / 30` passed (**`93.3%`** accuracy, **`3`** self-corrected queries, **`5,388 ms`** average latency).
  ```powershell
  node benchmark/run_benchmark.js
  ```

---

## Known Notes
- **Voice transcription languages:** `POST /api/transcribe` requires `.wav` uploads (`.webm` and `.mp4` are rejected by Zia with `INVALID_FILE_EXTENSION`). English `.wav` transcription is verified end-to-end; Kannada accuracy depends on Zoho Zia's regional language support.
- **Catalyst runtime stack:** [kavach/functions/api/catalyst-config.json](kavach/functions/api/catalyst-config.json) is set to `"node24"` so `catalyst serve` runs on local Node v24. Confirm your Catalyst cloud environment supports `node24` (or switch to `node22`) before deploying.
- **Security reminder:** Rotate any default OAuth credentials hardcoded in [kavach/functions/api/index.js](kavach/functions/api/index.js) and move them strictly into Catalyst environment variables before public distribution.
