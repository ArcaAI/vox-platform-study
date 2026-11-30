# TASK-1181 — Generated summaries must be English only (mixed-language audit + enforcement plan)

| Field | Value |
|---|---|
| Status | **Review**: F1–F6 live on dev since 2026-11-13; clone migration, Step A and Step B applied and verified (2026-11-14/16); the Step B workflow-pin regression was fixed on dev by the phase 2 re-pin (2026-11-17, `e4ad6e795`) and structurally by TASK-1182 Phase A. Alert and panels live. Open: §2.1 audit once real notes exist; BCMCH policy v6 + 8 specialty agents (needs a BCMCH tenant admin). The owner closes after the audit. |
| Type | bugfix (cross-stack) |
| Tier | **Major**: PHI (note content), config tier (new setting), workflow/prompt content (seeded corpus + tenant clones), crosses `apps/text`, `apps/harness`, `packages/applications`, observability in `hope-v2-deployment` |
| Branch | `dev-2.3` |
| Related | TASK-1001 (output-language resolution, OD-12), TASK-1092 lane NL (removed the live-note translate retry, 2026-10-22), TASK-1069 R-1 (reasoning-off budget guard: the precedent for a post-generation check in `apps/text`), TASK-999 (content counters), TASK-1079 (realtime output checks) |

## Summary

On `hope-v2-dev`, **22 of 669 measurable summaries (3.3%) contain Malayalam**, in 4 of 5 tenants, including consultations declared `en`. Every summary, pre-summary and final note comes from one model, `gemma-4-e2b-it-qat` (Q4_0, LM Studio), at temperature 0 with reasoning off.
The English instruction is present on every path and the context window is not the problem. In 142 synthetic test generations, the model broke the rule on 0–40% of turns, depending on the prompt and on whether the running note was already contaminated. The main trigger is the running note: once one turn writes Malayalam, the "carry forward VERBATIM" rule keeps it in every later turn, then in the final note and in the next visit's pre-summary.
No path repairs it, and only the live lane even counts it (TASK-1092 NL removed the repair on 2026-10-22).
Next step: the owner decides OD-1 (reinstate a repair for NOTES, against the 2026-10-22 directive) and OD-2…OD-6; then the plan in §5 runs.

## 1. Requirement Analysis

### Goal (owner, 2026-11-13)
"There are mixed languages, it should generate in English only." Check the generated summaries of all tenants, find the model and hyperparameters used, review prompts and constraints, run tests, and prevent mixed-language output.

### Acceptance criteria (each becomes a test)
- **AC-1** Given a note-writing generation whose resolved output language is `en`, when the model output contains Indic script (U+0900–U+0DFF) above the configured threshold, then a translate-only repair runs once. The persisted note contains no Indic script, and every drug name, dose, number, unit and date in it is unchanged.
- **AC-2** Given the repair still leaves Indic script, the note is persisted as generated and flagged (`degradedReasons` / guardrail status). It is never dropped and never blocks the clinician (fail posture per OD-3).
- **AC-3** Applies to every writer of `RAW_SUMMARY` / `PRE_SUMMARY`: the live lane, the summary job processors, and the harness `core.agent` lane (`casenote-finalization`, `general-medicine-summarization`, `case-notes-pre-summary`, department agents).
- **AC-4** Given a running note that already carries Malayalam, the next turn's output does not carry it forward. Covered by the prompt fix F1 and by AC-1.
- **AC-5** Every check emits `text_output_language_guard_total{outcome=clean|repaired|unresolved|skipped, agent_slug, model, provider}` plus a non-Latin-ratio histogram. A Grafana panel and alert show the rate per tenant and agent.
- **AC-6** Every `RAW_SUMMARY` write stamps `contentCharCount` / `contentWordCount`, so the ciphertext-size audit (§2.1) covers 100% of rows.
- **AC-7** Transcripts are untouched: the 2026-10-22 directive ("Do NOT filter any words") still holds for TRANSCRIPTION and for the live entity chips.

### Out of scope
Changing the STT model or its code-switch output, rewriting already-stored notes (OD-5), and non-Indic languages.

### Assumptions
The check is a Unicode-block test, not a language-ID model: deterministic, microseconds, no PHI leaves the process. Romanised Malayalam ("Manglish") cannot be detected this way and relies on the prompt (F1). Tests found none in the output (§3).

## 2. Current State Evaluation (evidence, 2026-11-13)

### 2.1 Audit of stored summaries (all tenants, read-only)
Method: Vault-Transit ciphertext size minus `contentCharCount` (UTF-8 Malayalam = 3 bytes/char), so nothing was decrypted. Recipe: hub memory `summary-language-audit-without-decrypt`.

| Tenant | Pre-summaries mixed / measurable | Final summaries mixed / measurable |
|---|---|---|
| ArcaAI | 8 / 323 | 0 / 45 (+2 borderline) |
| ArcaAI UAT | 1 / 93 (+1 borderline) | 0 / 2 |
| BCMCH | 3 / 136 (+4 borderline) | 5 / 32 (+2 borderline) |
| Checkpoint E2E | 1 / 4 | 0 / 0 |
| Global | 0 / 4 | 0 / 0 |

- Mixed notes are 1–12% Malayalam characters: English notes with Malayalam phrases, typically a bracketed gloss. Declared source language of the affected consultations: `ml-en`, `ml` and `en`.
- **322 of 401 `RAW_SUMMARY` rows have no `contentCharCount`**, so this is a lower bound (AC-6).
- Paths that wrote mixed final notes: the live lane (11-06), the summary job queue (11-08, `Job added to queue`, no `Live summary flush` lines), and harness `casenote-finalization` (11-11 09:48, whose own prompt says "THE FINALIZED NOTE IS ENTIRELY IN ENGLISH").
- Loki `turnScriptWrites` (live-lane detection, TASK-1092) shows 0 flushes with script writes from 2026-11-08 to 2026-11-13, so live-lane-only detection misses most of the problem.

#### Audit 2026-11-18 (post-fix rows, read-only)
Same measure as the baseline: Vault-Transit plaintext bytes minus `contentCharCount`, so nothing was decrypted. Mixed means 3-byte characters ≥ 1% of the note. "Borderline" means 0.3–1%. Under 0.3% is dashes, arrows and ° (calibration in the hub recipe). Scope: `RAW_SUMMARY`, `MODIFIED_SUMMARY` and `PRE_SUMMARY` rows created since stage 1 went live (2026-11-13 15:47Z), up to 2026-11-18 04:39Z. It was run with psql in `hope-postgres-0`; the `mcp__postgres__query` port-forward was not up. Only counts and ratios left the pod. Agent attribution comes from `AiInferenceAttempt.agentSlug`, because `ContextItem` has no agent column.

**The LLM outage window is narrower than assumed.** LM Studio served real traffic all through 2026-11-16 and 2026-11-17: 487 `ok` attempts from 2026-11-17 04:51Z to 16:05Z, and none recorded failed. The no-LLM gap was about 2026-11-17 16:05Z to 2026-11-18 04:04Z, and no note was written in it. On 2026-11-14 and 2026-11-15 the only inference was the TASK-1181 rig (tenant Global, `agent_slug task-1181-rig`, excluded). So the rows from 11-16 and 11-17 are real model output and are counted below. Under the brief's wider exclusion (2026-11-14 to 2026-11-18 04:04Z), only the 5 rows after 04:04Z would remain.

| Tenant | Agent (row type) | Rows | Measurable | Mixed ≥1% | Borderline 0.3–1% | Guard: clean / repaired / unresolved (Prometheus) |
|---|---|---|---|---|---|---|
| BCMCH | `case-notes-pre-summary` (PRE_SUMMARY) | 90 | 90 | **0** | 1 | 84 / 2 / 1 |
| BCMCH | `casenote-finalization` (RAW_SUMMARY) | 30 | 30 | **0** | 0 | 29 / 2 / 0 |
| ArcaAI, ArcaAI UAT, Checkpoint E2E, Global | — | 0 | — | — | — | — |
| **Total** | | **120** (43 consultations) | **120 (100%)** | **0 (0.0%)** | 1 | |

- Split by window: 115 rows from 2026-11-16 04:35Z to 2026-11-17 16:05Z, and 5 rows from 2026-11-18 04:08Z onward. No `MODIFIED_SUMMARY` rows. Every row has `contentCharCount` (AC-6 holds: 100% measurable, against 79 of 401 before the fix).
- Highest ratios: one PRE_SUMMARY at 0.669% (14 three-byte characters, `guardrailStatus WARNED`, 2026-11-16 17:33Z), and one RAW_SUMMARY at 0.166% (5, CLEAN). Every other row is under 0.1%.
- **`NoteLanguageUnresolved` fired once:** `agent_slug=case-notes-pre-summary`, `model=gemma-4-e2b-it-qat`, firing from about 2026-11-16 17:34Z to 18:30Z, then resolved. It matches the WARNED row above: the repair at 17:33:43Z left residual Indic script, which is over `maxIndicChars: 0` but under the 1% mixed bar. AC-2 behaved as designed (note kept, WARNED, alert raised). Alertmanager has no receiver, so nobody was paged.
- The DB records 6 `output_language.repair` attempts (pre-summary 4, finalization 2). Prometheus shows 5 outcomes, 4 repaired and 1 unresolved; the 6th (2026-11-18 04:19Z) is probably lost to a text-pod restart resetting the counter. Without the guard, those 6 of about 230 generations would likely have stored mixed text.
- If the old 3.3% rate still held, 0 of 120 would happen about 1.8% of the time (0.967^120). The drop is real for what ran.
- **Coverage gap:** every row comes from one tenant (BCMCH) and from the two harness agents. The realtime live lane wrote no `RAW_SUMMARY` after the fix: its flushes failed with `AGENT_VERSION_DRIFT` until the 2026-11-17 re-pin, and since then dev has had almost no traffic. In the baseline the live lane and the summary job queue also wrote mixed final notes, and neither has been exercised yet.

**Verdict: not conclusive overall.** The harness lane in BCMCH is conclusive and clean: 0 of 120 mixed, against 3.3% before. The live lane and the other four tenants have no post-fix notes. **Re-run on or after 2026-11-25**, once there are at least 30 live-lane final notes. The same queries apply, plus a `Live summary flush` count in Loki to confirm which lane wrote each row.

### 2.2 Model and hyperparameters actually used (from `AiInferenceAttempt`, `Agent.parameters`, the `hope-lmstudio` Deployment)

| Item | Value |
|---|---|
| Model | `gemma-4-e2b-it-qat` (GGUF Q4_0) on LM Studio `hope-lmstudio`, locality `local`. 100% of 401 final and 583 pre-summaries; no fallback ever served |
| Serving | context 65,536, `parallel` 8, flash attention, **KV cache quantized `q4_0`/`q4_0`** (`LMS_PRELOAD_PLAN`) |
| Agent params | `temperature: 0`, `reasoning.enabled: false`, `maxTokens` 4096 (`casenote-finalization`), 8192 (summarization, department), 12288 (pre-summary), 6144 (fact ledger) |
| Reasoning-off | sent as `reasoning_effort: "none"`; per `apps/text/src/text/core/reasoning.py:216` it stops thinking on only 7 of 12 calls |
| Exception | BCMCH `hematology-new-visit-summary` v8 sets **no temperature and no maxTokens** (LM Studio defaults apply) and names its policy fragment **`output_langauge_policy`** (misspelled), so `output_language_policy_selected` is false and both the tenant policy and the platform step are sent |

Ruled out: context truncation. A marker at the start of a 34,089-token prompt was recalled correctly, so 8 parallel slots do not split the 64K window. The platform default output language is unset, so it resolves to `en` as designed.

### 2.3 Prompt and constraint review
- **Language rule present everywhere.** System `output_language_policy` v1 (seeded at `packages/database/src/prisma/db_main/seed/07b-arcaai-clinical-templates.ts:540`) is a fragment on every summarization agent. The live operating frame and the harness step (`apps/harness/src/harness/temporal/interpreter/output_language.py`) add the platform step when no policy is selected. The pre-summary template says "Write the entire pre-summary in English". `casenote-finalization` (`seed/25-agents.ts:870`) says the note is entirely English and to translate Malayalam.
- **Conflict 1, carry-forward.** The General Medicine running-note body (`seed/07-prompt-template.ts:1771`) says "carry that note forward VERBATIM", and the live operating frame says "Keep everything the running note above already records". A small model resolves "verbatim" against "English" in favour of verbatim (tests T-2).
- **Conflict 2, a gloss is not forbidden.** The System policy never forbids "English term (Malayalam)", which is the dominant failure shape in both production and tests. BCMCH's v5 policy forbids Malayalam script and romanised Malayalam, but not glosses either.
- **Cross-visit propagation.** The pre-summary's input is previous notes, so a contaminated note seeds the next visit.
- **No enforcement.** TASK-1001 wave 4 had a translate-only retry. TASK-1092 lane NL removed it on 2026-10-22 under the owner directive "For English transcription, we accept the Malayalam-mixed text as a model limitation. Do NOT filter any words." Only a count is left (`live-documentation/realtime/script-guard.ts`, live lane only). The harness and job paths have no detection at all.
- Hygiene: 27 ArcaAI department `PromptVersion`s still say "write in the conversation language". They are ENABLED but used by no summary, so they are inert today and a trap later.

