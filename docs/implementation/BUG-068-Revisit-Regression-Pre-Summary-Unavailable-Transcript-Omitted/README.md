# BUG-068: Revisit regression: pre-summary "Unavailable" and the generated note omits the new conversation

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/68 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; no comments as of 2026-10-30) |
| Severity | High. Regression: the revisit's own conversation is missing from the generated note (clinical content lost from the note) and the briefing card fails |
| Related | BUG-057 (linked visit: "Nothing to summarise"), BUG-009 (retest failed 2026-10-15: current-conversation content missing from the summary, consultation `01a13edc-f194-7369-96c7-43936861c98f`), BUG-025 (retest: "No pre-summary is generated"), BUG-069, TASK-1092, TASK-1094, TASK-1096 |

## Requirement Analysis
Playground > Consultation Scribe, Windows 11, web admin console. Governance "Hematology Consultation v3" (the reporter says v2 on 2026-10-12, v3 on 2026-10-13). Reproducibility: deterministic regression observed 2026-10-13.

Steps: **+ New** > visit type **Revisit** > attach previous visit case notes manually > open the consultation > Record, capture dialogue > Stop > **Generate note** > read the pre-summary card and the note.

- Expected: (1) a previous-visit pre-summary generated from the attached case notes; (2) the generated note combines the previous summary and appends the new revisit conversation.
- Actual: (1) the card shows `Unavailable` with "The pre-summary could not be produced for this consultation."; (2) the generated note omits the current conversation completely.
- Evidence quoted in the report: live transcript `0:12 Doctor, I have pain in my. Elbow. I consulted. A doctor. In my nearby clinic and he said. It is because of tennis elbow. So I thought consulting. I thought. So I came here. Did you have any tablet means medicines? Yes, I had. Diclofene.` and the note result "omits the conversation transcript details". No screenshot or consultation id is given.
- Contrast with BUG-057: there the card is the benign "Nothing to summarise" after LINKING a visit; here the case notes were attached manually and the card is the failure state.

## Current State Evaluation
Read-only on `dev-2.3`; not reproduced.

**Pre-summary "Unavailable"**
- The card shows the failure text for ANY degraded reason other than `no_case_notes`: `PRE_SUMMARY_REASONS` maps only three codes (`no_case_notes`, `warm_start_unwired`, `empty_pre_summary`); everything else falls through to the generic sentence (`apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx:386-390`, `:441-443`) with the destructive `Unavailable` badge (`:421-426`). So the screen cannot say WHY (`text_unavailable`, `timeout`, `context_overflow`, `kv_exhausted`, `guardrail_blocked`, `redaction_unavailable`, `pre_summary_failed` all look the same). The real code is on the SSE event (`live-documentation.service.ts:2672-2682`, classifier `live-documentation/degrade-codes.ts`) and in the API log line "Warm-start pre-summary degraded" with `reason` (`summary/live-pre-summary.adapter.ts`).
- Manual case notes are written AFTER open by the console (`consultation-demo-screen.tsx:536-546`, `context.addCaseNote`), and the pre-summary reads them at live-session start via `SummaryService.generatePreSummary` (`summary/summary.service.ts:518-526`). The "no case notes" path would give the benign badge, so the reported `Unavailable` means a different failure after the guard. Candidates in that function, all unproven: the prompt-assembly step for the `pre-summary` prompt type (`:560-595`), the TEXT call (`callTextService`, `:597-612`), the new post-processing added around 2026-10-12/13 (`guardPreSummaryAllergies` `:615-619`, `resolveEarlierEncounters` `:550`, `guardPreSummaryStartedMedications` `:620-623`), or a prompt/seed change shipped with "Hematology Consultation v3" (working tree currently has uncommitted seed/prompt edits, e.g. `packages/database/src/prisma/db_main/seed/07-prompt-template.ts`; not part of this ticket).
- Commits since 2026-10-12 touching this area (from `git log --since=2026-10-12`) include task-1096 (`84ba68dfd`, `a28a0c296`) and task-1094 r3a/r3b; none was inspected for a pre-summary effect.

