# BUG-412 — Generate clicked before the STT session final is silently lost; its job stays RUNNING

- **Status:** Review
- **Type:** bugfix
- **Source:** Found during the local reproduction of BUG-009 on 2026-10-31 (no GitHub issue yet). Local-only number.
- **Severity:** High. The clinician's explicit Generate does nothing, and the UI is told it is running. No error ever surfaces.
- **Related:** BUG-009 (where it was found), BUG-066 (streaming session drops; a dropped session never delivers its final), TASK-1092 (N2/N3/N4 encounter re-finalisation), TASK-1101 (summary trigger mode)

## Requirement Analysis

Expected: after Stop, clicking Generate always ends in a note or a visible failure, whether or not the STT session final has arrived. The ALaaS PRD (`ALaaSDocs/docs/technical/07-note-generation.md`) makes `DECOUPLED` the default: Stop never generates, and the click is the only trigger. A click must not be absorbed by a stop-path generation that this mode never runs.

Actual (reproduced locally):

1. Stop on a governed consultation. The STT final has not arrived yet, so there is no `FULL_TRANSCRIPT`, while `segmentSeqHead > 0`.
2. `POST consultations/:id/summary/async` returns **201** with a `harness-doc-…` jobId.
3. Gateway log: "Note request joins the stop — its session final has not folded the new speech into the transcript yet" (`lane=governed`).
4. The final then arrives. Gateway log: "Governed session final (FULL_TRANSCRIPT) — left to the encounter re-finalisation". Nothing runs.
5. `GET consultations/jobs/:jobId` reports `RUNNING`, `progress 10` indefinitely; three such clicks were lost. A Generate sent AFTER the final completes normally (~30 s).

## Current State Evaluation

- `packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize.ts:51` `transcriptFinalPending` returns `true` when there is no `FULL_TRANSCRIPT` item (`if (!item) return true`), or when `segmentSeqHead` > the item's `segmentCount`.
- `…/workflow-dispatch/encounter-refinalize.service.ts:283-295`: for `trigger === 'explicit'` on a `STOPPED` consultation with a pending final, the request returns `{ kind: 'coalesced', jobId: null }`. It assumes "the stop path owns that generation".
- The stop path does not generate in this configuration:
  - `NoteGenerationService` logs "Legacy auto-summary stood down — a tenant-authored workflow governs this consultation".
  - `ConsultationEventHandler` logs "Auto-summary disabled — skipping pipeline", and on the final, "left to the encounter re-finalisation".
  - No re-finalisation was recorded for a request that was coalesced earlier.
- The job registry still registers a job for the coalesced request ("Registered harness note-generation job" right after the join), so the client polls a job nothing will ever finish.
- Not yet read: what the re-finalisation does on a `governed` session final, and whether it is meant to pick up a coalesced explicit request. Some marker is needed for that, and none was found in the logs.

## Hypotheses

- **H1 (high):** "coalesce into the stop" is only correct when the stop path will generate (auto-summary on). In DECOUPLED or governed mode nothing owns the generation, and the request is dropped.
- **H2 (medium):** the session-final handler is meant to run a pending explicit request, but the coalesce path records no pending marker for it, unlike the section-regenerate queue (`queueSectionRegenerate`, TASK-1092 N4).
- **H3 (low):** the registered job should not exist for a coalesced request; it was meant to be attached to the stop's job id, which is `null` here.

## Implementation Plan

TDD, layer order Services > API.

1. Unit test, `encounter-refinalize.service`: governed, auto-summary off, STOPPED, no `FULL_TRANSCRIPT`, explicit request. Expect it NOT to be dropped: either recorded as pending and run when the final arrives, or run against the segments with a `coverage: unchecked` marker (TASK-1092 N3 already covers a note written before the final).
2. Unit test, session-final handler: a pending explicit request recorded in step 1 is generated exactly once when the final lands, and that job completes.
3. Job registry test: a coalesced request never returns a job that cannot complete. It must return the job that will run, or fail fast.
4. Timeout guard: if the final never arrives (BUG-066), the pending request runs on the segments after a bounded wait, or fails the job with a named error. No permanent `RUNNING`.
5. **OD-1 decided (owner, 2026-10-31): wait, bounded.**
   - An explicit Generate before the final is recorded as pending, and it runs exactly once when the final arrives.
   - If the final has not arrived within a bounded timeout, it runs on the live segments, marked `coverage: unchecked` (the TASK-1092 N3 path).
   - It never hangs.
   - The timeout is configuration (settings registry, `open-to-default`), not a literal.

Verification: `pnpm --filter @arcaai/applications test src/services/consultation/workflow-dispatch`, `pnpm --filter @arcaai/applications build`. Live check: Stop, then Generate before the final, then deliver the final; expect a note and a `COMPLETED` job.

