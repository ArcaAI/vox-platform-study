# TASK-1069 — Final-note generation performance, parallel notes, and the reasoning-off leak

**Status:** Pending (owner decisions recorded 2026-10-17; implementation plan awaiting go)
**Type:** feature / performance + bugfix
**Opened:** 2026-10-14 · **Origin:** [TASK-1068](../TASK-1068-ALaaS-Redesign-E2E-Fixes/README.md) e2e (first note failed at the 120 s client timeout)

## Requirement Analysis

Owner questions (2026-10-14):
1. Why is final-note text generation so slow? Is "reasoning" enabled? Does quality change with reasoning on vs off?
2. Split note generation into parallel per-section calls — best practices for performance while keeping high accuracy.

Constraints: no model load/unload/swap without approval; tenant → SYSTEM config rules (rule 00); Temporal determinism (rule 06).

## Current State Evaluation

### 1. Why the e2e note was slow (2026-10-14 08:39Z, trace `93542054b43233af1060f86e72340fac`)

- One note-plan call `c1`: `gemma-4-e2b-it-qat` on LM Studio, prompt 8,403 / completion 2,906 tokens, `finish_reason: stop`, 134,965 ms (`gen_ai.generate` 134.9 s of 138.1 s).
- Decode ~22 tok/s **because three consultations were finalizing/live at once**; concurrent calls ran 19–22 tok/s each, aggregate ~77 tok/s. Queueing was not the cause.
- Agent `casenote-finalization`: temperature 0, `maxTokens` 4096, `reasoning: {enabled:false}` → LM Studio `reasoning_effort: "none"` (`apps/text/src/text/providers/lmstudio.py:118-133`).
- The harness gave up at 120 s (`text_timeout_s`, `apps/harness/src/harness/core/config.py:643`) — fixed in TASK-1068 (310 s + retry-once).

### 2. Reasoning A/B (owner-approved; artifacts `.e2e-tools/reasoning-ab/` — `summary.md`, `scores.json`, scripts)

Method: 4 live single-pass final-mode plans (consultations `01a139b7…`, `01a139a4…` 4 enc, `01a139d4…`, `01a139e5…`), replayed inside `hope-harness-worker` against hope-text `/api/v1/generate` with the harness request builder; only the reasoning parameter varied; 3 reps × 3 arms = 36 calls, one in flight; scored with harness `parse_answer` + `check_coverage` (first pass, no repair). Deviation: system prompt composed as the eval runner does (exact stored prompts are Vault-encrypted).

| metric (mean / median), n=12 per arm | A off (`none`) | B low | C medium |
|---|---|---|---|
| LLM latency p50 / p95, s | 25.5 / 33.5 | 39.5 / 46.6 | 37.9 / 59.0 |
| Completion tokens | 1740 / 1400 | 2300 / 2310 | 2280 / 2170 |
| Reasoning tokens | 733 / 0 | 1130 / 1050 | 1110 / 1040 |
| Runs that reasoned | **5/12** | 12/12 | 12/12 |
| Critical-fact recall | 0.734 / 0.778 (n=11) | 0.818 / 0.873 | 0.789 / 0.817 |
| Unsupported numbers / note | 2.45 / 1 | 2.42 / 1.5 | 2.67 / 0 |
| Unresolved citations / note | 3.45 / 3 | 4.0 / 2 | 2.17 / 0.5 |
| Truncated / empty / invalid JSON | 1 / 1 / 1 | 0 | 0 |

Findings: no consistent quality gain from reasoning (per-case winners differ; n=3 per cell is noise-level); reasoning adds ~1,000 tokens / 10–14 s (+40–55 %); on the longest case it worsened number grounding (3.7 → 5.3 → 8.7 unsupported). **Defect R-1:** `reasoning_effort:"none"` does not reliably stop gemma-4-e2b thinking — one off run spent 5,235 of 5,248 tokens reasoning → empty note. Contradicts the TASK-970 note in `lmstudio.py`.

### 3. Capacity measurement L0 (owner-approved; `.e2e-tools/parallel-notes-L0/results.json` + scripts)

Measured 12:11–12:38Z on `dev-2-2.8fd3a4f9`, direct to hope-lmstudio from the worker pod, reasoning `none`, temperature 0, no live traffic.

**Decode scaling** (7.1k-token prompt, ~500–600 output tokens):

| k concurrent | aggregate tok/s | per-stream tok/s | max TTFT s |
|---|---|---|---|
| 1 | 50–58 | 55–64 | 0.3–0.8 |
| 2 | 75–82 | 43–47 | 0.3–2.3 |
| 3 | 90–99 | 37 | 0.5–2.9 |
| 4 | 99–100 | 30–31 | 2.5–3.8 |
| 6 | 90–106 | 21–23 | 2.3–6.6 |
| 8 | 95–116 | 17–18 | 3.5–8.6 |

