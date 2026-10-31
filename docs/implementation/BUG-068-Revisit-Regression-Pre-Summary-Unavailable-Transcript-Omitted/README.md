# BUG-068: Revisit regression: pre-summary "Unavailable" and the generated note omits the new conversation

| Field | Value |
|---|---|
| Status | Blocked |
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

## Owner Decisions
- **OD-1** (approved 2026-10-31, Tap Huynh): find the root cause of the 2026-10-12 to 2026-10-13 regression, using `git log` on `dev-2.3` and read-only dev-DB queries.
- **OD-2** (card wording, NOT decided): keep the generic clinician wording for failure codes. Open item.
- Shared with BUG-057 (OD-1/OD-2 there, 2026-10-31, Tap Huynh): a revisit's pre-summary reads its named previous visit. A named parent with no note says "The previous visit has no saved note."

## Investigation (2026-10-31, branch `agent/bug-057-068-revisit-briefing-68607a`)
Evidence sources tried: Grafana/Loki failed (HTTP 530, unreachable). There is no cluster kube context on this machine. The local dev DB only holds consultations from 2026-10-30 on, so the 10-13 run cannot be read.

**Pre-summary "Unavailable"**: no code cause found in the window.
- `generatePreSummary` as of `d63862658` (end of 2026-10-13) differs from 2026-10-12 only by the encounter stamp on the saved item (`42a31e59f`, `summary.service.ts`, after the TEXT call). Nothing in that diff throws.
- "Unavailable" is drawn only for an SSE `presummary` `degraded` with a code other than `no_case_notes` (`case-note-column.tsx`, `PreSummaryPanel`). The code therefore came from `degradeCode` on a thrown error: TEXT/timeout/KV/guardrail, or the `pre_summary_failed` fallback.
- The most likely class is a TEXT-side failure: the same day's TASK-1066 serving changes (`4508ef64f`, `6126e128f`: live lane borrows user-lane permits) run the warm start concurrently with the first live flushes. This is unproven. The code is in the API log line "Warm-start pre-summary degraded" (`reason`) for that consultation.

**Note omits the revisit conversation**: no defect found in the TASK-1066 stamping commits.
- Segments are stamped from a fresh consultation read (`transcript-record.service.ts:163`), and the composer carries the last encounter verbatim (`note-input-composer.service.ts`).
- Ranked hypotheses, unproven:
  - H1 (medium-low, present at HEAD): version skew on an appended encounter. The re-run uses the version the encounter-1 run executed (`consultation-workflow-dispatch.service.ts` ~`:611`). The live lane takes the newest published version of the slug (`live-documentation.service.ts:3316`, `findPublishedBySlug`). If Hematology v2 and v3 differ in node ids, `readLiveHandoff` filters the note outputs away (`:9941`), no note plan is attached, and the note is written without the transcript. This fits "v2 on 10-12, v3 on 10-13".
  - H2 (medium, fixed at HEAD by BUG-412 `235b18325`): a Generate sent before the session final was lost, and `summary/latest` showed encounter 1's note.
  - H3 (low): a ~12 s recording yields no live note output and no handoff note node ids, giving the same no-plan fallback as H1.

## Implementation Plan
No code change under this ticket until the run evidence exists. Fixing a guessed cause risks the TASK-1079/1092 guards. The BUG-057 change (merged on the same branch) is the only pre-summary change.

Needed to close (orchestrator / owner):
1. For a fresh repro on the cluster (Revisit, manual notes, Record about 1 min, Stop, Generate): the `presummary` SSE `error`, the "Warm-start pre-summary degraded" `reason` log line, and the consultation's `ContextItem` rows with `encounterSeq`.
2. Whether "Hematology Consultation v2" and "v3" share a slug and differ in node ids (tests H1).
3. Re-test at HEAD first: H2 is already fixed by BUG-412.

Acceptance criteria, once the cause is known: the card shows a ready pre-summary from the attached notes, and the note contains the revisit dialogue. A regression test is pinned on the reproduced run.

## Risks / Open Questions (owner)
- OD-2 (card names the cause, or stays generic): open.
- Unverified H1 is outside this lane's files (workflow-dispatch, live handoff). It needs its own owner if confirmed.
- Risk: touching post-pass guards can regress TASK-1079/1092; those suites are green on this branch.

## Implementation Summary
No code change under this ticket (root cause not determined, see Investigation). BUG-057 shares the pre-summary path and is fixed on the same branch.

## Change History
- 2026-10-30: created from GitHub issue #68 (read-only investigation; no code changes).
- 2026-10-31: OD-1 recorded (Tap Huynh). Regression investigation from the code (Loki unreachable, no cluster access, local DB has no 10-13 data): no cause found in the window; hypotheses H1-H3 and the evidence needed are listed. Status Blocked on run evidence.
