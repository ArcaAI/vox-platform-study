# BUG-057: Revisit that links a previous visit shows "Nothing to summarise" in the Pre-summary card

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/57 (NeenaPanicker, 2026-10-12, labels `bug`, `Playground`; assignee dohuta; no comments as of 2026-10-30) |
| Severity | High. A revisit linked to its previous visit gets no previous-visit briefing at all (reporter: 100% reproducible) |
| Related | BUG-009 (revisit gets its own consultation; retest failed, same symptom), BUG-025 (pre-summary panel; retest "No pre-summary is generated"), BUG-068 (manual case notes: "Unavailable"), BUG-069 (multi-select previous consultations), TASK-1020 (chain model), TASK-1045 (episode open), TASK-1094 |

## Requirement Analysis
Playground > Consultation Scribe, tenant console, Hematology Consultation v2, Windows 11, web admin console. Steps: **+ New** > visit type **Revisit** > link an existing previous visit of the patient > open the created consultation > Record > Stop > **Generate note** > read the **Pre-summary — previous visit** card in the case-note panel.

- Expected: a pre-summary generated from the linked previous visit's case notes.
- Actual: the card shows the status `Nothing to summarise` with the text "No previous case notes were available for this patient, so there is nothing to summarise."
- Contrast from the report: attaching an unlinked case note directly (the "previous case notes" box) does produce a pre-summary. No screenshot is attached to the issue; the log text above is quoted verbatim in the body.

## Current State Evaluation
Investigated read-only on `dev-2.3`. Not reproduced live.

- Console: the revisit parent is picked in the open dialog (`apps/admin-console/src/features/playground-consultation/components/scribe/consultations-column.tsx:317-326` candidates, `:522-545` single `Select`, request built at `:343`). It sends only `parentConsultationId`; no case notes travel with it.
- Since BUG-009 (`b4c248f92`) a Revisit that names a signed/stopped visit is created as a NEW consultation chained to it (`packages/applications/src/services/consultation/consultation/consultation.service.ts:1377-1384`, `closesForNextVisit` at `:1489-1493`). The new consultation starts with no `CASE_NOTE` items of its own.
- The warm-start pre-summary runs from `LiveDocumentationService.runOnStartNodes` (`live-documentation/live-documentation.service.ts:2634-2690`) through `LivePreSummaryAdapter.run` (`summary/live-pre-summary.adapter.ts:~100-125`) into `SummaryService.generatePreSummary(consultationId, {})`.
- `generatePreSummary` reads ONLY this consultation's case notes: `findCaseNotes(consultationId)` (`summary/summary.service.ts:518`, `ContextItemRepository.ts:136-138`), then throws `BadRequestException('No case notes found for pre-summary generation')` when they are empty (`:524-526`). `degradeCode` maps that message to `no_case_notes` (`live-documentation/degrade-codes.ts:131`), which the console renders as the benign "Nothing to summarise" (`case-note-column.tsx:386-388`, `:398`, `:425`).
- The parent chain is read only AFTER that guard, and only as a supplement: `resolveSameDayPrequel` walks `parentConsultationId` but only for ancestors with the SAME `appointmentDate` (`harness/same-day-prequel.ts:5-27`, `:45`; called from `summary.service.ts:539-553`). A previous visit on an earlier day is never read here. A chain-wide case-note reader already exists, `ContextItemRepository.findCaseNotesFromChain` (`ContextItemRepository.ts:384`), used only by `ContextService.getSharedCaseNotes` (`context/context.service.ts:1689-1693`, via `resolveLinkedConsultationIds`); the pre-summary path does not call it.
- The signed note of the previous visit is a `RAW_SUMMARY`/modified summary item, not a `CASE_NOTE`; the carry-forward helper that selects it (`harness/prior-visit-summary.ts:35 selectAuthoritativeNoteText`) feeds the finalize prompt, not the warm start.
- That matches the report's contrast: a manually attached case note becomes a `CASE_NOTE` on the same consultation, so `findCaseNotes` finds it.

## Root Cause
Hypothesis (confidence: high on the code path, medium on the full picture until reproduced). The warm-start pre-summary is built from the consultation's OWN `CASE_NOTE` items. Naming a parent creates a new, empty consultation (BUG-009 behaviour) but nothing copies or resolves the parent's signed note / case notes into the briefing, so the guard at `summary.service.ts:524` fails with `no_case_notes`. BUG-009 made the revisit a separate consultation without wiring "what the previous visit said" into the pre-summary input. The Playground label rename ("Pre-summary — previous visit", OD-3 of BUG-009) promises content that the data path never supplies.

