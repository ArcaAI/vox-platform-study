# BUG-068: Revisit regression: pre-summary "Unavailable" and the generated note omits the new conversation

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/68 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; no comments as of 2026-10-30) |
| Severity | High. Regression: the revisit's own conversation is missing from the generated note (clinical content lost from the note) and the briefing card fails |
| Related | TASK-1111 (coverage warning on the case note), BUG-057 (linked visit: "Nothing to summarise"), BUG-009 (retest failed 2026-10-15: current-conversation content missing from the summary, consultation `01a13edc-f194-7369-96c7-43936861c98f`), BUG-025 (retest: "No pre-summary is generated"), BUG-069, TASK-1092, TASK-1094, TASK-1096 |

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
- **OD-2** (decided 2026-10-31 by the orchestrator under owner delegation, Tap Huynh): the card names the cause in one short, plain clinician sentence per closed degrade code; admin detail stays in the logs.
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

## Root Cause (confirmed 2026-10-31 from Loki, Prometheus and the deployment repo)
**Pre-summary "Unavailable": LM Studio restarted on every dev promotion on 2026-10-13 and served "No models loaded"; the gateway misfiled that as the terminal `pre_summary_failed`.**
- The reporter's run (tenant `50000000-…-0001`, clinician JWT, consultation `097f961b18f9`, trace `2d5a9828de557d18188831d77c887974`): recording start 07:24:41 UTC; hope-text `text.lmstudio.ensure_skipped … "All connection attempts failed"` (07:25:08), two `generation.retry`, then `generation.failed … 400 "No models loaded. Please load a model…" code PROVIDER_INVALID_REQUEST` and `POST /api/v1/generate 422` (07:25:18). hope-api `Warm-start pre-summary degraded … reason "pre_summary_failed"` (07:25:18). The same outage failed the live flush (`context-judge.unavailable 503`, `flushFailed true, degradeReason text_unavailable, sectionCount 0`).
- Why 10-13 and not 10-12: `kube_pod_container_status_restarts_total{pod=~"hope-lmstudio.*"}` shows ONE pod across 10-11/10-12 (`7d546d96df`) and about 12 new ReplicaSets on 10-13 (`6d4ff79f6f`, `cc99bc665` (07:00Z), `77bc4c6876`, `9d94c88f5`, …). The deployment repo has 11 `promote(dev)` commits on 10-13 (`e89c918` … `083db6d`; 1 on 10-12), and every one re-pins `hope-v2/lmstudio` to a NEW digest (`e54f800f…` on 10-12, then `26b1bc4d…`, `bdee860b…`, `74beb351…` (`0b06b5d`, 07:20Z), `ada76938…`, `a71e0a9f…`). So each pipeline rebuilds a non-reproducible LM Studio image, Argo rolls the pod, and the models are unloaded until the sync reloads them. Loki totals 10-11..10-15: 30 `context_overflow` (service-account e2e batches of 3, 10-13 06:42-08:25Z), 2 `pre_summary_failed`, the rest `no_case_notes` / ready.
- In this lane: `degradeCode` had no rule for "No models loaded", so a model-server outage got the terminal fallback. That means no retry (`LivePreSummaryAdapter` retries only `text_unavailable`) and the generic sentence on the card.
- Outside this lane (for the orchestrator / deployment owner): (a) the LM Studio image digest changes on every pipeline, so every dev promotion restarts the GPU model server; (b) each promotion also grows `overlays/dev/kustomization.yaml` by about 840 lines (24 709 lines on `f9165e8`, 29 029 on `ad02892`), which looks like duplicated patch blocks in `promote.sh`.

**Note omits the conversation: NOT resolved; stopped (outside this lane).** For the same consultation, Stop was at 07:25:25. The API logged `Resumed recording transcript is not the newest recording of this governed consultation — the newest one re-finalises`. The live-handoff note plan then polled about 3 min (`still composing`) and composed with `Fact ledger not current after the wait — those encounters stay verbatim and uncovered, encounterSeqs [1]` (07:28:47), `strategy single_pass`. The live sections were empty because of the outage above. Whether the harness note read that plan, and why the revisit dialogue is absent, sits in the live handoff / workflow dispatch / harness, none of which this lane owns. Next read: the harness-worker run for job `harness-doc-4571f783-f532-48b0-be3d-ae0996122ad5` and the consultation's `ContextItem` rows with `encounterSeq`. The earlier hypotheses H1 (version skew) and H2 (Generate lost, fixed by BUG-412) still stand.

