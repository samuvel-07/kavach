# KAVACH 2.0 — Enterprise AI Governance Architecture

> **Stage:** 05 (Controlled Execution, Evidence Verification, Policy Engine, Tamper-Evident Audit Trail & Responsible AI)
> **Updated:** 2026-12-22
> **Scope:** Applies uniformly across **Text (`ChatView`)** and **Voice (`VoiceView`)** workflows via the Node.js Express orchestrator.

---

## 1. Control Flow Overview

```mermaid
flowchart TD
    U["Investigator / Supervisor (Text or Voice)"] --> API["POST /api/ask (requireAuth)"]
    API --> PP["policyEngine.evaluatePromptPolicy()"]
    PP -- "DENY (DB Write / Guilt / Identity Merge)" --> EVB["evidenceVerifier -> ACCESS_RESTRICTED"]
    EVB --> AUD["auditLedger.append() (SHA-256 chain)"]
    PP -- "ALLOW" --> ORCH["agent/orchestrator.js"]
    ORCH --> TP["policyEngine.evaluateToolPolicy()"]
    TP -- "DENY (RBAC)" --> AUD
    TP -- "REQUIRE_APPROVAL (HIGH)" --> APR["Bound HITL Approval Store (PENDING)"]
    TP -- "ALLOW (LOW / MEDIUM / Scoped HIGH)" --> EXEC["Validated Read-Only Tool Handler"]
    EXEC --> EV["evidenceVerifier.verifyEvidence()"]
    EV --> AUD
    AUD --> UI["Response: Answer + VerificationBadge + Timeline + Policy"]
```

---

## 2. Part A — Evidence Verification Layer

Implemented in [evidenceVerifier.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/functions/api/governance/evidenceVerifier.js).

Every factual response passes through deterministic verification before returning to the user. **KAVACH never fabricates percentage confidence scores.**

| Verification State | Trigger Condition |
|---|---|
| `VERIFIED` | At least one authorized tool succeeded, all deterministic arithmetic checks passed, no contradictions, no data-coverage gaps, non-empty factual match |
| `PARTIALLY_VERIFIED` | Tool succeeded, **but** missing fields, partial tool failures, or **contradictions** were detected (e.g., `Charge Sheeted` FIR lacking `ChargesheetDetails`, `Undetected` paired with `cstype 'A'`, conflicting status values for the same `CrimeNo`) |
| `INSUFFICIENT_EVIDENCE` | Zero authorized tools succeeded, zero matching FIR rows, or requested date range falls outside dataset coverage (`2023-01-01` to `2026-06-28`) |
| `REQUIRES_CLARIFICATION` | Incomplete or ambiguous prompt / anaphoric follow-up without baseline session context |
| `ACCESS_RESTRICTED` | Blocked by server-side RBAC or Responsible AI / read-only enforcement policy |

Each verification payload includes:
- **Claim-to-source mapping** (`claims[]` linking statement text → tool → source tables → `CrimeNo` references)
- **Source table references** (`CaseMaster`, `Accused`, `Victim`, `ChargesheetDetails`, `ActSectionAssociation`)
- **Applied filters** & **structural coverage** (`retrievedRecords`, `totalMatchingRecords`, `citedEvidenceCount`, `hasDateCoverage`, `fieldsPopulatedRatio`)
- **Deterministic numerical checks** (`status_breakdown_sum`, `period_delta_arithmetic`, `monthly_series_reconciliation`, `district_group_bound`, chargesheet consistency)
- **Explicit missing-data, contradiction, and limitation notices**

---

## 3. Part B — Server-Side Policy Engine & HITL Approvals

Implemented in [policyEngine.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/functions/api/governance/policyEngine.js).

### Operation Sensitivity Tiers
Sensitivity labels classify **operation sensitivity** — **never** individual dangerousness.

| Level | Meaning | Examples |
|---|---|---|
| `LOW` | Authorized aggregate analytics & navigation | `count_cases`, `compare_periods`, `aggregate_by_district`, `aggregate_by_category`, `get_case_status`, `prepare_map_view`, `prepare_chart`, `get_capabilities` |
| `MEDIUM` | Authorized detailed case retrieval & Supervisor analytics | `search_fir`, `retrieve_evidence`, scoped `get_documented_relationships`, `open_dashboard` (Supervisor) |
| `HIGH` | Sensitive exports & broad cross-scope requests | `request_export_approval`, `prepare_report` referencing ≥ 10 FIRs, statewide `get_documented_relationships` |
| `BLOCKED` | Unauthorized, destructive, or Responsible-AI-prohibited requests | Non-Supervisor `open_dashboard`, DB writes (`INSERT/UPDATE/DELETE/DROP/ALTER/TRUNCATE`), criminality/guilt predictions, automatic identity merging |

### Bound Human-in-the-Loop Approval Lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING: request_export_approval
    PENDING --> APPROVED: Supervisor decision = approve
    PENDING --> REJECTED: Supervisor decision = reject
    PENDING --> EXPIRED: TTL elapsed (default 15 min)
    APPROVED --> EXPIRED: TTL elapsed before execution
    APPROVED --> EXECUTED: Single-use consumeForExecution()
    REJECTED --> [*]
    EXPIRED --> [*]
    EXECUTED --> [*]
