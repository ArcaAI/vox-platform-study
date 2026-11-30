# TASK-1151 — Consultation recordings are never registered

| | |
|---|---|
| **Status** | Completed |
| **Type / tier** | bugfix / **Major** |
| **Risk flags** | PHI, public contract (`ResolvedAsrSpec`, OpenAPI), config tier or cascade |
| **Branch** | `dev-2.3` |
| **Rules** | 00, 01, 04, 05, 06 |

## Requirement Analysis

**Problem.** `GET admin/consultations/:id/recording` returns 404 `RECORDING_NOT_READY` for every streamed
consultation, although the audio is uploaded to object storage.

### Acceptance criteria

| AC | Given | When | Then |
|---|---|---|---|
| AC-1 | a tenant with `captureMode` set | a spec is built | `spec.capture` matches `captureModeToDualCapture`, for all four modes |
| AC-2 | `captureMode` null, or no config row | a spec is resolved | the platform default applies; a tenant's `NONE` beats a platform default that captures |
| AC-3 | the capture config cannot be read | a session starts | the session runs with capture off and logs a WARN with a code and no PHI |
| AC-4 | the committed fixture | TS and Python parse it | both agree on `capture` |
| AC-5 | a spec with capture on | a session is created or recovered | `_dual_capture` holds those flags, in both paths |
| AC-6 | a session built from a spec with capture on, and a consultation | it finalizes | `create_audio_recording` is called, without a test setting `_dual_capture` directly |
| AC-7 | capture flags | a session snapshots and finalizes | `NONE` uploads no audio; `RAW_ONLY` no processed audio; `PROCESSED_ONLY` no raw audio; transcript and metadata always upload |
| AC-8 | a spec with no `capture` (older gateway, older stored spec) | STT parses it | it is accepted and capture is off |
| AC-9 | a tenant changes `captureMode` | the next session starts | the new value applies without republishing the agent |
| AC-10 | the fix deployed to dev | a capturing tenant records a session | `GET /recording` is 200 and the part plays; a `NONE` tenant gets 404 and no new audio objects |

### Out of scope

- Backfilling past consultations (OD-3).
- Batch and attachment recordings: `createAudioRecord` with a `contextItemId` does not touch the manifest.
- Browser-side capture (`captureRawAudio`, `enable-local-raw-capture`).
- Bounding the in-memory audio buffers: STT still buffers when capture is off, so the transcript path is unchanged.

### Assumptions

- `PROCESSED_ONLY` with an empty processed buffer stores no recording, which matches `_register_dual_capture` today.
- `TenantFrontendConfig.captureMode` remains the tenant tier: null means no opinion. No schema change is needed.

### Open decisions (need the owner's approval)

| OD | Question | Recommendation |
|---|---|---|
| OD-0 | Ticket number | TASK-1151. The highest number in commit history is TASK-1150; `docs/implementation` and `docs/archive` could not be listed in this session (the command was denied), so please confirm |
| OD-1 | Platform default when a tenant has no `captureMode` | `RAW_AND_PROCESSED`, which restores what the seed set before TASK-861. Stores PHI unless a tenant opts out, so check it against consent obligations. `PROCESSED_ONLY` halves storage; `NONE` keeps recordings off until each tenant opts in |
| OD-2 | Make capture flags control uploads, not only registration | Yes. Otherwise a `NONE` tenant's audio is still stored |
| OD-3 | Audio already stored (about 1,700 sessions on dev) | Backfill under a separate ticket after this ships, registering the existing WAVs and skipping `NONE` tenants. No dev tenant is `NONE` today; other environments need checking |
| OD-4 | Capture config unreadable at session start | Capture off plus a WARN (AC-3): transcription continues and no PHI is stored without a known setting. The cost is an unrecorded session |
| OD-5 | Spec with no `capture` on the new STT | Capture off (AC-8). Sessions in the deploy window lose audio, in exchange for a single code path |

### Approval record

Approved by the owner on 2026-11-05, with the recommendations above taken as written: OD-0 TASK-1151, OD-1 `RAW_AND_PROCESSED`, OD-2 yes, OD-3 separate ticket, OD-4 and OD-5 capture off. The same approval covers the local e2e run, commit, push, deploy and an e2e run against the deployed stack.

## Current State Evaluation

**Root cause: the flags have no source.**