**Note omits the new conversation**
- The finalize reads the consultation's transcript and encounter-scoped artifacts. TASK-1094 r2c stages encounter 1 at open and only the first Start begins it (`f6d7389df`); transcript, summaries and context are stamped with `encounterSeq` (`summary.service.ts:623`, `ContextItem.encounterSeq`). A mismatch between the encounter the transcript is stamped with and the encounter the finalize reads would produce exactly "note without the new dialogue". Unproven.
- Post-pass guards added in TASK-1092/1094/1096 remove or restore text per encounter ("today-only sections carry only the current encounter, earlier-encounter blocks out", `a8b43c40e`; "restorers write only this encounter's clinical statements", `a28a0c296`). If the revisit's current-encounter lines are classified as an earlier encounter's, they would be stripped. Unproven.
- The reported transcript is a single short, noisy utterance (ASR output with fragmentary sentences); a "no usable facts" outcome from the fact extractor is also possible and would need the run's telemetry to separate from a pipeline bug.
- BUG-009's retest (2026-10-15, consultation `01a13edc-f194-7369-96c7-43936861c98f`) reports the same symptom: "Summary generated but some content from the current conversation is missing."

## Root Cause
Not determined. Hypotheses, ranked:
1. (Pre-summary, medium) The warm start degrades with a non-`no_case_notes` reason (TEXT/timeout/KV or a v3 prompt/seed problem) and the console flattens every such reason into one message. Verify with the SSE `presummary` event payload `error` field or the API log for the consultation.
2. (Note content, low-medium) An encounter-scoping defect (transcript or conversation facts attributed to a different `encounterSeq` than the finalize reads, or removed by a "today-only / earlier-encounter" post-pass) after the TASK-1092/1094/1096 changes. Verify by inspecting the consultation's `ContextItem` rows (TRANSCRIPT, ENCOUNTER_RECAP, RAW_SUMMARY with `encounterSeq`) and the harness run's fact ledger.
3. (Low) ASR content too thin to yield facts.
Confidence: low until a live consultation id and its run are inspected.

## Implementation Plan
Step 0 is investigative (orchestrator-owned, read-only on the cluster/dev stack, no DB writes):
0. Reproduce on dev: open a Revisit with manual notes (and one with a linked parent), Record 1 to 2 minutes of clear dialogue, Stop, Generate. Capture: the `presummary` SSE event (`status`, `error`), the API warn log "Warm-start pre-summary degraded", the consultation's context items with `encounterSeq`, and the harness run for the note. Pull the same data for `01a13edc-f194-7369-96c7-43936861c98f` if reachable.

Then TDD (RED first), depending on step 0:
1. `case-note-column.test.tsx` (or the console reason map): every closed degrade code from `degrade-codes.ts` renders a distinct, PHI-safe sentence; unknown codes keep the generic one.
2. `packages/applications` summary test: a consultation with own case notes whose pre-summary prompt path throws/times out degrades with the expected code; with notes present and the post-pass guards active it still returns content (guards never throw).
3. Revisit finalize test (harness/live-documentation): a consultation whose encounter 1 was staged at open and begun at first Start includes its transcript lines in the note input and in the post-pass "current encounter" set; dialogue is not removed as earlier-encounter text.
4. Regression test pinned on the reproduction from step 0.

File order (provisional): console reason map (`case-note-column.tsx:386-390`) > the failing stage found in step 0 (`summary.service.ts` or the note-composition / post-pass modules named by the run) > seed/prompt fix if v3 is the cause.

Verification:
- `pnpm --filter @arcaai/applications test src/services/consultation/summary src/services/consultation/live-documentation`
- `pnpm --filter @arcaai/admin-console test src/features/playground-consultation/components/scribe`
- `pnpm --filter @arcaai/applications build`, `pnpm admin:typecheck`
- Orchestrator: headed repro, both themes; the note must contain the revisit dialogue (tennis elbow, Diclofenac in the reporter's case).

## Risks / Open Questions (owner)
- OD-1: what changed between 2026-10-12 (v2, worked) and 2026-10-13 (v3, regression)? Is a governance/seed version bump the trigger, or a code deploy? Need the deployed api digest and the Hematology v3 publish time.
- OD-2: should the card name the cause (closed code to sentence), or stay generic for clinicians and keep detail for admins?
- Need from the reporter or the dev DB: a consultation id for this repro (none was given in the issue).
- Overlap: BUG-057 (same card, linked-parent path) and the BUG-009 retest (same missing-content symptom). Triage together so one root cause is not fixed twice; the pre-summary data source gap in BUG-057 is real and independent of this ticket's "Unavailable" state.
- Risk: touching post-pass guards can regress the safety guards added in TASK-1079/1092 (allergy, started medications); keep those tests green.

## Implementation Summary
Not started.

## Change History
- 2026-10-30: created from GitHub issue #68 (read-only investigation; no code changes).
