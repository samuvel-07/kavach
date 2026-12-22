# KAVACH 2.0 — Target Architecture

> **Design Principle:** *Conversational Intelligence. Verifiable Evidence. Governed Autonomy.*
> Preserves the existing **React 19 + Node/Express + Zoho Catalyst** core while adding modular agentic orchestration, privacy-aware model routing, tamper-evident auditability, real case dossiers, and optional local GPU/Python microservices.

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  User["Investigator / Supervisor Browser"] --> UI["React 19 Command Center (kavach/kavach/src)"]

  subgraph UIModules["Frontend Modules (Preserved + Upgraded)"]
    UI --> ChatUI["Voice-First Agent Chat + Trace Viewer"]
    UI --> WSUI["Real Investigation Workspace"]
    UI --> NetUI["Network Intelligence (Cytoscape)"]
    UI --> MapUI["Geospatial Heatmap (Leaflet + Esri)"]
    UI --> DashUI["Operational Dashboard (Recharts)"]
    UI --> AuditUI["Governance & Hash-Chain Audit Console"]
  end

  ChatUI & WSUI & NetUI & MapUI & DashUI & AuditUI -->|Same-origin /server/api| Gateway["Express API Gateway (Zoho Catalyst Advanced I/O)"]

  subgraph Backend["Modular Node.js Core (kavach/functions/api)"]
    Gateway --> AuthMW["Auth & RBAC Middleware"]
    AuthMW --> Policy["Privacy & Governance Policy Engine"]
    Policy --> Orch["Multi-Step Agent Orchestrator"]
    Orch --> Tools["Governed Tool Layer"]
    Tools --> SQLTool["ZCQL Tool (Hardened Guardrails)"]
    Tools --> CaseTool["Case Dossier & Relations Tool"]
    Tools --> NetTool["Graph & Syndicate Tool"]
    Tools --> GeoTool["Spatial Hotspot Tool"]
    Tools --> StatsTool["KPI Analytics Tool"]
    Orch --> Router["Privacy-Aware Model Router"]
    Orch --> Verifier["Evidence Grounding Verifier"]
    Policy --> HITL["Human-in-the-Loop Approval Gate"]
    Gateway --> Ledger["Tamper-Evident SHA-256 Audit Ledger"]
  end

  subgraph Providers["Model & Voice Providers (Free / Existing Quotas)"]
    Router -->|SOVEREIGN_CLOUD| QuickML["Zoho QuickML GLM"]
    Router -->|LOCAL_ONLY / Offline| Ollama["Ollama Local (llama3:8b)"]
    Router -.->|SYNTHETIC_ONLY + PII Redacted| Groq["Groq / Gemini Free Tier"]
    Gateway --> Zia["Zoho Zia Audio Transcribe"]
    Gateway -.->|Optional Local Fallback| VoicePy["FastAPI Voice Sidecar (faster-whisper)"]
  end

  subgraph Data["Data & Optional Compute"]
    SQLTool & CaseTool & NetTool & GeoTool & StatsTool & Ledger --> CDS["Zoho Catalyst Datastore (ZCQL)"]
    Tools -.->|Optional Local Analytics| IntelPy["FastAPI Graph & RAG Sidecar (networkx + TF-IDF)"]
  end
