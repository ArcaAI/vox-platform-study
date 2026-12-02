# BUG-009 — Consultation Scribe revisit: old summary shown, no "Generate summary" action

- **Status:** Completed (closed 2026-11-07 by the owner after cluster QA on `dev-1d0c6ecb`; revisit note gaps moved to BUG-068)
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

## Investigation 2026-11-06 (read-only, `dev-2.3` @ `621a8e1be`, Loki on `hope-v2-dev`)

No code changed. Dev runs `dev-d3816bf1`-era builds: `621a8e1be` is local only, so its case-note fix is not in any log below.

### Per symptom

| Symptom | Still occurs? | Status |
|---|---|---|
| A. Revisit keeps showing the first visit's summary | No, in its reported form | Confirmed fixed: own consultation, own run, own draft on 2026-10-15 (logs below) |
| A2. Retest: nothing under "Pre-summary — previous visit" | Fixed in code by BUG-057, retest pending | Cause confirmed in logs; fix proven by TASK-1112 and the 2026-11-05 runs on the named-parent path |
| A3. Retest: "some content missing" from the note | Yes, likely, in a narrower form | Cause not proven; see below |
| B. No Generate action | On 2026-10-15: no, it was clicked. Today: likely hidden after a finished run | B1 confirmed in logs; B2 from code plus log counts, not run live |

### Timeline of retest consultation `01a13edc-…` (2026-10-15 UTC, tenant workflow `arcaai-gen-consultation`, template `arcaai-gen-soap-revisit`)

| Time | Event (sanitized) |
|---|---|
| 09:20:29 | `POST consultations/open` 201; run dispatched |
| 09:20:56 | Recording start; `Warm-start pre-summary degraded reason=no_case_notes`, node `n_presummary` |
| 09:21:46 | Recording stop (about 50 s) |
| 09:21:52 | `Fact ledger processed status=built factCount=4 encounterSeq=1` |
| 09:22:22 | `Harness draft persisted coverageStatus=complete coverageGapCount=0` |
| 09:23:09 | `POST :id/approve` 200: the first draft is signed |
| 09:24:46 | `POST :id/summary/async` 201, trigger `SUMMARY_REGENERATE`: Generate pressed after signing |
| 09:25:07 | `Harness draft adoption skipped — the note was already approved`, `adoptionSkipped=approved`, `gateDecision=FLAG` |
| 09:30:42 | Tester comments on the issue |

### Root causes

- **A2, confirmed.** The `no_case_notes` line is hypothesis H1 above, proven for this consultation. The cause was `generatePreSummary` guarding on the child's own case notes; BUG-057 now reads the parent chain first (`summary.service.ts:536`, `:548`). This supersedes "Symptom 1 matches the PRD" above: BUG-057 OD-1 chose to feed the panel from the parent note.
- **A3, new finding, confirmed as an event.** The second Generate was discarded. The tester signed the 09:22 draft, pressed Generate, and the new note was dropped at `harness-internal.service.ts:2471-2476`. So the note read at 09:30 was the first draft, built from 4 facts, and regenerating could not change it.
- **A3, suspected.** The missing content itself is unproven. `coverageStatus=complete` only says critical facts survived. The 2026-11-05 ArcaAI run shows the same shape: non-critical facts of today dropped with no warning (BUG-057 `evidence/issue-68-runtime-notes.md`). The citation-collision explanation in the 2026-10-31 Change History is not supported or ruled out by these logs. The 01a13edc rows are gone (dev DB reset 10-18), so the note and ledger cannot be compared.
- **B1, confirmed.** The button existed on 2026-10-15: the only console caller of `summary/async` is `handleGenerate` (`consultation-demo-screen.tsx:731`), wired only through `onGenerate` (`:1054`). The harness routes logged 09:20-09:23 show `draft` and `trajectory` but no `progress` post, so `stages` stayed empty and `harnessActive` was false. This is why the 2026-10-11 comment could say Generate was "already offered".
- **B2, suspected from code.** `harnessActive` is unchanged (`consultation-demo-screen.tsx:872`): any stage ever seen hides Generate, even on the closed frame. The fold keeps stages on terminal frames (`harness-progress.service.ts:148-151`) and the client keeps the snapshot (`api/hooks.ts:242-272`). Stages do arrive now: 78 `internal/harness/consultations/:id/progress` 200s in the last 24 h. So decision OD-2 (Generate stays available) was never implemented. The test fixture hides it by sending `stages: []` (`__tests__/consultation-demo-screen.test.tsx:670`).
- **B3, from code.** Nothing refuses Generate on a signed note. The button checks only pending and recording (`case-note-column.tsx:953-954`). The route's `assertRequestable` is documented for manual-trigger refusals (`consultation.controller.ts:2795-2822`), and `classifySessionFinal` returns `locked` without a visible refusal (`encounter-refinalize.ts:38`). The full branch after `locked` was not traced, and approved-note behaviour on the current build was not run.

