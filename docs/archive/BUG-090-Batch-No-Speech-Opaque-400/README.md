# BUG-090: A batch file with no speech fails with an opaque "API Gateway request failed: 400"

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Standard — with the public-API flag: a request DTO validator is relaxed and a response field is added, so the five generated artifacts are regenerated |
| Source | TASK-1112 finding F-1 (`docs/implementation/TASK-1112-E2E-Cluster-Verification/README.md:82`) |
| Related | BUG-091 (same job, run record), BUG-067 (streaming hallucination on silence) |

## Requirement Analysis

Repro on the dev cluster, 2026-10-31: job `01a19249-0126-788b-9c8d-5a62077ef15d`, a 36 s tone-only WAV, agent `sarvam-saaras-v4`. Sarvam returned an empty transcript. The worker uploaded it, then called `PATCH /internal/stt/jobs/:id/complete` with `resultText: ""`. The gateway's DTO rejected it with 400 "resultText should not be empty". The worker's generic `except Exception` failed the job as `INTERNAL_ERROR` with the HTTP client's message, so the user saw "API Gateway request failed: 400".

### Acceptance criteria (revised for OD-1 = (b), 2026-10-31)

- **AC-1** Given a batch job whose engine returns an empty or whitespace-only transcript, when the worker finishes, then it calls `/complete` with `resultText: ""` and the gateway ACCEPTS it (no 400); the job ends COMPLETED.
- **AC-2** Given that completed job, when it is read (`TranscriptionJobResponse`), then `noSpeech` is `true` and `resultWordCount` is `0`.
- **AC-3** Given any job that is not COMPLETED, or is COMPLETED with at least one word, then `noSpeech` is `false` (and a job never measured, `resultWordCount: null`, is `false` — not guessed).
- **AC-4** Given a no-speech job on a consultation, then the worker does NOT create a transcript context item (nothing empty flows into notes as "a transcript").
- **AC-5** Given a transcript with any non-whitespace text, then the worker behaves as today (context item created, `result_text` passed through unchanged).

### Out of scope

- A typed `noSpeech` column. The flag is DERIVED from the existing typed `resultWordCount` (TASK-999 already reserves `0` for "a real empty transcript"), so no schema migration.
- A `noSpeech` field on the worker's request: the gateway measures the text itself, so the worker cannot disagree with it.
- Console copy for a no-speech job (`batch-tab.tsx`, `job-detail-drawer.tsx`): sibling sessions own the console files this wave; proposed as a follow-up.
- The public `PATCH` complete path (`update-job.request.ts`) — not on the worker's path.
- VAD pre-check before calling the engine, and the streaming path (BUG-067).

### Open decision

**OD-1 — how a no-speech result ends.**

| Option | What happens | Cost |
|---|---|---|
| **(a) FAILED + `NO_SPEECH_DETECTED` (recommended)** | Worker raises a typed `NoSpeechDetectedError` (an `AudioProcessingError`, so it is non-retryable and rides the existing audio-error branch to `/fail`) | STT worker only; no contract change |
| (b) COMPLETED + empty transcript + `noSpeech` flag | Relax `resultText` to allow `""`, add a typed `noSpeech` field, teach consumers (context-item creation, summaries, console) about an empty COMPLETED job | DTO + public job response change, five generated artifacts, every downstream reader of a completed job must handle empty text |

Recommendation was (a). **Decision (user, 2026-10-31): (b)** — an empty transcript is a successful outcome, flagged. The "transcript of nothing" risk is handled by AC-4 (no context item is created).

### Assumptions

- The engine adapters already return `result.text` (empty string for no speech); Sarvam does so per the cluster logs.

## Current State Evaluation

- `apps/stt/src/stt/transcription/workers/transcribe_file.py:483-574` — after `_do_transcribe` the worker uploads the transcript, creates the context item, publishes it and calls `api_client.complete_job(result_text=result.text, …)` with no emptiness check.
- `apps/stt/src/stt/transcription/workers/transcribe_file.py:663-675` — `except AudioProcessingError` publishes the error and calls `_fail_job(…, e.message, e.error_code)`.
- `apps/stt/src/stt/core/exceptions.py:50-71` — `AudioProcessingError` family (`AUDIO_TOO_SHORT`, `AUDIO_CORRUPTED`, …); `:335` lists `AudioProcessingError` in `NON_RETRYABLE_EXCEPTIONS`.
- `packages/applications/src/services/stt/internal/dto/internal.request.ts:182-188` — `resultText` is `@IsString() @IsNotEmpty()`.

## Implementation Plan

1. `packages/applications/src/services/stt/internal/dto/internal.request.ts` — `InternalCompleteJobRequest.resultText`: drop `@IsNotEmpty()` (stays `@IsString()`, still required); describe that `""` means no speech.
2. `packages/applications/src/services/stt/job/dto/job.response.ts` — add `noSpeech: boolean`.
3. `packages/applications/src/services/stt/job/transcriptionJob.dto.mapper.ts` — `noSpeech = status === COMPLETED && resultWordCount === 0`.
4. `apps/stt/src/stt/transcription/workers/transcribe_file.py` — after transcription: if `not result.text.strip()`, normalise `result.text = ""`, log `stt.batch.no_speech`, skip `create_transcript`; complete as usual.
5. Regenerate the five artifacts (`api:build`, `api:route-manifest`, `api:openapi`, `api:portal`, `vox-node gen:admin`) and run their `:check`s.

### Test list