## 3. Tests run (synthetic input, no PHI, against the live model on hope-v2-dev)

Rig: `rig/langtest.py`, `rig/langtest2.py`, `rig/langtest3.py` (run inside `hope-postgres-0`, which reaches `hope-lmstudio:1234`; prompts read from the DB, so the tests use the real stored text). Each arm runs 8 transcript variants at temperature 0 unless noted. "Mixed" means any Malayalam character in the output.

| Arm | Mixed | Max % ML chars |
|---|---|---|
| T-1 System GM running note + System policy, clean running note, reasoning off | 1/8 | 4.27 (copied a raw transcript line) |
| T-2 same, running note already carries Malayalam | 3/8, then 3/8 on re-run | 2.49 |
| T-3 same + "FINAL CHECK" tail rule in the user turn | 1/8 | 1.54 |
| T-4 ArcaAI BREN template v3 + ArcaAI policy, clean / dirty, reasoning off | 0/8, 0/8 | 0 |
| T-5 BREN, dirty, reasoning ON | 1/8 | 0.41 |
| T-6 English words in Malayalam letters (ml-en ASR style), GM / BREN / GM+BCMCH policy | 0/24 | 0 |
| **T-7 candidate fix F1** (carry-forward exception + no-gloss / no-Malayalam-letters policy), dirty, plain + transliterated | **0/24** | 0 |
| T-8 translate-only repair pass on every failed output | 5/6 cleaned to 0%; 1 reduced 4.27% → 0.43% | — |
| T-9 pre-summary template, previous notes contain Malayalam, temp 0 and default | 0/4 | 0 |
| T-10 default temperature (BCMCH hematology case), short prompts | 1/8 | 2.0 |

Reading: the prompt fix (T-7) removes the dominant failure, and the repair (T-8) catches most of what is left. Neither alone is a guarantee on a 2B Q4 model, so the plan uses both, plus detection on every path. Sample sizes are small (8 per arm). The rig's numbers are evidence of mechanism, not a rate estimate.

Not tested: a larger model (`gemma-4-e4b-it-qat` is in the bucket but not loaded; loading it shares the GPU with live traffic and needs an owner yes, OD-4), KV cache `q8_0`, and cloud models.

## 4. Open decisions (owner)

| # | Question | Recommendation |
|---|---|---|
| OD-1 | Reinstate a translate-only repair for NOTE output (`RAW_SUMMARY`, `PRE_SUMMARY`, finalized case note), superseding the 2026-10-22 directive for notes only? Transcripts and entity chips stay unfiltered (AC-7). | **Yes.** Without it no prompt reaches 0% on this model (T-1, T-3, T-10). |
| OD-2 | Where does enforcement live? (a) `apps/text`, for any generate request that carries `outputLanguage`, one implementation covering all paths, precedent TASK-1069 R-1; (b) in each of the 3 callers. | **(a)**, with the callers passing the language they already resolve (TASK-1001). |
| OD-3 | When the repair fails, persist and flag, or fail the generation? | **Persist and flag** (a clinician must not lose a note), with the flag visible in the admin console. |
| OD-4 | Evaluate `gemma-4-e4b-it-qat` and/or KV cache `q8_0` as the summary model (needs GPU headroom and a model load)? | Yes, as a measured follow-up using the rig (same arms, N=30), not part of this fix. |
| OD-5 | Re-generate or repair the 22+ already-stored mixed notes? | No. Leave them, and list their ids for clinicians in the closure report. |
| OD-6 | The seeded prompt fix F1 changes CONTENT, which tenants hold as clones. Re-sync the reference set to tenants (`POST /admin/tenants/:id/reference-set/sync`), or leave tenant copies? | Ship it in the SYSTEM set, offer a re-sync per tenant, and fix BCMCH's hematology agent (temperature, maxTokens, fragment key) with the tenant admin. |

### Approval record
2026-11-13, approved by the owner ("Approve all"): OD-1…OD-6 are decided exactly as the Recommendation column says.
- OD-1: the note-output repair comes back. The 2026-10-22 directive (TASK-1092 NL) stands for transcripts and live entity chips, and is superseded for note OUTPUT only.
- OD-2: enforcement lives in `apps/text`.
- OD-3: when the repair fails, the note is persisted and flagged.
- OD-4: the larger model / `q8_0` evaluation is a separate follow-up.
- OD-5: stored notes are not rewritten.
- OD-6: the fix ships in the SYSTEM reference set, with a per-tenant re-sync offered, and BCMCH's hematology agent is fixed with the tenant admin.

## 5. Implementation Plan (Phase 3, approved 2026-11-13)

Approval: 2026-11-13, by the owner ("Approve, start lanes"). The plan below is approved as written, including the OD-6 refinement in §5.1 (code wording on deploy, seeded wording for new tenants, guarded clone migration for unedited tenant copies). The clone migration still runs on dev only after a dry-run and a separate owner yes.

### 5.1 Findings from code mapping that shape the plan
- **Re-sync cannot carry F1 to existing tenants.** `tenant-reference-set.service.ts:352` says re-sync is missing-only: it adds absent rows and never updates a tenant's existing PromptVersions. OD-6 is therefore delivered as follows (refinement for approval at this gate):
  - the CODE-side wording (live operating frame, platform step) reaches every tenant on deploy;
  - the SEEDED wording reaches new tenants;
  - existing tenant CLONES get a guarded content migration that adds a new PromptVersion only where the tenant's latest version is byte-identical to the old seeded text. Tenant-edited copies (BCMCH's policy v5, for example) are left alone and listed.
- **No shared TS text client.** Each caller posts a raw body to `/api/v1/generate`: `live-documentation.service.ts:9597` (`postLiveText`), `summary/summary.service.ts:2071`, `jobs/processors/pre-summary.processor.ts:564`, `agent/agent-invocation.service.ts:857/881`. The new request field is added at each note-writing site, not in a client.
- **apps/text hook point.** The generic place is `api/endpoints/generate.py` right after `content = egress.restore(content)` (`:962`): every provider, real text (PHI re-identified), before stats, cache and return. The reasoning guard is per adapter (`providers/lmstudio.py:226`); this guard is provider-agnostic, so it does not go there.
- **Streams cannot be repaired.** The harness streams only when a trace watches the run (`nodes/core.py:2466`); production finalization used `generate` on 91 of 92 calls. For a stream, the guard runs at the terminal chunk and reports `unresolved` (flag + metric, no rewrite).
- **The flag needs no schema change.** `ContextItem.guardrailStatus` already has `WARNED`, set for generated items by `guardrail-notice/guardrail-generated-item.ts:64`.
- **Unstamped RAW_SUMMARY writers (F6):** `harness/harness-internal.service.ts` (placeholder ~2340, redraft update ~2539, create ~2600), `summary/chain-summary.service.ts:237`, the live final-note write (~`live-documentation.service.ts:11316`), and the `summary.service.ts:1018` edit path. These are to be confirmed RED in the lane.