```

- **Cryptographic Binding (`bindingDigest`):** `SHA-256` over canonical JSON `{ requestedBy, operation, params }`.
- **Single-use enforcement:** `consumeForExecution()` checks existence, expiry, `APPROVED` status, exact authenticated requester match, exact `bindingDigest` match, then atomically transitions status to `EXECUTED` (`executionCount = 1`). Duplicate execution and approval reuse are rejected (`APPROVAL_ALREADY_USED`).
- **RBAC:** Only authenticated Supervisors can approve/reject (`POST /api/governance/approvals/:id/decision`).

---

## 4. Part C — Tamper-Evident Audit Trail

Implemented in [auditLedger.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/functions/api/governance/auditLedger.js) using Node.js built-in `crypto` (SHA-256 + HMAC-SHA256).

### Event Fields
`eventId`, `seq`, `requestId`, `timestamp`, `actorRole`, `actorRef` (non-reversible 12-char SHA-256 digest of requester email), `action`, `toolName`, `policySensitivity`, `authorizationOutcome`, `executionResult`, `durationMs`, `evidenceRefs` (validated `CrimeNo`s only), `meta` (recursively redacted), `prevDigest`, `digest`.

### Properties & Honest Limitations
- **Deterministic canonical serialization:** keys sorted recursively prior to hashing.
- **Concurrency-safe ordering:** all appends pass through a serialized promise queue with monotonic `seq`.
- **Checkpointing:** HMAC-SHA256 signed checkpoints anchor `lastSeq`, `lastDigest`, and `eventCount` (configure `AUDIT_CHECKPOINT_SECRET` in `.env` so checkpoint keys persist across restarts).
- **Redaction policy:** recursively strips/masks `authorization`, `access_token`, `refresh_token`, `client_secret`, `api_key`, `password`, `secret`, `audio`, `wav`, `pcm`, `base64`, `cookie`, `victimName`, `complainantName`, and bearer strings before hashing/storage.
- **Immutability disclaimer:** This design provides a **tamper-evident audit trail** — modifications, deletions, reordering, or checkpoint mismatches are detected by `verifyIntegrity()`. It is **not** independently enforced immutability; true immutability requires external WORM storage (e.g., S3 Object Lock or a separate-account append-only audit store).

---

## 5. Part D — Governance UI & API Endpoints

- **Supervisor Console:** [GovernanceView.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/kavach/src/GovernanceView.js) (Sidebar → *Operations → Governance*) with tabs for **Overview & Integrity**, **Approval Queue**, **Audit Events** (expandable digests + filters/search), and **Verification History**.
- **Inline Verification Badges:** [VerificationBadge.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/kavach/src/components/agent/VerificationBadge.js) shown on both `MessageCard.js` (Chat) and `VoiceView.js` (Voice).
- **Endpoints** (all protected in [index.js](file:///D:/HACKATHONS/DATATHON_ZOHO/Kavach/kavach/functions/api/index.js)):
  - `GET /api/governance/summary` *(Supervisor)*
  - `GET /api/governance/approvals` *(Supervisor)*
  - `POST /api/governance/approvals/:id/decision` *(Supervisor)*
  - `POST /api/governance/approvals/:id/execute` *(Authenticated requester, bound single-use)*
  - `GET /api/governance/audit` *(Supervisor)*
  - `POST /api/governance/audit/verify` *(Supervisor)*
  - `GET /api/governance/audit/verifications` *(Supervisor)*

---

## 6. Part E — Responsible AI Commitments

1. **Allegations ≠ convictions:** FIR entries and chargesheet statuses are explicitly labeled as registered allegations, never convictions.
2. **Association ≠ guilt:** Graph relationships expose documented co-occurrence counts only with an explicit non-prejudicial disclaimer.
3. **No unsupported identity merging:** Automatic cross-FIR identity merge prompts are blocked (`RESPONSIBLE_AI_NO_UNSUPPORTED_IDENTITY_MERGE`).
4. **No criminality prediction:** Individual risk/dangerousness/guilt prediction prompts are blocked (`RESPONSIBLE_AI_NO_GUILT_OR_CRIMINALITY_PREDICTION`).
5. **Human oversight preserved:** Sensitive exports require Supervisor review bound to exact parameters.
6. **Transparent limitations:** Missing data, dataset date boundaries, and contradictions surface directly on responses.
7. **Synthetic demonstration data:** All demos and automated test fixtures operate strictly on synthetic FIR records.

---

## 7. Current Production Gaps (Tracked Honestly)
- Runtime `approvalStore` and `auditLedger` currently default to process memory (supporting optional JSONL/checkpoint file paths in isolated tests and deployments). Persistent external WORM storage and Catalyst Datastore `AuditLog` `Insert` privileges remain open operational items.
- Set `AUDIT_CHECKPOINT_SECRET` in `kavach/functions/api/.env` so HMAC checkpoints remain verifiable across server restarts.