1. `readConsultationRecording` returns 404 when no `AUDIO_RECORDING` item holds a manifest (`packages/applications/src/services/consultation/history/consultation-recording.ts:50`).
2. For streaming, the manifest is written only through `_register_dual_capture` → `POST internal/stt/audio-records` → `appendRecordingPart`. `_register_dual_capture` returns early when capture is off (`apps/stt/src/stt/streaming/session_manager.py:6176`).
3. `_resolve_dual_capture` reads `preprocessing.dual_capture` and `postprocessing.dual_capture` from the pipeline config, but `pipeline_spec_from_resolved` never sets them (`apps/stt/src/stt/pipeline/spec.py:994`, `:1105`), so they keep the `False` default (`apps/stt/src/stt/pipeline/dto.py:730`). "capture" does not appear in `spec.py`, `packages/types/src/asr-spec.ts` or the fixture.
4. `captureModeToDualCapture` has no production caller; only `captureModeToLocalRawCapture` uses it. `captureMode` therefore has no effect on streaming.

**History.** The pipeline YAML used to supply the flags. The seed's `capture_raw: true` and `capture_processed: true` were deleted with the `AsrPipeline` seed in `ce126c94b` (TASK-861), and the YAML parser in `181d7000f` (TASK-1012). No version of the code was run to date the break exactly.

**Why tests stayed green.** The STT tests set `mgr._dual_capture[...]` directly, so nothing covers spec → flags. The e2e test only asserts the 404 before any audio.

**Evidence from `hope-v2-dev` logs (Loki).**

- Consultation `01a1a58e-1c6c-72e7-a92d-573e0de26bc5`: both sessions logged `Streaming transcript persisted`, on 2026-11-04 at 07:56:58 and 07:59:35 UTC.
- The second session (`01a1a591-0ed0-…`) logged both complete WAVs, under `s3://hope-recordings-arcaai-uat/2026/11/04/streams/<session>/`. The first (`01a1a58e-ab59-…`) logged the processed WAV; the query's 10-line limit cut off any later lines, including its raw WAV.
- `Dual-capture media registered`: 0 matches in 7 days, with sessions from at least three tenants saving transcripts.
- Upload, registration and Opus failures: 0 matches in 7 days.

**Evidence from `hope-v2-dev` storage and database (read-only, 2026-11-05).**

- Both sessions of that consultation have `raw/complete.wav` and `processed/complete.wav` in the `hope-silo-0` volume, and no `.ogg`, which only the registration step writes. The consultation has no `AUDIO_RECORDING` item.
- All `hope-recordings-*` buckets hold 1,736 dated session folders, 1,707 with a raw WAV and 1,689 with a processed WAV.
- `core.AudioRecording` has 4 rows, the newest from 2026-10-18, and none has an `sttSessionId`.
- Across all 7 tenants, none of the 4 `AUDIO_RECORDING` items has a manifest, while 175 consultations have a `FULL_TRANSCRIPT`. So every consultation answers 404 today.
- `core.TenantFrontendConfig` has 2 rows, both with `captureMode` null, so no dev tenant has chosen `NONE`.

**Not verified.** Audio contents were not opened, and only the dev environment was inspected.

**Privacy finding.** Uploads depend only on the buffer being non-empty (`session_manager.py:6973`) and on the snapshot loop (`session_manager.py:7672`). A `NONE` tenant's audio would be stored regardless of its setting. No dev tenant is affected today, because none has chosen `NONE`.

## Implementation Plan

### Design

- **Contract.** Add `capture: { raw: boolean; processed: boolean }` to `ResolvedAsrSpec` itself, not `AsrSpecCore`: it describes the session, not one engine in the fallback chain.
- **Resolution (gateway).** `AsrAgentResolverService` resolves tenant `captureMode` → platform default → flags using the existing `captureModeToDualCapture`, then passes them to the pure `buildResolvedAsrSpec`. New dependency is `@Optional()` and trailing, like its neighbours.
- **Platform default.** New registry key `stt.recording.defaultCaptureMode`, `maxScope: 'system'`: the tenant half already lives in `captureMode`, so a tenant row would be a second control over one value.
- **Runtime (STT).** `bundle_from_resolved` hands `spec.capture` to `pipeline_spec_from_resolved`, which fills the two existing `dual_capture` blocks. `_resolve_dual_capture`, the recovery path and registration stay as they are.
- **Reading the tenant row.** `findAll`, not `findByTenant`: the latter answers `null` on any error, which would read a failed query as "no opinion" and capture for a tenant on `NONE`.
- **Upload gate.** `_upload_snapshot`, the snapshot loop and `_finalize_session_locked` consult `_dual_capture`. The snapshot code currently prefers processed audio whenever it exists, so `RAW_ONLY` needs its own branch.

