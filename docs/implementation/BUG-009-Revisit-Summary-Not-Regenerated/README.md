# BUG-009 — Consultation Scribe revisit: old summary shown, no "Generate summary" action

- **Status:** Review (2026-10-31: awaiting tester retest on dev after the BUG-412 / BUG-413 fixes; reopened 2026-10-30 after the 2026-10-15 retest failure)
- **Type:** bugfix (UI + application service `open`)
- **Source:** https://github.com/ArcaAI/project-hope/issues/9 (NeenaPanicker, 2026-09-28; no labels; comments: dohuta 2026-10-11 fix report, NeenaPanicker 2026-10-15 retest failure, see "Retest Failure")
- **Severity:** High / Blocker (per reporter)
- **Related:** BUG-057 (linked visit shows "Nothing to summarise"; same defect as the retest), BUG-068 (revisit regression: pre-summary Unavailable, new conversation omitted from the note), BUG-069 (multi-select previous consultations), BUG-025, TASK-1020, TASK-1045

## Requirement Analysis

After linking a **Revisit** to an existing completed visit in Playground / Vox Consultation Scribe and stopping the revisit session:

1. The UI keeps showing only the initial visit's summary instead of the revisit's.
2. No control exists to generate a new summary for the revisit session.

Expected: an explicit "Generate New Visit Summary" action for the revisit; the generated summary appends to / updates the revisit record.

Repro: record initial consultation → generate summary, save, sign off → select same patient → start Revisit linked to the completed visit → run and stop the revisit → try to generate/view the revisit summary. Screenshot: https://github.com/user-attachments/assets/733d59e9-35aa-40a7-a875-2104d0fd7411

## Current State Evaluation

Investigated read-only on `dev-2.2` @ `e724d0ae5` (2026-10-10). Not reproduced live yet. The issue was filed 2026-09-28, BEFORE TASK-1045 rewrote `open` (`94c3a568d`, 2026-10-05), so the path the reporter hit and the path on the branch today differ; both are traced below.

**Console (Scribe = `/playground/consultation`, feature `apps/admin-console/src/features/playground-consultation/`)**

