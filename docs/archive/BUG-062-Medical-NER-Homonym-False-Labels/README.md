# BUG-062: LLM Playground NER labels non-clinical words and misses medical homonyms

| Field | Value |
|---|---|
| Status | Completed (known limitation) |
| Type | bugfix / model-quality (likely a limitation to document or mitigate) |
| Source | https://github.com/ArcaAI/project-hope/issues/62 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Low-medium. Adversarial, non-clinical input; playground only. Real notes use the live-lane hygiene filters |
| Related | BUG-060, BUG-061 (same page), TASK-1075/1076/1077 (entity hygiene: dropLabels, stoplist), TASK-452, TASK-1012 (nlp.ner election), TASK-959 |

## Requirement Analysis
Environment: Windows 11, Web Admin Console, Playground > LLM Playground > NER, "model 1.0.0". Deterministic.

Steps: sign in; Playground > LLM Playground > NER tab; enter the sentence; click **Extract**; read entities.

Input: "During the heavy rainstorm, a cataract of water surged through the gout in the wooden gutter, causing a sudden stroke of bad luck for the homeowner." (medical words used in a non-medical sense.)

- Expected: contextual semantics respected; no medical labels on non-clinical objects.
- Actual (verbatim from the issue): DETAILED_DESCRIPTION heavy 43%; DETAILED_DESCRIPTION cataract 36%; DETAILED_DESCRIPTION wooden 33%; BIOLOGICAL_STRUCTURE gutter 11%; DETAILED_DESCRIPTION luck 15%. 'gout' and 'stroke' are not extracted.
Screenshot: https://github.com/user-attachments/assets/05dc794d-5d38-47b0-8e61-fe9c9b416a7d . No comments. (The reporter's prose says 'gutter' as BIOLOGICAL_STRUCTURE and 'wooden'/'luck' as DETAILED_DESCRIPTION; the list also includes heavy and cataract.)

## Current State Evaluation
- Route: `apps/admin-console/src/features/playground-llm/components/ner-tab.tsx:20-110` -> `api/inference-client.ts` (`text-analyses/entities`) -> `apps/api/src/modules/ai-inference/ai-inference.controller.ts:152-189` (`extractEntities`), which sends the `nlp.ner` routing election's model plus its clinical taxonomy to NLP `POST /api/v1/classify/tokens`.
- Model: platform default `blaze999/Medical-NER`, a DeBERTa-v3-base BIO token classifier (`packages/database/src/prisma/db_main/seed/ai-models/nlp.ts:109-135`). The label set (DETAILED_DESCRIPTION, BIOLOGICAL_STRUCTURE, ...) is the checkpoint's own MACCROBAT-style set.
- NLP service: `apps/nlp/src/nlp/services/token_classifier.py:208-262` runs the HF pipeline with `aggregation_strategy` "simple" and keeps EVERY non-ignored span whatever its score (`_to_entities`, `:268-300`; only `ignore_labels` such as the checkpoint's "O" are skipped). There is no confidence floor, so 11-15% spans are returned and shown.
- The console shows the raw list unfiltered (`ner-tab.tsx:92-105`). The hygiene layer that removes such noise (dropLabels `['DETAILED_DESCRIPTION','HISTORY']`, stoplist, minChars; seed `nlp.ts:~290-320`, code `packages/applications/src/services/consultation/live-documentation/realtime/entity-hygiene.ts`) is applied only on the live/Key Findings lanes, not the playground proxy. So the playground exposes raw model output by design.
- The misses ('gout', 'stroke') are consistent with a model trained on clinical text that tags whole clinical contexts: absent outputs have no score, so they cannot be tuned by a threshold. Unverified without running the checkpoint.

## Root Cause
Hypothesis: model limitation (no word-sense disambiguation outside clinical context) plus an unfiltered playground view (no confidence floor, hygiene not applied). Not a regression in service code. Confidence: medium-high that no code defect exists on the extraction path; the proposed work is mitigation and expectation setting.

## Implementation Plan
TDD tests first:
1. `apps/nlp` or gateway test: a configurable minimum confidence (row-level `labelTaxonomy`/`clinicalTaxonomy` setting, never a literal; default from the model row) drops spans below the floor; with it unset behaviour is byte-identical (backward compatibility).
2. Console test (`ner-tab` tests under `components/__tests__`): low-confidence spans (< floor) are visually de-emphasised or filtered, with a count of hidden spans and a toggle "Show all".
3. Optionally: the playground proxy applies the same `dropLabels`/stoplist hygiene as Key Findings, behind a "Raw / Cleaned" toggle; test that raw stays available.
4. Add the sentence as a documented known-limitation fixture (a pinned snapshot of what the current checkpoint returns) so a future model swap shows the diff.
File order: model-row config (seed + DTO, only if OD-1 = row-level floor) -> nlp/gateway -> `types.ts`/`ner-tab.tsx`.
Verification: `pnpm nlp:test`, `pnpm nlp:lint`, `pnpm --filter @arcaai/applications test -- ai-inference`, `pnpm --filter @arcaai/admin-console test -- playground-llm`, lint.

## Risks / Open Questions (owner)
- OD-1: accept as a model limitation (document in the playground, add a floor/toggle), or evaluate another NER checkpoint? The latter is a platform-admin model-election decision and needs an evaluation like TASK-1049.
- OD-2: expected behaviour is arguably unattainable for a token tagger; confirm the QA team's acceptance criterion (the issue wants semantic context awareness).
- A global floor could hide real low-confidence clinical entities; the live lane's recall must be re-checked before any shared default changes.

## Implementation Summary
Owner delegation 2026-10-31 (orchestrator): **OD-1** accept as a model limitation: no model change, no global confidence floor, no shared-default change (live lane recall untouched). **OD-2** the QA acceptance criterion becomes "the playground states the limitation".
Implemented: `ner-tab.tsx` shows a short plain note (local-context tagger can mislabel homonyms in non-clinical text) with the idle prompt and next to the per-entity scores. Tests: `ner-tab.test.tsx` (note present before/after a run + axe, RED first). Gate ②: playground-llm vitest 8 files, eslint clean, no tsc errors in playground-llm.

## Change History
- 2026-10-30: created from GitHub issue #62 (read-only investigation).
- 2026-10-31: OD-1/OD-2 recorded; limitation note added to the NER tab; closed as known limitation.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS — homonym limitation notice shown.
