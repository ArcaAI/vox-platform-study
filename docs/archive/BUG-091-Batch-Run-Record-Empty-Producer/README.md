# BUG-091: Batch STT run record refused — the batch runKey fails the run-key validator

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Standard (one package, one key builder; telemetry only) |
| Source | TASK-1112 finding F-2 (`docs/implementation/TASK-1112-E2E-Cluster-Verification/README.md:83`) |
| Related | BUG-090 (same job), TASK-1045 (introduced the run record and the key builders) |

## Requirement Analysis

On job `01a19249-0126-788b-9c8d-5a62077ef15d` (dev cluster, 2026-10-31) `hope-api` logged `stt.run_record_failed`, "AiActivityRun runKey must be <producer>:<sessionId>:<runId>:<seq>", runKey `stt::01a19249-…:0`. Every batch job therefore has NO `TRANSCRIBE_BATCH` run record, and the batch transcript item's `metaData.sttRunKey` points at a run that never exists.

**Correction to the finding's wording:** the producer is not empty (`stt`). The SESSION segment is: `sttBatchRunKey(jobId)` builds `stt::<jobId>:0`, and the validator `RUN_KEY` (`packages/applications/src/services/ai-activity-run/activity-run.mapper.ts:23`) requires a non-empty session (`:[^\s:]+`), as its doc comment states ("the producer and session may not [be empty]"). The two TASK-1045 builders disagree with the validator; the existing test pinned the bad shape (`transcript-record.service.task1045.test.ts:257`) without ever running it through `isRunKey`.

### Acceptance criteria

- **AC-1** Given any batch job id, when `sttBatchRunKey(jobId)` builds the key, then `isRunKey(key)` is true.
- **AC-2** Given a batch job that completes or fails, when `SttInternalService` records its run, then `AiActivityRunService.record` accepts it (no `ArgumentInvalidException`, no `stt.run_record_failed`).
- **AC-3** Given a batch transcript item, then its `metaData.sttRunKey` equals the recorded run's key (both come from the one builder — unchanged by construction, pinned by the existing task1045 test).
- **AC-4** The batch key never equals a streaming key (`stt:<sttSessionId>::0`) for any ids.

### Out of scope

- Relaxing the validator. It encodes a documented contract shared with other producers (`harness:step:…`, `trajectory:…`); the builder is the outlier.
- Back-filling run records for past batch jobs (no row was ever written; old items keep a dangling `sttRunKey`, which the reader already treats as "no producer").

### Open decision

**OD-1 — the batch key shape.** Recommended `stt:<jobId>:<jobId>:0`: for batch the job IS both the unit of work (session slot) and the run (run slot). It passes the validator and can never collide with a streaming key, whose run slot is always empty. Alternative `stt:<jobId>::0` (job as session) also passes but shares the streaming shape, so a key alone no longer tells batch from stream.

## Current State Evaluation

- `packages/applications/src/services/consultation/transcript-record/transcript-record.keys.ts:22-25` — `sttBatchRunKey` returns `stt::${jobId}:0`.
- Callers: `packages/applications/src/services/stt/internal/sttInternal.service.ts:375` (item `metaData.sttRunKey`) and `:852` (`recordBatchRun`).
- `sttInternal.service.ts:613-624` — `recordRun` swallows the validator error into `stt.run_record_failed`.

## Implementation Plan

1. `transcript-record.keys.ts` — `sttBatchRunKey(jobId)` → `stt:${jobId}:${jobId}:0`; fix the doc comment.

### Test list

| AC | Test (Vitest unit) |
|---|---|
| AC-1, AC-4 | `transcript-record.service.task1045.test.ts` key test: `isRunKey(sttBatchRunKey('job-1'))` true; `sttBatchRunKey(x) !== sttStreamRunKey(x)` |
| AC-2 | `ai-activity-run/__tests__/activity-run.task1045.test.ts`: `record()` with `runKey: sttBatchRunKey(<uuid>)` upserts (the pinning test asked for) |

### Test-impact map

`grep -rn "stt::\|sttBatchRunKey" packages apps --include='*.ts'`:
- `transcript-record.service.task1045.test.ts:257` asserts the literal `'stt::job-1:0'` — outdated expectation (it pinned the defect); updated to the new shape with this ticket as the reason.
- `:834`, `:856` use the builder, so they follow automatically.
- No Python, e2e or generated-artifact impact (no DTO/route change).

### Gates

Stage ②: `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run`, `pnpm --filter @arcaai/applications typecheck` and `lint`.

## Implementation Summary

`sttBatchRunKey(jobId)` now builds `stt:<jobId>:<jobId>:0` (`packages/applications/src/services/consultation/transcript-record/transcript-record.keys.ts`). Both callers — the batch run record (`sttInternal.service.ts` `recordBatchRun`) and the batch transcript item's `metaData.sttRunKey` — use the one builder, so they still agree. The validator is unchanged.

### Files changed

| File | Change |
|---|---|
| `packages/applications/src/services/consultation/transcript-record/transcript-record.keys.ts` | new batch key shape + doc comment |
| `.../transcript-record/__tests__/transcript-record.service.task1045.test.ts` | outdated literal `'stt::job-1:0'` (it pinned the defect) → new shape; new test: `isRunKey(sttBatchRunKey(id))` and batch ≠ stream key |
| `packages/applications/src/services/ai-activity-run/__tests__/activity-run.task1045.test.ts` | new pinning test: `record()` accepts `sttBatchRunKey(<uuid>)` |

No migration, no API change, no generated artifacts. Past batch jobs keep no run record (none was ever written).

### Evidence

RED (before the fix):
```
× BUG-091: accepts the key a batch STT job records its run under
× are stt:<sttSessionId>:<runId|empty>:<seq>
AssertionError: expected 'stt::job-1:0' to be 'stt:job-1:job-1:0'
× BUG-091: the batch key passes the run-key validator and never equals a streaming key
AssertionError: expected false to be true
Tests  3 failed | 65 passed (68)
```
GREEN: `vitest` activity-run.task1045 + transcript-record.service.task1045 (with BUG-090's file): Test Files 3 passed, Tests 74 passed.
Gate ②: `vitest related` in `packages/applications` 889 files / 11627 tests passed; typecheck EXIT 0; lint 0 errors. Full output in BUG-090's Evidence.

## Change History

- 2026-10-31 — ticket opened from TASK-1112 F-2; Phases 1–3 written.
- 2026-10-31 — **Plan approved** by the user (Tap Huynh). OD-1 = `stt:<jobId>:<jobId>:0` (recommended).
- 2026-10-31 — implemented TDD on branch `agent/bug-090-091-stt-batch-0b1c38`; gate ② green; status Review. Not yet verified on the cluster (needs a deploy).

- 2026-10-31 — re-verified on the dev cluster after promote dev-1eebabd9: PASS (TASK-1112).
