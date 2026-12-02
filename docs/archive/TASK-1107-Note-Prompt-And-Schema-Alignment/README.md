# TASK-1107 — Note prompt, schema and verification alignment

**Status:** Review (merged on dev-2.3, not pushed; review findings open)
**Type:** bugfix + refactor (prompt content, note-plan contract, verification)
**Branch:** `dev-2.3`
**Date:** 2026-10-30
**Depends on:** TASK-1106 (single-version ArcaAI prompts; uncommitted working tree)

## Summary
- A traced finalize call (`ALaaSDocs/prompt-templates/trace-2026-10-30/`) showed four instruction layers that contradict
  each other, a generic output schema that ignores the section rules, citations that cannot be satisfied, a
  fact-check pass with an empty premise, and a prompt fallback when the consultation has no department.
- Plan: four disjoint lanes (A seed content, B note-plan contract, C verification premise, D department fallback),
  TDD, then two review lenses.
- Owner decisions taken 2026-10-30: OD-1 keep `Not discussed`; OD-2 Plan groups inside the field; OD-4 premise fix
  AND sentence-level claims; OD-3 open (decided by lane E). Next step: plan approval, then lanes.

## Requirement Analysis
Improve the accuracy and cost of finalize note generation for the ArcaAI tenant by making the prompt template,
system message, user directive, structured-output schema and verification step consistent with each other.

## Current State Evaluation (verified 2026-10-30)
| # | Finding | Evidence |
|---|---|---|
| F1 | Empty-section rule contradicts across layers: platform rule 4 and the user directive say write `Not discussed`; all 22 ArcaAI bodies (RULE 3, checklist item 5) ban it and say omit the heading; the schema makes every key a required string. | `apps/harness/.../interpreter/compose_messages.py:150-172`; `note-input-composer.service.ts:~1158, 1316-1321`; `07b-arcaai-clinical-content.ts` (RULE 3 in the shared protocol, 22/22 bodies); `apps/harness/.../note_plan/executor.py:125-153` |
| F2 | The finalize schema (`note_plan_sections_output`) gives every section the same generic description. The document template's compiled schema (per-section instructions) is used only by live documentation. | `executor.py:135-141`; `live-documentation.service.ts:8358` |
| F3 | The bodies are written for Markdown output ("numbered exactly as given", "Emit the note only", `* Treatment Orders*`), but the output is flat JSON. Observed: a new prescription filed under Drug History and missing from Plan of Care. | trace `08-llm-output.json`; MEDICINE_NEW_REFERRAL body |
| F4 | "Cite every statement with the labels" is sent even when the transcript has no labels (a legacy `TRANSCRIPT` item renders unlabelled). The model invents or drops labels. Nothing validates `[S…]` labels against the inputs. | `prompt-assembly.service.ts:134-141, 629`; `note-input-composer.service.ts:617-640` |
| F5 | The groundedness judge gets an empty premise: `SummaryService` starts generation without `transcriptText`, so the harness has none. Claims are NER spans. 61 calls in one run, each reasoning ~300 tokens (LM Studio ignores `reasoning_effort: minimal`). | `summary/summary.service.ts:450`; `harness-gateway.service.ts:489`; `sensors/inferential/groundedness.py:~88`; `eval/judge/providers.py:332-338` |
| F6 | With no `departmentId`, prompt resolution skips the workflow-node tier (`department && params.departmentId`), so it serves Catch-All SOAP while the document template resolves through the tenant-default workflow. Same gate on the live chain. | `prompt-resolution.service.ts:945, 1204`; `expected-note-template.service.ts:145` |
| F7 | The LANGUAGE and RULE 6 blocks have drifted into 17 variants across 22 bodies; the 8,529-char SOURCE-OF-TRUTH protocol is identical in all 22. | template inventory (scout, 2026-10-30) |