### File order

1. `packages/types/src/asr-spec.ts`, `tests/contracts/resolved-asr-spec.fixture.json`
2. `packages/applications/src/services/settings-registry/descriptors/stt-runtime.descriptors.ts`
3. `packages/applications/src/services/stt/agent-resolver/build-resolved-asr-spec.ts`
4. `.../agent-resolver/asr-agent-resolver.service.ts` and its module
5. `packages/applications/src/services/tenant-frontend-config/capture-mode.translation.ts` (its comment still says "per-pipeline YAML")
6. `apps/stt/src/stt/pipeline/spec.py`
7. `apps/stt/src/stt/streaming/session_manager.py`
8. Regenerated API artifacts, if the spec's OpenAPI shape changes (`05-nestjs-api.md` §Definition of Done)

### Test list (one failing test per AC, seen RED first)

| AC | Test | Layer |
|---|---|---|
| AC-1 | `build-resolved-asr-spec.capture.task1151.test.ts` | unit |
| AC-2, AC-3, AC-9 | `asr-agent-resolver.capture.task1151.test.ts` | unit |
| AC-4 | `tests/contracts/resolved-asr-spec-parity.contract.test.ts`, `apps/stt/tests/unit/test_resolved_spec_parity.py` | contract |
| AC-5, AC-6, AC-8 | `apps/stt/tests/unit/streaming/test_capture_from_spec_task1151.py` | unit |
| AC-7 | `apps/stt/tests/unit/streaming/test_capture_upload_gate_task1151.py` | unit |
| AC-10 | Manual run on dev, output pasted here | live |

AC-9 first needs a read of `apps/stt/tests/unit/streaming/test_task935_spec_bundle_freshness.py`: if STT reuses a bundle by `runtimeKey`, a changed `captureMode` would be ignored and the design must carry it per session.

### Test-impact map

| Tests | Why | Action |
|---|---|---|
| `apps/stt/tests/unit/test_streaming_recording.py` | Exercises finalize uploads with `_dual_capture` set or absent | Set capture explicitly where uploads are asserted |
| `test_session_manager_finalize_ordering.py`, `test_finalize_drain.py`, `test_teardown_claim_race.py`, `test_session_manager_teardown_summary.py` (`apps/stt/tests/unit/streaming/`) | Finalize paths that may rely on unconditional uploads | Review; update expectations with a reason |
| `test_session_from_spec.py`, `test_task980_retired_backend_recovery.py` (same folder) | Mock or carry `_resolve_dual_capture` | Keep the mock; the new test covers the real path |
| `apps/stt/tests/helpers/resolved_spec.py` | Builds specs for many tests | Stays valid while `capture` is optional; add a helper argument |
| `build-resolved-asr-spec.test.ts`, `asr-agent-resolver.service.test.ts` | Exact spec shapes and positional construction | Update shapes; trailing dependency keeps arity |
| `tests/contracts/resolved-asr-spec.fixture.json` and both parity tests | New field | Update together |
| Settings registry listing tests | New key | Name the new key |
| `apps/api/tests/e2e/consultation-lifecycle-task1045.spec.ts` | 404 before any audio | No change expected |
| `capture-mode.translation.test.ts` | Mapping unchanged | No change |

`apps/vllm/src/hope_vllm/spec.py` has its own strict model, and `harness` passes the spec through. Confirm neither parses this field.

### Gates