- Revisit is declared in the open dialog: `components/scribe/consultations-column.tsx:259-260` (visit-type toggle + parent picker over the patient's own rows, `:308`), sent as `parentConsultationId` (`:341`).
- `handleOpenPatient` (`components/consultation-demo-screen.tsx:505-553`) calls `sdkSession.open(...)` (`:515`) and binds the screen to WHATEVER id the gateway answers (`selectConsultation({ id: opened.id, ... })`, `:476`, `:540-547`), then toasts "Consultation opened" (`:548`). It ignores the response's `recordable` / `encounterAppended` and never checks `opened.id !== parentConsultationId`.
- Every read is keyed on that one id: the note is `useLatestSummary(consultationId)` (`:335`) → `GET consultations/:id/summary/latest` (`api/client.ts:179-187`, `api/hooks.ts:88-101`); the warm start is `usePreSummaryStream(consultationId)` (`:388`, rendered as the "Pre-summary" panel ABOVE the note, `case-note-column.tsx:392-444`, `:744`). So the console never reads a parent's note by itself — if it shows the initial visit's note, it is bound to the initial visit's id, or the content on the child really is the parent's.
- The list maps rows to `{ id, patientId, status, createdAt }` only (`:441`) — `parentConsultationId` is dropped, so a revisit row and its parent are indistinguishable in the Consultations column.
- **"Generate note" gating** (`consultation-demo-screen.tsx:772-774`, `:889`): `harnessActive = !!progress.snapshot && stages.length > 0`, and `onGenerate={harnessActive ? null : handleGenerate}`; `case-note-column.tsx:1024-1029` renders the button only when `onGenerate` is non-null. The progress snapshot is never cleared when the run is terminal (`closed: true`, `api/hooks.ts:270-272` keeps the last snapshot), so on ANY harness-governed consultation — which is every revisit, whose department workflow branches on `n_visit` — the action is hidden for the life of the screen, before and after the run. The empty state then says the harness drafts the note automatically (`case-note-column.tsx:905-911`), so if the revisit finalize produced nothing there is no way out. No status/`isNoteReady`/approved-parent check is involved; it is this one predicate.

**Gateway / application (`packages/applications/src/services/consultation/consultation/consultation.service.ts`)**

- Today (TASK-1045) `openEpisode` (`:1287-1323`): with no `externalRef` (the playground sends none) it takes `findOpenByKey` = the newest NON-closed consultation of `(tenant, doctor, patient, department)` (`:1303`; `ConsultationRepository.ts:433-442`). "Closed" is only `CLOSED_COMPLETE | CLOSED_INCOMPLETE` (`ConsultationRepository.ts:20`) — an **APPROVED (signed) initial visit is still the open match**, because approve does not close (`consultation-approval.service.ts:168`, close is separate: `consultation-lifecycle.service.ts:263-289`).
  - The named `parentConsultationId` only feeds `statedVisitType` (`:1305`); it never forces a new consultation. `append` is true for a revisit whose current encounter ended (`:1306`) — and `stop` always ends it (`consultation-lifecycle.service.ts:201`).
  - So the reporter's sequence (record → stop → sign → open Revisit naming that visit, same department) goes to `appendEncounter` (`:1365`) → `beginNextEncounter` refuses APPROVED (`ConsultationEntity.ts:617-621`) → **409 `CONSULTATION_APPROVED`** (`consultation-encounter.service.ts:39-43`, `:130-131`). The dialog toasts "Could not open the consultation" and the screen stays on the initial visit, note and all. If the encounter had not ended, `answerExisting` (`:1307`, `:1334-1357`) returns **the parent itself** (pinned by `consultation.service.open-episode.task1045.test.ts:382-391`) and the screen re-binds to it with "Consultation opened".
  - This contradicts the request DTO's own contract — "Naming the match ... as `parentConsultationId` opens a new follow-up instead" (`dto/open-consultation.request.ts:28-29`, `:59-64`).
- At report time (pre-TASK-1045, `git show 94c3a568d^`) `findEncounterMatch` returned `null` when `namedParent === match.id`, so a NEW chained consultation was created and the console bound to it. On that path symptom 1 can only come from the child's own content: the revisit's warm start / finalize receive the predecessor's note (`same_day_prequel_summary`, `live-documentation.service.ts:8972-8976`; `isFollowUp`, `:8950`), so the "Pre-summary" panel (and, with a thin revisit transcript, possibly the finalized note) reads as the initial visit's summary.
- `GET :id/summary/latest` is strictly per consultation (`summary.service.ts:1421-1434`, `ContextItemRepository.ts:337-352`, `latest-shown-raw-summary.ts`) — no chain widening. Nothing in the read path leaks a parent note into a child.
- No related open ticket; TASK-1020 (chain model) and TASK-1045 (episode/encounter open) are the owning designs.

## Root Cause

Two independent defects; together they produce the report.

1. **Backend, current branch (confidence: high, from code + the pinned unit test).** `openEpisode` lets the open-key match win over an explicitly named parent. A signed (APPROVED, not CLOSED) visit stays the open match, so a Revisit naming it either 409s (`CONSULTATION_APPROVED`, encounter ended — the normal case) or returns the parent itself; the console stays on / re-binds to the initial visit and shows its note. Regression from TASK-1045 against the TASK-1020 contract still documented on the DTO.
2. **Console (confidence: high).** "Generate note" is hidden whenever the harness-progress stream has EVER reported a stage (`consultation-demo-screen.tsx:774`, `:889`), including after the run is terminal. Every harness-governed consultation — every revisit — therefore has no generate action. Not a lifecycle gate.
3. **What the reporter literally saw on 2026-09-28 (confidence: medium, not reproduced).** On the pre-1045 code the console bound to a new child; the "initial summary" was most likely the revisit's Pre-summary panel (which summarises the prior visit by design) with no finalized revisit note under it, and no generate action because of (2). A repro on the current branch will instead show (1). Confirm by checking which id the screen is bound to (`GET /api/hope/consultations/<id>` in the network log) and the child's `ContextItem` rows (RAW_SUMMARY present or not).

Fix scope: **both UI and backend**. The UI fix alone restores Generate but cannot help when `open` never yields a child consultation.

## Implementation Plan

TDD, layer order Services → Console (no schema / domain change; no new route).

**Tests first (RED):**

1. `packages/applications/src/services/consultation/consultation/__tests__/consultation.service.open-episode.task1045.test.ts` (extend; or a sibling `consultation.service.open-revisit.bug009.test.ts`):
   - open with `parentConsultationId === open match id`, match APPROVED, encounter ended → creates a NEW consultation chained to it (`created.parentConsultationId === match.id`, `encounterRepository.create` seq 1), no 409, no `updateWithVersion` on the parent.
   - same with match STOPPED (not signed) and encounter ended → decision OD-1 (append vs new child); assert the chosen behaviour.
   - open with `parentConsultationId` naming the match's OWN parent (retry of an earlier follow-up open) → returns the match (idempotent).
   - existing case `:382-391` (APPROVED, no parent named) stays green — a plain re-open still returns the row with `recordable: false`.
2. `apps/admin-console/src/features/playground-consultation/components/__tests__/consultation-demo-screen.test.tsx`:
   - revisit open answered with a NEW id → `summary/latest` and `summary/pre-summary/latest` are requested for the child id, never the parent's.
   - open answered with `id === parentConsultationId` or `recordable: false` → a warning toast naming it, not "Consultation opened".
   - harness progress emits stages then `closed: true` and no draft exists → "Generate note" button is present; while stages are in flight (not closed) it is absent.
3. `apps/admin-console/src/features/playground-consultation/components/scribe/__tests__/case-note-column.test.tsx`: Pre-summary panel and draft are labelled distinctly when the consultation is a revisit (OD-3, only if adopted).
4. E2E (orchestrator, after merge): `apps/api/tests/e2e/consultation-lifecycle-task1045.spec.ts` — add "approve, then open a revisit naming it → 201 new id, parentConsultationId set, generate summary async on the child → note on the child".

**File order (GREEN):**

1. `packages/applications/src/services/consultation/consultation/consultation.service.ts` `openEpisode` (`:1303-1307`): when `request.parentConsultationId === open.id` and `open` is not appendable (APPROVED) — or per OD-1 always — fall through to `createEpisode` (which already honours a named parent, `:1403`). Update the method comment and the DTO text in `dto/open-consultation.request.ts` if OD-1 changes the contract.
2. `apps/admin-console/src/features/playground-consultation/components/consultation-demo-screen.tsx`: `harnessActive` → in-flight only (`stages.length > 0 && !progress.snapshot.closed`, `:774`); in `handleOpenPatient` (`:540-548`) detect a returned parent / `recordable: false` and warn; carry `parentConsultationId` into `ConsultationListRow` (`:441`) so the list can badge "Revisit".
3. `components/scribe/consultations-column.tsx`: render the "Revisit" badge from the row (optional, OD-3).
4. Label rename "Generate note" → owner wording (OD-2) in `case-note-column.tsx:1027`.

**Verification:**

- `pnpm --filter @arcaai/applications test src/services/consultation/consultation/__tests__/consultation.service.open-episode.task1045.test.ts` (+ the bug009 file if split)
- `pnpm --filter @arcaai/admin-console test src/features/playground-consultation/components/__tests__/consultation-demo-screen.test.tsx src/features/playground-consultation/components/scribe/__tests__/case-note-column.test.tsx`
- `pnpm --filter @arcaai/applications build`, `pnpm admin:typecheck`, `pnpm admin:lint`
- Orchestrator only: `npx dotenv -e .env.test -- npx playwright test consultation-lifecycle-task1045` with `RESET_DB=false`; headed pass of the repro (initial → sign → revisit → stop → generate) in both themes, confirming the note lands on the child and the parent's stays signed.

## Risks / Open Questions

- **OD-1 (owner): what does naming a STOPPED-but-unsigned visit as parent mean?** TASK-1045 appends a second ENCOUNTER to it (one consultation, two encounters); TASK-1020 and the DTO text create a NEW chained consultation. The APPROVED case must become "new child" (append is impossible); the STOPPED case is a product choice. Recommendation: an explicit `parentConsultationId` always means a new chained consultation; encounter append stays the `externalRef` / unnamed-revisit path.
- **OD-2 (owner): manual generate alongside the harness.** Showing Generate after the run is terminal lets a clinician regenerate a harness note (supersede semantics: `encounter-refinalize.ts` refuses locked statuses). Confirm it should also be offered when a harness draft already exists, and the label ("Generate note" vs the reporter's "Generate New Visit Summary").
- **OD-3: "append to or update the revisit record".** Under the chain model the revisit gets its OWN note on its OWN consultation; the signed parent note is never edited. Confirm that reading; any "combined episode note" is a new feature.
- Risk: changing `openEpisode` touches every no-`externalRef` open (ALaaS sends refs, so it is mostly console/SDK traffic) and the open-key unique index race path (`:1308-1322`); keep the retry test green.
- Risk: the Pre-summary panel legitimately summarises the previous visit for a revisit; if testers read it as "the summary", a labelling change ("Previous visit — pre-summary") may be needed even after the fixes (OD-3).
- Unverified: the screenshot was not inspected (GitHub MCP unavailable), and no live repro was run; root cause 3 stays medium until reproduced.

## Decisions (2026-10-10)

- **OD-1 — named parent always creates a new linked consultation.** Naming a parent (signed or merely stopped) leads to `createEpisode`; `openEpisode` never appends an encounter to a named parent.
- **OD-2 — manual Generate stays available after the harness has drafted a note**, keeping the existing label "Generate note".
- **OD-3 — the revisit gets its own note; the signed parent note is never edited.** The Pre-summary panel gets a clearer label stating it summarises the previous visit.

## Addendum — second read-only investigation (2026-10-10)

Independent re-check on `dev-2.2`; the analysis above holds. Additional findings:

- **OD-1 is blocked by the open-key index (high, evidence).** `Consultation_openKey_uq` (`migrations/20261005160100_task_1045_consultation_lifecycle/migration.sql:397-398`) allows ONE row per `(tenantId, doctorId, patientId, COALESCE(departmentId,''))` with `status NOT IN ('CLOSED_COMPLETE','CLOSED_INCOMPLETE')`. APPROVED and STOPPED parents are inside that predicate, so routing a named-parent open to `createEpisode` hits the unique violation and the `isUniqueViolation` retry (`consultation.service.ts:1316-1320`) hands back the parent again. OD-1 therefore also needs one of: (a) close the named parent (`CLOSED_COMPLETE`, `closedReason` per lifecycle rules) in the same transaction before creating the child, or (b) a migration narrowing the predicate (e.g. also excluding `APPROVED`). **New owner decision OD-4.**
- **Regression source.** Before TASK-1045 the match lookup had `if (namedParent === match.id) return null;` (`git show 94c3a568d^:…/consultation.service.ts:1494`), which created a new child; TASK-1045 (`94c3a568d`) dropped it, so the code now contradicts the DTO text (`dto/open-consultation.request.ts:28-29, 59-64`).
- **Why Generate stays hidden after the run (evidence).** The server fold keeps stages on the terminal frame (`harness/harness-progress.service.ts:147-151`: all stages `completed`, `closed: true`) and replays it for 1 h; the client resets the snapshot only on scope change (`api/hooks.ts:251-257`). The comment at `consultation-demo-screen.tsx:355-357` ("terminal … with `stages: []`") and the test fixture at `__tests__/consultation-demo-screen.test.tsx:608` encode the wrong assumption — fix both.
- **RC-3: summary precedence is not encounter-aware (high on code, medium on reporter impact).** `SummaryService.getLatestSummary` (`summary/summary.service.ts:1421-1426`) returns the latest MODIFIED summary before any newer RAW one, scoped by consultation only (`ContextItemRepository.ts:337-352`), although `ContextItem.encounterSeq` exists. On any append path (externalRef / unnamed revisit) or a regenerate after a doctor edit, the old saved note keeps winning. OD-1 avoids it for named-parent revisits only — candidate follow-up ticket.
- **Inference, minor:** `useLatestSummary` never re-polls once data exists (`api/hooks.ts:96-99`); `handleApprove` onSuccess (`consultation-demo-screen.tsx:695-701`) does not set local status to APPROVED, so Record stays enabled on a signed visit.
- **What the reporter likely hit (medium, not reproduced):** the issue predates TASK-1045 (filed 2026-09-28), when a child WAS created; "initial summary shown" was likely the child's Pre-summary panel (summarises the prior visit) plus the Generate gating — consistent with the OD-3 relabel.

**Plan delta:** add to the TDD list — unit case "named parent == open match, APPROVED and STOPPED → new child, parent closed or index permits it, no retry loop"; fix the `:608` fixture to carry stages; optional RC-3 test in `packages/applications/src/services/consultation/summary/__tests__/` (newer raw vs older modified). If (b) is chosen, a migration per `02-database-prisma.md`.

## Implementation Summary

Not started.

## Final Verification (2026-10-11, cluster api `0.0.0-dev-2-2.b4c248f9`)

Revisit naming the APPROVED visit → 201, new linked consultation `01a12a56-26aa…`. Before the fix this was 409 `CONSULTATION_APPROVED`. The parent is `CLOSED_COMPLETE` with its signature and RAW_SUMMARY kept. Revisit naming the STOPPED visit → new `01a12a56-2e23…`, parent `CLOSED_INCOMPLETE`. A retry returns the same child (`isNew:false`). Meets the expectation: the revisit gets its own consultation and note.

## Retest Failure (2026-10-15)

Tester NeenaPanicker re-tested the BUG-009 fix (commit `b4c248f92`, "A revisit now gets its own consultation, linked to the previous visit", verified on the cluster by dohuta on 2026-10-11, pipeline 1460) and commented on the issue (https://github.com/ArcaAI/project-hope/issues/9#issuecomment-6188946763):

> The past signed summary did not appears under the warm-start/pre-summary panel (titled "Pre-summary — previous visit"). Summary Generated but some content from the current conversation is missing.
> Consultation: `01a13edc-f194-7369-96c7-43936861c98f`

Screenshot attached to the comment (621x151): https://github.com/user-attachments/assets/0164d2a3-7d97-4362-bc30-f0ff5043c95c (not inspected; no image access in this investigation). Original report screenshot: https://github.com/user-attachments/assets/733d59e9-35aa-40a7-a875-2104d0fd7411.

Two separate failures are reported, and the shipped fix addressed neither:

1. **The previous visit's signed summary is not shown under "Pre-summary — previous visit".** The fix only made `open` create a linked child consultation and relabelled the panel (OD-3). It never put the parent's note in front of the pre-summary. Hypotheses (code on `dev-2.3`, not yet reproduced):
   - H1 (high on code, medium until reproduced). The warm start summarises ONLY the child's own `CASE_NOTE` items: `SummaryService.generatePreSummary` reads `findCaseNotes(consultationId)` (`packages/applications/src/services/consultation/summary/summary.service.ts:518`) and throws "No case notes found for pre-summary generation" when empty (`:524-526`), which `degradeCode` maps to `no_case_notes` (`live-documentation/degrade-codes.ts:131`) and the console shows as "Nothing to summarise" (`apps/admin-console/.../scribe/case-note-column.tsx:386-388, 425`). A new child created by `openEpisode` (`consultation/consultation.service.ts:1377-1384`) has no case notes, and the parent is read only for a SAME-DAY prequel, after the guard (`harness/same-day-prequel.ts:5-27`; `summary.service.ts:539-553`). The signed note (a summary item, selected by `harness/prior-visit-summary.ts:35 selectAuthoritativeNoteText`) is never an input to the warm start. This is exactly BUG-057.
   - H2 (medium). If the tester saw `Unavailable` rather than "Nothing to summarise", the warm start degraded for another reason (see BUG-068 for the candidate list).
   - H3 (low). The consultation was bound to a different id than the child (the console binds to whatever `open` answers, `consultation-demo-screen.tsx:476, 540-547`). Check `parentConsultationId` of `01a13edc-...` before concluding.
2. **"Some content from the current conversation is missing" in the generated summary.** Unproven. Candidates: an encounter-scoping defect between the staged encounter 1 (TASK-1094 r2c, `f6d7389df`) and the encounter the finalize reads, or a post-pass guard removing current-encounter lines as "earlier encounter" text (`a8b43c40e`, `a28a0c296`), or sparse ASR content. This is the same symptom as BUG-068 (note omits the revisit transcript), filed 2026-10-13. Check the child's TRANSCRIPT/ENCOUNTER_RECAP/RAW_SUMMARY items and `encounterSeq` for `01a13edc-...`.

The earlier "Final Verification" above proved only that the child consultation exists and the parent is closed with its signature kept. It never opened the Pre-summary card or compared the generated note to the spoken dialogue, which is why it missed these.

## Implementation Plan Extension (retest)

TDD, layer order Services > Console. Shared with BUG-057 / BUG-068; fix once, retest all three.

1. `packages/applications/src/services/consultation/summary/__tests__/summary.service.pre-summary-parent.bug057.test.ts` (new): a child with no own case notes and a parent with a signed note yields a pre-summary built from that note; empty parent keeps `no_case_notes`; foreign tenant/patient parent contributes nothing.
2. Revisit finalize test: the note input for a child includes the child's transcript lines and its own encounter's facts (owner: BUG-068 step 0 decides the exact layer).
3. Console: assert the panel for a revisit with a ready pre-summary renders the previous visit's content under "Pre-summary — previous visit" (extends `case-note-column.test.tsx:610`).
4. Live check by the orchestrator on dev with consultation `01a13edc-f194-7369-96c7-43936861c98f` (read-only inspection) and a fresh sign > revisit > record > stop > generate pass; the note must contain the revisit dialogue and the card the previous note.

Verification: `pnpm --filter @arcaai/applications test src/services/consultation/summary`, `pnpm --filter @arcaai/admin-console test src/features/playground-consultation`, `pnpm --filter @arcaai/applications build`, `pnpm admin:typecheck`.

Open question for the owner: is the Pre-summary card meant to show the previous visit's SIGNED NOTE (reporter's reading) or a summary of the previous visit's case notes (current code's reading)? See BUG-057 OD-1.

## Spec Comparison (ALaaS PRD, 2026-10-31)

Source: `ALaaSDocs/docs/technical/06-clinical-context.md` §B–C, `07-note-generation.md`, `00-decisions-register.md` D-01/D-02, `hope-coverage-assessment/07-prd-hope-conflicts.md` C-03.

- In the PRD, "pre-summary context" means up to 8 raw EMR case notes from the past 365 days (at most 4 from the current department, the rest from other departments). It is an INPUT to note generation, not a panel the doctor reads. The doctor-facing view is the separate "AI Clinical Snapshot" (accordions per department), which must NOT feed the note (D-01).
- Same-day revisit (US-24): one note over all of today's visits. Earlier transcripts go to the LLM in full, unsummarised, with visit headers. The PRD does not say a previous visit's SIGNED NOTE should appear in a pre-summary panel.
- Consequence for the tester's first symptom: the expectation "past signed summary under Pre-summary — previous visit" is not in the spec. Under the spec the input would be EMR case notes (`previous_case_notes` context), which this tester session did not supply, so "nothing to summarise" is arguably correct. The owner question at the end of "Implementation Plan Extension (retest)" (signed note vs case notes) is answered by the spec as **case notes**. The panel label "Pre-summary — previous visit" invites the wrong expectation.
- Known gap, not this bug: a chained same-day consultation passes the earlier NOTE, not its transcript (coverage assessment US-24-AC3, backlog G-11). That deviates from "earlier transcripts in full".

## Local Reproduction (2026-10-31, dev-2.3 `4e500cc49`, Global tenant, doctor `doctor`, department `70000000-0000-0000-0003-000000000001`, workflow `general-medicine-consultation`)

Driven over HTTP with no microphone. Transcript text was injected through `POST internal/stt/segments`, and the STT session final through `POST internal/stt/transcripts` with `metadata.sessionId`. Visit A: `01a18ffb-bc2c-788b-b6a6-9576126e5173` (generated, approved). Revisit B: `01a19025-7b11-70e8-a834-8004304eed9a` (opened with `parentConsultationId` = A).

| Check | Result |
|---|---|
| Revisit opens its own child consultation, parent closed | PASS: B `isNew:true`, `visitType: revisit`; A `CLOSED_COMPLETE`. The original BUG-009 fix holds |
| Revisit template | PASS: live template `consultation_note_revisit` |
| Pre-summary panel on B (tester symptom 1) | REPRODUCED: the warm start ran `case-notes-pre-summary` and degraded with `reason=no_case_notes` (`LivePreSummaryAdapter`); `GET …/pre-summary/latest` returns 404. Expected per the spec comparison above when no EMR case notes are supplied |
| B's own conversation in B's note (tester symptom 2) | NOT reproduced in this run: every clinical fact from B (Hb 8.2, platelets 45,000, blasts, bone marrow biopsy, folic acid 5 mg, haem-onc referral, one-week follow-up) is in the note |
| Citations in B's note | **NEW DEFECT**: parent-visit facts are cited with B's segment labels. "Mild fever at night and weight loss" is cited `[S4 E1]`, which in B is "Is that serious?"; "tired for three weeks / gums bleed" `[S2 E1]` is B's "here they are"; "CBC ordered at the previous visit" `[S5 E1]` is B's biopsy line. Both consultations number their encounter as `E1`, so the labels collide. Parent content also lands in the wrong sections ("Last Visit Complaints" gets A's exam findings; A's presenting complaint sits under "Investigations") |

The citation collision is now tracked as **BUG-413**.

Other defects observed while reproducing (defect 1 is now tracked as **BUG-412**):

1. **Generate before the session final is silently lost.**
   - When Generate is clicked after Stop but before the STT session final arrives, `transcriptFinalPending` (`workflow-dispatch/encounter-refinalize.ts:51`) is true. The request is "coalesced" into the stop's generation (`encounter-refinalize.service.ts:283-295`, log "Note request joins the stop").
   - The API still answers 201 with a `harness-doc-…` jobId, and that job stays `RUNNING` at 10% forever.
   - When the final then arrived, the gateway logged "Governed session final (FULL_TRANSCRIPT) — left to the encounter re-finalisation", but nothing ran. Three Generate clicks on A were lost this way.
   - A Generate after the final worked at once. With a slow or dropped STT final (compare BUG-066), the doctor's Generate does nothing, and the job never reports failure.
2. **Job status disagrees with the consultation.** After a failed run, `GET consultations/jobs/:id` kept `RUNNING`/10 while the consultation showed `processing: FAILED`, `processingReason: SAFETY_CHECK_UNAVAILABLE`.
3. **Local dev env: no LLM reachable after a reseed.**
   - `.env.dev` lacks `SEED_LMSTUDIO_BASE_URL`, so the SYSTEM LM Studio connection is seeded as `http://hope-lmstudio:1234/v1` (`seed/17-ai-provider-connection.ts:67`). That host does not resolve on a laptop.
   - Every LLM path, including the guardrail judge, fails with `SAFETY_CHECK_UNAVAILABLE`.
   - `scripts/generate-env-file.sh:349` sets the variable for the test env only.
   - Fixed locally for this reproduction by updating the SYSTEM row to `http://localhost:1234/v1` through `PUT admin/providers/llm/lm-studio?tenantId=00000000-…` as `super_admin`, then restarting `apps/text`.

Status of the two retest symptoms:
- **Symptom 1:** behaviour matches the PRD. The panel stays empty without EMR case notes. Close it with an explanation, and consider relabelling the panel.
- **Symptom 2:** not reproduced. The citation collision and the parent-content placement are real, and may be what the tester read as "missing" content. Next step: inspect the cluster consultation `01a13edc-…` for the same pattern, and check whether its final arrived before Generate (defect 1).

## Change History

- 2026-10-31 — Status Review.
  - BUG-412 (`5920fd0eb`) and BUG-413 (`ddbaaf038`) were merged into dev-2.3 and pushed (`44477a8db`); both were verified live locally.
  - Revisit notes now cite only the revisit's own lines, and an early Generate is no longer lost.
  - Retest symptom 1 (empty pre-summary) is expected per the PRD when no EMR case notes are supplied; reply to the tester with that.
  - Symptom 2 was not reproduced; the most likely explanation is the citation collision fixed in BUG-413.
  - Next: the tester retests on dev after promotion (cluster consultation `01a13edc-…` can be compared).
- 2026-10-31 — Split two findings into their own tickets: BUG-412 (a Generate sent before the session final is lost) and BUG-413 (revisit citation collision).

- 2026-10-31 — Spec comparison against ALaaS docs and local reproduction (see the two sections above). Retest symptom 1 matches the PRD's pre-summary definition; symptom 2 not reproduced. New findings: revisit citations collide with parent facts, an early Generate is lost with its job stuck `RUNNING`, job/consultation status mismatch, and the local seed LM Studio URL. No product code changed.
- 2026-10-11 — Final verification against the deployed cluster passed; status Completed.

- 2026-10-10 — Ticket scaffolded from GitHub issue #9 (no investigation yet).
- 2026-10-10 — Read-only investigation: backend open-key match beats a named parent (APPROVED parent → 409 / parent returned) and console hides Generate whenever the harness ever reported stages; plan + owner decisions OD-1..OD-3 recorded. Status stays Pending.
- 2026-10-10 — OD-1..OD-3 recorded as the agreed direction (the owner accepted the recommendations).
- 2026-10-10 — Second read-only investigation: Addendum added — open-key unique index blocks OD-1 as written (new OD-4), regression source 94c3a568d, RC-3 summary precedence.
- 2026-10-30 — Reopened (Status In Progress): tester retest on 2026-10-15 failed (signed past summary not under "Pre-summary — previous visit"; current-conversation content missing, consultation `01a13edc-f194-7369-96c7-43936861c98f`). Added "Retest Failure" section, hypotheses with code references and plan extension; overlap with BUG-057 and BUG-068 noted. Read-only; no code changed.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS — revisit chains its own consultation with a pre-summary; notes cite their own segments.
