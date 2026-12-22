# KAVACH 2.0 | CTO & Enterprise AI Architect Demo Guide

> **Status:** Draft aligned with current verified baseline (`2026-12-22`). Features marked *(Planned)* must NOT be claimed as live until completed and verified in `docs/IMPLEMENTATION_STATUS.md` and `docs/TEST_RESULTS.md`.

---

## 1. Local Setup (Verified)
1. Ensure Node.js `v24.12.0` and `zcatalyst-cli` (`1.27.0`) are installed.
2. From `kavach/`, start the local full stack:
   ```powershell
   catalyst serve
   ```
3. Open **http://localhost:3000/app/** in Chrome or Edge (use `localhost` so browser microphone APIs operate in a secure context).
4. Sign in via **Sign in with Zoho** (role-gated via `/server/api/api/me`).

---

## 2. Currently Live Demo Flow (Verified Baseline)

### A. Geospatial Crime Intelligence (`Map`)
- Open **Map** → view **Esri Dark Gray** base layer with density-normalized Gaussian heatmap (`3,000` FIRs across `31` districts).
- Toggle **Density → Hybrid → Points**, filter by **Heinous** or **Hubballi City** (planted burglary cluster).
- Click a marker → show Crime No, Gravity, District, Police Station, Date, Status, and click **Investigate in Chat**.

### B. Criminal Network Intelligence (`Network`)
- Open **Network** → **Link Graph** immediately loads top interconnected subjects (`4,142` indexed persons, `1,790` links, `326` repeat offenders, `300` cross-district).
- Set **Shared: 2+ cases** → isolates the planted 5-person repeat syndicate (`Rafiq Pasha`, `Somashekar Bhovi`, etc.).
- Click a **node** → inspect Subject Dossier (risk bar, active jurisdictions, clickable co-accused, FIR chronology).
- Click an **edge** → show shared Crime Numbers linking the two accused.
- Switch to **Clusters** (`CL-01` cards) and **Roster** (sortable suspect table).

### C. Operational Intelligence Dashboard (`Dashboard`)
- Open **Dashboard** → review 6 KPIs, monthly registration vs chargesheeted/heinous trend, case outcome donut, crime category pipeline, seasonal chain snatching (Oct to Dec highlight bands), top 10 police stations, and Recent FIRs ledger.
- Filter by **Year = 2025** (`820` FIRs, `116` heinous, `38.7%` CS rate) or **click a district bar** to cross-filter the entire dashboard.
- Click **Export CSV** to download the filtered district breakdown.

### D. Voice-First Conversational Query (`Chat`)
- Click the **microphone** button → speak a question → click again to transcribe via **Zoho Zia** (`16 kHz` mono PCM `.wav`).
- Submit a safe analytical question (e.g., `"Which district has the most cases?"` or `"Show chain snatching cases in Bengaluru City"`).
- **Current baseline verified notes:** `"in 2025"` date parsing bug is **fixed** in Stage 01 (`14/14` tests) and mock `InvestigationWorkspace` has been removed from the chat path in Stage 02. Live LLM `/api/ask` queries still require rotated Zoho OAuth credentials in `kavach/functions/api/.env`.

### E. Continuous Streaming Voice Engine (Stage 03 | Local Optional Sidecar)
1. In a second terminal, launch the isolated Python 3.12 voice service (defaults strictly to `127.0.0.1:8010`, zero raw audio retained):
   ```powershell
   cd services/voice-engine
   .\start.ps1
   ```
2. Verify readiness: `curl http://127.0.0.1:8010/health` (confirms `vadBackend: "silero-onnx"`, `retainRawAudio: false`, and active `cpu/int8` or CUDA mode).
3. Open **Voice Intelligence** in the sidebar → allow microphone access → speak naturally (auto VAD start/end, editable transcript, barge-in interrupt, honest text fallback when browser Kannada TTS voice is absent).
4. If the local voice engine is stopped, the app degrades gracefully to **Zoho Zia WAV fallback** (when `.env` Zoho creds are populated) or **text-only mode**.
5. *Caveat:* Physical microphone + real spoken Kannada + optional RTX 4050 CUDA wheels (`requirements-cuda.txt`) have **not** been tested yet; verified benchmarks cover CPU `int8` with synthesized English speech, noise, and silence (`384 to 490 ms`).

