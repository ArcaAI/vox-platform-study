# BUG-069: Allow selecting multiple previous consultations when opening a Revisit

| Field | Value |
|---|---|
| Status | Completed (closed 2026-11-07 by the owner after cluster QA on `dev-1d0c6ecb`) |
| Type | feature |
| Source | https://github.com/ArcaAI/project-hope/issues/69 (NeenaPanicker, 2026-10-13, labels `enhancement`, `Playground`; assignee dohuta; no comments as of 2026-10-30) |
| Severity | Medium (enhancement; clinicians need longitudinal history in the pre-summary) |
| Related | BUG-057 (linked visit gives no pre-summary; prerequisite), BUG-068, BUG-009, BUG-025, TASK-1020 (chain model, single parent), TASK-1045 |

## Requirement Analysis
Feature proposal: when creating a Revisit in Consultation Scribe, let the user pick several previous consultations instead of one, so the generated pre-summary compiles case notes from all of them.

Acceptance criteria from the issue:
- [ ] Replace the single-select dropdown with a multi-select with checkboxes.
- [ ] Show all selected consultations as badges or list items.
- [ ] Let the user remove individual selections before starting the session.

Screenshots: the body references `media_1791882809621_46278b98.png` (current single-select menu under "Previous consultation", radio selection) and a failed upload `chrome_92pAU2FYSW.png`; neither is retrievable from the issue.

## Current State Evaluation
Read-only, `dev-2.3`.

- UI: one `Select` under the label "Previous consultation" (`apps/admin-console/src/features/playground-consultation/components/scribe/consultations-column.tsx:522-545`), state is a single string `parentConsultationId` (`:262`), candidates are the patient's own rows from the loaded list (`:317-326`), request sends one `parentConsultationId` (`:343`).
- API: `OpenConsultationRequest.parentConsultationId` is a single optional string (`packages/applications/src/services/consultation/consultation/dto/open-consultation.request.ts:55-66`), validated for tenant and same-patient (`consultation.service.ts:339-348`).
- Data model: `Consultation.parentConsultationId` is one self-reference column (set at `consultation.service.ts:1560-1561`). A chain is a linear walk up that column; the same-day prequel walks it with a depth cap of 5 (`harness/same-day-prequel.ts:45`). There is no many-to-many link table.
- Pre-summary input: `SummaryService.generatePreSummary` reads only the consultation's own `CASE_NOTE` items (`summary/summary.service.ts:518`), see BUG-057. A `findCaseNotesFromChain(ids[])` reader exists (`packages/domains/src/repositories/generated/core/ContextItemRepository.ts:384`), used by `ContextService.getSharedCaseNotes` (`context/context.service.ts:1689-1693`) but not by the pre-summary.
- The visit type itself is derived from `parentConsultationId` being present (`summary.service.ts:2235-2242`, `consultation.service.ts:1565`), and the BUG-009 open path closes the NAMED parent (`:1377-1384`), which has a different meaning with several parents.

## Root Cause
Not a defect: a product limitation. The model has one parent per consultation and the pre-summary has one source (own case notes).

## Owner Decisions (orchestrator under owner delegation, 2026-10-31, Tap Huynh)
- **OD-1 (a)**: keep ONE `parentConsultationId` (the newest selected visit). The other selected visits are context references in the consultation's metadata (`previousVisitRefs`). No migration, no new table.
- **OD-2**: the primary is the newest selected. BUG-009's close-the-named-parent applies to the primary only.
- **OD-3**: the selected visits plus their chains are capped at the existing depth cap (5, `SAME_DAY_PREQUEL_MAX_DEPTH`) and the existing pre-summary budget trim.
- **OD-4**: candidates are only the clinician's visible rows. The new open-consultation field is OPTIONAL and additive.
- **OD-5** (orchestrator under owner delegation, 2026-10-31, Tap Huynh) — deliberate: every extra selected visit follows exactly the read rule `parentConsultationId` has today: same tenant, same patient, not soft-deleted. So a revisit may draw on OTHER clinicians' notes for the SAME patient, consistent with the existing shared-patient history. No per-caller ability check is added.

