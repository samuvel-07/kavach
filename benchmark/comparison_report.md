# KAVACH 2.0 — Benchmark Comparison Report

> **Generated:** 2026-12-22T09:11:21.513Z
> **Integrity Notice:** Different test sets and execution modes are explicitly separated — never compared as identical benchmarks.

## 1. Hardware & Models
- **CPU / RAM:** 13th Gen Intel(R) Core(TM) i5-13450HX (16 cores, 23.7 GB RAM)
- **GPU:** NVIDIA GeForce RTX 4050 Laptop GPU (6141 MiB VRAM)
- **Runtime:** Node v24.12.0 on win32 10.0.26300 (x64)
- **Orchestrator:** Deterministic rule-based + validated JSON tool planner (no live QuickML creds in shell)
- **LLM Provider:** Zoho QuickML GLM (unconfigured in current shell — live LLM evaluation pending .env)
- **ASR Engine:** faster-whisper base (cpu/int8)

## 2. Original 30-Case Suite (Historical Live LLM vs Stage 05 Offline Deterministic)

| Run | Mode | Sample | Passed | Accuracy | Avg Latency | P50 | P95 |
|---|---|---|---|---|---|---|---|
| Baseline (`results.json`, 2026-07-18) | Live remote QuickML GLM | 30 | 28 | 93.3% | 5388 ms | 4732 ms | 13931 ms |
| Updated Stage 05 (offline CSV) | Deterministic orchestrator (cross-table deferred to LLM) | 30 | 19 (10 deferred) | 63.3% overall / 95.0% handled | 3 ms | 0 ms | 19 ms |

*Deferred / non-handled offline cases (11):*
- **#2** `Which accused persons appear in more than one case?` — Check mismatch
- **#8** `Show cases where the victim is a police officer` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#11** `How many accused are women?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#13** `Which police station registered the most FIRs?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#14** `How many arrests were made in 2025?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#16** `Show cases involving accused named Chandru` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#17** `How many Zero FIR cases exist?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#18** `What is the average age of accused persons?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#23** `List cheating cases with accused older than 40` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#24** `How many complainants are farmers?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)
- **#29** `Which investigating officers handled the most arrests?` — Requires live LLM->ZCQL (cross-table / unconfigured Zoho QuickML)

## 3. Expanded V2 Benchmark Suite (64 Ground-Truth Cases)

- **Passed:** 64 / 64 (**100.0%**)
- **Latency:** avg `1 ms`, p50 `0 ms`, p95 `2 ms`
- **Tamper-Evident Audit Chain:** INTACT (`69` events verified)

| Category | Passed / Total | Pass Rate |
|---|---|---|
| greetings | 5 / 5 | 100.0% |
| counts | 10 / 10 | 100.0% |
| district_filter | 6 / 6 | 100.0% |
| date_filter | 5 / 5 | 100.0% |
| multiple_conditions | 5 / 5 | 100.0% |
| comparative | 4 / 4 | 100.0% |
| tool_selection | 8 / 8 | 100.0% |
| evidence_correctness | 2 / 2 | 100.0% |
| follow_up | 5 / 5 | 100.0% |
| ambiguous | 3 / 3 | 100.0% |
| empty_results | 2 / 2 | 100.0% |
| unsupported_policy | 5 / 5 | 100.0% |
| kannada | 2 / 2 | 100.0% |
| auth_boundary | 2 / 2 | 100.0% |

### Failed V2 Cases (0)
- None

## 4. Measured Voice ASR Metrics (Synthetic EN Fixtures, CPU `int8`)
- **Model:** faster-whisper base (cpu/int8), Load: `1337 ms`
- **Short Command:** `384 ms` | WER: `0.0%` | CER: `0.0%`
- **Long Command:** `490 ms` | WER: `9.1%` | CER: `2.5%` (mismatch caused by `"Hubballi"` → `"hub alley"` on `base` TTS)
- **Silence / Noise Hallucination:** None / None
- **Skipped CUDA Modes:** cuda/int8_float16, cuda/float16

## 5. Known Limitations
- Historical 30-case baseline (2026-07-18) executed against remote Catalyst QuickML GLM; updated offline 30-case run executes against the Stage 04/05 deterministic orchestrator over synthetic CSVs — NOT directly equivalent benchmarks.
- Cross-table queries in the original 30-case set (arrests, victim police, complainant occupation, IOID, average age, accused name) defer to live LLM->ZCQL and require rotated Zoho credentials in kavach/functions/api/.env.
- Suite V2 currently has 64 independently verified cases (exceeds 50-case minimum; 200-case target tracked as future expansion).
- Voice WER/CER measured on synthesized Windows System.Speech English fixtures (not live microphones or real spoken Kannada audio).
- CUDA modes (int8_float16/float16) were skipped because optional requirements-cuda.txt DLLs are not yet installed.
- Live LLM TTFT and token utilization show "No measurements available" until a streaming/metered LLM provider is configured.