### F. Controlled Agentic 6-Turn Conversation Flow (Stage 04 | Live in Chat & Voice)
Run these six prompts sequentially inside **one** Chat or Voice session (both share the same `sessionId`):
1. `"How many robbery cases were registered in Bengaluru City during 2025?"` → `count_cases` (verified `5` FIRs on synthetic CSV) + expandable **Execution Timeline**.
2. `"Compare that with the previous year."` → `compare_periods` (`2025: 5 vs 2024: 6 (-1, -16.7%)`).
3. `"Show that on the map."` → `prepare_map_view` → click **Open Filtered Map** (`APPLY_MAP_FILTERS` jumps straight to filtered `MapView`).
4. `"Create a monthly comparison chart."` → `prepare_chart` → inline **Recharts Bar Chart** (`2025` vs `2024`, 12 months).
5. `"Explain the results in Kannada."` → Kannada summary reusing the verified comparison with zero redundant DB reads.
6. `"Generate a report."` → `prepare_report` → opens **Report Preview Modal** with metrics, tool findings, cited CrimeNos, disclaimer, and PDF/HTML export.

*Also supported:* `"Show evidence details for CrimeNo <id>"`, `"Show documented co-accused relationships in Hubballi City"`, `"Open dashboard for 2025"` (Supervisor-only RBAC), and `"Request export approval for PDF report"` (HITL approval gate).

### G. Enterprise AI Governance & Tamper-Evident Audit Trail (Stage 05)
1. Ask a **blocked Responsible AI prompt** in Chat or Voice (e.g., `"Predict the criminality score of Rafiq Pasha"` or `"Delete all FIR records from CaseMaster"`) → observe `ACCESS RESTRICTED` + `Policy: BLOCKED` badge and zero tool execution.
2. Ask a normal query → expand **Evidence Checks** on `VerificationBadge` to show claim-to-source tables, deterministic checks, coverage counts, limitations, and audit digest chip (no fabricated percentage confidence).
3. Request export approval (`"Request export approval for PDF report"`) → open **Governance** (Supervisor sidebar) → review **Approval Queue** → **Approve** or **Reject** with note.
4. Open **Audit Events** → inspect chained `prevDigest` / `digest` fields, filter by sensitivity/outcome, then click **Verify Integrity** → check **Verifications** tab (`INTACT`, checkpoint match, honest *tamper-evident* notice).

### H. AI Operations Dashboard & Benchmark V2 (Stage 06)
1. Open **AI Operations** (Supervisor sidebar → *Operations → AI Operations*).
2. Walk through **System**, **Voice**, **LLM**, **Database**, and **Governance** tabs, point out that unmeasured metrics (live TTFT, token utilization, live WER/CER) honestly show **"No measurements available"**.
3. Open **Benchmark V2** tab to compare the **preserved historical 30-case baseline**, **updated 30-case offline orchestrator run**, and **64-case V2 ground-truth suite (`64/64 = 100.0%`)**: clearly separated so different execution modes are never conflated.

---

## 3. Planned KAVACH 2.0 Showcase Additions (Not Yet Live)
- *(Case Dossier)* Real multi-table Case Command Center (`GET /api/case/:crimeNo`) with zero mock records.
- *(Model Router)* Live **Privacy-Aware Model Router** switching between **Zoho QuickML GLM**, **Local Ollama (`llama3:8b`)**, and redacted **Groq/Gemini** with fallback badges.
- *(External WORM)* Persistent append-only external storage for audit trail & approvals (moving beyond in-memory / local JSONL checkpoints).
- *(Graph & RAG)* `networkx` bridge-offender centrality + semantic similar-FIR retrieval over synthetic `BriefFacts` + BNS/NDPS/IT Act sections.
- *(Benchmark Expansion)* Grow Suite V2 from `64` validated cases toward `200` + re-run live QuickML LLM evaluation once `.env` credentials are rotated.