### Proposed fix (needs approval; one change, Standard tier unless the server guard is taken)

1. Console: `harnessActive` becomes in-flight only (`stages > 0 && !closed`), and Generate is withheld when `isClosed` (`:357`). Fix the `:670` fixture to carry stages. Layer: console only, no risk flag.
2. Server: answer 409 `CONSULTATION_APPROVED` on `summary/async` for a locked consultation, instead of running a job whose result is thrown away. Layers: applications, API. Risk flag: public API contract, so Major, with the generated artifacts and e2e.
3. Missing content: treat with BUG-068's open non-critical fact drop; not a BUG-009 fix.

### Overlap

- #57 duplicates the A2 retest symptom, and its fix covers it.
- #68 overlaps A3 (missing conversation). Keep #9 only for B and the regenerate-after-sign finding.
- #25 is separate: live note leaking into the panel on a no-history consultation. Same panel, different cause.
- #69 is a feature that builds on the parent chain; no overlap in cause.

### Logs queried

Datasources: `loki`, `prometheus`, `tempo`; only Loki used. Only namespace: `hope-v2-dev`.

- **Retention seen:** `hope-api` has 0 streams for 2026-09-20 to 10-05 and data from the 10-05 to 10-08 window, about 30 days. The original 2026-09-28 report is outside it. Query length limit is 30d1h.
- **`hope-api`, `Request failed` on summary routes, three 24 h slices ending now, now-1d, now-2d:** only 404s while no note or pre-summary exists yet (`SUMMARY_NOT_READY` 109 / 17 / 10, pre-summary `HTTP.NOT_FOUND` 38 / 16 / 1), a few 400/403/429, and `live-summary/stream` 404 (60 and 23 in the older two slices). No 5xx. Nothing points to a save or fetch failure.
- **`summary/async`, last 24 h:** 33 × 201, no other status; 4 `SUMMARY_REGENERATE` harness starts. Console and API callers cannot be told apart.
- **Warm start, last 24 h:** 11 × `no_case_notes`, no other reason. Whether those had a named parent is unknown.
- **`adoption skipped`, last 24 h:** empty.
- **`hope-text`, summary plus error filter, last 24 h:** empty.
- **Not covered:** the 7-day window as a whole. Every broad query over 48 h or more timed out at the Grafana client, so days 3 to 7 have no aggregate. `query_loki_patterns` returned 404. The `hope-text` error count timed out. `hope-harness-worker` lines were matched only in the 01a13edc search.

### Not verified

- No live run on this pass, so B2 and B3 are unconfirmed on the running build.
- Rancher and Postgres MCP were not connected; Argo was not queried. The deployed build id is taken from the 2026-11-05 notes.
- Both issue screenshots were not inspected.

### Open questions (owner)

- OD-A: should a signed revisit offer Generate at all, or an addendum path? Recommended: no Generate after signing.
- OD-B: take the server 409 now, or the console gate only?
- OD-C: does #9 close once B is fixed, leaving A3 under #68?

## Symptom Recheck (2026-11-06, `dev-2.3` @ `601711483`, code and unit tests only, no live run)