## Owner decisions needed
| Id | Question | Recommendation |
|---|---|---|
| OD-1 | One empty-section rule: keep the `Not discussed` marker (TASK-1079 choice; console and merge already rely on it) or move to `null`? | **Keep `Not discussed`.** Rewrite RULE 3, checklist item 5 and the per-heading "omit this heading" lines in the ArcaAI bodies to use it. TASK-1079 skipped this only because those bodies were frozen; TASK-1106 removed the freeze. |
| OD-2 | Plan of Care structure: sub-fields in the schema, or sub-headings described inside the field? | **Inside the field** (bullet groups in the string, described in the field's schema description). No change to stored section shape or the console. |
| OD-3 | Finalize model: keep `gemma-4-e2b-it-qat` or bind a larger loaded model (`gemma-4-12b-qat`, `medgemma-27b-text-it`)? | Decide with the eval in lane E. This is configuration (agent/model binding), not code. |
| OD-4 | Groundedness claims: keep NER-span claims and fix only the premise now, or move to sentence claims? | **Premise fix now**; sentence claims as a follow-up ticket once the premise is real and measurable. |

## Implementation Plan — lanes (disjoint files, one worktree each, branched from `dev-2.3` after TASK-1106 is committed)
| Lane | Agent / tier | Owns | Work |
|---|---|---|---|
| **A — seed content** | `hope-lane`, sonnet | `seed/07b-arcaai-clinical-content.ts`, Catch-All in `seed/07-prompt-template.ts`, their seed tests | Apply OD-1 wording to the shared protocol and per-heading lines; replace Markdown-only lines ("numbered exactly as given", "Emit the note only") with JSON-neutral wording; extract the LANGUAGE and RULE 6 blocks to one shared constant each (content chosen by the orchestrator, F7); regenerate workflow blobs if digests change. |
| **B — note-plan contract** | `hope-lane-deep`, opus | `note-composition/note-input-composer.service.ts`, `note-plan.types.ts`, `prompt/prompt-assembly.service.ts`, `apps/harness/.../note_plan/{executor,merge}.py` + their tests, the cross-language fixture if the plan shape changes | Carry each section's document-template instruction into the plan heading and the schema property description (F2); OD-2 description for Plan of Care; send the cite instruction only when labelled lines were rendered (F4); keep the marker parity test green. |
| **C — verification** | `hope-lane-deep`, opus (OD-4 widened scope) | `summary/summary.service.ts` (+ other `generate` callers that omit it), `apps/harness/.../sensors/inferential/groundedness.py`, `services/provenance.py` claim extraction, `eval/judge/providers.py` + tests | Pass the consultation transcript to the harness start (F5); claims become sentence-level statements from the note sections instead of NER spans (OD-4), with batching where the judge supports it; send `chat_template_kwargs.enable_thinking: false` and a JSON response format for the judge; an empty premise skips the judge and reports degraded. |
| **D — department fallback** | `hope-lane`, sonnet | `prompt/prompt-resolution.service.ts` + its tests | Let tier 1a and the live node tier resolve through the tenant-default assignment when `departmentId` is absent (F6); tier 1b stays department-only. |
| **E — eval (after merge)** | orchestrator + `hope-scout` haiku for fixtures | `ALaaSDocs/prompt-templates/eval/` (no product code) | 10–20 synthetic transcripts across departments; score section placement, invented facts, empty-marker use; run per candidate model for OD-3. |

Shared surfaces (install, DB reset, seeding, the dev stack, merges) stay with the orchestrator. Review after merge:
`hope-reviewer` opus (correctness of the contract and prompt resolution) and `hope-reviewer` sonnet (prompt-content
consistency across the 22 bodies).

## TDD test list (red first)
- A: no ArcaAI body contains a ban on `Not discussed` or "omit this heading"; every body names the marker once in
  the protocol; LANGUAGE and RULE 6 text is identical across bodies (single constant); heading lists still equal the
  reference (existing TASK-1106 tests stay green).
- B: the finalize schema property for a section carries that section's instruction; the cite instruction is absent
  when the plan rendered no labelled lines and present when it did; Plan of Care description names its groups;
  `test_empty_section_marker_parity_task1079.py` stays green.
- C: `SummaryService` async generation passes `transcriptText`; claims are sentences taken from note sections (no single-token claims); groundedness with an empty premise does not call
  the judge and reports degraded; judge request carries `enable_thinking: false`.
- D: no department + tenant-default assignment → the workflow node's prompt; no department + no assignment →
  Catch-All; department set → unchanged.

## Verification criteria
- Per lane: affected package tests + build + lint green with pasted output (`@arcaai/database`,
  `@arcaai/applications`, `pnpm harness:test`, `pnpm harness:lint`).
- After merge: re-run the trace from `trace-2026-10-30` (with and without `departmentId`) and compare: one empty
  rule, section instructions in the schema, real premise, correct prompt without a department.

## Implementation Summary
Merged into `dev-2.3` (not pushed): lanes A `9566619f3`, B `9d13be96c`, C `3359be9a7`, D `41c6f1d9b`, plus the
orchestrator fix `bf852964e`.

| Lane | Result |
|---|---|
| A | 22 ArcaAI bodies + Catch-All: RULE 3, checklist 5/6 and per-heading lines now say exactly `Not discussed`; "Emit the note only" → "Return only the note sections". The protocol and LANGUAGE blocks were already byte-identical (the scout's 17 variants did not reproduce); a test now pins them. |
| B | Optional `instruction` on note-plan headings (TS + Python, fixture case added); each schema property description = section instruction (capped 1,200 chars) + marker sentence; Plan-of-Care group sentence; `NOTE_INPUTS_GUIDANCE_UNLABELLED` when no labelled line was rendered. |
| C | `NoteGenerationService` fills `transcriptText` for every harness start (segments, else legacy transcripts; withheld/blocked excluded). Groundedness judges sentence statements from the note (`build_statement_claims`); empty premise → degraded, no call; judge sends `enable_thinking: false`, max_tokens 1024. Batching left off (rationale unchanged). Statements pass the PHI egress guard on the judge's transport. |
| D + fix | No department: tier 1a uses the tenant-default assignment; the summary chain then reads the tenant-default workflow's summary AGENT (`resolveAgentNodePrompt`) — needed because ArcaAI finalize nodes carry no `promptTemplateId`. With a department nothing changes. |

### Evidence (2026-10-30)
- Post-merge gates: `@arcaai/database` 2621 passed / 1 failed (pre-existing `config-plane-seed` LM Studio row);
  applications build OK; consultation prompt/note-composition/note-generation/harness 1268 passed; contracts 600
  passed; `pnpm harness:test` 4842 passed; `pnpm harness:lint` clean. After `bf852964e`: prompt folder 361 passed, `tsc` clean.
- `turn-contract.e2e-r20.task1092-w6b.test.ts` fails 10/23 on the pre-TASK-1107 head too (out of scope).
- Re-run trace (local dev, gemma-4-e2b-it-qat), synthetic General Medicine new visit:
  - with department: Plan of Care now holds doxycycline and the orders; Previous Diagnosis `Not discussed`;
    system message has no placeholder ban and no citation demand (unlabelled transcript).
  - without department: system message is the General Medicine prompt (was Catch-All SOAP).
  - judge: real transcript premise, 33 sentence claims (was 61 one-word spans with an empty premise).

### Round 2 — transcript claim-check, premise scope, LOW fixes (2026-10-30)
Merged: E1 `08d58d94c` (document:start stores the transcript in the claim-check store, key `<tenantId>/<sha256>`,
workflow gets `transcript_text=""` + `transcript_ref`; store failure → 503, `memory` backend refused), E2 `7b77525bf`
(judge premise = the note plan's own data blocks via a `note_plan_ref` pointer, ownership-checked and PHI-gated;
statements carry section keys; feed labels "Plan · statement n"; not-generated marker skipped; abbreviation-safe
splitter; truncated/unparseable verdict = undetermined), `529d6d728` (dev launcher sets
`HARNESS_CLAIM_CHECK_STORE=s3` for harness + worker; setting it in `.env.dev` leaked into the harness tests and failed 6).

Evidence: `pnpm harness:test` 4876 passed (with no store override in `.env.dev`); `harness:lint` clean; applications
note-generation + harness 633 passed. Live re-run (General Medicine): COMPLETED, transcript blob 1.4 KiB under
`harness-claim-check/50000000-…0001/`, WorkflowExecutionStarted holds no transcript.

**Security review (round 2) — open:**
| Sev | Finding |
|---|---|
| HIGH | Clinical text is STILL in Temporal history: the assembled prompt (built from the transcript), the note text and NER spans stay inline below the 64 KiB offload threshold. Verified on the live run: transcript/note phrases appear in the scheduled inputs or results of `extract_entities`, `run_sensors`, `run_inferential_sensors`, `persist_draft`, `retrieve_context`. Pre-existing, not introduced here. |
| HIGH | Cluster: the harness **API** pod may lack `HARNESS_CLAIM_CHECK_ACCESS_KEY/SECRET_KEY` (only the worker maps them in hope-v2-deployment `harness-worker.yaml`); unless `hope-secrets` carries them, every `document:start` would 503. Must be checked/fixed in the deployment repo before promoting. |
| MEDIUM | No lifecycle/expiry rule on `harness-claim-check` (only `hope-models` has ILM); blobs are never deleted, the ref lives only in history, and the 20Gi quota would eventually 503 every start. |
| MEDIUM | A 503 on document:start is not retried (auto pipeline `willContinue:false`, re-finalise `fail()`); visible, but a MinIO blip means a manual regenerate. |
| LOW | `load_blob` does not assert the ref key's tenant prefix; orphan blobs on `already_running`; loop `consultation-ending` signal still accepts inline `transcriptText`; plan-mismatch only logs. |

### Review findings (round 1, open)
| Sev | Finding | Status |
|---|---|---|
| MEDIUM | Lane C puts the whole transcript inline on every async-summary start; the harness has no `transcript_ref` offload and Temporal uses no payload codec, so it sits unencrypted in workflow history (other callers already did this; now the common path does too). | **Owner decision** |
| MEDIUM | The premise is only transcripts; the note also uses results [R], uploaded audio [A], ledger and background, so facts from those are judged ungrounded → spurious regen/flag. | To fix |
| LOW | Statement `section` is the heading title, so regen targets all sections; console shows `stmt-N` labels. | To fix |
| LOW | `SECTION_NOT_GENERATED_MARKER` judged as clinical text; sentence splitter breaks on "Dr." / "b.d.". | To fix |
| LOW | LM Studio still emits reasoning tokens with `enable_thinking: false` for gemma (note: 988; judge: ~300–500/call); a 1024 cap can truncate a verdict. | Model/runtime (OD-3) |
| — | Prompt review: remaining wording conflicts (marker condition "no source" vs "today only"; platform shapes "leave this section null"; `casenote-finalization` agent still demands `[S4]` citations; two date conventions; "Not documented" in 13 SYSTEM templates). | Follow-up list |

## Change History
- 2026-10-30 — Owner decisions OD-1 (keep marker), OD-2 (inside field), OD-4 (premise + sentence claims) recorded.
- 2026-10-30 — Created from the 2026-10-30 trace and four read-only scouts; plan pending approval.