To confirm: for the new consultation, `GET consultations/<id>/summary/pre-summary/latest` is 404, and `ContextItem` rows of type `CASE_NOTE` for the child are 0 while the parent has a signed `RAW_SUMMARY`.

## Owner Decisions
- **OD-1** (approved 2026-10-31, Tap Huynh): a revisit's pre-summary is fed by the NAMED parent's authoritative note (signed > clinician-modified > raw, `selectCarriedNoteText`, uncited per BUG-413) PLUS each ancestor's note up the `parentConsultationId` chain, to the existing depth cap (`SAME_DAY_PREQUEL_MAX_DEPTH` = 5). The prompt text is capped: the records ride the `previous_case_notes_summary` history block, which the existing pre-summary budget (`agentic.context.realtimePrompt.maxTokens`, `prompt-assembly.service.ts` trim, `trimHistoryOldestFirst`) cuts whole records oldest first, so a long chain degrades to "N older history records omitted" instead of `context_overflow`.
- **OD-2** (approved 2026-10-31, Tap Huynh): a revisit with a named parent but no readable note (and nothing else to summarise) says "the previous visit has no saved note", not the benign "Nothing to summarise". New PHI-safe degrade code `previous_visit_no_note`.

## Implementation Plan
TDD, Services > Console. No schema, migration or route change. The new degrade code is an additive value of the existing open-string `presummary.error` field (SDK types it `string`).

Acceptance criteria:
- AC-1 A revisit with no own `CASE_NOTE` and a named parent whose note exists produces a pre-summary; the prompt carries the parent's note (uncited) as a dated `previous_case_notes_summary` record.
- AC-2 Ancestors above the parent contribute their notes, newest first, at most 5 hops; the walk stops at another patient's/tenant's row, a cycle or an unreadable row (never throws).
- AC-3 Same-day ancestors stay in the same-day prequel only (no duplicate block); a same-day parent with a note also satisfies the "anything to summarise" guard.
- AC-4 Own case notes plus parent note: both reach the prompt.
- AC-5b An explicit `caseNoteIds` selection follows the rule the same-day prequel has followed since TASK-1020: the prequel and the chain ride along with whatever was selected, but never stand in for a selection that picked nothing (that still fails as `no_case_notes`).
- AC-5 Named parent, no readable note, no own notes ⇒ `BadRequestException` classified `previous_visit_no_note`; no parent and no notes ⇒ unchanged `no_case_notes`.
- AC-6 Console shows "The previous visit has no saved note." with a non-destructive badge for `previous_visit_no_note`; `no_case_notes` rendering unchanged.
- AC-7 TASK-1079 / TASK-1092 guard tests stay green (allergy guard, started medications).

Tests (RED first):
1. `summary/__tests__/summary.pre-summary.previous-visit-chain.bug057.test.ts`: AC-1..AC-5 at the `assemble` seam.
2. `harness/__tests__/same-day-prequel.previous-visit-chain.bug057.test.ts`: the history reader (order, depth cap, patient/tenant stop, cycle, same-day skip, one walk, prequel parity).
3. `live-documentation/__tests__/degrade-codes.previous-visit-no-note.bug057.test.ts`: the message classifies to `previous_visit_no_note`.
4. `case-note-column` test: AC-6.

Test-impact map: `summary.same-day-prequel.task1020.test.ts`, `summary.pre-summary.*`, `live-pre-summary.*`, `same-day-prequel.*`, `degrade-codes.*` (vocabulary list), `case-note-column*.test.tsx`.

Files: `harness/same-day-prequel.ts` (`resolveRevisitHistory`), `summary/summary.service.ts` (`generatePreSummary`), `live-documentation/degrade-codes.ts`, `case-note-column.tsx`.

Verification (stage ②): `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`, typecheck + lint of `@arcaai/applications` and `@arcaai/admin-console`. Live repro is the orchestrator's.

## Risks / Open Questions (owner)
- Closed: OD-1, OD-2 (above).
- Risk: PHI/prompt size, bounded by the existing budget trim (whole records, oldest first).
- Overlap: BUG-009's retest failure is the same defect; retest both. BUG-069 (several parents) builds on `resolvePreviousVisitChain`.

## Implementation Summary
Root cause confirmed in code and on the local dev DB (read-only): revisit `01a19025-…` has no `CASE_NOTE` and no `PRE_SUMMARY` while its parent `01a18ffb-…` holds a `RAW_SUMMARY`. `generatePreSummary` guarded on the consultation's own case notes before it read any parent.