| Symptom | State on `dev-2.3` | Evidence |
|---|---|---|
| Revisit shows the first visit's summary | Fixed | Own consultation since `b4c248f92`; `TASK-1112` cluster e2e |
| Nothing under "Pre-summary — previous visit" | Fixed | `generatePreSummary` reads the chain before its guard (`summary.service.ts:536-566`) and the note in signed > modified > raw order (`prior-visit-summary.ts:37`) |
| No Generate after a finished run | Fixed | `399693629`: `harnessActive` is in-flight only, `canGenerate` refuses signed or closed visits (`consultation-demo-screen.tsx:873-875`) |
| Generate after signing discards the note | Fixed in the console and on the server | `assertRequestable` refuses a locked consultation (OD-B, see Change History) |
| Note misses today's content | Ledger cause fixed by #68 (`e53d7a068`); real speech unproven | #68 owns it. `recordingEndMs` is display data only, so it does not trim a note |
| Live transcript shows the previous visit's lines | **Fixed here** | See Change History |

The last row was seen in the 2026-11-06 validation. The SDK store cleared `transcriptSegments` only on tenant switch and logout, and `setTranscriptSegments` has no production caller, so lines stayed across every consultation change in a page session, including a change of patient. The stored transcript was never affected.

## Cluster QA (2026-11-07, build `dev-734675c8`, `admin.taphuynh.dev`)

Tenant ArcaAI, acting as `arcaai_doctor_bren` under `super_admin` (owner approved the run, the signing and the persona in this session). Workflow Breast & Endocrine Consultation v2, manual note trigger. Speech came from HOPE's `text-to-speech` agent, fed in place of the microphone, so capture, STT and the note ran for real.

Data, all synthetic: visit `01a1b35e-570d-71c6-9b0c-e806e9118de4` (`QA-1107-A`, now `CLOSED_COMPLETE`), revisit `01a1b361-7e9b-747c-be58-c3b8a037679f` (`QA-1107-A`, `APPROVED`), `01a1b366-7e9d-74db-8895-f4a2d1af906a` (`QA-1107-C1`, `CLOSED_INCOMPLETE`), and `01a1b369-7680-…` (`QA-1107-D1`), `01a1b36a-546f-…` (`QA-1107-D2`), `01a1b36b-e172-…` (`QA-1107-D3`), all `CLOSED_INCOMPLETE`. Other sessions also used `QA-1107-A` with this doctor; their rows are not part of this run.

| Symptom | Result | Evidence |
|---|---|---|
| Signed past summary under "Pre-summary — previous visit" | PASS | The card on the revisit shows that title and the signed note's diagnosis, Hb 9.1, ferritin 8, ferrous sulfate and 4-week repeat. `pre-summary/latest` 200 |
| Revisit gets its own note with today's content | PARTIAL | Own consultation, parent set, parent closed, own note `01a1b364-cf57-…`. Most of today is in it, but see Note accuracy |
| Generate offered on the revisit | PASS | Enabled once STOPPED, and it ran (201). Gone on signed visits, after reselecting too |
| Live transcript clears when the consultation changes | PASS | Same patient: visit 1's lines were on the page; opening the revisit showed "No transcript yet"; recording showed only today's lines. Change of patient, no reload: `QA-1107-D1`'s ankle lines were on the page, and opening `QA-1107-D2` showed "No transcript yet". Same again from D2 to D3 |
| Note request on signed or closed gets 409 with a message | PASS | API: `APPROVED` and `CLOSED_COMPLETE` 409 `CONSULTATION_APPROVED`, `CLOSED_INCOMPLETE` 409 `CONSULTATION_CLOSED`. Stale screen: closed toast seen on screen (`evidence/2026-11-07-closed-toast-and-live-note-on-new-patient.jpg`); signed toast read from the page, text "This consultation is signed, so its note can no longer be regenerated.", not captured in a screenshot. Note id and length unchanged |

**Note accuracy (revisit).** Spoken and kept: dry cough 10 days, night wheeze, better energy, constipation, Hb 10.4, peak flow 320, lactulose, continue iron, 2-week return. Wrong or missing:
- "Mild asthma" is absent from the note, though the live summary had it.
- "2 puffs as needed" is absent. "No fever" is absent.
- "The patient will prescribe a salbutamol inhaler" names the wrong actor.
- "Peak flow remains 320" invents a comparison; no earlier value exists.