```

---

## 2. Core Architectural Pillars

### 2.1 Governed Multi-Agent Orchestration
Each complex query passes through explicit, inspectable stages (emitting a real structured `trace`):
1. **Intent & Privacy Classifier:** Classifies query type (`sql_analytics`, `case_lookup`, `network_analysis`, `spatial_query`, `multi_hop_investigation`, `out_of_scope`, `blocked_mutation`) and assigns a data-sensitivity tier (`PUBLIC_SCHEMA`, `SYNTHETIC_CASE`, `SENSITIVE_PII`).
2. **Planner:** Selects one or more governed read-only tools — never grants raw write access to the database.
3. **Tool Executors (Zero-Mock):**
   - `zcql_query`: Hardened single-table ZCQL with strict allowlist, comment stripping, single-level subquery limit, self-correction retry, and dynamic date resolver.
   - `case_dossier`: Aggregates `CaseMaster`, `Accused`, `Victim`, `ComplainantDetails`, `ArrestSurrender`, `ChargesheetDetails`, `ActSectionAssociation`, and `Employee` + related cases.
   - `network_graph`: Computes co-accused links, hubs, clusters, and shared FIRs.
   - `geo_query`: Spatial filtering & hotspot summaries.
   - `stats_query`: Filtered KPI aggregations.
4. **Evidence Grounding Verifier:** Deterministically validates that every `CrimeNo`, count, and district cited in the synthesized answer appears in actual tool output rows; flags unverified claims.
5. **HITL Gate:** High-impact actions (marking case escalations, saving official dossier exports, flagging suspect syndicates) enter a `PENDING_APPROVAL` state until a Supervisor explicitly approves or rejects them.

### 2.2 Privacy-Aware Model Router
Routes prompts strictly by sensitivity policy and provider health:
- **`LOCAL_ONLY`:** Ollama `llama3:8b` (`http://127.0.0.1:11434`) — zero external egress; suitable for private AI deployments.
- **`SOVEREIGN_CLOUD`:** Zoho QuickML GLM (project's primary enterprise cloud model inside Zoho Catalyst IN region).
- **`EXTERNAL_SYNTHETIC`:** Groq (`GROQ_API_KEY` already configured) or Gemini (when configured) — **only** permitted for non-sensitive schema/synthetic queries after passing regex PII scrubbing. Never receives unmasked real PII.
- Every call records `{ provider, model, latencyMs, fallbackUsed, policyDecision }` — no silent switching.

### 2.3 Tamper-Evident Audit & Observability
Every query, agent step, provider call, and HITL decision generates a chained ledger record:
- `seq`, `timestamp`, `actorEmail`, `actorRole`, `actionType`, `queryDigest` (`SHA-256`), `sqlHash` (`SHA-256`), `resultHash` (`SHA-256`), `rowCount`, `provider`, `model`, `latencyMs`, `policyDecision`, `prevHash`, `entryHash`.
- `entryHash = SHA256(prevHash + canonicalJSON(entryWithoutEntryHash))`.
- `GET /api/audit/verify` recomputes the entire chain and pinpoints any altered or deleted entry.
- Note: clearly positioned as a **cryptographic hash-chained tamper-evident ledger** (blockchain-inspired integrity), not falsely advertised as a public decentralized blockchain.

### 2.4 Voice-First AI Pipeline
- **Primary (Browser + Zoho):** `getUserMedia` → VAD / silence detection + manual toggle → 16 kHz mono 16-bit PCM `.wav` → `POST /server/api/api/transcribe` (Zoho Zia).
- **Optional Local Sidecar (`services/voice_ai/`):** FastAPI wrapper around already-installed `faster-whisper` for offline/private transcription fallback when Zia is unavailable or `LOCAL_ONLY` privacy mode is selected.
- **TTS:** Browser `speechSynthesis` with language detection (EN / KN) and clean playback state; optional local `pyttsx3` fallback.

### 2.5 Optional Python Analytics Microservice (`services/intel_py/`)
Only introduced where Node.js lacks mature libraries:
- `networkx` graph metrics: degree centrality, betweenness centrality (bridge offenders), connected component communities, shortest path between two suspects.
- Lightweight `scikit-learn` TF-IDF + cosine similarity search over synthetic `BriefFacts` + `Act.csv`/`Section.csv` for semantic similar-FIR discovery.
- Strictly optional: if the sidecar is offline, the Node/Express API degrades gracefully using built-in JS logic and labels those extra metrics unavailable rather than mocking them.

---

## 3. Target Module Structure

```text
kavach/functions/api/
├── index.js                  # Thin Express bootstrap & route wiring
├── config.js                 # Centralized env-driven config (no leaked secrets)
├── lookups.js                # Single source of truth for schema lookups
├── fix_4_dynamic_date.js     # Corrected dynamic date prompt builder
├── middleware/
│   ├── auth.js               # Catalyst session check + RBAC guard
│   └── policy.js             # Privacy classification + PII redaction
├── lib/
│   ├── sqlGuard.js           # Hardened ZCQL validator + sanitizer
│   ├── htmlEscape.js         # Safe escaping for PDF/HTML export
│   └── auditChain.js         # SHA-256 hash-chained audit ledger
├── services/
│   ├── modelRouter.js        # QuickML / Ollama / Groq / Gemini router
│   ├── catalystData.js       # Shared ZCQL, pageAll, getGeo, getCases cache
│   ├── caseService.js        # Real multi-table dossier & related cases
│   └── agentOrchestrator.js  # Planner → Tools → Verifier → HITL
└── routes/
    ├── ask.js
    ├── agent.js
    ├── case.js
    ├── network.js
    ├── map.js
    ├── stats.js
    ├── audit.js
    ├── voice.js
    └── admin.js
```

---

## 4. Non-Goals & Guardrails
- No migration away from Zoho Catalyst.
- No paid cloud infrastructure or billing enablement.
- No real personal/police data sent to external LLM APIs.
- No fabricated metrics, mock case workspaces, or simulated chain-of-thought.
- No destructive DB operations or external pushes/deployments.