## Implementation Plan
Acceptance criteria:
- AC-1 `OpenConsultationRequest.previousConsultationIds?: string[]` (array of strings, at most 5); absent ⇒ unchanged behaviour.
- AC-2 Every id (the named parent included) passes the parent's guards: tenant and soft delete → 404 (`assertParentInScope`), other patient → 400 `PARENT_PATIENT_MISMATCH`. More than 5 distinct ids → 400 `PREVIOUS_VISITS_TOO_MANY`.
- AC-3 The newest selected becomes `parentConsultationId` before any guard, visit-type, workflow or BUG-009 decision reads it; the others are written to the server-owned `previousVisitRefs` marker (newest first). A caller-posted marker is dropped.
- AC-4 The pre-summary reads the parent's chain plus each selected visit and its chain, each visit once, selected visits first, at most 5, rendered newest first ("Previous visit" for selected, "Earlier visit" for ancestors), through the same budget trim.
- AC-5 Console: checkboxes over this patient's visible visits, the selection shown as removable badges, at most 5; one pick sends `parentConsultationId`, several send `previousConsultationIds`.

Tests (RED first): `consultation/__tests__/previous-visit-selection.bug069.test.ts`, `open-consultation.request.task813.test.ts` (+1), `consultation.service.open-episode.task1045.test.ts` (+2), `harness/__tests__/same-day-prequel.previous-visit-chain.bug057.test.ts` (+3), `summary/__tests__/summary.pre-summary.previous-visit-chain.bug057.test.ts` (+1), `scribe/__tests__/consultations-column.test.tsx` (+4, 2 adapted).

Public contract: additive optional request field. The five API artifacts (route manifest, openapi, portal, vox-node admin) are NOT regenerated here; the orchestrator does that after merging. The SDK `OpenSessionInput` type is unchanged here.