- **Stage ②:** `vitest related` on changed TS files; the STT modules importing the changed code; `typecheck` and `lint` on touched packages.
- **Stage ③ (once, after the final commit):** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3 base]`, `pnpm stt:test`, generated-artifact checks and the affected e2e specs if the route contract changes.
- `packages/ui` tests stay out of scope. This is one sequential writer, with no worktree lanes.

### Deployment order

**Deploy STT before the API.** `ResolvedAsrSpec` is `extra='forbid'`, so an old STT refuses a spec carrying `capture` and session starts would fail. Sessions between the two rollouts run with capture off (OD-5). Roll out through `hope-v2-deployment`; this repo holds no cluster manifests.

### Rollback

Roll back the API first, then STT. Without the field, the new STT stops capturing, so a full rollback restores today's behaviour.

## Implementation Summary

Streaming sessions now carry `capture` on `ResolvedAsrSpec`, resolved per session: tenant `captureMode`, else the new platform setting `stt.recording.defaultCaptureMode` (`RAW_AND_PROCESSED`). STT turns it into the existing `dual_capture` flags, so registration and recovery work unchanged, and the flags now also decide which audio is uploaded. No schema change, no route change, no generated artifact changed.

| Commit | Contents |
|---|---|
| `a6c956e95` | STT half: spec model, flags, upload gate, builder, parity fixture |
| `b2d2a1b3e` | Gateway half: resolver, platform setting, e2e spec |

Deployed in that order, as planned: pipeline 1580 (STT confirmed live from inside the pod at `a6c956e9`), then pipeline 1582. Both succeeded; the gateway reports `0.0.0-dev-2-3.b2d2a1b3`; Argo is Synced and Healthy. Sessions between the two rollouts (2026-11-04, about 19:05–19:42 UTC) stored no audio, as OD-5 accepted.

### Gate evidence

| Gate | Result |
|---|---|
| RED | gateway `Tests  15 failed \| 3 passed (18)`; STT `14 failed, 6 passed` |
| Stage ② | `vitest related`: `Tests  19593 passed \| 1 skipped (19594)`; STT unit: `4539 passed` after the test-impact updates |
| Stage ③ | `turbo build lint typecheck test`, changed packages and dependents: `Tasks: 43 successful, 43 total`; `pnpm stt:test`: `4826 passed, 20 skipped`; `stt:lint`: `All checks passed!`; `stt:typecheck`: `no issues found in 157 source files` |
| Artifacts | `api:openapi:check`, `api:portal:check`, `gen:admin:check`, `env:sync --check`: no drift |
| Local e2e | `task-1151-recording-capture`, `consultation-lifecycle-task1045`, `task-1143-session-detail-authz`: `22 passed, 1 skipped` (the skip is an existing case, `consultation-lifecycle-task1045.spec.ts:304`) |
| Not run | UI gates (no console code changed); replay-compat (harness untouched); integration suite (`pnpm test:integration`: no integration code changed) |

### AC-10: the deployed stack (`scripts/live-capture-e2e.mjs`, ArcaAI UAT tenant, synthetic audio, 2026-11-04 19:42 UTC)

| Case | Consultation | Result |
|---|---|---|
| No opinion → platform default | `01a1a815-68df-7e56-a8a7-dc5b32b045b5` | `GET /recording` 200, opus, 20000 ms, 1 part; signed link 200, 60121 bytes, `OggS`. Both `.ogg` files and both WAVs in the bucket |
| `NONE` | `01a1a815-f673-72da-930c-97de13fe9e69` | 404 `RECORDING_NOT_READY`, transcript still produced; the session folder holds only `metadata.json` and `transcript.json` |

In the console at `admin.taphuynh.dev`: the player loads, plays with no console errors and its clock advances (0:00, 0:01, 0:02, 0:03 against `audio.currentTime` 0.9–3.9); the `NONE` consultation shows "No recording for this consultation". Audio was checked by decoding and timing, not by ear.

### Left behind on dev

- The two e2e consultations above, in the UAT tenant, with synthetic data.
- The UAT tenant now has a `TenantFrontendConfig` row with `captureMode` null, created by the script's save. Its defaults (`captureRawAudio` false, `transcriptionMode` BACKEND) match having no row.

### Still open

- Consultations recorded before this fix still answer 404, including `01a1a58e-1c6c-72e7-a92d-573e0de26bc5`: OD-3, a separate ticket.
- The gateway e2e spec is not run against the deployed stack: its global setup resets a database and it needs seeded users.

## Change History

| Date | Change |
|---|---|
| 2026-11-05 | Ticket opened: root cause, plan and open decisions recorded. Awaiting approval |
| 2026-11-05 | Plan approved; implementation started |
| 2026-11-05 | Deployed and verified on dev; status Review |
| 2026-11-05 | Owner confirmed closure; status Completed |