| AC | Test |
|---|---|
| AC-1 | Vitest: `class-validator` on `InternalCompleteJobRequest` with `resultText: ""` → no errors; missing `resultText` → still an error |
| AC-2, AC-3 | Vitest: `TranscriptionJobDtoMapper.toResponse` → `noSpeech` true for COMPLETED + 0 words; false for COMPLETED + n words, COMPLETED + null, FAILED + 0 |
| AC-4 | pytest: engine returns `"  "` → `complete_job(result_text="")` called, `create_transcript` never called, no `fail_job` |
| AC-5 | pytest: engine returns `"hello"` → `create_transcript` and `complete_job(result_text="hello")` called |

### Test-impact map

- `grep -rn "resultText should not be empty\|IsNotEmpty" packages/applications/src/services/stt/internal` — no existing test pins the empty-text 400.
- Response-shape snapshots: `grep -rn "toResponse\|resultCharCount" packages/applications/src/services/stt/**/__tests__` — `toEqual` on a full response object must gain `noSpeech`; checked during implementation.
- `apps/api/openapi.json`, portal, `packages/vox-node/src/resources/admin/**` — regenerated, not hand-edited.
- Python: `test_transcribe_file_pubsub.py`, `test_transcribe_file_fallback_task567.py`, `test_workers.py` return non-empty text — unaffected.

### Gates

Stage ②: `vitest related` over the changed TS files, `@arcaai/applications` typecheck + lint, the touched pytest modules + `pnpm stt:lint`. Stage-③ extra for the API flag: the five artifacts + their `:check`s. The e2e matrix is not run (no route or authz change) — the orchestrator decides at stage ③.

## Implementation Summary

A no-speech batch job now ends COMPLETED with `resultText: ""` and reads back `noSpeech: true`. The worker writes no transcript context item for it.

### Files changed

| File | Change |
|---|---|
| `packages/applications/src/services/stt/internal/dto/internal.request.ts` | `InternalCompleteJobRequest.resultText`: `@IsNotEmpty()` removed (still a required string) |
| `packages/applications/src/services/stt/job/dto/job.response.ts` | new required `noSpeech: boolean` |
| `packages/applications/src/services/stt/job/transcriptionJob.dto.mapper.ts` | `noSpeech = status === COMPLETED && resultWordCount === 0` (the typed count `completeJob` already measures) |
| `apps/stt/src/stt/transcription/workers/transcribe_file.py` | whitespace-only text is normalised to `""`, logged `stt.batch.no_speech`, and `create_transcript` is skipped; the job still uploads its JSON and completes |
| `packages/applications/src/services/stt/internal/__tests__/complete-job.no-speech.bug090.test.ts` | new (DTO, `completeJob`, mapper) |
| `apps/stt/tests/unit/test_transcribe_file_pubsub.py` | new `TestWorkerNoSpeech` |
| `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`, `packages/vox-node/src/resources/admin/schemas.ts` | regenerated (`noSpeech` on `TranscriptionJobResponse`); `route-manifest.json` unchanged (no route change) |

No migration. The internal route is not in the public spec, so only the response field shows in the artifacts.

### Evidence

RED — Python (before the worker change):
```
AssertionError: Expected create_transcript to not have been awaited. Awaited 1 times.
FAILED ...TestWorkerNoSpeech::test_no_speech_completes_with_empty_text_and_no_context_item[]
FAILED ...TestWorkerNoSpeech::test_no_speech_completes_with_empty_text_and_no_context_item[  \n\t ]
2 failed, 1 passed
```
RED — TS (before the DTO / mapper change):
```
× accepts an empty resultText (the engine heard no speech)
× completes the job, measures 0 words and answers noSpeech: true
× a transcript with words answers noSpeech: false
× is true only for a COMPLETED job measured at 0 words
× is false when the job never completed or was never measured — never guessed
Tests  5 failed | 1 passed (6)
```
GREEN (touched modules, both tickets):
```
pytest test_transcribe_file_pubsub / _audio_errors / _fallback_task567 / test_workers: 44 passed
vitest no-speech.bug090 + activity-run.task1045 + transcript-record.service.task1045: Test Files 3 passed, Tests 74 passed
```
Gate ② (both tickets):
```
vitest related <4 changed src files> --run (in packages/applications): Test Files 889 passed, Tests 11627 passed
pnpm --filter @arcaai/applications typecheck: EXIT 0
pnpm --filter @arcaai/applications lint: 0 errors (413 pre-existing warnings, none in touched files)
pnpm --filter @arcaai/api typecheck: EXIT 0
pnpm stt:test:unit: 4224 passed
pnpm stt:lint: All checks passed!
pnpm api:openapi:check: OK; pnpm api:portal:check: no drift; vox-node gen:admin:check: no drift
```
Notes: `vitest related` run from the repo root resolved only to `packages/stt` browser tests, which fail on jsdom setup in this worktree and do not import the changed files; it was re-run inside `packages/applications`. `black --check` flags one pre-existing line (`transcribe_file.py:310`), not a changed one — left alone.

NOT RUN: API e2e (no route or authz change; stage ③ belongs to the orchestrator), cluster re-verification (needs a deploy).

### Follow-up

The console does not yet show anything for `noSpeech` (batch tab, job detail drawer). Those files belong to a sibling session this wave, so the copy ("No speech was detected in this recording") is left for a follow-up.

## Change History

- 2026-10-31 — ticket opened from TASK-1112 F-1; Phases 1–3 written.
- 2026-10-31 — **Plan approved** by the user (Tap Huynh). OD-1 = (b) COMPLETED + empty transcript + `noSpeech` flag (against the recommendation (a)); plan revised to match.
- 2026-10-31 — implemented TDD on branch `agent/bug-090-091-stt-batch-0b1c38`; gate ② and the artifact checks green; status Review.

- 2026-10-31 — re-verified on the dev cluster after promote dev-1eebabd9: PASS (TASK-1112).