Changes:
- `packages/applications/src/services/consultation/harness/same-day-prequel.ts`: `resolveRevisitHistory` (review fix, replaces `resolvePreviousVisitChain`): ONE walk yields both the same-day prequel (its leading same-day run, identical to `resolveSameDayPrequel`) and the earlier-day records, with each note read once. It walks `parentConsultationId` up to `SAME_DAY_PREQUEL_MAX_DEPTH` (5). It stops at another patient's or tenant's row, a cycle, or an unreadable row, and never throws. It renders each earlier-day ancestor's uncited authoritative note as a `<date> · Previous visit|Earlier visit · status <s>` record and skips same-day ancestors, which the prequel already carries.
- `packages/applications/src/services/consultation/summary/summary.service.ts` (`generatePreSummary`): reads the same-day prequel and the chain BEFORE the guard. The chain records lead `previousVisits`, ahead of the client's own history, so the existing pre-summary budget trim drops the oldest records first and keeps the named parent's note (OD-1 cap). The chain notes also feed the TASK-1079 allergy guard. A named parent with nothing to summarise throws "The previous visit has no saved note…" (OD-2).
- `packages/applications/src/services/consultation/live-documentation/degrade-codes.ts`: `PREVIOUS_VISIT_NO_NOTE` (`previous_visit_no_note`), added to the closed vocabulary and classified before `no_case_notes`.
- `apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx`: `previous_visit_no_note` shows the outline badge "No saved note" and the text "The previous visit has no saved note." `no_case_notes` rendering is unchanged.

No schema, migration, route or SDK change. `presummary.error` was already an open string, and the new code is additive.

Evidence (stage ②, 2026-10-31):
- RED: the 14 new tests failed (`resolvePreviousVisitChain is not a function`; `expected undefined to be 'previous_visit_no_note'`). The console test failed with `Unable to find an element with the text: The previous visit has no saved note.`
- GREEN: `vitest related` over the changed `@arcaai/applications` files: `Test Files 898 passed (898)`, `Tests 11690 passed (11690)`. This includes the TASK-1079 / TASK-1092 guard suites.
- `vitest related` over the console files: `Test Files 9 passed (9)`, `Tests 102 passed (102)`.
- `pnpm --filter @arcaai/applications typecheck` exit 0. `pnpm --filter @arcaai/admin-console typecheck` exit 0. eslint: 0 errors, no new warnings.
- Not done (orchestrator stage ③): live repro (sign a visit, open a Revisit naming it, Record, Stop) and the BUG-009 retest.

## Change History
- 2026-10-30: created from GitHub issue #57 (read-only investigation; no code changes).
- 2026-10-31: owner decisions OD-1/OD-2 recorded (Tap Huynh). Plan written, then implemented with TDD on branch `agent/bug-057-068-revisit-briefing-68607a`. Status Review.
- 2026-10-31: post-merge review (orchestrator, merge `6f12fdfa5`), three low findings fixed. (1) An explicit `caseNoteIds` selection that picks nothing is no longer widened by the chain or the prequel: it fails `no_case_notes`, and a non-empty selection gets both alongside, as the prequel always did (AC-5b). (2) The prequel and the chain share ONE ancestor walk (`resolveRevisitHistory`); `resolveSameDayPrequel` keeps its behaviour for its other callers. (3) The unused `namedParentHasNote` was removed: the OD-2 message is chosen from `parentConsultationId`. Gate ②: `vitest related` 891/892 files, 11636/11637 tests; the one failure is the unrelated `ai-model-download.processor.task1023` J2 heartbeat test, which passed 3/3 when re-run alone. typecheck 0, eslint 0 errors.
- Stage ③ on `dev-2.3` after merges `6f12fdfa5`…`be8ee079a` (orchestrator, 2026-10-31): `turbo run build lint typecheck --filter=...[190db93c3]` 28/28 and `...[3cced692f]` 24/24 green; `turbo run test` (ui excluded per owner directive) — `@arcaai/api` 476 passed, `@arcaai/applications` 1671 passed + 1 PRE-EXISTING failure (`turn-contract.e2e-r20.task1092-w6b`, imports none of the merged files; template library changed by TASK-1102/1106 on 2026-10-30), `@arcaai/database` 2 PRE-EXISTING failures (tenant-scope allow-list 102≠100; `lm-studio` seed URL is localhost; inputs untouched by the merge), `@arcaai/admin-console` load-sensitive axe/timeout failures on unrelated screens that pass in isolation (changed-file related tests 207/207); `pytest apps/stt/tests` 4444 passed; `pytest apps/guardrail` 1224 passed; opus correctness + security review findings fixed in the review-fix merges. Live repro and the BUG-009 retest still owed.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS (named-parent path) — pre-summary ready from the parent note; OD-2 not run.
- 2026-11-05: Re-verification on `ddcbf4dce` did not reach the fix: UAT workflows have no pre-summary node (F-44). See `evidence/reverify-2026-11-05/`.