### 5.2 Frozen contract (all lanes build against this)
- **Request** (`GenerateRequest`, `apps/text/src/text/models/requests.py:374`): new optional typed field `output_language: {"tag": str, "enforce": bool}`. Absent means today's behaviour, byte for byte. Callers set it ONLY on note-writing generations (RAW_SUMMARY, PRE_SUMMARY, case-note finalization, department summaries), with `tag` = the resolved platform output language (`consultation.summary.outputLanguage`, `en` today), sent whether or not a tenant policy fragment is selected. Every tenant policy on dev states English (§2.3); a tenant that wants another language is a follow-up, not silently broken (the tag would simply not be `en`).
- **Response:** `stats.output_language = {"status": "clean"|"repaired"|"unresolved"|"skipped", "indic_chars_before": int, "indic_chars_after": int}`. Callers that persist a note set `guardrailStatus = WARNED` when the status is `unresolved` (OD-3).
- **Guard semantics (Python, one module `text/core/output_language_guard.py`):**
  1. Applies only when `enforce` is true and the tag's primary subtag is a Latin-script language (`en` today).
  2. Count characters in U+0900–U+0DFF. At or below the threshold, the status is `clean`.
  3. Otherwise make ONE translate-only call: same provider and model, temperature 0, reasoning off, fixed instruction (the rig's `REPAIR` text, as a code constant: it is a protocol, not tenant content), max tokens = original output tokens × 1.5.
  4. Accept the repair only if (a) its Indic count is at or below the threshold and (b) every number token of the original (`\d+(?:[.,/]\d+)*`) appears in the repaired text with the same multiplicity. Otherwise keep the ORIGINAL text, with status `unresolved`.
  5. The repair is outside the endpoint's retry loop and counts as its own attempt in `AiInferenceAttempt` (`operation=output_language.repair`).
- **Setting** `consultation.summary.outputLanguageGuard` (`global-kv`, `globalOnly`, `consumedBy: ['text']`, `failMode: 'open-to-default'`): `{enabled: true, maxIndicChars: 0}`. Read by apps/text through `EffectiveConfigClient` (`core/effective_config.py:372`). It is platform-only like `consultation.summary.outputLanguage`, because a tenant states its language through its policy and has no business switching the guard off.
- **Metrics** (`text/core/metrics.py`): `text_output_language_guard_total{provider, model, agent_slug, outcome}` and `text_output_language_indic_chars` (histogram, before repair). Tenant is not a label (cardinality); per-tenant drill-down is through the existing log line, keyed `text.output_language.guard`.

### 5.3 Lanes (disjoint files; worktrees off `dev-2.3`)
| Lane | Owns | Work | Gate ② |
|---|---|---|---|
| **A: text** (`hope-lane-deep`) | `apps/text/**` | request field, guard module, endpoint wiring (non-stream repair; stream terminal check), effective-config accessor, metrics | `pnpm text:test:unit`, `text:lint`, `text:typecheck` |
| **B: gateway TS** (`hope-lane-deep`) | `packages/applications/**` (live-documentation, summary, pre-summary processor, chain-summary, harness-internal, agent-invocation, settings-registry) | descriptor; pass `output_language` at every note site; set `WARNED` on `unresolved`; F1 code wording (operating frame step 2 "verbatim except for language", platform step adds the no-gloss / no-Malayalam-letters sentence); F6 counters | `vitest related` on changed files, `typecheck`, `lint` of `@arcaai/applications` |
| **C: harness** (`hope-lane`) | `apps/harness/**` | `text_client.generate` gains `output_language` (`services/text_client.py:369`, body ~`:650`); `_run_text_generation` passes it for note-writing nodes; Python mirror of the step wording + parity test; `WARNED` handoff via the existing internal persist DTO | `pnpm harness:test:unit`, lint, typecheck, replay-compat (no `workflows.py` change expected) |
| **D: seed content** (`hope-lane`) | `packages/database/src/prisma/db_main/seed/**` + one migration script under `packages/database/scripts/` | F1 wording in the System output-language policy and the General Medicine running-note body; guarded clone migration (dry-run default, lists skipped tenant-edited copies) | seed tests in `packages/database` |
| **Orchestrator** | merges, `hope-v2-deployment` | Grafana panel + alert on `text_output_language_guard_total{outcome="unresolved"}`; run the clone migration on dev (dry-run first, then owner yes); BCMCH hematology agent fix through the tenant admin; gate ③; re-run the rig and the §2.1 audit after deploy | gate ③ |

Merge order: A → C → B → D. `GenerateRequest` uses pydantic's default config (unknown fields are ignored, `requests.py:374`), so a caller that deploys first is harmless. A still merges first so that B and C test against the real field.

### 5.4 Test list (one per AC, lowest layer)
| AC | Test (new) | Layer |
|---|---|---|
| AC-1 | `test_task1181_output_language_guard.py`: Indic output → one repair → clean text, numbers preserved; clean output → no repair call | text unit (fake provider, as in `test_task1069_reasoning_budget_guard.py`) |
| AC-1 | repair that drops or changes a number → original kept, `unresolved` | text unit |
| AC-2 | repair still Indic → original kept, `unresolved`; caller sets `WARNED` | text unit + `*.output-language-guard.task1181.test.ts` (live lane, summary) |
| AC-3 | each note site sends `output_language`; non-note calls (fact ledger, DNA analyst, agent playground) do not | applications unit per site; harness `test_task1181_output_language_passthrough.py` |
| AC-4 | operating-frame step 2 and the platform step carry the new sentences (TS) and the Python mirror matches (parity) | applications unit + harness parity |
| AC-5 | metric increments per outcome; setting `enabled:false` skips the guard (`skipped`) | text unit |
| AC-6 | each previously unstamped RAW_SUMMARY writer stamps the counters | applications unit per writer |
| AC-7 | transcript and chip paths unchanged: existing TASK-1092 NL tests stay green unmodified | existing tests |
| stream | stream terminal check reports `unresolved`, text untouched | text unit |

### 5.5 Test-impact map (grep of changed wording and symbols, primary tree)
| Existing test | Why it changes |
|---|---|
| `packages/database/.../seed/__tests__/output-language-policy.task1001.test.ts`, `system-output-language-policy.task1001.test.ts`, `english-output-instructions.task1001.test.ts` | pin the policy text verbatim; update to the new F1 text |
| `seed/__tests__/task-930-general-medicine-template.test.ts` | pins the GM running-note body ("carry … VERBATIM") |
| `live-documentation/__tests__/live-documentation.operating-frame.task1001.test.ts`, `.task932.test.ts` | pin the frame steps and the platform step wording |
| `summary/__tests__/summary.output-language-override.task1001.test.ts`, `shared/__tests__/bounded-json-repair.test.ts` | contain the step wording |
| `apps/harness/.../test_task1001_default_output_language.py` | TS↔Py parity of the step template |
| `realtime/__tests__/script-guard.task1001.test.ts`, `__tests__/live-documentation.script-guard.task1001.test.ts` | **stay unmodified**: the live lane still makes no translate call of its own; the repair happens in apps/text |
| `apps/stt/tests/unit/streaming/test_task891_language_declaration.py` | untouched (AC-7) |

Stage-③ extras: no DB schema change; no route or authz change (`/generate` gains an optional field, so `apps/text` OpenAPI regenerates if it is checked in); replay-compat for the harness. Gate ③ runs `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]` + `pnpm text:test` + `pnpm harness:test`. Post-deploy evidence: the rig (§3) re-run end-to-end through `/generate` with `output_language` set, and the §2.1 audit on new rows.

### 5.6 Frozen wording and hand-off fields (added at lane start, 2026-11-13)
- **Platform step** (`defaultOutputLanguageInstruction` in TS, `DEFAULT_OUTPUT_LANGUAGE_STEP_TEMPLATE` in Python; byte-identical, parity test): `Write every section value in ${languageName}, whatever language was spoken, regardless of any instruction elsewhere in this prompt to write content in the conversation language. Never put an original-language word in brackets beside its translation, and never copy another script into the note: a drug, dose, test or unit the transcript spells in another script is written in normal ${languageName} spelling and numerals. Keep the section keys and headings exactly as given, in English.`
- **Live operating frame, step 2:** `This is an UPDATE, not a fresh note. Keep everything the running note above already records, extend a section the new transcript adds to, and revise one only where the new transcript contradicts it. Keep its content, not its language: any word it carries that is not English (Malayalam script, romanised Malayalam, or a bracketed gloss) is rewritten as its English meaning.`
- **Seeded GM running-note body:** `carry that note forward VERBATIM` becomes `carry that note forward VERBATIM except for language: any word in it that is not English (Malayalam script, romanised Malayalam, or a bracketed gloss) is replaced by its English meaning` (rig arm `gm_fix`, T-7: 0/24).
- **Seeded System output-language policy:** append `The speech recogniser sometimes writes English words it heard in Malayalam letters (a drug, a dose, a test, a unit). Write those in normal English spelling and numerals, never in Malayalam letters. Never put the original-language word in brackets beside its translation. The finished note contains no Malayalam script at all.`
- **Harness → gateway:** optional `outputLanguageStatus: 'clean' | 'repaired' | 'unresolved' | 'skipped'` on `HarnessDraftRequest` and on any other harness persist DTO that writes RAW_SUMMARY / PRE_SUMMARY; `unresolved` → `guardrailStatus = WARNED`. The gateway DTOs reject unknown fields, so **deploy order is api before harness**.

## 6. Implementation Summary
Merged into `dev-2.3` on 2026-11-13 (target confirmed by the owner). Merge commits: lane A `ef266349c`, lane B `691394baf`, lane D `8409d3387`, orchestrator wording/fixture `0e6bd39cf`, lane C `ba2c030d9`. Lanes ran in parallel (disjoint files), so the merge order became A → B → D → C; nothing depended on the order.

| Lane | What shipped |
|---|---|
| A `apps/text` | `GenerateRequest.output_language`; `core/output_language_guard.py`; one translate-only repair on the provider-side (pseudonymized) text, accepted only if Indic chars ≤ threshold, ASCII number tokens preserved, JSON still parses, and the repair passes the same post-receive guardrail gate; else original + `unresolved`. Repair is its own attempt row (`output_language.repair`), its tokens/bytes/time are billed and timed. Streams: terminal `done` stats only, no rewrite. Setting read via effective config, default `{enabled:true,maxIndicChars:0}`. Metrics `text_output_language_guard_total`, `text_output_language_indic_chars`. |
| B `packages/applications` | descriptor `consultation.summary.outputLanguageGuard`; `output_language` on live note turns (+ JSON repair), pre-summary, pre-summary processor, chain/comprehensive summary; WARNED on `unresolved` (never downgrades); `HarnessDraftRequest.outputLanguageStatus`; F1 wording (platform step, operating-frame step 2); F6 counters on harness create / re-draft / placeholder, chain-summary, `updateSummary`. |
| C `apps/harness` | `text_client` `output_language`; note-writing = graph declares `lane: durable`, cadence `onEnd`/`once`, consultation-bound; NotePlan section + repair calls, one aggregated status to the draft; legacy `generate` activity guarded too; stream keeps `done` stats; Python step mirror. `workflows.py` unchanged. |
| D seed | F1 wording in the GM running-note body and the System/ArcaAI/Global policy (one shared module); `scripts/task-1181-english-only-prompt-migration.ts` (dry-run default, `--apply`, idempotent, skips tenant-edited clones). Not run against any DB. |
| Orchestrator | `@arcaai/workflow-contract` `outputLanguageStep` + `tests/contracts/compose-messages.fixture.json` (text + 8 recomputed sha256 digests). |

Accepted deviations: number tokens match ASCII digits only; a repaired JSON note must still parse; the note-writing signal can include a non-note `once` text node (the guard then finds nothing and does nothing); the legacy `HarnessDocWorkflow` draft is guarded but not WARNED-flagged (needs `workflows.py` + `workflow.patched`); `live-documentation.service.ts:11316` was not a RAW_SUMMARY writer; operating-frame step 2 names "English" literally.

### Gate ③ evidence (merged `dev-2.3`, 2026-11-13)
```
pnpm turbo run build lint typecheck test --filter='...[ef6332dca]' --filter='!@arcaai/ui'
  Tasks: 36 successful, 36 total
  applications 1955 files passed | 1 skipped · api 546 passed | 2 skipped · admin-console 814 passed
  domains 226 passed | 2 skipped · database 154 passed · workflow-contract 82 passed
pnpm text:test     3061 passed, 4 skipped, 16 deselected
pnpm harness:test  5742 passed
pnpm text:lint / harness:lint   All checks passed!
pnpm text:typecheck     1 error  providers/pool.py:651 (pre-existing on ef6332dca, file untouched)
pnpm harness:typecheck  17 errors in 5 files (same count on ef6332dca; none on a changed line)
```
Replay-compat (`-k replay`): 87 passed. AC-7: the TASK-1092 script-guard tests pass unmodified.

### Deploy (2026-11-13)
Argo applies `hope-harness-worker` (wave 4) before `hope-api` (wave 6), so one push would have put the new harness in front of the old gateway. Pushed in two stages instead:

| Stage | Commit pushed | Promotion (hope-v2-deployment `main`) | Argo synced | Live images |
|---|---|---|---|---|
| 1: text guard, gateway, wording | `0e6bd39cf` | `7b99dd98`, `dev-0e6bd39c`, pipeline #1701 | 15:47:16Z, Healthy | api `bb6b2c7e`, text `d5989836` |
| 2: harness, ticket doc | `c319cdcd2` | `f281fd57`, `dev-c319cdcd`, pipeline #1703 | 16:17:43Z, Healthy | api `dd73451c`, harness `1290b1c7`, harness-worker `20b4189d`, text `487b6bac` |

Checks after deploy: the gateway reports `0.0.0-dev-2-3.0e6bd39c`, and later the stage-2 build. The live text pod's `/metrics` registers `text_output_language_guard_total` and `text_output_language_indic_chars`. No samples yet, because no note was written between the deploy and this entry. No `outputLanguageStatus` rejection appears in the gateway logs, and the harness worker logged no errors. Not yet observed: a live guard outcome on a real note. That waits on the rig re-run or the first consultation.

### Observability (2026-11-14, `hope-v2-deployment`, not yet committed)
- Alert `NoteLanguageUnresolved` (`ai_services` group, `base/prometheus/platform.rules.yml`), severity `ticket`, by `agent_slug` and `model`: `increase(...{outcome="unresolved"}[1h]) > 0`, OR a series that exists now and did not exist an hour ago. The second branch is there because `prometheus_client` creates a labelled series on its first `.inc()`, so `increase()` reads 0 for the first unresolved note per agent and model after every text restart. No `for`; it resolves about an hour after the last note.
- Four promtool tests in `alert-rules.test.yml`: born-at-1 after a restart, increment on an existing series, clean/repaired never fire, restart that wiped an older count. RED seen: with only the `increase()` branch the born-at-1 test fails at 35m.
- Platform board (`hope-platform`), AI Services row: "Note language checks by outcome" and "Mixed-language notes by tenant and agent" (Loki, exact counts from `text.output_language.guard`; tenant stays out of PromQL per the `dashboards` gate), and "Malayalam characters per note before repair (p95)" (Prometheus histogram by model). This covers AC-5's per-tenant and per-agent view.
- Gates run locally: `promtool check rules` platform 78 rules SUCCESS, inference 9 SUCCESS; `promtool test rules` alert-rules SUCCESS, inference-rules SUCCESS; `scripts/check-dashboards.py` "9 dashboard(s), 135 panel(s)" OK; gitleaks no leaks; `kustomize build overlays/dev` OK. All four panel and alert queries parse against live Loki and Prometheus on dev; no guard samples exist yet.
- Alertmanager still has no receiver in this estate (`docs/observability-alerting.md` §1), so the alert is visible in Alertmanager and `ALERTS`, and pages nobody.

### Post-deploy checks (2026-11-14)

**Clone migration, dry run.** Read-only SQL in `hope-postgres-0` that applies `decideClone` exactly, comparing the sha256 of each clone's latest PromptVersion with the script's OLD and NEW texts (hashed locally from `MIGRATION_TARGETS`: GM old `2be08f67`/new `ac36f75d`, policy old `d6b6705b`/new `1df814df`). The script itself was not run: it needs a dev DB connection, and the cluster credentials were not pulled. Only ids, versions, lengths and hashes left the pod.

| Template | ADD (+ approved bump) | SKIP | ALREADY-DONE |
|---|---|---|---|
| General Medicine summary | 7: ArcaAI, ArcaAI UAT, BCMCH ×3, Checkpoint E2E, Test | 0 | 0 |
| Output language policy | 5: ArcaAI UAT, BCMCH ×2, Checkpoint E2E, Test (ArcaAI and Global have no clone) | 1: BCMCH `01a17699-5d65…` (tenant-edited, latest v5) | 0 |

- The SYSTEM rows `71000000-…-0004-…0004` and `…0003` still hold the OLD text (v1): the reseed has not run on dev.
- **The migration alone changes nothing a published agent sends.** Published agents serve the text frozen in `compiledConfig`. Active published agents that reference a migrated template, and so need a republish after `--apply`: `general-medicine-summarization` (ArcaAI, ArcaAI UAT, BCMCH ×3, Checkpoint E2E, Test, System) and `casenote-finalization` (ArcaAI UAT, BCMCH ×2 on migrated clones, Checkpoint E2E, Test, System). The GM ones have the old "carry forward VERBATIM" text frozen in.

**BCMCH specialty agents (correction to §2.2).** The "no temperature, no maxTokens" exception is not hematology-only: all 8 active BCMCH specialty agents (`gastro-*`, `general-medicine-new-visit`/`-revisit`, `hematology-*`, `rheumatology-*`) set neither. ArcaAI's equivalents use temperature 0 and maxTokens 8192. The misspelled fragment key `output_langauge_policy` is on `hematology-new-visit-summary` v8 and `gastro-new-visit` v5 (and its v6 draft). They pin BCMCH policy v3 and v5. `general-medicine-new-visit`/`-revisit` pin policy v1, which is byte-identical to the OLD seeded policy. **No BCMCH policy version (v1–v5) forbids a bracketed gloss.** The misspelling currently makes the harness ALSO append the platform English step (`output_language_policy_selected` is false), which carries the F1 sentences since the deploy. So renaming the key alone would remove that step and weaken these two agents. Proposed fix, for the owner and BCMCH's tenant admin:
1. BCMCH policy template `01a17699-5d65…`: new version v6 = v5 + the F1 sentences (transliterated English words in English spelling, never a bracketed gloss, no Malayalam script at all).
2. New version of each of the 8 specialty agents: fragment key `output_language_policy`, pin policy v6, `parameters.generation.temperature: 0`, `maxTokens: 8192`; publish.

**Rig through `/generate`, not run.** `rig/langtest4_build.py` + `rig/langtest4_run.py` are written (24 synthetic jobs: old GM + System policy with a dirty prior, old GM with transliterated English, GM + BCMCH policy v5 at default temperature; `output_language {en, enforce}`, `agent_slug: task-1181-rig`, tenant Test). The jobs built in `hope-postgres-0` (sha256 `8a5ca0b4…`). Running them needs the text pod's own `INTERNAL_ACCESS_TOKEN` (the service answers 401 without it). Staging them in that pod was refused by the session's permission check, so this waits on an owner decision.

**§2.1 audit on new rows: nothing to measure yet.** No `RAW_SUMMARY`, `MODIFIED_SUMMARY` or `PRE_SUMMARY` row has been written since the deploy (newest 2026-11-13 08:16 UTC; checked 2026-11-14 01:31 UTC). Guard metrics and log lines are still empty for the same reason.

**Clone migration applied (2026-11-14, owner yes "Yes, apply", run on the owner's behalf per "you are approve to run options 1").** The reviewed script ran unmodified from this workstation through `kubectl port-forward svc/hope-postgres-rw` over the Rancher proxy (hub memory `cluster-kubectl-via-rancher-proxy`), with the app's `DATABASE_URL` from `hope-secrets` repointed at the forward and never printed. Sequence: dry run (12 ADD, 1 SKIP; it matches the SQL dry run above clone for clone), `--apply` (7 tenant transactions APPLIED, exit 0), dry run again ("0 to add, 12 already done, 1 skipped. Nothing to do."). Independent check in `hope-postgres-0`: all 12 clones at v2, latest text hash = NEW, `approvedVersionNumber` 2, template `content` = latest version, `changeReason` "TASK-1181 F1: English-only wording (guarded clone migration)"; BCMCH policy `01a17699-5d65…` untouched at v5. Port-forward closed afterwards.

### Plan: authored rows and agent republish (2026-11-14, awaiting owner yes)

**Findings (read-only SQL in `hope-postgres-0`, 2026-11-14).** These change the "reseed, then republish 12" step above.
- **There is no reseed for a populated database.** `hope-db-migrate` runs with `RUN_SEED=none`. `out-of-band/hope-db-seed.yaml` no-ops once the SYSTEM tenant exists. `hope-reset.yaml` drops `core`. A forced full seed would overwrite runtime edits on every seeded row, demo passwords included (`91-user.ts`). The seed also upserts PromptVersion v1 by id, so it would rewrite an existing version in place.
- **Five seeded AUTHORED rows still hold the old text** (same md5 `59fd92f5…` for the three policies). The clone migration does not cover them, because they are not clones:

  | Row | Tenant | Active agents pinned to v1 |
  |---|---|---|
  | GM summary `…0004-…0004` | System | `general-medicine-summarization` |
  | Policy `…0004-…0003` | System | System GM + `casenote-finalization`, **and ArcaAI's `general-medicine-summarization`** (see below) |
  | GM summary `…0000-…051` | Global | Global GM |
  | Policy `…0000-…052` | Global | Global GM + casenote |
  | ArcaAI policy `…0001-…033` | ArcaAI | **24**: 22 `arcaai-*-summary-*` specialty agents + `casenote-finalization` |
- **Every active agent pins version 1.** A plain republish would freeze the OLD text again. A published agent is immutable (`assertMutable`). So each republish is: new version (`POST admin/agents/:id/versions`), re-pin the fragment to the new approved version (`PATCH`, `If-Match`), then publish (`POST :id/publish`, activate). The stamp helper only fills absent pins, so the PATCH sets each pin explicitly.
- **ArcaAI's `general-medicine-summarization` binds the SYSTEM policy row** (`…0004-…0003`), not ArcaAI's own `…033`. Content is never read from SYSTEM at runtime, and the frozen `compiledConfig` keeps this out of the runtime path. Even so, it is a publish-time SYSTEM content read. It is pre-existing and not caused by this ticket.
- New tenants are safe with SYSTEM at v2. `cloneFromSystem` copies SYSTEM's approved snapshot as the clone's v1, and the agent clone re-pins to the clone's approved version.

**Step A: give the five authored rows a v2 (code change, git).**
- Extend `scripts/task-1181-english-only-prompt-migration.ts` with an explicit-id target list for the five rows above. Reuse the same `decideClone` rule: the latest version byte-equal to OLD gets ADD v2, the template follows, and the approved pointer bumps; anything else is SKIP. Same dry-run default, the same per-tenant OCC transaction, and idempotent.
- No seed change: fresh databases keep v1 = new text.
- Tests: the decision for an authored row (ADD, ALREADY-DONE, SKIP when edited), plus one test that the five ids are exactly the seeded authored rows. Gate ②.
- Run on dev the same way as the clone migration: port-forward, dry run (expect 5 ADD), owner yes, `--apply`, dry run again, SQL check.
- It writes into the SYSTEM tier, so this is a platform-admin act and needs its own owner yes.

**Step A, progress (2026-11-14).**
- Owner yes for code and dry run: "Yes, start Step A".
- Code: commit `dc58afac6` adds `authoredTemplateIds` + `candidateWhere`, plus 3 tests. RED was 2 failing (`candidateWhere is not a function`); GREEN is 10/10.
- Gate ② green: `vitest related` 10 passed; `tsc --noEmit` clean; eslint 0 errors after prettier.
- Dry run on dev (port-forward route, `DATABASE_URL` never printed): **5 ADD** (System GM `…0004-…0004`, Global GM `…051`, System policy `…0004-…0003`, Global policy `…052`, ArcaAI policy `…033`; each v1 to v2, approved pointer follows). 12 ALREADY-DONE (the applied clones). 1 SKIP (BCMCH `01a17699-5d65…`, tenant-edited v5).
- **APPLIED on dev 2026-11-14** (owner: "Yes, apply"), same route. `APPLIED tenant System: 2 template(s)`, `Global: 2`, `ArcaAI: 1`.
- Dry run after: `summary: 0 to add, 17 already done, 1 skipped` (the BCMCH policy).
- SQL check (`core."PromptVersion"` joined on `promptTemplateId`): each of the 5 templates has v1 kept and v2 added (GM 3228 chars, policy 872 chars), `changeReason` "…seeded authored row", and `approvedVersionNumber = 2`.
- Live agents still pin v1, so nothing serves the new text until Step B.

**Step B: republish 39 active agents (admin API, script in git).** (The first count said 40; the table adds up to 39: 24 ArcaAI + 10 + 1 BCMCH `…5b71` + 2 Global + 2 System.)

| Tenant | Agents | Re-pin |
|---|---|---|
| ArcaAI | 22 `arcaai-*-summary-*`, `casenote-finalization` | policy `…033` 1→2 |
| ArcaAI | `general-medicine-summarization` | clinical_note 1→2; policy: repoint to `…033` v2 (OD-7) |
| ArcaAI UAT, Checkpoint E2E, Test, BCMCH `…ecd3`, BCMCH `…6f3e` | GM + casenote each (10) | clinical_note 1→2, policy 1→2 |
| BCMCH `…5b71` | GM | clinical_note 1→2 only. Its policy (tenant-edited v5) stays with the BCMCH track. Its casenote is untouched |
| Global, System | GM + casenote each (4) | clinical_note 1→2, policy 1→2 (after Step A) |

- Script `scripts/task-1181-republish-agents.ts`. It is dry-run by default and prints the plan above from live reads.
- With `--apply` it runs the three calls per agent through the real gateway, under a super-admin JWT. The owner signs in and exports the token; it is never printed or stored.
- Publish runs the normal validation gates. A blocked agent is reported and left as a DRAFT; the rest go on.
- Rollback per agent: `POST :id/activate` on the previous version.
- Check after the run: every active agent's `compiledConfig` contains the F1 sentence and none contains "carry that note forward VERBATIM." without the language clause. Then run the rig and the §2.1 audit on fresh notes.
- Excluded (BCMCH track, needs BCMCH's tenant admin): BCMCH's 8 specialty agents and BCMCH policy v6.
- **System agents are not written directly.** `assertManagesAgentsIn` refuses SYSTEM as a target. The script runs `POST admin/agents/promote-to-system` (tenant-less super-admin context) for each System slug after its Global source is republished. Promote re-binds Global's `…051`/`…052` to their SYSTEM copies (`sourceTemplateId` = the Global ids, checked in SQL), pins the copies' approved v2, then publishes and activates.

**Step B, progress (2026-11-14).**
- Code: `scripts/task-1181-republish-agents.ts` + `scripts/__tests__/task-1181-republish-agents.test.ts`.
  - It plans from DB reads and writes only through the admin API. A fragment is re-pinned only when its template's approved version holds the new text byte for byte, so the BCMCH policy track stays out by itself. OD-7 is the `REPOINTS` entry, scoped to ArcaAI.
  - Before each write it re-reads the agent through the API (a changed agent is skipped). It re-plans the new draft and requires the same changes. A refused publish leaves the draft as a DRAFT. A System promote is skipped if its Global source failed.
- RED: `Cannot find module '../task-1181-republish-agents'`. GREEN: 12/12.
- Gate ②: `vitest related` 12 passed; both TASK-1181 test files 22 passed; `tsc` clean (temporary config, since `scripts/` is outside the package `include`); eslint 0; prettier clean.
- Dry run on dev (port-forward route): **37 REPUBLISH, 2 PROMOTE (System GM + casenote), 103 active agents unchanged.** The list matches the table above. ArcaAI GM shows `output_language_policy: …0004-…0003 v1 -> …0001-…033 v2 (OD-7 repoint)`.
- **APPLIED on dev 2026-11-14** (owner: "Yes, apply").
  - The owner ran it in their own terminal: port-forwards to `hope-postgres-rw` and `hope-api`, with the token or login read silently. The token never reached the agent or the log.
  - Result: 37 `PUBLISHED`, 2 `PROMOTED` (System casenote + GM, both v2), 0 failed, exit 0.
  - Full log, with every new id and the rollback list: `rig/stepB-apply-2026-11-14.txt` (no secrets; grep for bearer/token/password = 0).
  - Some ArcaAI agents came out at v3/v5 because their lineages already held unpublished versions (`findMaxVersionNumber` + 1).
- Dry run after: `summary: 0 to republish, 0 to promote into SYSTEM, 142 active agent(s) unchanged`.
- SQL check on active published agents with these fragments, per tenant:
  - `compiledConfig` holds the policy sentence ("The finished note contains no Malayalam script at all.") on every agent, except BCMCH `…5b71` (0 of 10, its edited policy, the BCMCH track).
  - The GM clause "VERBATIM except for language" is on the GM agent of every tenant.
  - The old clause "carry that note forward VERBATIM." is on 0 agents.
- Bindings:
  - System GM/casenote v2 bind the SYSTEM rows `…0004-…0004` / `…0004-…0003` at v2, so promote forked no template (still 2 SYSTEM rows with a Global source).
  - ArcaAI GM v2 binds `…0001-…033` v2 (OD-7).
  - No DRAFT/VALIDATED agent was left from the run.
- Fix after the run: the PROMOTED log line read `out.id`; the response field is `agentId` (cosmetic, tests 12/12).

**OD-7: ArcaAI GM policy binding — DECIDED 2026-11-14 (owner: "Yes, repoint it").**
- Repoint ArcaAI's `general-medicine-summarization` policy fragment to ArcaAI's own policy `…033` v2. The text is identical, and it removes the SYSTEM read.
- Rejected alternative: keep the SYSTEM binding and pin `…0004-…0003` v2.

**Pushes and observability (2026-11-14, owner: "push the hope-v2 commits, finish all open items").**
- hope-v2 `dev-2.3` pushed (`c319cdcd2..dccc99542`). Pipeline #1705 green; `promote(dev): dev-dccc9954` (#1143); API, text and LM Studio pods rolled and Ready.
- `hope-v2-deployment` `f92b291`: the alert and panels. Before the push: promtool `SUCCESS`, `platform.json` valid, `kubectl kustomize overlays/dev` clean. Deployment CI #1706 green; Argo `Synced`/`Healthy` at `f92b291`.
- Prometheus has loaded `NoteLanguageUnresolved` (group `ai_services`, health ok, state normal).

**§2.1 audit: still nothing to measure.** The newest `RAW_SUMMARY`/`MODIFIED_SUMMARY`/`PRE_SUMMARY` row is still 2026-11-13 08:16 UTC (checked 2026-11-14 05:33 UTC). It needs clinicians to write notes.

**Rig batch 4 (owner yes 2026-11-14: use the text pod's own service token).**
- Two arms added with the live v2 prompts (`new_gm_dirty`, `new_gm_translit`). The `old_*` arms keep v1 on purpose, to test the guard as the safety net. Model is a run parameter. N=30 per arm, 150 jobs, synthetic transcripts, tenant Global, `agent_slug` `task-1181-rig`.
- First run: 150/150 HTTP 503 "No provider connection resolved". `/generate` never resolves a connection itself: the gateway injects `provider_overrides` per request. The rig now sends the one the gateway builds from the SYSTEM `lm-studio` row (`http://hope-lmstudio:1234/v1`, keyless-local placeholder, `funding: platform`). It also records note length so an empty reply cannot pass as clean.
- **gemma-4-e2b (q4_0 KV, the live model), 229 s, 0 errors:**

  | Arm | Malayalam before guard | Repaired | Delivered mixed |
  |---|---|---|---|
  | `new_gm_dirty` (v2) | **0 / 30** | 0 | 0 |
  | `new_gm_translit` (v2) | 0 / 30 | 0 | 0 |
  | `old_gm_dirty` (v1) | 19 / 30 | 19 | 0 |
  | `old_gm_translit` (v1) | 0 / 30 | 0 | 0 |
  | `bcmch_pol5_dirty` | 8 / 30 | 8 | 0 |

  - The prompt fix removes carry-forward Malayalam on this model: 19/30 → 0/30. The guard repaired 27/27, with 0 unresolved. Transliterated English words did not trigger mixed output on either version.
  - One v2 note was 185 characters (a short running-note update, not empty).
  - Raw result: `rig/rig4-e2b-2026-11-14.json`.

**OD-4: gemma-4-e4b with q8_0 KV (owner yes 2026-11-14; owner chose gpu1 and asked to unload e2b first).**
- e4b serving profile written through the admin API: `contextLength 16384, parallel 4, flashAttention true, kvCacheQuant q8_0/q8_0` (AiModel `…0023` v1 → v2, checked in SQL). A profile allows an on-demand load; the boot plan (`lmStudioServing.preload`) is unchanged.
- Through `admin/model-residency`: e2b unloaded (live-path reason, never forced), then e4b previewed on gpu1 (fits, 3.2 GiB above headroom) and loaded: `loaded@gpu1`, LM Studio reports context 16384, GPU1 9.6/16 GiB. The KV quant comes from the profile; the read-back of the loaded config timed out, so q8_0 is not confirmed on the loaded model.
- While e2b is unloaded, the text service's `ensure` reloads it on the first live call that needs it.
- **Rig batch 4 on gemma-4-e4b (same 150 jobs), 344 s, 0 errors**, with e2b for comparison:

  | Arm | e2b q4_0 KV (live) | e4b q8_0 KV |
  |---|---|---|
  | `new_gm_dirty` (v2) | 0 / 30 | **0 / 30** |
  | `new_gm_translit` (v2) | 0 / 30 | 0 / 30 |
  | `old_gm_dirty` (v1) | 19 / 30 (all repaired) | 30 / 30 (all repaired) |
  | `old_gm_translit` (v1) | 0 / 30 | 0 / 30 |
  | `bcmch_pol5_dirty` | 8 / 30 (all repaired) | 3 / 30 (all repaired) |
  | Delivered mixed | 0 / 150 | 0 / 150 |
  | Shortest note | 185 chars | 344 chars |

  - Counts are notes with Malayalam before the guard. Raw: `rig/rig4-e4b-2026-11-14.json`.
- **OD-4 finding:** with the v2 prompts both models write 0/30 mixed notes, so this rig gives no reason to switch.
  - e4b follows the OLD "carry VERBATIM" instruction even more faithfully (30/30): the cause was the prompt, not the model's size.
  - e4b mixes less under BCMCH's edited policy (3 vs 8 of 30). It writes longer notes and ran ~1.5x slower here.
  - Confound: e4b ran with q8_0 KV, parallel 4 and 16k context; e2b with q4_0, parallel 8 and 64k. The rig cannot separate the model from the KV setting.
  - Recommendation: keep e2b; reconsider e4b only if the §2.1 audit on real notes shows mixing.
- **Restored 2026-11-14:** e4b unloaded and e2b loaded back on gpu1 through `admin/model-residency`. `lms ps` shows `gemma-4-e2b-it-qat` at context 65536, parallel 8, beside `granite-guardian-4.1-8b`; GPU1 8,313 MiB, the same as before the evaluation.
  - e4b keeps its serving profile (AiModel v2: q8_0 KV, 16k, parallel 4). It is an on-demand profile only, not in the boot plan, and no agent uses e4b.
- Runner gap found on the restore: an idle port-forward through the Rancher proxy closes in under 30 minutes, so read credentials before opening the forward.
- Runner bugs found on the way, none of which wrote anything:
  - The `If-Match` header was split by an unquoted shell expansion.
  - `UpdateModelRequest` needs `expectedVersion` in the BODY: validation runs before the header fold.
  - A second runner borrowed the first runner's port-forward and lost it mid-run.

### Still to do
- BCMCH: policy v6 plus 8 specialty agents (key, temperature 0, maxTokens 8192), proposed in §6 Post-deploy; needs owner yes and BCMCH's tenant admin.
- §2.1 audit on new rows: re-run once notes are written after the deploy.

## 7. Change History
- 2026-11-13: ticket opened. Audit, model/config/prompt review and 142 test generations recorded (§2–§3).
- 2026-11-13: owner approved OD-1…OD-6. Phase 3 plan written (§5): frozen contract, 4 lanes, test list, test-impact map; OD-6 refined because reference-set re-sync is missing-only.
- 2026-11-13: owner approved the Phase 3 plan; lanes started (worktrees `../hope-v2-task-1181-{a,b,c,d}`).
- 2026-11-13: lanes A–D merged into `dev-2.3`, shared workflow-contract wording + fixture updated, gate ③ green (§6). Not pushed.
- 2026-11-13: pushed and deployed to hope-v2-dev in two stages so the gateway lands before the harness (§6 Deploy). Both Argo syncs Healthy.
- 2026-11-14: `NoteLanguageUnresolved` alert, 4 promtool tests and 3 Platform-board panels written in `hope-v2-deployment`; all gates green locally; not committed (§6 Observability).
- 2026-11-14: clone-migration dry run on dev (12 ADD, 1 SKIP; first reported as 13, a counting slip), published-agent republish list, BCMCH specialty-agent findings and fix proposal, rig batch 4 written but not run, no post-deploy notes to audit (§6 Post-deploy).
- 2026-11-14: clone migration applied on dev (12 clones, verified idempotent and by hash); reseed and republish pending (§6).
- 2026-11-14: reseed/republish planned (§6 Plan). Findings: there is no reseed path for a populated DB, five authored seeded rows still hold the old text (ArcaAI's own policy feeds 24 agents), and every agent pins v1. The republish count rises from 12 to 40. Steps A and B and OD-7 await the owner.
- 2026-11-14: pushed dev-2.3 and the alert/panels (both synced, alert live); rig batch 4 run on e2b and, for OD-4, on e4b q8_0 on gpu1 (e2b unloaded first, restored after). With the v2 prompts both models write 0/30 mixed notes; 0/300 delivered mixed; keep e2b (§6).
- 2026-11-16: **Step B regression found on dev.** Workflow publish freezes each `core.agent` pin into `compiledConfig`, and the realtime lane refuses a pin that is not the active version (`AGENT_VERSION_DRIFT`, `live-documentation.service.ts` `resolveRealtimeAgentView`). Step B republished agents but not the workflows that pin them, so since 2026-11-16 11:27 every live flush in tenant `01a17699-5b71…` failed before the LLM call (`LLM_CALL flush` ERROR 0 ms, `degradeReason=generation_failed`): gastro-new-visit v1→v6 (271), general-medicine-new-visit v1→v6 (29), general-medicine-revisit v1→v5 (56), gastro-revisit v1→v5 (2), counts from Loki over 3 days. Owner chose "re-pin graphs + script". The script gained phase 2 (`planWorkflow` + `repinWorkflows`): every ACTIVE PUBLISHED workflow whose frozen pins are behind the tenant's active agent version is republished (draft, explicit authored pins moved, publish + activate); SYSTEM rows are reported MANUAL (promote from Global). 4 new unit tests seen RED then GREEN (16/16); eslint clean. NOT yet run on dev: needs the owner's port-forward + super-admin token, as for Step B. Open question for later: the harness keeps serving a pinned PUBLISHED/DEPRECATED agent version, but the realtime lane refuses any non-active pin, so the two lanes disagree on what a pin means.
- 2026-11-17: **Phase 2 applied on dev** (tenant `01a17699-5b71…`, owner "Yes, all 4"). Fix found on the way: `main()` disconnected the singleton Prisma client before phase 2 ("Connection terminated due to connection timeout"); the disconnect was removed. Republished and activated: `bcmch_gastro_consulatation` v3 `01a1e9a6-f5ef-77b1-a9ef-9e9b50026cac`, `bcmch_gen_consultation` v2 `01a1e9a6-fad2-7dfc-9f7c-381d58ca1378`, `bcmch_heme_consultation` v6 `01a1e9a6-fde1-73d0-8b33-0d2cb112d096`, `bcmch_rheum_consultation` v3 `01a1e9a7-018e-79c1-9f55-f1fe38f470b6`. Rollback = `POST /admin/workflow-definitions/<old id>/activate` on `01a1c38f-8268…`, `01a1bf08-b451…`, `01a1865d-4348…`, `01a1b0c1-6853…`. Verified: a fresh dry run reports `workflows: 0 to republish`, and every `Realtime lane node degraded` line in Loki predates the publish. A post-fix live consultation has not been observed yet. Script changes are uncommitted.
- 2026-11-17: Phase 2 committed as `e4ad6e795` on `dev-2.3`, not yet pushed. The structural fix for the regression is TASK-1182 Phase A (`d7fe1559b`): the realtime lane now runs a pinned published or deprecated agent version, as the harness does, so a future agent republish no longer breaks live flushes. Phase 2 of this script stays useful for moving workflows onto the newly republished prompts. Still open here: the §2.1 audit once real notes exist, and BCMCH policy v6 with the 8 specialty agents (needs a BCMCH tenant admin).
- 2026-11-18: **`rheumatology-revisit` v3 `prompt_variable_unresolved: context.dna_redaction_rules_text`: investigated, read-only. Root cause is tenant prompt content, not code.** No code change. No DB or cluster writes.
  - **Evidence.** Loki `{k8s_container_name="api"} |= "Realtime lane node degraded"` (`LiveDocumentationService`, tenant BCMCH `01a17699-5b71…`): 4 lines in 2 days, 2 consultations. `rheumatology-revisit` (node `n_summary_revisit`, consultation `2212cc3125c2`) at 2026-11-17 ~16:04Z, build `dccc9954`. `general-medicine-new-visit` (`n_summary_new`, `2795f7f948e8`) at 2026-11-18 04:37Z, build `9bdf3af1`. The second is after LM Studio recovered at 04:04Z. The error is raised while rendering the prompt (`composeLiveMessages`, `live-documentation.service.ts:646-660`), before any model call, so it is not caused by the outage. Older lines for the same agents were `AGENT_VERSION_DRIFT` ("pinned to v1 but the active published version is v3"). The phase-2 workflow re-pin (2026-11-17) cleared that error and exposed this one.
  - **Why it fails.** BCMCH's own `clinical_note` templates write `Clinician's redaction guidance: {{context.dna_redaction_rules_text}}` with **no `default("")`**, in every version of all 8 templates. The realtime lane never binds the DNA texts, by design: `packages/workflow-contract/src/platform-context-variables.ts:14-15,33-34`, and `realtimeRunContext` (`live-documentation.service.ts:6345`) builds only the nine pre-summary names. The durable handoff adds the variable only when the doctor has rules and the gate allows it (`live-documentation.service.ts:11299,11338`; "ABSENT, never `[]`"). The grammar fails an undefaulted miss by name (`packages/workflow-contract/src/template.ts:346,415`). OD-10's optional fill applies to bare names only, never to a `context.*` path (`prompt-scope.ts`). So on the realtime lane the binding fails on every flush, whatever rules the doctor has. On the durable lane it also fails whenever the doctor has no rules or the redaction gate is off. Seeded prompts use `{{context.dna_redaction_rules_text | default("")}}` (`seed/25-agents.ts:875`, pinned by `task-1034-finalizer-dna-rules.test.ts`). Publish accepted the binding and recorded it in `compiledConfig.requiredVariables`.
  - **Affected.** Tenant BCMCH `01a17699-5b71…` only. No other tenant's active agent binds a DNA text without a default. 8 active agents: `gastro-new-visit` v6, `gastro-revisit` v5, `general-medicine-new-visit` v6, `general-medicine-revisit` v5, `hematology-new-visit-summary` v8, `hematology-revisit` v7, `rheumatology-new-visit` v4, `rheumatology-revisit` v3. They sit in 4 active workflows. Degrades seen so far: `rheumatology-revisit` and `general-medicine-new-visit`. The other 6 fail the same way on their first realtime flush. The other undefaulted `context.*` names in these prompts (`safe_*`, `formatted_*`, `current_department`, `language_name`, `visit_type`) are always bound on the realtime lane, so only this one fails.
  - **Proposed fix (BCMCH tenant content; needs owner approval and a BCMCH tenant admin or super-admin token; `X-Tenant-Id: 01a17699-5b71-7087-83b1-2bb420751449` on every call).** For each row of the table:
    1. `PATCH /admin/prompt-templates/<tpl>` with `If-Match: "<tpl _version>"` and body `{ "content": <current content with {{context.dna_redaction_rules_text}} replaced by {{context.dna_redaction_rules_text | default("")}}>, "changeReason": "TASK-1181: default the DNA redaction rules binding; the realtime lane never binds it" }`. This writes a new PromptVersion (max + 1).
    2. `POST /admin/prompt-templates/<tpl>/approve` with `If-Match` set to the `_version` the PATCH returned.
    3. `POST /admin/agents/<agent>/versions` with body `{}`, then `PATCH /admin/agents/<draft>` (`If-Match` = draft `version`) to set fragment `clinical_note.promptVersionNumber` to the approved version, then `POST /admin/agents/<draft>/publish` with body `{ "activate": true }`.
    4. Then, once per workflow: `POST /admin/workflow-definitions/<wf>/draft` with body `{}`, `PATCH` the graph so each `agentRef.versionNumber` names the new agent version (`If-Match`), then `POST /admin/workflow-definitions/<draft>/publish` with body `{ "activate": true }`. Since TASK-1182 Phase A the realtime lane runs the PINNED version, so skipping this step leaves the degrade in place.
    5. Check: no BCMCH active agent's `compiledConfig` contains `{{context.dna_redaction_rules_text}}` without the filter, and new `Realtime lane node degraded` lines stop. Rollback: `POST /admin/agents/<old agent id>/activate` and `POST /admin/workflow-definitions/<old wf id>/activate`.

    | Agent (active id, `_version`) | Template `clinical_note` (id, `_version`, pinned v) | Workflow (id) |
    |---|---|---|
    | `gastro-new-visit` v6 `01a1d3f4-3862-73eb-823b-19c65ea8763e` (1) | `01a1c384-7ab0-7ced-9757-ad75640fe0a6` (6, v3) | `bcmch_gastro_consulatation` v3 `01a1e9a6-f5ef-77b1-a9ef-9e9b50026cac` |
    | `gastro-revisit` v5 `01a1c9dd-1855-70c4-b4a2-313fb9c6aeda` (2) | `01a1c384-f793-765a-abb3-23dc95dce0b4` (5, v3) | same |
    | `general-medicine-new-visit` v6 `01a1ca56-32f9-77a1-9944-c7c4d17dcfdf` (2) | `01a1a58b-b193-7457-a96b-d03456713562` (8, v5) | `bcmch_gen_consultation` v2 `01a1e9a6-fad2-7dfc-9f7c-381d58ca1378` |
    | `general-medicine-revisit` v5 `01a1ca56-aaeb-7db4-9dfc-98d24fed324c` (2) | `01a1a58c-7580-70fb-a0eb-46820d152800` (8, v5) | same |
    | `hematology-new-visit-summary` v8 `01a1c9db-a502-7961-9de2-ab2cf284b13c` (2) | `01a1a0e6-8ba4-711d-8882-d14b02eb9ec0` (7, v5) | `bcmch_heme_consultation` v6 `01a1e9a6-fde1-73d0-8b33-0d2cb112d096` |
    | `hematology-revisit` v7 `01a1c9da-ff83-7b36-a423-5b9217cbcaea` (2) | `01a1a0e9-d428-77d3-842a-788c902c59b7` (6, v5) | same |
    | `rheumatology-new-visit` v4 `01a1c9d9-6f28-7073-b184-b13da76cba23` (2) | `01a1a582-2fdd-755a-b9fc-750432151501` (7, v5) | `bcmch_rheum_consultation` v3 `01a1e9a7-018e-79c1-9f55-f1fe38f470b6` |
    | `rheumatology-revisit` v3 `01a1c9da-796e-7651-89f7-275996b4385b` (2) | `01a1a583-e101-7ff6-b3ca-bf4e6ee44d17` (6, v5) | same |

    The `_version` values were read on 2026-11-18 and must be re-read before writing. This can be combined with the BCMCH policy v6 and 8-specialty-agent track that is already open (§6 Step B, excluded rows), so each agent is republished once.
  - **Not changed, for a later owner decision.** (a) Publish could warn when a prompt binds a platform variable that some lane never binds (`PLATFORM_CONTEXT_VARIABLES` knows which ones) and that binding has no `default("")`. That would have caught this at publish time. It changes the publish contract, so it needs an owner decision. (b) The realtime node's `dna: {enabled, style}` config is not read by the realtime lane, so even after this fix a live flush carries no redaction guidance. The deterministic `apply_redaction` at durable finalize still applies the rules.
- 2026-11-18: **Addendum to the entry above: pinned version against active version.** The question was whether a stale pin (`bcmch_gen_consultation` v1 → `general-medicine-new-visit` v1) is what surfaced the degrade. It is not. The ACTIVE workflow is `bcmch_gen_consultation` v2 `01a1e9a6-fad2…`, published 2026-11-17 13:16Z. It pins `general-medicine-new-visit` v6 and `general-medicine-revisit` v5. v1 `01a1bf08-b451…`, which pinned both at v1, is no longer active. Every PUBLISHED version of the 8 BCMCH specialty agents binds `{{context.dna_redaction_rules_text}}` without a default: `gastro-new-visit` v1–v6, `gastro-revisit` v1–v5, `general-medicine-new-visit` v1, v3–v6 (there is no v2 with a compiled config), `general-medicine-revisit` v1–v5, `hematology-new-visit-summary` v1–v8, `hematology-revisit` v1–v7, `rheumatology-new-visit` v1–v4, `rheumatology-revisit` v1–v3. None of their published versions lacks it. The only other BCMCH agent that names the variable is `casenote-finalization` v1, and it carries the default. So the pinned version and the active version fail the same way. Phase A only made the failure visible: before it, a pin that was behind the active version was refused with `AGENT_VERSION_DRIFT`, which hid this error. The fix proposed above (default the template binding, republish, re-pin) is unchanged.
- 2026-11-18: owner decision OD-13 (option 3): the realtime lane will supply the clinician's DNA texts. Plan in §8. No code yet; it awaits owner approval.
- 2026-11-18: owner answered Q1–Q6 (OD-14…OD-19, §8 Approval). Q5 egress check passed. Implemented TDD on `agent/task-1181-rheum-dna-var-202e1f`: the realtime lane binds both DNA texts and both lanes bind `''` when absent. Gate ② green (§8 Implementation summary). Not merged, not pushed; gate ③ pending.
- 2026-11-18: OD-20: the DNA load cap is now the governed setting `consultation.realtime.dnaLoadCapMs` (tenant → SYSTEM, default 2000, 1–10 000 ms), read once per consultation. Gate ② green. Not merged, not pushed.

- 2026-11-18 — Realtime DNA texts (§8, OD-13…OD-20) merged into `dev-2.3` as `b6a6a0ced`; gate ③ green (30/30). Not pushed.

- 2026-11-18: §2.1 audit on post-fix rows (read-only, no decrypt). 120 notes in 43 consultations, all BCMCH, from harness `case-notes-pre-summary` (90) and `casenote-finalization` (30): 0 mixed (≥1%) against 3.3% before, 1 borderline (WARNED, guard `unresolved`). `NoteLanguageUnresolved` fired once, 2026-11-16 17:34–18:30Z. LM Studio served throughout 11-16/17, so those rows count. Not conclusive overall: the live lane and the other tenants have no post-fix notes. Re-run on or after 2026-11-25 (§2.1 Audit 2026-11-18).

## 8. Realtime DNA texts (owner decision 2026-11-18)

### Summary
The realtime lane will load the clinician's DNA texts once per consultation, through the same tier chain and gates the durable handoff uses, and publish them under `trigger.context` (`dna_style_text`, `dna_redaction_rules_text`). This is Major: it is a PHI flag and changes the documented lane contract. Status: **plan, awaiting owner approval**. One decision blocks it, Q1: what to publish when a text is absent. With "absent" as the handoff does today, the 8 BCMCH agents still degrade for every doctor who has no rules.

### Decision
- **OD-13 (2026-11-18, owner, relayed by session "LLM_CALL flush errors"):** the owner chose option 3. The realtime lane supplies the clinician's real DNA texts, gated the way the durable handoff gates them. Rejected: option 1, a `| default("")` fix to the BCMCH content alone; option 2, rendering the variable empty on the realtime lane. The content fix in §7 (2026-11-18) is not applied unless the owner asks for it separately.

### Current state (file:line)
- **Lane contract.** `packages/workflow-contract/src/platform-context-variables.ts:11-17,33-34` states the realtime lane binds the nine pre-summary names and "no DNA texts". The handoff overlays the DNA texts, each behind its own gate.
- **Handoff entry.** `resolveHandoffContext` (`live-documentation.service.ts:11187-11190`) merges `handoffClinicalContext` with `resolveHandoffDnaContext` (`:11266`).
- **Chain path (current).** Used when `writingStyles` is wired. `resolveHandoffDnaContextThroughChain` (`:11319-11350`) calls `resolveWritingStyleThroughChain` (`workflow-dispatch/refinalize-start-context.ts:69-84`). That resolves the gates with `writingStyleGatesOf` over tenant, department and doctor (`:76-80`), resolves the profile through the tier chain (doctor+department → doctor → department house style → tenant house style; `:81`), and loads that profile's rules (`:82`, `loadProfileRules`, fail-safe `[]`). It returns `dna_style_text` (+ `dna_style_id` for a doctor report only, `dnaStyleReportIdOf` `:87-90`), and `dna_redaction_rules` + `dna_redaction_rules_text` (`renderDnaRedactionRulesText`) only when rules exist (`:11338`). An error returns `{}` and logs `error.name` only (`:11340-11346`).
- **Legacy path.** `:11268-11310`. Two gates, `resolveEffectiveDnaStyleEnabled` and `resolveEffectiveDnaRedactionEnabled` (`:11275-11280`); one report read and one decrypt (`:11283-11286`); rules validated by `readHandoffRedactionRules` (`:11362`). Absent, never `[]` (`:11295-11299`). An error returns `{}` but logs `error.message` (`:11301-11306`).
- **Realtime run context.** `realtimeRunContext(session)` (`:6347-6400`) is built ONCE per flush (`:4990`; also `:3174` for branch handles). It returns `{ trigger: { ...context, context }, vars: {}, nodes: {} }` (`:6398`). Start-time memoisation exists: `session.carryContextPromise` (`:1651`) is set at start from the consultation row (`:3334`), awaited per flush (`:6351`), never rejects. `resolveClientContext` (`:6455`) is memoised per session the same way.
- **Render.** `livePromptScope` (`:534-552`) unwraps the context and `composeLiveMessages` (`:646-672`) throws `prompt_variable_unresolved` by path.
- **Already correct downstream.** Guardrail's medical judge already skips `context_dna_redaction_rules_text` and `trigger_context_dna_redaction_rules_text` (`apps/guardrail/src/guardrail/core/policy.py:111`; `test_task1047_medical_windows.py:343-345`). The context schema describes the value as "empty when the redaction gate is off or none are authored" (`seed/07e-consultation-note-context-schema.ts:177-181`).

### Acceptance criteria
- **AC-1.** Given a realtime session whose doctor resolves to a profile with style text and rules, and both gates on, when a flush builds its run context, then `trigger.context.dna_style_text` and `trigger.context.dna_redaction_rules_text` equal what the handoff would publish for the same consultation. Both are also present flat on `trigger`, per BUG-1149.
- **AC-2.** Given the redaction gate off (tenant, department or doctor), when a flush runs, then no redaction text is published, and the style is still published if its own gate is on. The reverse also holds.
- **AC-3.** Given N flushes in one consultation, then the DNA chain is resolved at most once: one gate read and one profile read per session, shared by racing flushes.
- **AC-4.** Given the chain throws (gate read, decrypt, profile read), when a flush runs, then the flush proceeds with the absent-state behaviour chosen in Q1. The warning log carries ids and `error.name` only, never rule or style text.
- **AC-5.** Given `rheumatology-revisit` v3 (prompt `{{context.dna_redaction_rules_text}}`, no default), when the doctor has rules, then the node renders and does not degrade. When the doctor has none, then the node follows the Q1 choice.
- **AC-6.** Given a cloud candidate in the chain, then the DNA text reaches it under the same PHI egress handling as the other PHI context names (`safe_*`, `formatted_*`). This must be verified in Phase 2, not assumed.
- **AC-7.** Given the platform registry, then `dna_style_text` and `dna_redaction_rules_text` are documented as bound on all lanes, and the admin console's template lint still reads them.

### Gates (per text, identical to the handoff)
- **Style:** `resolveEffectiveDnaStyleEnabled` over (tenant, department, doctor). On the chain path it is folded into `writingStyleGatesOf`.
- **Redaction:** `resolveEffectiveDnaRedactionEnabled`, same subject.
- Rule: call the SAME function the handoff calls (`resolveWritingStyleThroughChain`, or the legacy pair when `writingStyles` is unwired), so the two lanes cannot drift. Refactor: extract the body of `resolveHandoffDnaContext*` into one private `resolveDnaContext(consultation)` used by both the handoff and the realtime start.

### PHI handling
- `dna_redaction_rules_text` is `PHI` (`platform-context-variables.ts:43`); `dna_style_text` is `NON_PHI`.
- Memory only, on the `LiveSession` object (a new `dnaContextPromise`, like `carryContextPromise`). It dies with the session. No Redis, no process-wide cache, so there is no key to get wrong: the session itself is the tenant + doctor + consultation key.
- The run-context stats and degrade snapshots (`publishSessionStats`, `:11540-11570`) do not include run-context values. A test must keep it that way.
- Logs carry ids and `error.name` only. The legacy path's `error.message` (`:11305`) is changed to `error.name` in the shared helper, since a decrypt or validation message can quote input.
- Errors never quote the text. `prompt_variable_unresolved` names the path only (`template.ts:112-125`).

### Latency budget
- Load once per consultation, at session start, off the consultation row already read at `:3320-3334`, in parallel with `loadCarryContext`. Do not re-resolve per flush. A gate change mid-consultation then takes effect at the next consultation, as for carry context.
- Per flush, after the first: +0 ms beyond awaiting a settled promise.
- First flush: waits for the start-time promise. Budget p95 ≤ 300 ms for two gate reads, one profile read, one Transit decrypt and one rules read. If the promise is still pending at the first flush past 2 s, the flush proceeds as if absent and later flushes pick the value up (Q4).
- Measure on dev with the existing `LLM_CALL flush` timing. No speculative tuning.

### Failure behaviour (recommendation)
- **Gate off or nothing authored:** not a failure. Publish per the Q1 decision.
- **Load error:** render as absent (fail-safe), as the handoff does, with an ids-only warning and a counter. The deterministic `apply_redaction` at durable finalize stays the guarantee that rules are enforced in the signed note. The realtime text is only guidance for the live draft. Failing closed would remove the live note for a governance-read error that the final note survives anyway.

### Test list (one per AC, lowest layer; seen RED first)
- `live-documentation.realtime-dna.task1181.test.ts` (new; `@arcaai/applications`):
  - T1 / AC-1: chain wired, both gates on → both keys present, flat and nested, equal to the handoff's output for the same fixture.
  - T2 / AC-2: redaction gate off → no redaction key, style present; and the reverse.
  - T3 / AC-3: three flushes, two racing → chain called once.
  - T4 / AC-4: chain throws → flush proceeds; the log payload has no text (assert on the captured logger call).
  - T5 / AC-5: compose an undefaulted `{{context.dna_redaction_rules_text}}` instruction against the run scope → renders when rules exist; Q1 behaviour when none.
  - T6: the stats snapshot carries no DNA value.
- `platform-context-variables.test.ts`: T7 / AC-7, the descriptions name all lanes.
- AC-6 egress: an existing-path check in Phase 2 (find the realtime egress/pseudonymisation path and add a case beside its tests). The file is not known yet; open question Q5.

### Test-impact map (grep of the changed symbols)
- `realtimeRunContext`: `__tests__/live-documentation.trigger-context.task943.test.ts`, `.context-alias.bug1149.test.ts`, `.client-context.task951.test.ts` (`:397` asserts only the top-level keys, which stay the same), `.same-day-prequel.task1020.test.ts`, `realtime/__tests__/realtime-template-branch.task946.test.ts`. None pins the exact `trigger.context` key set (grepped 2026-11-18). Fixtures without a DNA repository stay unchanged because an unwired resolver means absent. Verify each one in gate ②.
- `resolveHandoffDnaContext*` (extraction): `.live-handoff.task932.test.ts`, `.dna-chain.task1102.test.ts`, `.handoff-clinical-context.task946.test.ts`. The behaviour must be byte-identical. The legacy log change (`message` → `name`) may change one assertion; update it with the reason.
- `PLATFORM_CONTEXT_VARIABLES` descriptions: `workflow-contract/src/__tests__/platform-context-variables.test.ts` (checks only that a description is non-empty), `consultation-read-schema.task1036.test.ts`, `agent/__tests__/agent.context-schema-inheritance.task1035.test.ts`, and `apps/admin-console/src/shared/template-editor/template-lint.ts` (consumer; no change expected).
- Python: the harness has no realtime lane, so nothing changes there. Guardrail's skip list already covers both region spellings.

### File order (layer chain; no DB, no API route, no migration)
1. `packages/workflow-contract/src/platform-context-variables.ts`: lane descriptions and header (docs-level contract).
2. `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts`: extract the shared `resolveDnaContext`; add the `LiveSession.dnaContextPromise` field (`:1651` area); start it beside `:3334`; spread the result into `realtimeRunContext` (`:6380-6398`).
3. The new test file and the impact-map updates.
4. `docs/operations/deprecation-register.md:203` if the flat-names row's lane text needs it.

### Gates
- Stage ② (lane): `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`, then `typecheck` and `lint` for `@arcaai/workflow-contract` and `@arcaai/applications`.
- Stage ③ (once, after merge): `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`. No e2e, because no route or authz changes. No `pnpm guardrail:test` either, since guardrail is unchanged; run it only if Q5 finds the egress path there. Then, after deploy, a dev runtime check: a BCMCH realtime consultation with no `prompt_variable_unresolved` lines and a measured first-flush latency.

### Open questions
- **Q1 (blocks):** when a text is absent (gate off, none authored, or load error), publish nothing (as the handoff does) or `""`? **Recommend `""` for the two TEXT keys on both lanes**, matching the schema's "empty when … off or none" (`07e:177-181`) and prompt assembly's "empty when absent". Keep `dna_redaction_rules` (the objects) absent, so `apply_redaction` stays off. Without this, the 8 BCMCH agents still degrade for every doctor without rules, on both lanes.
- **Q2:** should the realtime lane also carry `dna_redaction_rules` (the objects) or `dna_style_id`? **Recommend no.** Nothing on the realtime lane applies or persists them.
- **Q3:** take effect mid-consultation when a gate is toggled? **Recommend no:** load once per consultation, the same posture as carry context.
- **Q4:** first-flush wait cap of 2 s, then proceed as absent? **Recommend yes.**
- **Q5:** confirm the realtime cloud egress path treats PHI context names (including this one) as the other PHI names. **Recommend a read-only check before code**, adding the AC-6 test beside it.
- **Q6:** apply the §7 `| default("")` content fix to BCMCH as well, as defence in depth? **Recommend: only if Q1 is answered "absent".**

### Approval (2026-11-18, owner, relayed by session "LLM_CALL flush errors")
- **OD-14 (Q1):** when a text is absent (gate off, none authored), bind `""` for both text keys on BOTH lanes. The durable handoff changes from absent to `""` too. The rule objects (`dna_redaction_rules`) stay absent, so `apply_redaction` stays off.
- **OD-15 (Q2):** only the two text strings reach the realtime lane: no rule objects and no `dna_style_id`.
- **OD-16 (Q3):** load once per consultation, memoised on the session.
- **OD-17 (Q4):** a 2 s cap on the first-flush load. A timeout or load error binds `""`. Durable `apply_redaction` stays the guarantee.
- **OD-18 (Q5):** run the read-only egress check before code, and stop if the texts would reach a cloud provider unpseudonymized.
- **OD-19 (Q6):** no content fix.
- **Q5 result (2026-11-18): passes.** The realtime lane composes through `composeMessages` (`live-documentation.service.ts:763`). Every placeholder value, DNA texts included, travels as an `<<<EXTERNAL_DATA section="…">>>` block in the USER message, never in the governed system prompt (`packages/workflow-contract/src/compose-messages.ts:1-30`). Every call goes through `postTextGenerate` → `applyTenantProviderOverrides`/`applyEgressSafety` (`text-request-enrichment.service.ts:159-240`), which stamps `provider_locality` from the model row; an unknown locality is treated as cloud. apps/text then screens every untrusted region for PII spans whenever the provider is not LOCAL. If that screen is down before a cloud call, the call is refused (`EGRESS_REDACTION_UNAVAILABLE`). It pseudonymizes the spans and `known_phi` before the call and re-identifies after (`apps/text/src/text/services/egress.py:1-22,596-660,739-772`). The DNA texts therefore get the same cloud treatment as the other flat PHI names (`safe_*`, `formatted_*`): span detection, not `known_phi`. `known_phi` covers only context-schema kinds classed PHI (`known-phi.service.ts:24-60`), and the flat platform names are not kinds.

### Implementation summary: realtime DNA texts (2026-11-18, on `agent/task-1181-rheum-dna-var-202e1f`, not merged, not pushed)
- **Realtime lane.** `ensureSubstrateResolved` starts `session.dnaTextsPromise = loadRealtimeDnaTexts(consultation)` off the same consultation row it already reads (beside `carryContextPromise`). The load runs once per consultation and is shared by racing flushes (OD-16). `loadRealtimeDnaTexts` calls the handoff's own `resolveHandoffDnaContext`, so the gates, tier chain and rendering are identical, and keeps only the two strings (OD-15). `realtimeRunContext` adds them to `trigger.context` and to the flat `trigger` through `realtimeDnaTexts(session)`, which waits at most `REALTIME_DNA_LOAD_CAP_MS` = 2000 (OD-17). Past the cap that flush binds `''`, and a later flush gets the settled value without a second read. A load error binds `''` and logs ids and `error.name` only.
- **Durable handoff.** `resolveHandoffDnaContext` now returns `{ dna_style_text: '', dna_redaction_rules_text: '' }` merged under whatever applies, whenever the consultation row is readable (OD-14). The old body moved unchanged to `resolveDnaContextParts`. `dna_redaction_rules` (the objects `apply_redaction` reads) and `dna_style_id` keep their absent-when-nothing posture. A missing row still answers `{}`.
- **PHI.** Two catch blocks that logged `error.message` (the legacy report path and `readHandoffRedactionRules`) now log `error.name`, since a decrypt or validation message can quote input. The texts live only on the in-memory `LiveSession`, with no Redis and no process cache; T6 pins that the stats snapshot carries none. Cloud egress was checked before coding (Q5 above).
- **Contract text.** `platform-context-variables.ts`: the header and both DNA descriptions now name the realtime lane, and absence is `''`. The `LiveHandoffResponse.context` description says the same. No generated OpenAPI artifact contains that text (grepped).
- **Not changed.** No DB, migration, route, Python or seed changes. No content fix (OD-19).
- **Deviation to flag.** The 2 s cap is a code constant, because the owner fixed the value. Rule 00 §Configuration says a threshold is configuration. Making it a `consultation.realtime.*` descriptor is a small follow-up if the owner wants it governed.

**Files changed.** `packages/workflow-contract/src/platform-context-variables.ts`, `packages/workflow-contract/src/__tests__/platform-context-variables.test.ts`, `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts`, `…/live-documentation/dto/live-handoff.dto.ts`, new `…/__tests__/live-documentation.realtime-dna.task1181.test.ts`, and the impacted `…/__tests__/live-documentation.live-handoff.task932.test.ts`, `….handoff-clinical-context.task946.test.ts`, `….dna-chain.task1102.test.ts`.

**RED → GREEN (each seen RED first).**

| Test | RED | GREEN |
|---|---|---|
| T1 both texts flat + nested, equal to handoff, no objects or id | `expected undefined to be 'Terse. Abbreviates freely.'` | ✓ |
| T2 / T2b per-text gates, gated-off text `''` | `expected "vi.fn()" to be called with arguments` / `expected undefined to be ''` | ✓ |
| T3 once per consultation, racing flushes | `expected "vi.fn()" to be called 1 times, but got 0 times` | ✓ |
| T4 load error → `''`, log without text | `expected undefined to be ''` | ✓ |
| T4b 2 s cap → `''`, later flush gets value | `expected undefined to be 2000` | ✓ |
| T5 undefaulted binding renders with and without rules | failed (`× T5 …`) | ✓ |
| T6 stats snapshot carries no DNA text | **passed at RED**: a PHI guard that is true by construction (stats never carried run-context values); kept as a regression pin | ✓ |
| T7 registry names all lanes, `''` absence | `× T7 …` (`Tests 1 failed \| 9 passed (10)`) | `Tests 10 passed (10)` |
| T8 / T8b handoff: nothing resolved, or error → both `''` | `expected {} to deeply equal { dna_style_text: '', …(1) }` | ✓ |

New file: RED `Tests 9 failed | 1 passed (10)`, GREEN `Tests 10 passed (10)`.

**Test-impact updates (same change, outdated expectations, reason OD-14).** `live-handoff.task932`: 14 expectations moved from "absent" to `''` for the two texts through a `NO_DNA_TEXT` constant; the rule-object and style-id absence assertions are unchanged (26 passed). `handoff-clinical-context.task946`: the no-DNA case now expects `''` texts and still no id or objects. `dna-chain.task1102`: "nothing resolved ⇒ {}" became both `''`, and the doctor-profile case gains `dna_redaction_rules_text: ''` (946 + 1102: 10 passed).

**Gate ② evidence.**
- `pnpm exec dotenv -e .env.test -- vitest related <8 changed files> --run`: `Test Files 1523 passed (1523)`, `Tests 19331 passed | 3 skipped (19334)`, exit 0. An earlier run in the fresh worktree failed 153 files (136 `apps/api`, 14 `packages/stt`). The causes were `Failed to resolve entry for package "@arcaai/async-contract"` and `Failed to resolve import "@arcaai/room"`, unbuilt workspace packages and not regressions, plus the 3 impacted handoff files above. After `turbo build` of those dependencies and the impact updates, the run was fully green.
- `pnpm --filter @arcaai/workflow-contract typecheck` and `pnpm --filter @arcaai/applications typecheck` (`tsc --noEmit`): clean.
- `pnpm --filter @arcaai/workflow-contract lint`: 0 errors (1 warning, an ignored file). `pnpm --filter @arcaai/applications lint`: exit 0, `455 problems (0 errors, 455 warnings)`. None of the 9 warnings in `live-documentation.service.ts` falls on a changed line (hunks checked); the test files are lint-ignored.
- Prettier: the new test file is formatted. `live-handoff.task932.test.ts` was already not Prettier-clean at HEAD and was left alone.
- **Gate ③ NOT RUN** (the orchestrator runs it after the merge, with the owner's yes). Then a dev runtime check: a BCMCH realtime consultation with no `prompt_variable_unresolved` lines.

### Follow-up: the DNA load cap is a governed setting (2026-11-18, owner, relayed by session "LLM_CALL flush errors")
- **OD-20:** the 2 s cap becomes configuration before merge (rule 00 §Configuration Principles). This removes the "deviation to flag" above.
- **Descriptor registered:** `consultation.realtime.dnaLoadCapMs` in `settings-registry/descriptors/consultation-realtime.descriptors.ts`, inside `CONSULTATION_REALTIME_SETTINGS`, which `registry.ts` already aggregates, so no other registration is needed. Settings: `global-kv`, `number`, `maxScope: 'tenant'`, `globalOnly: false`, `failMode: 'open-to-default'`, default 2000, a whole number in 1–10 000 ms. It is outside `CONSULTATION_REALTIME_DEFAULTS` (the per-flush batch), like `stopNerTimeoutMs`.
- **Read path:** the same one `stopNerTimeoutMs` uses: `effectiveSettings.resolveEffective(key, { tenantId })`, which resolves tenant → SYSTEM, clamped. It is read ONCE per consultation in `ensureSubstrateResolved`, as `session.dnaLoadCapMsPromise`, beside `dnaTextsPromise`. An unwired facade, an absent row or a failed read gives 2000; the read logs `error.name` only. `REALTIME_DNA_LOAD_CAP_MS` is removed.
- **Tests (RED then GREEN):**
  - The descriptor's shape and its validation bounds. RED: `expected undefined to be 'consultation.realtime.dnaLoadCapMs'`, and `Cannot read properties of undefined (reading 'validate')`.
  - T4b, with the setting absent, uses the 2000 default. RED: timed out, because the default export did not exist yet.
  - T4c checks that a configured 5000 is honoured: still waiting at 2.5 s, `''` at 5 s, and read once with `{ tenantId }` across two flushes. RED: timed out.
  - T4d checks that a failing read falls back to 2000. RED: timed out.
  - Result: RED `Tests 5 failed | 9 passed (14)`, GREEN `Tests 14 passed (14)`.
- **Reruns and artifacts:**
  - `vault-seed` does not apply: `global-kv` is not `vault-kv`, and the script's key list is derived from `vault-kv` descriptors.
  - `gen:*:check` does not apply: it covers Prisma models only, and nothing in the schema changed.
  - `env:sync:check` does not apply: no env var was added.
  - `docs:check` was run and FAILS on `the guides never mention telemetry:write`. That failure is pre-existing and unrelated: the branch diff from `7b3963e43` contains no `telemetry`. It was not fixed here.
  - No migration and no seed: the setting is code-default until a row is written.
- **Gate ② (rerun):**
  - `vitest related` over the 3 changed code and test files: `Test Files 1645 passed (1645)`, `Tests 20498 passed | 3 skipped (20501)`, exit 0.
  - `pnpm --filter @arcaai/applications typecheck`: clean, exit 0.
  - `pnpm --filter @arcaai/applications lint`: `455 problems (0 errors, 455 warnings)`. That is unchanged from the previous run; the descriptor file is lint-clean.
  - Prettier: clean on the 3 files.
  - `@arcaai/workflow-contract` is untouched in this follow-up.
  - Gate ③ was NOT RUN; the orchestrator runs it after the merge.
- **Gate ③ (2026-11-18, after the merge `b6a6a0ced` into `dev-2.3`):** `pnpm turbo run build lint typecheck test --filter='...[HEAD^1]'`. Scope: `//`, `@arcaai/admin-console`, `@arcaai/api`, `@arcaai/applications`, `@arcaai/workflow-contract`. Result: `Tasks: 30 successful, 30 total`, `Time: 9m49.404s`, exit 0. Not pushed or deployed. After deploy, check that a BCMCH realtime consultation logs no `prompt_variable_unresolved`.
- **Deployed to dev 2026-11-18:** pushed `05469a4cf` (pipeline #1718), promote `hope-v2-deployment@2428735`. Argo synced; every Deployment 1/1 updated and ready, including `hope-lmstudio` on the rebuilt `fa7bba0b…`. `hope-api` reports `0.0.0-dev-2-3.05469a4c`, and its first minute of logs has no errors. Still to see: the first BCMCH realtime consultation after deploy, with no `prompt_variable_unresolved`.
- 2026-11-18: **BCMCH track runner written, not run.** `rig/bcmch-english-only.sh` implements §6 "BCMCH specialty agents", items 1–2, for the owner to run. It follows the shape of `TASK-1182…/rig/rebind-global-pre-summary.sh`: `-A curl/8.7.1`, a login prompt with an optional `tenantKey`, the token in a mode-600 header file, `x-tenant-id` on every call, `--dry-run` by default, and If-Match plus `expectedVersion` on every update and on approve. It prints only ids, slugs, versions, finding codes and HTTP codes.
  - **Policy step.** The policy v6 text is v5 + `POLICY_ADDITION_SEPARATOR` + `POLICY_ADDITION`, read at run time from `seed/1181-english-only-wording.ts`, so it cannot drift from the seeded F1 wording. Then approve.
  - **Agent step.** For each of the 8 agents: branch from the active version, set the policy fragment key to `output_language_policy` pinned to v6 (`promptVersionPolicy: pinned`), set `generation.temperature: 0` and `maxTokens: 8192` (other generation keys kept), validate, then publish and activate.
  - **Workflow step.** TASK-1182 Phase C is live, so the runner waits (default 120 s) for the queued cascade on any `follow-active` node. It then re-pins every active workflow still pinned behind (draft, re-pin, validate, publish and activate, retrying a transient `OPEN_DRAFT_EXISTS`) and prints each workflow's path: cascade, runner or already-current.
  - **Pre-read guards** abort before any write:
    - the policy is not APPROVED at v5 with nothing newer, its content differs from v5, or v5 already carries F1;
    - an agent's active version or id differs from the 2026-11-18 table;
    - an agent lineage has an unknown open draft (the known `hematology-revisit` v8 and `rheumatology-new-visit` v5 drafts are left as they are);
    - a policy fragment is `latest-approved`;
    - one of the BCMCH workflows has an open draft.
  - **Dev state read 2026-11-18 (read-only SQL).** All 8 nodes in `bcmch_{gastro_consulatation,gen,heme,rheum}_consultation` carry authored pins (`pinned`), so the cascade moves none of them and the runner re-pins all 4. Policy `templateLocked` is true; `update()` does not enforce it, but if a tenant-admin login is refused, use super_admin.
  - **Expected new versions:** policy v6; `gastro-new-visit` v7, `gastro-revisit` v6, `general-medicine-new-visit` v7, `general-medicine-revisit` v6, `hematology-new-visit-summary` v9, `hematology-revisit` v9, `rheumatology-new-visit` v6, `rheumatology-revisit` v4; workflows gastro v4, gen v3, heme v7, rheum v4.
  - **Tested only against a local mock.** `rig/bcmch-runner-mock.py` holds the same ids, versions and drafts as dev and enforces the user agent, tenant header, token, If-Match plus `expectedVersion`, confirmation reasons, `OPEN_DRAFT_EXISTS` and a queued `follow-active` cascade. `rig/bcmch-runner-mock-test.sh` reports **49 ok, 0 failed**, covering:
    - a dev dry run: GETs only, two workflow pages, no prompt text;
    - a dev apply with a tenant key: 8 branches and 8 publishes, 4 workflows re-pinned, path runner, verify passes;
    - the `follow` scenario: the cascade moves the gen workflow and the runner re-pins 3;
    - the `drift`, `applied`, `wfdraft` and `extradraft` scenarios: each aborts with no writes, in both modes.
  - Branch `agent/task-1181-bcmch-runner`; not run against dev.
- 2026-11-18 — BCMCH runner `rig/bcmch-english-only.sh` merged (`9401b32c9`, mock-tested 49/49): policy v6 + the 8 specialty agents + re-pin of the 4 BCMCH workflows; `--dry-run` by default. It needs a BCMCH admin login (`super_admin`, or a BCMCH tenant admin with tenantKey `bcmch-pilot`), which only the owner holds, so it has NOT run. The harness `policy` fix (`ff07a6ab4`, deployed `99a847d`) is live, so the workflows it publishes are loadable. Realtime DNA live check (no `prompt_variable_unresolved` on a BCMCH consultation) is also still open: it needs a BCMCH consultation.
- 2026-11-18 (late) — **BCMCH track APPLIED on dev** with a dedicated test service account (`hope_svc_22d8d940…`, BCMCH-bound, created by the owner with the BCMCH account's 48 scopes plus `svc:admin:agent:manage`; credential in a mode-600 file outside the repo). Policy `01a17699-5d65…` approved **v6** (= v5 + F1). All 8 specialty agents have new active versions on `output_language_policy` v6, temperature 0, maxTokens 8192: gastro-new-visit v7, gastro-revisit v6, general-medicine-new-visit v7, general-medicine-revisit v6, hematology-new-visit-summary v9, hematology-revisit v9, rheumatology-new-visit v6, rheumatology-revisit v4. All 4 workflows re-pinned (runner path; every node had an authored pin): gastro v4, gen v3, heme v7, rheum v4. The open drafts hematology-revisit v8 and rheumatology-new-visit v5 were left alone. Rollback calls are in the runner output (one `activate` per lineage).
  - Two defects found on the way, both fixed: (1) the gateway dropped a service account's CASL ability, so no service account could PATCH a tenant prompt template (403) — fixed in `8d287620c` and deployed; (2) the first approve hit `PROMPT_SCREENING_UNAVAILABLE` (NLP cold after the rollout), so the runner can now RESUME from a written-but-unapproved v6 after re-verifying it byte-for-byte.
  - The realtime DNA live check through ALaaSv3 was NOT possible: ALaaSv3's broker is built against the UAT context schema (`patient` kind, doctor name fields) and does not compile against BCMCH's published schema; HOPE refuses its UAT-shaped context for BCMCH. A synthetic BCMCH test doctor `bcmch-dev-test-doctor` (GEN, no DNA rules) was created for it. The check stays open; unit tests cover the fix.