**Note omits the conversation: follow-up read, 2026-10-31 (orchestrator; Loki + dev DB, read-only).**
- The dev DB was reset on 2026-10-18 (oldest `Consultation`/`ContextItem` row 10-18 08:10), so the 10-13 rows, the composed prompt and the draft are gone. What follows is from Loki only.
- Timeline for consultation `097f961b18f9` (hope-api, hope-stt): ONE STT session (`01a13426-290d…`), ONE `POST internal/stt/transcripts` 201 at 07:25:25.63 (context item `01a13426-e0bb…`), ONE `TranscriptionCreated`. The handler classified it `stale` ("not the newest recording of this governed consultation") and started nothing. Generate (07:25:35) registered `harness-doc-4571f783…`. The **hope-api pod was replaced mid-job** (`6f559dcb55` → `7898b779c4`, routes re-mapped 07:26:23): another dev promotion rolled the gateway, on top of the LM Studio restarts above. The note plan waited for encounter 1's fact ledger until 07:28:47, then composed `single_pass` with that encounter verbatim and uncovered. Job COMPLETED 07:29:22; `Harness draft persisted … gateDecision null, coverageStatus "unchecked", coverageGapCount 1`.
- `stale` on 10-13 was a catch-all. The deployed `resumedSessionPlan` returned `stale` for ANY governed final that was not the last aggregate, including one that was not in the aggregate list at all. TASK-1092 (`354336ad3`, 2026-10-22) added the `refinalize-owned` branch and the `refinalizeOwnsSessionFinal` pre-check, so at HEAD that case is routed to the encounter re-finalisation. Which other aggregate made this final look non-newest cannot be read any more.
- Most likely cause (medium): the fact-ledger job for encounter 1 needed TEXT (LM Studio was down, and the gateway pod that owned the job was replaced at 07:26), so no ledger came. The note was then written from a verbatim transcript with no fact coverage, and the model left the revisit dialogue out. The draft was saved as a normal note although the harness itself reported one uncovered encounter.
- Still a gap at HEAD: nothing in the console reads `coverageStatus` / `coverageGapCount` (`grep` over `apps/admin-console/src` and `packages/agentic-sdk-v2/src`: no hits), so a note known to leave an encounter uncovered looks like a complete one. Surfacing it is a product/UX decision, not a fix that can be made silently.
- Not reproducible from here: the test stack runs no TEXT model, and the 10-13 rows are gone. A fresh dev repro needs the same conditions (governed revisit, TEXT down during the ledger) and is only worth doing once the coverage warning is decided.

## Implementation Plan
1. `degrade-codes.ts`: "No models loaded" / "model not loaded" → `text_unavailable`, so the warm start retries once and the card names an outage. RED test `degrade-codes.model-not-loaded.bug068.test.ts`.
2. `case-note-column.tsx` (OD-2): one plain sentence per closed failure code (`context_overflow`, `kv_exhausted`, `text_unavailable`, `timeout`, `output_truncated`, `guardrail_blocked`, `redaction_unavailable`). The terminal fallbacks keep the generic sentence; the badge stays `Unavailable`.
3. Not here: the LM Studio rebuild-per-pipeline, the overlay growth, and the note-omission path (listed above).

## Risks / Open Questions (owner)
- The LM Studio digest churn will keep producing this outage on every dev promotion until the image is reproducible or pinned.
- The note-omission half needs the harness run read (above).

## Implementation Summary
- `packages/applications/src/services/consultation/live-documentation/degrade-codes.ts`: `MODEL_NOT_LOADED` → `text_unavailable`.
- `apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx`: OD-2 sentences.
- Evidence: RED `expected 'pre_summary_failed' to be 'text_unavailable'`, then GREEN; console RED `expected 'The pre-summary could not be produced…' not to match`, then GREEN (scribe tests 22 files / 246 tests). Gate ② totals are in the Change History.

## Change History
- 2026-10-30: created from GitHub issue #68 (read-only investigation; no code changes).
- 2026-10-31: OD-1 recorded (Tap Huynh). Regression investigation from the code (Loki unreachable, no cluster access, local DB has no 10-13 data): no cause found in the window; hypotheses H1-H3 and the evidence needed are listed. Status Blocked on run evidence.
- 2026-10-31 (wave 2): root cause of the pre-summary half confirmed from the cluster logs (LM Studio restarted per dev promotion, misfiled as `pre_summary_failed`). In-lane fix plus OD-2 wording; the note-omission half is stopped for the orchestrator with its evidence. Status Review.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.
- 2026-10-31: note-omission half read from Loki (dev DB reset 10-18, rows gone): one session and one transcript; the 10-13 `stale` catch-all (narrowed by TASK-1092 `354336ad3`); the gateway pod rolled mid-job; the draft persisted with `coverageGapCount 1` that no console surface shows. Most likely: no fact ledger (TEXT down), so the note was composed uncovered. Open: whether to surface coverage gaps on the note. Status stays Review.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): note half PASS (encounter 2 transcript in the note, coverage complete); text_unavailable path NOT RUN.
- 2026-11-05: live recheck of #68 on dev-d3816bf1 (Global, General Medicine v1, synthetic). Linked revisit: pre-summary ready, note includes the new conversation with real speech. Not closable: pasted case notes go to the previously selected consultation, across patients, or are dropped on a fresh page (`consultation-demo-screen.tsx:599`, `useArcaContext.ts:64`). With no fact ledger the note still omitted the dialogue, behind the coverage warning. Evidence: BUG-057 `evidence/issue-68-*`. Status stays Review.
- 2026-11-06: pasted case-note fix, approved by Tap Huynh in chat. `addCaseNote` takes an optional `consultationId` (additive, `useArca.ts`, `useArcaContext.ts`, `types/context.ts`); the console passes the id it just opened; the New form clears after a successful open. RED: 2 SDK tests (posted to `cons-1` / threw `No active consultation`), 2 console tests. GREEN: vox hooks 98 files / 1158 tests, playground-consultation 45 files / 492 tests, typecheck both, eslint clean. Not committed, not deployed, live retest NOT RUN. Status stays Review.
- 2026-11-06: ArcaAI tenant retest (Hematology v2, real speech, old console, case note posted by hand to the opened id). Pasted note only: pre-summary and note correct. Linked revisit: pasted note ignored by the model, and today's non-critical facts dropped from the note with no warning. Fixed console not yet run live; misfile scan NOT RUN. Details: BUG-057 `evidence/issue-68-runtime-notes.md`. Status stays Review.