- Aggregate plateaus ~100–115 tok/s from k=4 → parallel gain ≤ ~1.8× one stream. Idle per-stream speed is ~57–64 tok/s (the 22 tok/s seen in TASK-1068 was load).
- Prefill ~3.1–4.2k tok/s cold; 150–1,000 tok/s per slot when mixed with decode; ~512 tokens always re-processed (sliding window).

**Prefix reuse:** only from an **idle** slot holding the prefix; a busy slot is never a source; concurrent fresh fan-out re-processes ~2.8k user tokens per call. A prefill-only prime warms exactly one call. No KV sharing between slots.

**KV mode:** `n_slots = 8, n_ctx_slot = 65536, kv_unified = true` — one 65,536-cell pool, q4_0. 8 concurrent production-sized finalize calls (7k prompt + 1.3–2.4k output) **all failed together** after 84 s (`500 Context size has been exceeded`, `failed to find free space in the KV cache`). hope-text `liveLaneContextTokens` = 72,000 exceeds the pool (defect R-2).

**Concurrency config:** `hope-harness-worker` `HARNESS_LLM_MAX_CONCURRENCY=4`; `hope-harness` (API pod) unset → 1; hope-text user lane 6 permits, live lane 2.

**Finalize output breakdown** (production directive + schema, 4 clean outputs):

| | tokens (mean) | share |
|---|---|---|
| sections (note text) | 528 | 41 % |
| `sources` | 485 | 38 % |
| `redactions` | 277 | 22 % |
| total (re-serialised) | 1,534 | |

Reasoning leaked in 5 of 9 production-shaped calls but 0 of 187 section-only calls — R-1 appears tied to the production directive / sources+redactions schema.

**Strict JSON vs none:** identical decode speed (61.4 tok/s); without a schema the model simply writes less.

**Simulated parallel notes** (prime + G concurrent group calls, sections only), wall seconds:

| G | bea8 (7.1k prompt, 10 sections, 2 enc) | 55be (4.4k prompt, 12 small sections) |
|---|---|---|
| 1 | 9.6 / 12.2 | 9.4 / 5.9 |
| 2 | 12.5 / 12.1 | 4.8 / 3.3 |
| 3 | 12.5 / 13.8 | 4.5 / 3.4 |
| 4 | 13.7 / 15.5 | 4.9 / 3.4 |
| 5 | 18.3 / 16.7 | 5.0 / 3.6 |
| 6 | 17.5 / 17.8 | 4.9 / 3.1 |

Wall time is bound by the largest single section; G ≥ 5 was slower every time.

### 4. Existing note-plan machinery (design study, read-only)

- Multi-call plans already exist (`NotePlanV1`, up to 10 calls, `section_groups` strategies — `apps/harness/src/harness/services/note_plan/models.py`), but the planner (`packages/applications/.../note-composition/note-budget-planner.ts:72-182`) splits only for **capacity** (`n×384+256 > maxCallOutputTokens` 6,144), never for latency — so 10–11 heading templates are single-pass.
- Executor `execute_plan` (`executor.py:434`) runs calls in parallel but `prime_shared_prefix=True` runs call 0 first; governed finalizer (`nodes/core.py` ~1842-2120) sends **no idempotency key**; any failed call fails the note (no partial note).
- Coverage + one repair call, unknown-citation stripping, `cite_segment_labels_only`, code-compiled "Today's recorded facts" block.
- Eval harness: `eval/note_completeness` + golden `multi_encounter_v1.json` (14 cases).

## Implementation Plan (proposed — awaiting owner decisions)

Ordered by measured payoff:

| Step | Change | Expected effect | Files (indicative) |
|---|---|---|---|
| S1 | Model stops writing `sources` / `redactions`; code derives them from the final text (labels after `strip_unknown_citations` + `cite_segment_labels_only`; redaction placeholders counted) | −59 % answer tokens (~−900 raw tokens/note): ~20–26 s → ~10–12 s idle; less PHI echoed; likely removes most of R-1 | `executor.py` (schema, post-pass), `nodes/core.py`, `activities.py`, `casenote-finalization` prompt contract (`seed/25-agents.ts`), coverage `cited_by` |
| S2 | Resize hope-text `liveLaneContextTokens` below the 65,536 KV pool; add a finalize KV budget | Prevents one overflow failing every in-flight call incl. live | `apps/text` runtime defaults / settings descriptors |
| S3 | Fix R-1 reasoning leak: model-native thinking switch (chat-template kwarg) and/or reject-or-retry a call whose budget went to reasoning | Removes empty/truncated notes | `apps/text/src/text/providers/lmstudio.py`, `core/reasoning.py` |
| S4 | Latency-mode grouping behind `consultation.note.parallel.enabled` (default off): G = 2–3, only when the note has many sections / large expected output and the KV budget allows; no prime call; per-call idempotency keys in the governed path | 6–9 s → 3.4–4.5 s on many-small-section notes; no gain on typical 2-encounter notes | `note-budget-planner.ts`, `note-input-composer.service.ts`, descriptors, `executor.py`, `nodes/core.py`, contract fixture |
| S5 | Evaluation gate before enabling each step: 14 golden cases × 3 runs, idle and loaded | — | `eval/note_completeness`, golden fixtures |