Reproduction recipe (local, no microphone):

1. `POST consultations/open`, then `POST …/start`.
2. Inject text with `POST internal/stt/segments` (headers `X-Internal-Service-Key` = `API_GATEWAY_KEY`, `X-Internal-Tenant-Id`).
3. `POST …/stop` with `{"waitForFinal":false}`, then `POST …/summary/async`.
4. Deliver the final with `POST internal/stt/transcripts` and `metadata.sessionId` = the segments' `sttSessionId`.
5. Poll `GET consultations/jobs/:jobId`.

## Implementation Summary

Confirmed **H1 + H2**. On encounter 1 of a governed consultation whose earlier run had ended (processing `FAILED`), the session final classifies as `first`, the stop path starts nothing, and the coalesced request had no marker, so nothing ever ran it. The job was watched (`NoteGenerationService.watchNoteJob`), but the watch only settles on a lifecycle change, and none came. H3 is not the cause: the watched job is the correct one to hand back once something runs.

What changed (OD-1, "wait, bounded"):

1. **Pending marker on coalesce.** `EncounterRefinalizeService.refinalize`: a whole-note explicit request that arrives while the final is pending is recorded at `consultation:note-refinalize:pending-request:<id>`, with its deadline in the sorted set `…:pending-request:due`. The record uses `SET NX`, so a second click while waiting joins the same request. The caller still gets `coalesced`, so the client's job stays watched. Section regenerates keep the TASK-1092 N4 queue unchanged. With no Redis to record in, the request runs at once on the live segments instead of being dropped.
2. **Run once on the final.** `onTranscriptionCreated` first makes the stop's own decision, then `runPendingOnFinal`. Once FULL_TRANSCRIPT covers `segmentSeqHead`, the request is taken atomically (Lua GET+DEL+ZREM) and replayed exactly as a Generate sent after the final would be (`refinalize`, trigger `explicit`). A request that would join a generation the final just started coalesces onto it. Where the explicit rules leave the start to the caller (default lane, no note yet), it starts harness-doc on the client's own `jobId` without `supersede`, so an auto-pipeline run of the same final is not terminated.
3. **Bounded fallback.** `sweepPendingNoteRequests` runs every 5 s on each replica, and taking a request is atomic. A request past its deadline:
   - joins a generation already in flight (`SUMMARIZING`);
   - otherwise runs on the live segments: on the governed lane as a governing-run supersede keyed `refinalize:segments:<head>:<jobId>`, on the default lane as a harness-doc start on the client's `jobId` with `supersede`.
   The note writer reports a note written before its final as coverage `unchecked`, and the late final re-finalises it (TASK-1092 N3, `harness-internal.service.ts`, unchanged).