The consultation showed `AWAITING_REVIEW`, `NOTE_COVERAGE_GAPS:1`, and "Unclear, check the recording" for the lactulose lines. Owner of this area: #68. Fact ledger rows were not read.

**New defects (not fixed; reported per the QA brief).**
1. **High: one patient's live summary shows on another patient's new consultation.** A new `QA-1107-C1` consultation showed `QA-1107-A`'s live summary ("Primary Diagnosis: Iron deficiency anemia", "mild asthma", "salbutamol"). It stayed after impersonation was revoked, under `super_admin` with no consultations listed. Cause, from code: `useArcaLiveSummary.stop()` keeps `snapshot` and only `start()` clears it (`useArcaLiveSummary.ts:51`, `:62`); `selectConsultation` calls `live.stop()` (`consultation-demo-screen.tsx:550`), so the snapshot stays until a saved note covers it. Same class as the transcript fix, and #25's symptom on a new path. Confirmed in the normal flow, no reload: record `QA-1107-D2` until live sections appear, Stop, New, open `QA-1107-D3`. D3's Case note shows D2's "Sore left ankle for 5 days after a fall" under Running SOAP, and Copy is enabled. D1 to D2 did not show it, but D1's live note had no sections by then, so a short recording can miss it.
2. **Medium: the stored transcript is not shown for a real-speech visit.** After a reload or reselect the panel says "No transcript yet" although 14 rows exist (13 `TRANSCRIPT_SEGMENT`, 1 `STT_AGGREGATE`). `transcriptText` needs exactly one row (`consultation-demo-screen.tsx:462`). Long-standing after a reload; `7c19d2db6` also makes it visible when switching away and back in one page, where the old lines used to remain.
3. **Low: impersonation banner goes stale.** The session lost impersonation mid-recording (cause unknown; other sessions share this browser session), and `recording/stop` answered 403 while the banner still said impersonating. A reload and re-acting recovered it, with nothing lost.

**NOT RUN:** light and dark theme checks, axe, ALaaS revisit path, a real microphone, the tester's own account.

**Recommendation.** Do not close #9 yet. Close it once the owner confirms the note-accuracy gaps move to #68 (OD-C) and defects 1 and 2 have their own tickets. Defect 1 should be fixed first.

## Cluster Re-check (2026-11-07, build `dev-1d0c6ecb`)

Same method and persona as the Cluster QA. Data: `QA-1107-E1` (`01a1b397-1803-…`), `QA-1107-E2` (`01a1b398-7b5f-…`), both closed afterwards.

| Check | Result | Evidence |
|---|---|---|
| Previous patient's live note on a new consultation | PASS | E1 recorded until sections appeared, Stop, New, E2 opened, no reload. E2: no "wrist" anywhere on the page, Case note "No draft yet", Copy disabled, "No transcript yet" (`evidence/2026-11-07-new-patient-clean-after-stop.jpg`) |
| A visit keeps its own live note after Stop | PASS | E1's Case note still showed its note 8 s after Stop; it returned when E1 was reselected |
| Stored transcript on a real-speech visit | PASS once a note exists | 21 rows, aggregate 791 characters. Shown after Generate, and after a full reload and reselect (`evidence/2026-11-07-stored-transcript-after-reload.jpg`) |

**Remaining limit.** A stopped visit with no note yet still says "No transcript yet" after switching away and back or reloading, because `useTranscriptions` runs only once a draft exists (`consultation-demo-screen.tsx`). The rows are stored and return once a note is generated. Low.

**NOT RUN:** the citation highlight, because no clickable citation appeared in this view; light and dark themes; axe.

## Change History

- 2026-11-07 — Cluster re-check on `dev-1d0c6ecb` (section above): live-note leak fixed, stored transcript shown once a note exists. Status stays Review.