Acceptance thresholds (proposed): critical-fact recall ≥ 0.98 and no regression per case; dose accuracy 1.00; unsupported ≤ 2 %; citation validity ≥ 99 %; 0 cross-section contradictions; judge faithfulness ≥ 0.85; latency p50 ≤ 50 s / p95 ≤ 80 s at 3 concurrent.

## Decisions for the owner

| # | Decision | Recommendation (from data) |
|---|---|---|
| P-1 | Keep reasoning off for `casenote-finalization` | Yes — no quality gain, +40–55 % latency |
| P-2 | Open R-1 fix (S3) | Yes |
| P-3 | Code derives `sources` / `redactions` (S1); redaction audit then counts placeholders | Yes — biggest single win |
| P-4 | Single wave (no dependent second wave) | Yes |
| P-5 | One failed group → fail the whole note (today) vs partial note | Fail whole note |
| P-6 | Per-group critical-fact checklist | Eval arm only |
| P-7 | Prime call | Drop (L0: warms one slot only) |
| P-8 | Governed finalizer prompt edit vs directive only | Directive only unless eval shows duplication |
| P-9 | Parallel per-group repair | No — one repair call |
| P-10 | Duplicates/contradictions as reviewer gap kinds | Metrics only in v1 |
| P-11 | Group count / concurrency | G = 2–3; `HARNESS_LLM_MAX_CONCURRENCY` 3–4 (worker already 4); set `hope-harness` API pod explicitly |
| P-12 | KV budget for finalize + resize live lane (S2) | Required |
| P-13 | Speculative / n-gram decoding on LM Studio | Separate experiment; needs a draft model → model-load approval |
| P-14 | Eval data: synthetic only vs de-identified real | Synthetic now |
| P-15 | Order: S1 + S2 → S3 → S4 (flagged) → eval gate each | Recommended |


### Owner decisions (2026-10-17)

| # | Decision |
|---|---|
| P-1 | Reasoning is managed **per agent by the tenant admin** (dropdown / single choice: off · low · medium · high), so it depends on the agent and workflow. Default for `casenote-finalization` stays off |
| P-2 | Fix R-1 (recommended) |
| P-3 | Code derives `sources` / `redactions` (recommended) |
| P-4 | Single wave (recommended) |
| P-5 | **High error tolerance — reduce failures.** A failed group must not fail the whole note: retry the group, then degrade gracefully (keep the good groups, mark the failed sections with a gap and offer section regenerate) rather than fail closed |
| P-6–P-10 | As recommended (checklist eval-only; no prime; directive only; one repair call; duplicates as metrics) |
| P-11 | **Platform admin controls note-processing parallelism/concurrency** (production may run multiple GPU nodes), with an **intelligent suggestion** derived from measured capacity (slots, KV pool, per-stream vs aggregate decode) |
| P-12 | KV budget + live-lane resize (recommended) |
| P-13 | **No draft model** (no speculative decoding) for now |
| P-14, P-15 | As recommended (synthetic eval; order S1+S2 → S3 → S4 flagged → eval gate) |

### Implementation plan v2 (after decisions — awaiting go)

| Lane | Scope | Notes |
|---|---|---|
| L-A S1 | Model writes sections only; harness derives `sources`/`redactions`; finalize schema + prompt contract; coverage `cited_by` from inline citations | harness `note_plan/*`, `nodes/core.py`, `activities.py`, seed `25-agents.ts` (seed edited in place, no version bump), contract fixture |
| L-B S2 | `liveLaneContextTokens` < KV pool; finalize KV budget setting (global-kv, platform) | `apps/text` runtime defaults + descriptors |
| L-C S3 + P-1 | Reliable reasoning off (model-native thinking switch; reject-or-retry when the budget went to reasoning); agent-level reasoning choice editable by tenant admin in the console agent editor (off/low/medium/high), resolved per agent | `apps/text/providers/lmstudio.py`, `core/reasoning.py`, `agent-reasoning.ts`, agent DTO/validation, admin-console agent editor |
| L-D S4 + P-5 + P-11 | Latency-mode grouping (G 2–3, KV-checked, no prime, per-call idempotency keys); per-group retry then partial-degrade with section gaps + regenerate; platform settings `notePlan.parallel.{enabled,maxGroups,maxConcurrentNotes}` with a capacity-based suggestion surfaced in the console (from slots × KV pool ÷ (prompt+output) and measured aggregate/per-stream decode, per serving node) | planner TS, executor Py, settings descriptors, console platform settings screen |
| L-E S5 | Eval runs per step on 14 golden cases × 3 | `eval/note_completeness` |

## Implementation Summary

None yet.

## Change History

- 2026-10-14 — ticket opened from TASK-1068: slowness RCA, reasoning A/B (36 calls), L0 capacity measurement, parallel-notes design study, decisions table.
- 2026-10-17 — owner decisions P-1..P-15 recorded; plan v2.