4. **No orphaned job.** A waiting request that cannot run settles its job `FAILED` directly (`IConsultationJobService.notifyFailed`), which does not depend on a lifecycle change firing:
   - a start that fails: the start's reason, e.g. `NOTE_REFINALIZE_FAILED`;
   - a consultation that was approved, closed, reopened or deleted meanwhile: `NOTE_REQUEST_NOT_RUN`.
   Every job handed out while the request waited (a second click's included, kept in `…:pending-request:jobs:<id>`) is settled.
   `ConsultationJobService.getJobStatus` also settles a **watched** note job (one no run carries, i.e. in `consultation:note-job-watch:<id>`) that is still non-terminal `FAILED`, with `processingReason`, when its consultation went `processing: FAILED` after the job was created and no request is waiting. This is the lifecycle watch's own rule, applied when no lifecycle change fired. A job a harness run carries completes itself and is never touched; a failure older than the job is left alone. Internal reads go through `readJobStatus`, so settling cannot recurse.
5. **Review fixes (opus correctness pass).**
   - A final that lands while Stop is still waiting for it (`FINALIZING_TRANSCRIPT`, encounter 1, nothing started) no longer "joins" a first note nobody writes; the request starts it.
   - A run past the bound keeps a stop's `FINALIZING_TRANSCRIPT` instead of overwriting it with `SUMMARIZING`, so the note writer still sees the final as pending and reports `unchecked`.
   - The job-registry settle is limited to watched jobs, so a still-running harness-doc job is never failed by an unrelated failure.
   - The jobs of a second click are settled too.
   - `noteJobWatchKey` moved to `encounter-refinalize.ts` and is re-exported from `note-generation.service.ts`; behaviour is unchanged.

**New setting:** `consultation.noteRequest.finalTranscriptWaitSeconds`. `global-kv`, `number`, tenant → SYSTEM, `open-to-default`. Default **90**, whole seconds 15–900.

### Files changed

- `packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize.service.ts` — pending record, run-on-final, sweep, forced start, job settle
- `packages/applications/src/services/consultation/workflow-dispatch/encounter-refinalize.ts` — `pendingNoteRequestKey`, `PENDING_NOTE_REQUEST_DUE_KEY`, `NOTE_REQUEST_NOT_RUN`
- `packages/applications/src/services/consultation/jobs/consultation-job.service.ts` — orphaned note-job settle on read (`ConsultationRepository`, optional)
- `packages/applications/src/services/settings-registry/descriptors/consultation-note-request.descriptors.ts` (new) + `registry.ts` (one line)
- `packages/applications/src/common/worker-session.ts` — worker kind `pending-note-request`
- `packages/applications/src/services/consultation/note-generation/note-generation.service.ts` — `noteJobWatchKey` now re-exported from `encounter-refinalize.ts` (same key)
- Tests (new): `workflow-dispatch/__tests__/encounter-refinalize.pending-request.bug412.test.ts`, `jobs/__tests__/consultation-job.orphan-note-job.bug412.test.ts`, `settings-registry/__tests__/consultation-note-request.descriptors.bug412.test.ts`

No migration and no API change. The live end-to-end check (the reproduction recipe above) has not been run.

### Evidence (2026-10-31, worktree)

- `pnpm --filter @arcaai/applications test src/services/consultation`: 591 of 592 files and 6075 of 6085 tests pass. The 10 failures are all in `live-documentation/realtime/__tests__/turn-contract.e2e-r20.task1092-w6b.test.ts`, and they fail identically on the base commit `f8d3dba47`. They are pre-existing and out of scope.
- `pnpm --filter @arcaai/applications build`: exit 0.
- ESLint on every touched TS file: exit 0, no warnings.
- RED was seen first for both new suites (13 failing) and for the FINALIZING_TRANSCRIPT review fix.

### Residual (not fixed here)

- On the default lane, a final that arrives AFTER a run past the bound counts as the encounter's `first` final. The TASK-1092 N3 late-final re-finalisation is governed-only, so that note keeps `unchecked` coverage and is not re-written automatically. A Generate re-writes it.
- A job joined to a governing run that never writes and never fails (processing stuck `SUMMARIZING`) still waits for its job TTL. This predates BUG-412 and needs a governing-run liveness bound.
- On the default lane with auto-summary on, the final can reach both the auto-pipeline and the waiting request. The harness answers the second plain start `already_running` (`internal.py`, `WorkflowAlreadyStartedError`), so only one run happens.

## Live Verification (2026-10-31, merged dev-2.3 `ddbaaf038`, gateway `0.0.0-dev-2-3.ddbaaf03`, local stack)

| Scenario | Result |
|---|---|
| Generate after Stop, final delivered ~15 s later (`01a19072-7851-7d85-9eb1-7bdd97d66770`) | PASS. Log: "Note request waits for its session final … waitSeconds=90". The same job `harness-doc-fbeb8a02…` went `COMPLETED`; the consultation reached `IDLE`/`NOTE_READY`; the note is correctly cited |
| Same, while LM Studio was down (`01a19067-29d9-…`) | PASS for the no-hang guarantee: the job ended `FAILED` / `SAFETY_CHECK_UNAVAILABLE`, matching the consultation's `processing: FAILED`, instead of staying `RUNNING` |
| Generate after Stop, final never sent (`01a19073-24fe-764e-9d51-da8536b8d4ec`) | Note written in 13 s with coverage `complete`. The governed run's own live handoff wrote it from the segments, and the job attached to that run. The 90 s timeout fallback was NOT exercised live; the unit tests cover it |

Post-merge gates on `dev-2.3`:
- `@arcaai/applications` build and `api:build` pass; the changed files lint with 0 warnings.
- `vitest run src/services/consultation src/services/settings-registry`: 662/663 files, 6,742/6,752 tests. The 10 failures are pre-existing in `turn-contract.e2e-r20.task1092-w6b.test.ts` and identical before the merge.

## Change History

- 2026-10-31 — Merged into dev-2.3 (`5920fd0eb`), post-merge gates and live verification recorded above. Ready for owner sign-off (Completed).
- 2026-10-31 — Created from the BUG-009 local reproduction (consultation `01a18ffb-bc2c-788b-b6a6-9576126e5173`, lost jobs `harness-doc-fc941fc5…`, `harness-doc-c133d195…`, `harness-doc-2440a716…`; the first, `harness-doc-dc7d22bb…`, did run and failed with `SAFETY_CHECK_UNAVAILABLE` because of the local LLM setup). Read-only; no code changed.
- 2026-10-31 — Implemented OD-1 ("wait, bounded") on branch `agent/bug-412-lost-generate-507f2f`; status Review. See Implementation Summary. Live check pending.