- 2026-11-07 — Cluster QA defects 1 and 2 fixed, at the master session's request; console only, so no SDK change, changeset or SDK build. `consultation-demo-screen.tsx`: the live snapshot is used only when its `consultationId` matches the consultation on screen; `useArcaLiveSummary.stop()` still keeps it, so a visit keeps its own live note between Stop and the saved note. The stored transcript is the single row, else the `STT_AGGREGATE` row, which is also what citation offsets point into, so citation snippets and highlights now work on real-speech visits. After a note exists, the panel shows that plain text in place of the live paragraphs, as typed visits already did. RED: 2 failed, 2 passed (the two regression guards). GREEN: `consultation-demo-screen.test.tsx` 45 passed; eslint clean on the changed source. Run with `--no-cache --fsModuleCache=false` against copies of the primary checkout's built packages, since removed. Not run: typecheck, build, cluster re-check. Defect 3 not fixed. Status stays Review.

- 2026-11-07 — Cluster QA on `dev-734675c8` (section above): four symptoms PASS, revisit note PARTIAL, three new defects reported, none fixed. A second run in the exclusive browser slot proved the transcript clearing across patients and the live-note leak in the normal flow. Status stays Review.

- 2026-11-06 — OD-B taken: the owner's follow-up on this session accepted the recommendations ("following best practices and recommendations"). OD-C: #9 closes after QA, with remaining missing-content work under #68; the issue itself is not touched here. `POST :id/summary/async` now answers 409 `CONSULTATION_APPROVED` (APPROVED, CLOSED_COMPLETE) or `CONSULTATION_CLOSED` (CLOSED_INCOMPLETE) in both trigger modes, through `assertStatusContentWritable`, the lock `ConsultationLifecycleGate` now also uses. Risk flag: public API contract, so Major; changeset is major for `@arcaai/vox` and `@arcaai/vox-node`. Test impact: the old `manual + %s passes` case pinned the discard, so it now covers STOPPED only. No e2e caller requests a note on a signed visit. RED: 4 failed, 107 passed. GREEN: 111 passed (`summary-trigger.service.test.ts`, `consultation-lifecycle.service.task1045.test.ts`), run against the primary checkout's built packages. After that run, only an unused import was removed from the gate. Console toast reworded, no test (copy only). NOT RUN, for the orchestrator: the new assertion in `consultation-lifecycle-task1045.spec.ts`, `api:openapi:check`, `api:portal:check`, build, typecheck, lint. The three OpenAPI files were patched by hand with the controller's text, because regenerating needs a build; regenerate them at the gate. Status stays Review.

- 2026-11-06 — Live transcript scoped to one consultation. `agenticStore.setConsultation` clears `transcriptSegments`, `currentTranscript` and `currentInterim` when the bound id changes or is unbound; a same-id refresh and the first bind keep them. Changeset: `@arcaai/vox` patch. RED: 2 failed, 106 passed. GREEN: 108 passed (`agenticStore.test.ts` only, per lane rules). Not run: SDK typecheck, lint, build, live panel check. Status stays Review.

- 2026-11-06 — Console Generate fix, approved by Tap Huynh in chat (proposed fix item 1; the server 409 was not taken). `consultation-demo-screen.tsx`: `harnessActive` is in-flight only, and new `canGenerate` also withholds Generate on signed or closed visits. Tests: 3 new, fixture now carries stages. RED: 2 failed (Generate absent after a finished run, present on a signed visit). GREEN: playground-consultation 45 files / 495 tests; admin-console typecheck and eslint clean. Not committed, not deployed; runtime check in both themes and axe NOT RUN. API callers can still regenerate on a signed visit. Status stays Review.

- 2026-11-06 — Read-only re-investigation with Loki (section above). Retest consultation timeline recovered: pre-summary `no_case_notes` confirmed; the tester signed, then pressed Generate, and that note was discarded. `harnessActive` never changed, so OD-2 is unimplemented. No code changed; status stays Review.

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
- 2026-11-07: closed by the owner (Tap Huynh) after cluster QA on `dev-1d0c6ecb`: High live-note leak and stored transcript PASS. Revisit note gaps ("mild asthma", "2 puffs as needed", "No fever", "the patient will prescribe") moved to BUG-068. Remaining Low limit: a stopped visit with no note says "No transcript yet" after a reload.