## Implementation Summary
- `packages/applications/src/services/consultation/consultation/dto/open-consultation.request.ts`: `previousConsultationIds` (`@IsArray @ArrayMaxSize(5) @IsString({ each: true })`).
- `.../consultation/previous-visit-selection.ts` (new): `resolvePreviousVisitSelection` (dedupe, cap, guards, newest = parent).
- `.../consultation/previous-visit-refs.ts` (new): `previousVisitRefs` marker read/write (its own module, because several suites mock `open-markers` wholesale).
- `.../consultation/consultation.service.ts` (`getOrCreate`): selection resolved first; the request's parent is rewritten to the primary; the marker is server-owned and stamped on the new row's metadata.
- `.../harness/same-day-prequel.ts`: `resolveRevisitHistory` adds the selected visits and their chains (`withSelectedVisits`). The single-parent path is unchanged.
- `apps/admin-console/.../scribe/consultations-column.tsx`: checkbox list + removable badges, cap 5.
- `apps/admin-console/.../components/consultation-demo-screen.tsx` (allowed by the orchestrator, 2026-10-31): `handleOpenPatient` forwards `previousConsultationIds` with a narrow cast (`Partial<Parameters<typeof sdkSession.open>[0]>`), commented as pending `OpenSessionInput.previousConsultationIds` in lane C's SDK bump; the orchestrator removes the cast on merge. Screen test: the field reaches the `session.open` body and no `parentConsultationId` is sent.
- Limitation: the marker is written on the CREATE path (BUG-009's new consultation for a named parent). A staged next encounter of an open consultation keeps its row's existing metadata.
- Gate ② output: see the Change History.

## Change History
- 2026-10-30: created from GitHub issue #69 (read-only investigation; no code changes).
- 2026-10-31: OD-1..OD-4 recorded; implemented with TDD on `agent/bug-057-068-revisit-briefing-68607a`. Gate ②: applications `vitest related` 909/910 files, 11805/11806 tests; the one failure is the `failed-flush-recovery.task1079` timing test, which passes 6/6 alone. Console `vitest related` 10 files / 160 tests. typecheck 0 (both packages), eslint 0 errors. Status Review; console forward pending.
- 2026-10-31: console forward added (orchestrator approval). Screen test RED `expected { patientId: 'P-448' } to match object { …previousConsultationIds }`, then GREEN; `vitest related` 1 file / 24 tests, typecheck 0, eslint 0.
- 2026-10-31 (review): (1) MEDIUM fixed. The prequel skip compared row objects, so a ticked visit that is also a same-day ancestor rendered twice (a real repository returns a fresh row per read). It now compares by consultation id. RED `expected '2026-10-20 · Previous visit …' not to contain 'G note'` (fake made to return fresh rows), then GREEN. (2) OD-5 recorded. (3) `@arcaai/vox-node` `OpenConsultationRequest.previousConsultationIds?` (hand-mirrored type; the body is forwarded as is). RED TS2561, then GREEN. Gate ②: applications `vitest related` 894/894 files, 11654 tests; vox-node 33 tests; typecheck 0 (both); eslint 0 errors.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PARTIAL — mismatch/unknown guards hold; positive open NOT RUN (super_admin not a clinician; ALaaS does not forward previousConsultationIds).
- 2026-11-06 (dev-2.3 re-validation, lane bug-069): code trace selection → `resolvePreviousVisitSelection` → `previousVisitRefs` marker → `SummaryService.generatePreSummary` → `resolveRevisitHistory` found no defect. New `summary.pre-summary.previous-visit-selection.bug069.test.ts` composes the two real halves: 3 unlinked visits all reach the prompt newest first; 5 selected visits each with an ancestor chain are all kept (selected-first cap); a selected visit with no note does not hide the others. GREEN 3/3 on first run (no code change needed); mutation check (marker read stubbed to `[]`) turns all 3 RED, source restored. With the existing bug069/bug057 suites: 3 files / 19 tests green. Not covered by this repo: ALaaS does not forward `previousConsultationIds` (out of scope, reported). Known limitation unchanged: the marker is written on the create path only.
- 2026-11-06 (lane bug-069, owner direction in chat: integrators control which and how many visits feed a pre-summary, and when): **defect found and fixed.** The async job `PreSummaryProcessor` (what the SDK's `pre-summary/async` runs) never read the chain or `previousVisitRefs`; only the warm start via `SummaryService.generatePreSummary` did, so a client-triggered pre-summary on a revisit failed "No case notes" and ignored the selection. Fix: shared `summary/pre-summary-history.ts` (`resolvePreSummaryHistory`), used by both paths. New optional `GeneratePreSummaryRequest.previousConsultationIds` (≤ 5): absent ⇒ visits named at open; `[]` ⇒ none; list ⇒ exactly those, same guards as open (404 tenant/deleted, 400 other patient, 400 `PREVIOUS_VISITS_TOO_MANY`, 400 `PREVIOUS_VISIT_SELF`). Timing is already the caller's (async route). Mirrored in SDK (`SummaryGenerationOptions`, pre-summary body whitelist) and vox-node `GeneratePreSummaryRequest`. `maxChainDepth` deferred (owner OD). RED: processor tests against the original processor, 2 failed / 1 passed (`previousVisits` lacked `NOTE-v3`/`NOTE-v2`); GREEN 3/3. Related: processors dir + summary pre-summary tests 18 files / 65 tests; SDK `summaryJob.task1012` 14/14. NOT RUN: typecheck/lint, e2e. Pending (orchestrator, after merge): regenerate openapi / route manifest / portal / vox-node-admin artifacts for the additive request field; an invalid id fails the JOB (not the POST), a controller-side pre-check would fail fast.
- 2026-11-07 — **Cluster QA on dev (build dev-734675c8, origin/dev-2.3 734675c82, admin.taphuynh.dev). Result: PARTIAL.** Synthetic patient `QA-1107-P1` only; owner approved the synthetic writes and acting as `arcaai_doctor_bren` in the Scribe page (a super_admin cannot open: `POST consultations/open` 404; impersonation since revoked). No model or config touched; the pre-summary jobs used the already-deployed text model. Seven visits created (V1–V6 + R0/R1), each with a `MODIFIED_SUMMARY` seeded through `POST …/context` (distinct tokens), all closed except R1; nothing deleted.
  - PASS open with several selected visits: `open {previousConsultationIds:[V1,V6]}` → 201, `parentConsultationId` = V6 (newest), `metadata.previousVisitRefs` = `[V1]`.
  - PASS limit: 6 ids and 7 ids → 400 `PREVIOUS_VISITS_TOO_MANY`; V1 + another patient's visit → 400 `PARENT_PATIENT_MISMATCH`.
  - PASS both selected visits reach the pre-summary via the async job (`POST …/summary/pre-summary/async`, job COMPLETED). Admin `composed-prompts` for R1: V1's note under `previous_case_notes_summary` ("Previous visit"), V2–V6 under the same-day prequel; control job R0 (parent V6 only, same chain, no selection): V1's note absent. The chain is auto-linked, so V1 is 6 hops away and only the selection can carry it. R1's output text names V1's finding ("quillfern rash").
  - NOT RUN console checkbox UI on the cluster: the selector (checkboxes, badges, cap 5) passed on dev earlier and only the API calls it makes were exercised here. The per-call override was not run (below).
  - **DEFECT (open, not fixed): per-call `previousConsultationIds` never reaches the job.** `apps/api/src/modules/consultation/consultation.controller.ts` `generatePreSummaryAsync` builds the job request by hand from `dnaStyleId`, `caseNoteIds`, `options` only, so the field is validated then dropped; `PreSummaryProcessor` always sees `undefined`. My unit tests stopped at the processor. Source evidence only: the cluster check needs the assigned doctor and was not repeated. Fix is one line plus a controller test.
  - Observation (not a defect of this ticket): the R0 control returned "Not discussed" on every field although its prompt held V2–V6; the model ignored the history, an LLM quality matter.
- 2026-11-07 (fix for the QA defect, master request): `generatePreSummaryAsync` now copies `previousConsultationIds` into the job request (`consultation.controller.ts`, 1 line). New `consultation.controller.pre-summary-previous-visits.bug069.test.ts`: RED `2 failed | 1 passed` (`expected undefined to deeply equal [ 'v1', 'v6' ]`), GREEN 3/3. Only that file run. Cluster re-check of the override after redeploy is pending (needs the assigned doctor).
- 2026-11-07 — **Cluster re-check of the per-call override, build dev-1d0c6ecb: PASS.** As the assigned doctor `arcaai_doctor_bren` (impersonated in the Scribe page, since revoked; working tenant ArcaAI), three `POST …/summary/pre-summary/async` jobs on R1 (parent V6, marker `[V1]`; V1–V6 are an auto-linked chain, all closed, one distinctive note token each), then the composed prompts read as super_admin (`admin/composed-prompts`):
  - control (no override): job COMPLETED; prompt holds V1 (quillfern) and V2–V6 (dornwick, vexmoor, glimmerton, fenwick, tarnley).
  - `previousConsultationIds: [V1]`: job COMPLETED; prompt holds only V1's token (quillfern); none of V2–V6.
  - `previousConsultationIds: []`: job FAILED "No case notes available for pre-summary generation" — the override reached the job and removed all history (R1 has no notes of its own).
  The same three-job set before the fix (dev-734675c8) could not have differed, since the controller dropped the field. Recommendation: close #69 once the owner accepts; remaining caveat is model quality (a control job once answered "Not discussed" over a populated prompt), not a code defect. Test data left on dev: seven closed/one open `QA-1107-P1` consultations; nothing deleted.
- 2026-11-07: closed by the owner (Tap Huynh) after cluster QA on `dev-1d0c6ecb`: selection, limit of 5, async pre-summary and the per-call override PASS.
