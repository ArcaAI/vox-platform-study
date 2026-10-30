# BUG-057: Revisit that links a previous visit shows "Nothing to summarise" in the Pre-summary card

| Field | Value |
|---|---|
| Status | Pending |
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

## Implementation Plan
TDD, layer order Services > Console. No schema change expected.

Tests first (RED):
1. `packages/applications/src/services/consultation/summary/__tests__/` (new `summary.service.pre-summary-parent.bug057.test.ts`): a consultation with zero own case notes and a `parentConsultationId` whose latest authoritative note exists (signed > modified > raw, via `selectAuthoritativeNoteText`) produces a pre-summary whose prompt carries that note and does not throw `No case notes`.
2. Same file: own case notes plus a parent note are both passed, deduplicated; parent of another tenant/patient contributes nothing (404-over-403 posture, no leak).
3. Same file: no own notes and no parent (or a parent with no note) still throws `No case notes` so the benign `no_case_notes` path stays.
4. `live-pre-summary.adapter` test: a revisit with only a parent note yields `status: 'ready'`.
5. Console `case-note-column.test.tsx`: revisit with `no_case_notes` still shows the benign badge (unchanged); no new console test unless OD-1 changes the label.

File order:
1. `summary.service.ts` `generatePreSummary` (`:518-526`): widen the input to the previous visit(s) via the existing chain readers (decide between `findCaseNotesFromChain` and `selectAuthoritativeNoteText`, see OD-1); keep the empty guard on the widened set.
2. Prompt assembly input (`promptAssemblyService.assemble`, `:560-595`): pass the parent note as `previousVisits` / `caseNotes` under its own heading, dated and attributed.
3. No console change unless OD-2.

Verification:
- `pnpm --filter @arcaai/applications test src/services/consultation/summary`
- `pnpm --filter @arcaai/applications build`
- Orchestrator: live repro (sign a visit, open a Revisit naming it, Record, Stop) and confirm the card shows `ready` with the previous visit's content.

## Risks / Open Questions (owner)
- OD-1: which source feeds the revisit pre-summary: the parent's signed/authoritative NOTE (what a clinician means by "previous visit"), the parent's `CASE_NOTE` items, or both; and how many ancestors (the chain, or only the named parent). Recommendation: the named parent's authoritative note plus ancestors' notes up to the existing depth cap.
- OD-2: should a revisit with a named parent and no readable note keep the benign "Nothing to summarise" or say "the previous visit has no saved note"?
- Risk: PHI/prompt size. A long chain could hit `context_overflow` / `kv_exhausted` (`degrade-codes.ts`); cap the text.
- Overlap: BUG-009's retest failure (signed past summary not under the card) is the same defect; fix once, retest both. BUG-068 shows a different card state ("Unavailable") on the manual-notes path and may share a second cause.
- Unverified: the issue has no screenshot; no live repro was run.

## Implementation Summary
Not started.

## Change History
- 2026-10-30: created from GitHub issue #57 (read-only investigation; no code changes).
