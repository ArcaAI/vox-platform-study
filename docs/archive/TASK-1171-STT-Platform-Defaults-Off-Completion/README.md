# TASK-1171: STT — finish PLATFORM_DEFAULTS_OFF (batch STT + streaming gaps)

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | feature (follow-up) |
| Tier | Major (cross-service STT + gateway; rolling-deploy wire change for the Dramatiq job) |
| Base branch | `dev-2.3` |
| Parent | TASK-1169 (OD-2), TASK-1170 |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

Finish PLATFORM_DEFAULTS_OFF for STT. TASK-1169 covered streaming session creation and the live engine switch only.
- Batch STT: `transcribe_file.py`, its 5 dispatch callers, and the retry envelope.
- Streaming gaps: the flag is not saved with the session; a fallback that fails to build is not reported; a duplex session already on its fallback is not covered.

Status: Phase 1–3 plan written (planning agent, no code run). Next step: owner approval of OQ-1 … OQ-7, then 3 parallel lanes.

## Owner Decisions

| # | Decision |
|---|---|
| OD-1 | (2026-11-10) OQ-1 to OQ-7 taken as recommended, including the wider scope: a recovered session rebuilds its switch controller (OQ-3), the batch flag travels as a Dramatiq message option (OQ-1), and "already reported" is persisted (OQ-4). |

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 1–3 plan | 2026-11-10 | Tap Huynh (owner), in chat | Approve all recommendations, including the recovery fix. |

## Requirement Analysis

Sources: hub items `batch-stt-platform-defaults-off` and `stt-streaming-pdo-gaps`, and the TASK-1169 README (OD-2 … OD-5, OQ-6, lane S follow-ups).

Classification: feature, **Major**. Risk flags: wire contract between the gateway and the STT Dramatiq worker (rolling deploy), streaming session state persisted in Redis (crash recovery). No DB schema, no route, no DTO, no authz, no config-tier change.

Inherited decisions (TASK-1169, not reopened):
- OD-3: keep today's retries. The code changes; the retry decision does not.
- OD-4: every surface carries the code `PLATFORM_DEFAULTS_OFF`; client copy is a later item.
- OD-5: STT reports once per session; the field is additive, sent only when true.
- Log contract: event `stt.platform_defaults_off`, fields `tenant_id`, `task_key="stt.transcribe"`, `reason="platform-defaults-off"`, no PHI, no upstream body.

### Acceptance criteria

**Batch: gateway (lane B-TS)**

- **AC-1** Given `dispatchDramatiqJob({..., platformDefaultsOff: true})`, when the message is published, then `options.platform_defaults_off === true` sits beside `redis_message_id` / `hope_trace`, and `args` and `kwargs` are byte-identical to an unflagged dispatch. Given the field is absent, `options` has no `platform_defaults_off` key.
- **AC-2** Given a flagged dispatch, when the envelope is recorded, then it holds `platformDefaultsOff: true`. Given an unflagged dispatch, the envelope has no such key (the TASK-992 exact-equality snapshot stays green).
- **AC-3** Given a FAILED job whose envelope holds `platformDefaultsOff: true`, when `retryAndDispatch` re-publishes it, then the new message carries `options.platform_defaults_off: true` and the re-recorded envelope keeps it. Nothing is re-resolved (the flag describes the row's `resolvedSpec` snapshot). An envelope without the key re-publishes without it.
- **AC-4** Given `AsrAgentResolverService.resolve` returns `platformDefaultsOff: true`, when each of the five callers dispatches — `audio.processor.ts` (attachment), `harness-internal.controller.ts` (harness batch node), `agent.controller.ts` `dispatchTranscription` (`POST agents/:slug/transcriptions` and the SPEECH_TO_TEXT draft test), `transcription-job.controller.ts` upload — then `dispatchDramatiqJob` receives `platformDefaultsOff: true`. Given the resolver omits it, the call is unchanged.

**Batch: worker (lane B-PY)**

- **AC-5** Given a Dramatiq message whose `options.platform_defaults_off` is `true`, when the `transcribe_file` actor runs, then `_transcribe_file_impl` receives `platform_defaults_off=True`. Given it is absent, not a bool, or no current message exists, then `False`. The actor signature does not change.
- **AC-6** Given a flagged job, and the primary engine fails with `CloudASRError`/`ModelError` and the job has NO fallback key, when the walk ends, then the job fails with error code `PLATFORM_DEFAULTS_OFF`: `publisher.publish_error(job_id, "PLATFORM_DEFAULTS_OFF", <fixed message>)` and `api.fail_job(..., error_code="PLATFORM_DEFAULTS_OFF")`, once each, and `stt.platform_defaults_off` is logged with `tenant_id`, `task_key`, `reason`, `error_type`, `job` (redacted).
- **AC-7** Given a flagged job, and the primary and every fallback fail (engine errors or `LanguageModeUnsupportedError` skips), when the walk ends, then the same as AC-6.
- **AC-8** Given a flagged job whose chain budget is spent before the next engine, then `CloudASRJobError` ("budget") stays, and it is not reported as PDO.
- **AC-9** Given a flagged PDO run-out, the broker retry decision equals the one the last engine error would have produced: if the last error is in `NON_RETRYABLE_EXCEPTIONS` (e.g. `CloudASRAuthError`), the raised error is non-retryable; otherwise retryable. (`should_retry` is unchanged; see OQ-2.)
- **AC-10** Given an unflagged job, every outcome is byte-identical to today (the TASK-567 / TASK-1150 fallback tests stay green unchanged).
- **AC-11** Given a flagged job where a non-engine error happens (audio, download, `ResolvedSpecRequiredError`, cancellation), then today's code is used, never PDO.

**Streaming (lane S)**

- **AC-12** Given `create_session(..., platform_defaults_off=True)`, when the session's metadata is persisted, then the Redis hash holds `platform_defaults_off="1"`, plus the effective `auto_switch_enabled` and `consecutive_failure_threshold`. `SessionMetadata.from_redis_dict` round-trips all three. An unflagged session writes no `platform_defaults_off` key. A hash without the keys reads as `False` / `None` / `None`.
- **AC-13** Given a persisted ACTIVE session that `_recover_sessions` rebuilds, then a switch controller is registered for it (`_switch_controllers[session_id]`), wired with the spec's first fallback, the persisted governance (else the spec's `fallback.autoSwitch` / `switchAfterConsecutiveFailures`), and the persisted `platform_defaults_off`. A recovered flagged session whose chain runs out publishes the one coded entry, exactly as a never-crashed session does.
- **AC-14** Given a flagged session that reported PDO before the crash (`platform_defaults_off_reported="1"` in the hash), when it is recovered, then the controller starts with the report already claimed and publishes nothing more (once per session, OD-5).
- **AC-15** Given a flagged session with auto-switch on, when an AUTO switch is armed (immediate class at once, threshold class after N) and the fallback BUILD raises, then the controller claims and publishes the one coded entry, then re-raises the build error (callers keep today's "switch attempt failed" log). The session stays on the primary. A manual switch whose build fails never reports. An unflagged session is unchanged (`test_build_failure_propagates_and_stays_on_primary` stays green).
- **AC-16** Given a session ON a duplex fallback (created on it after the primary failed to assemble, or `start_on="fallback"`), when that duplex stream fails fatally, then the dead duplex session is unregistered and one error entry is published; for a flagged session with auto-switch on it carries `code: PLATFORM_DEFAULTS_OFF` (once per session). The message names that no other engine is left. Unflagged: the same entry without a code (OQ-6).
- **AC-17** Given a duplex failure that arrives AFTER a switch away from the duplex engine (the same outage seen twice; the duplex is no longer registered), then nothing is published (today's guard keeps its purpose).

### Out of scope

- Client, harness or admin copy for a batch `PLATFORM_DEFAULTS_OFF` job failure (OD-4: later item). The harness batch node reads the job's error code as it already does.
- Carrying the whole fallback chain into the streaming controller (TASK-985: the live controller knows the FIRST fallback only). "Nothing left" means that one.
- Recovering BYO provider overrides after a crash (in-memory by design; never persisted). Recovering the ACTIVE engine after a crash (recovery reloads `meta.pipeline_id`, the primary, today).
- A duplex socket that stays registered after a failed fallback BUILD (pre-existing; logged, not reported). Noted for a follow-up.
- `apps/stt/src/stt/worker.py`, `core/messaging/**` (`broker.py`, `pubsub.py`): not touched.
- Any change to `ResolvedAsrSpec` (`extra='forbid'`) or the actor's positional arity.

### Assumptions

- A-1 Dramatiq message `options` are free-form; an older worker ignores an unknown option, and the `Retries` middleware re-enqueues the message with its options intact, so the flag survives broker retries. Precedent: `hope_trace` (`job_context.py:1-14`, `transcriptionRealtime.service.ts:353-357`).
- A-2 `CurrentMessage` is registered by `configure_broker()` (`core/messaging/broker.py:150`), which the dramatiq CLI path uses; `worker.py:349` adds it too. No `worker.py` change is needed.
- A-3 The flag on a retry follows the row's `resolvedSpec` snapshot, which a retry never re-resolves (`transcriptionRealtime.service.ts:469-478`).
- A-4 Persisting the effective governance on the session hash is session state, not configuration: it records what the gateway resolved for THIS session (rule 2 is untouched).
- A-5 Fallback-build failure retries on a later armed failure, as today; the PDO report is not repeated (OD-5).

### Open questions (each with a recommendation)

- **OQ-1 Carrier for the batch flag (rolling-deploy safety).**
  - (a) New actor kwarg `platform_defaults_off`: an older worker raises `TypeError` on the unknown kwarg; needs a worker-first deploy order (or `**kwargs`, which helps only from the next deploy on).
  - (b) Inside `resolved_spec`: `ResolvedAsrSpec` is `extra='forbid'` (`pipeline/spec.py:101-104`), so an older worker fails validation. Also wrong: it is configuration of the chain, and TASK-1169 kept the STT flag "never inside `resolved_spec`" (`streaming/api/schemas.py:91-100`).
  - (c) Dramatiq message option `options.platform_defaults_off: true`, read in the actor thread like `hope_trace`.
  - **Rec: (c).** Safe in both directions with no deploy order: an old worker ignores it; a new worker reads absence as `False`; queued messages and broker retries keep their options. The actor signature and the TASK-1170 layout fixture (`options={}`) are untouched.
- **OQ-2 Retry policy of a batch PDO.** Today the run-out re-raises the last engine error, and `should_retry` decides by its type.
  - **Rec: follow the last engine error (AC-9)**, as TASK-1169 OD-3 did for text. Two classes in `core/exceptions.py`: `PlatformDefaultsOffJobError(STTServiceError)` (retryable) and `PlatformDefaultsOffFinalJobError(PlatformDefaultsOffJobError)` added to `NON_RETRYABLE_EXCEPTIONS`; the raise site picks by `isinstance(last_exc, NON_RETRYABLE_EXCEPTIONS)`. No `broker.py` change.
- **OQ-3 Recovery builds no switch controller today** (`session_manager.py:7225-7440`; the only `_make_switch_controller` call is create, `:2102`). Persisting the flag alone changes nothing: a recovered session has no auto switch, no PDO report, and its duplex failure ends at `duplex_failed_no_controller` (`:4838-4845`).
  - **Rec: rebuild the controller on recovery (AC-13)**, with the persisted governance and flag. This also restores auto-switch for recovered sessions, a behaviour change for unflagged sessions too (they regain the fallback the tenant configured). Without it the hub item's AC is not testable.
- **OQ-4 Once per session across a crash.**
  - **Rec: persist `platform_defaults_off_reported="1"` when the report is claimed (AC-14)**, by a single `HSET` like the language receipt (`:2486-2498`), and set it on the in-memory metadata so the periodic persist agrees.
- **OQ-5 A fallback that fails to BUILD: report now, or only when it is known to be permanent?**
  - **Rec: report at the first armed build failure (AC-15)**, once. Nothing is left at that moment; a later successful build still switches (A-5).
- **OQ-6 Unflagged duplex session already on its fallback.** Today a fatal failure there is silent and the dead socket stays registered (`:4846-4855`), so captions freeze with no signal.
  - **Rec: fix it for both** (AC-16): unregister + one uncoded error entry for unflagged, coded for flagged. The no-fallback duplex path already does exactly this for both (`:4868-4900`).
- **OQ-7 Batch PDO error surfaces.**
  - **Rec:** the job row `errorCode` and the SSE error event code are `PLATFORM_DEFAULTS_OFF`; the message is the existing fixed `PLATFORM_DEFAULTS_OFF_MESSAGE` (`streaming/engine_switch.py:59-64`), never the upstream text. Both are free strings today (`internal.request.ts:368-370`, `pubsub.py:278-290`), so no gateway or DTO change.

## Current State Evaluation

### Where the flag exists (TASK-1168/1169, merged)

- `ResolvedAsrSession.platformDefaultsOff?: true` — `packages/applications/src/services/stt/agent-resolver/asr-agent-resolver.service.ts:110-166,285,350`.
- Streaming create forwards it: `apps/api/src/modules/streaming/transcription-job.controller.ts:1104` → `CreateStreamingSessionRequest.platform_defaults_off` (`apps/stt/src/stt/streaming/api/schemas.py:91-100`) → `routes.py:191,230-236` → `session_manager.py:1727,2109`.
- STT constants and controller: `streaming/engine_switch.py:59-78` (`PLATFORM_DEFAULTS_OFF_CODE`, `_MESSAGE`, `_REASON`, `STT_TASK_KEY`, `PlatformDefaultsOffError`).

### Batch STT

- Actor: `apps/stt/src/stt/transcription/workers/transcribe_file.py:66-186`. 13 params, three keyword-only (`language_mode`, `language_mode_source`, legacy `fallback_pipeline_id`). It reads `current_trace_carrier()` in the actor thread (`:184`) and forwards named kwargs to `_transcribe_file_async` (`:189-200`) → `_transcribe_file_impl` (`:203-217`).
- Walk: `:462-521`. No fallback key → bare `raise` (`:472-473`). Budget spent → `CloudASRJobError` (`:478-487`). Language skip → `continue` (`:503-510`). Run-out → `raise asr_exc from None` (`:520-521`).
- Report: the run-out error is a `CloudASRError`/`ModelError`, neither a `TranscriptionError`, so it lands in `except Exception` (`:747-757`) as `INTERNAL_ERROR`, then re-raises. Retry: `core/messaging/broker.py:22-40` `should_retry` + `core/exceptions.py:338-346` `NON_RETRYABLE_EXCEPTIONS`.
- Option reader precedent: `transcription/workers/job_context.py:30,47-62` (`_current_message`, `current_trace_carrier`).
- `CurrentMessage` registered: `core/messaging/broker.py:150`; `worker.py:349`.

**Gateway**
- `dispatchDramatiqJob`: `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts:287-421`. Message `options` at `:353-357` (`redis_message_id`, `hope_trace`). Envelope recorded at `:402-412`.
- Interface: `ITranscriptionRealtimeService.ts:32-46`.
- Envelope type: `packages/applications/src/services/stt/job/dto/dispatch-envelope.ts` (`BatchDispatchEnvelope`); a JSON column, so no migration.
- Retry: `retryAndDispatch` `:445-522`; re-dispatch `:499-514` from the envelope + row `resolvedSpec`.
- Callers (each holds the resolver result, which carries the flag, then drops it):
  - `packages/applications/src/services/consultation/attachment/processors/audio.processor.ts:41` (resolve), `:56` (dispatch).
  - `apps/api/src/modules/consultation/harness-internal.controller.ts:1246` (`const { spec } = …` drops it), `:1265`.
  - `apps/api/src/modules/agent/agent.controller.ts:1937` and `:484` (draft test, `resolveFromAgent`) → shared `dispatchTranscription` `:1964-`, dispatch `:1986`.
  - `apps/api/src/modules/streaming/transcription-job.controller.ts:178-198` (`dispatchBatchJob` param type), `:269` (resolve), `:827-840` (upload dispatch).

### Streaming

- Persisted state: `SessionMetadata` (`apps/stt/src/stt/streaming/schemas.py:335-480`). Holds `resolved_spec_json`, `language_mode`, `language_resolution`; no flag, no governance. Built at create `session_manager.py:1873-1891`.
- Create: governance filled from the spec when `None` (`:1845-1850`); controller made at `:2102-2111` with the flag.
- `_make_switch_controller` `:2251-2533`; report callback `_publish_platform_defaults_off` `:2500-2508`.
- **Recovery** `:7225-7440` restores language mode, runtime, consumers, publisher, commit policy, but **no switch controller**. So the flag, auto-switch and the duplex failure route are all lost after a crash (OQ-3).
- Build failure: `EngineSwitchController._switch_to` `engine_switch.py:343-366` awaits `_build_fallback()` and lets it raise out of `record_failure` (`:197-220`). Every caller catches it and only logs: inference loop `session_manager.py:4511-4520`, duplex `:4857-4866`, inline/tail `:5866-5878`. `claim_platform_defaults_off` (`engine_switch.py:229-251`) refuses unless `switched or not has_fallback`, so nothing reports.
- Duplex: `_handle_duplex_failure` `:4818-4900`. `if controller.switched: return` (`:4846-4855`) is a duplicate-outage guard, but a session can only be ON a duplex engine via create-time assembly (`_assemble_session_runtime` probes duplex, `:1078-1086`; fallback builders do not, `:2702-2708`, `_load_asr_pipeline(probe_duplex=False)` `:3387`). So when a session created/started on a duplex fallback loses that stream, the guard swallows it silently and leaves the dead socket registered. Switching away unregisters synchronously (`_apply` `:2457`), which is what distinguishes the two cases.

## Implementation Plan

### Frozen contract (shared by all lanes; no lane edits another lane's side)

| Item | Value |
|---|---|
| Batch carrier | Dramatiq `message.options["platform_defaults_off"] = true`; omitted when not true. Never a kwarg, never in `resolved_spec`. |
| TS param | `dispatchDramatiqJob({..., platformDefaultsOff?: true})`; callers spread `...(resolved.platformDefaultsOff ? { platformDefaultsOff: true as const } : {})`. |
| Envelope | `BatchDispatchEnvelope.platformDefaultsOff?: true`; written only when true. |
| Worker read | `job_context.current_platform_defaults_off() -> bool` (`options.get(...) is True`), read in the actor thread, passed as `platform_defaults_off=` to `_transcribe_file_async`. |
| Batch error | code `PLATFORM_DEFAULTS_OFF`; message `PLATFORM_DEFAULTS_OFF_MESSAGE`; classes `PlatformDefaultsOffJobError` / `PlatformDefaultsOffFinalJobError` (OQ-2). |
| Constants | `PLATFORM_DEFAULTS_OFF_CODE`, `_MESSAGE`, `_REASON`, `STT_TASK_KEY` stay in `streaming/engine_switch.py` with their current names and values. Lane B-PY imports them read-only; lane S must not rename or move them. |
| Session hash fields | `platform_defaults_off` ("1" when true, else absent), `platform_defaults_off_reported` ("1" when claimed, else absent), `auto_switch_enabled` ("1"/"0"), `consecutive_failure_threshold` (int string). Absent = default. |
| Log | `stt.platform_defaults_off`, fields `tenant_id`, `task_key`, `reason` (+ `job` / `session_id`, `error_type`). |

### Lanes (parallel; disjoint files; each in its own worktree off `dev-2.3`)

**Lane B-PY: batch worker** (`hope-lane`) — AC-5 … AC-11. Rules: 00, 01, 06, 14.
- edits:
  - `apps/stt/src/stt/transcription/workers/transcribe_file.py`
  - `apps/stt/src/stt/transcription/workers/job_context.py`
  - `apps/stt/src/stt/core/exceptions.py`
- creates:
  - `apps/stt/tests/unit/test_transcribe_file_platform_defaults_off_task1171.py`
  - `apps/stt/tests/unit/test_job_context_platform_defaults_off_task1171.py`
- reads only: `apps/stt/src/stt/streaming/engine_switch.py` (constants).
- must NOT touch: `apps/stt/src/stt/worker.py`, `core/messaging/**`, `streaming/**`, `pipeline/spec.py`, any TS.

**Lane B-TS: batch gateway** (`hope-lane`) — AC-1 … AC-4. Rules: 00, 01, 04, 05, 14.
- edits:
  - `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts`
  - `packages/applications/src/services/stt/realtime/ITranscriptionRealtimeService.ts`
  - `packages/applications/src/services/stt/job/dto/dispatch-envelope.ts`
  - `packages/applications/src/services/consultation/attachment/processors/audio.processor.ts`
  - `apps/api/src/modules/consultation/harness-internal.controller.ts`
  - `apps/api/src/modules/agent/agent.controller.ts`
  - `apps/api/src/modules/streaming/transcription-job.controller.ts` (only `dispatchBatchJob` `:178-198` and the upload dispatch `:827-840`)
- creates:
  - `packages/applications/src/services/stt/realtime/__tests__/transcriptionRealtime.platform-defaults-off.task1171.test.ts`
  - `packages/applications/src/services/consultation/attachment/__tests__/audio-attachment.processor.platform-defaults-off.task1171.test.ts`
  - `apps/api/src/modules/consultation/__tests__/harness-internal-stt-batch.platform-defaults-off.task1171.test.ts`
  - `apps/api/src/modules/agent/__tests__/agent.controller.transcription-platform-defaults-off.task1171.test.ts`
  - `apps/api/src/modules/streaming/__tests__/transcription-job.batch-platform-defaults-off.task1171.test.ts`
- must NOT touch: `apps/stt/**`, `packages/applications/src/services/ai-readiness/**`, `apps/admin-console/**`, generated artifacts, `packages/database/**`.

**Lane S: streaming** (`hope-lane-deep`; session lifecycle and crash recovery) — AC-12 … AC-17. Rules: 00, 01, 06, 14.
- edits:
  - `apps/stt/src/stt/streaming/schemas.py` (`SessionMetadata` only)
  - `apps/stt/src/stt/streaming/session_manager.py` (create persist `:1873-1891`, `_make_switch_controller` `:2251-2533`, `_handle_duplex_failure` `:4818-4900`, `_recover_sessions` `:7225-7440`)
  - `apps/stt/src/stt/streaming/engine_switch.py` (`__init__` seed for "already reported", `record_failure` build-failure branch, an internal claim that bypasses the nothing-left check for that branch; constants untouched)
- creates:
  - `apps/stt/tests/unit/streaming/test_session_metadata_platform_defaults_off_task1171.py`
  - `apps/stt/tests/unit/streaming/test_recovery_switch_controller_task1171.py`
  - `apps/stt/tests/unit/streaming/test_engine_switch_build_failure_pdo_task1171.py`
  - `apps/stt/tests/unit/streaming/test_duplex_on_fallback_pdo_task1171.py`
- must NOT touch: `streaming/api/**` (no wire change), `redis_streams.py` (`publish_error(code=)` already exists), `apps/stt/src/stt/worker.py`, `transcription/**`, `core/**`, any TS.

**Overlap check with the parallel tickets:** no lane edits `apps/stt/src/stt/worker.py` (TASK-1172) or `packages/applications/src/services/ai-readiness/hope-services.service.ts` / the admin-console ai-providers HOPE services components (TASK-1173). Within TASK-1171 the three lists are disjoint. The only shared edge is read-only: B-PY imports constants from `engine_switch.py`, which S edits but must not rename (frozen contract).

**Merge order:** independent; suggested B-PY → B-TS → S (smallest first). Each lane is deploy-safe alone: B-TS alone sends an option no worker reads; B-PY alone reads an option nobody sends; S has no wire change.

### Test list (one test per AC, lowest layer)

| AC | Test file | Layer |
|---|---|---|
| 1, 2, 3 | `transcriptionRealtime.platform-defaults-off.task1171.test.ts` (published message from the `hset` mock; envelope; retry from a flagged and an unflagged envelope) | unit |
| 4 | the four caller test files above (resolver mock with and without the flag; assert the dispatch arg) | unit |
| 5 | `test_job_context_platform_defaults_off_task1171.py` (reader: true / absent / `"true"` / no message; actor forwards via patched `_transcribe_file_async`, as `test_transcribe_file_fallback_task567.py:200-216` does) | unit |
| 6 – 11 | `test_transcribe_file_platform_defaults_off_task1171.py`, reusing the `_harness` boundary mocks of `test_transcribe_file_fallback_task567.py` (no fallback; whole chain fails; language skip; budget; auth-error last → final class; unflagged unchanged; audio error stays) | unit |
| 9 | same file: `should_retry(0, exc)` is `False` for the final class and `True` for the retryable one | unit |
| 12 | `test_session_metadata_platform_defaults_off_task1171.py` (round-trip, absent keys, no key when unflagged) | unit |
| 13, 14 | `test_recovery_switch_controller_task1171.py` (calls `SessionManager._recover_sessions(mgr)` with the fixture style of `test_task1004_session_receipt.py:320-360`) | unit |
| 15 | `test_engine_switch_build_failure_pdo_task1171.py` (controller with `_Recorder(build_ok=False)` style; immediate, threshold, manual, unflagged, once) | unit |
| 16, 17 | `test_duplex_on_fallback_pdo_task1171.py` (manager double as in `test_create_platform_defaults_off_task1169.py:199-225`) | unit |

### Test-impact map (grep of changed symbols; expected changes: none)

| Existing test | Why it is touched | Expected |
|---|---|---|
| `apps/stt/tests/unit/test_transcribe_file_fallback_task567.py` (incl. `test_actor_binds_the_spec_and_storage_kwargs_together`, which reads named keys only) | walk, actor forwarding | unchanged (unflagged) |
| `apps/stt/tests/unit/test_transcribe_file_audio_errors.py`, `test_transcribe_file_pubsub.py`, `test_task1004_batch_language_parity.py`, `test_task959_batch_metering.py` | worker except chain | unchanged |
| `apps/stt/tests/unit/test_dramatiq_queue_layout_task1170.py` | message layout fixture (`options={}`) | unchanged |
| `apps/stt/tests/test_job_context_task1015.py` | `job_context.py` | unchanged |
| `packages/applications/src/services/stt/realtime/__tests__/transcriptionRealtime.retry-dispatch.task992.test.ts:80` (exact envelope) | envelope | unchanged only because the key is written when true; a lane writing `platformDefaultsOff: false` breaks it (contract forbids) |
| `transcriptionRealtime.trace.test.ts`, `transcriptionRealtime.language-mode.task1004.test.ts`, `transcriptionRealtime.service.test.ts`, `stt/__tests__/stt-wire-no-pipeline.task1006.test.ts`, `stt/__tests__/task-861-agent-keyed-jobs.test.ts` | published message | unchanged (option keys asserted individually) |
| `audio-attachment.processor.task1045.test.ts`, `harness-internal-stt-batch.controller.test.ts`, `harness-internal-stt-batch.language.task1004.test.ts`, `agent.controller*.test.ts` that dispatch (`transcription-language.task1004`, `draft-task-runner.task1114`, `spend-limit.task957`, …), `transcription-job.batch-limits.controller.test.ts`, `transcription-job.workflow-session.task1042.test.ts` | dispatch args | unchanged (resolver mocks carry no flag) |
| `apps/stt/tests/unit/streaming/test_engine_switch.py::test_build_failure_propagates_and_stays_on_primary` | build-failure branch | unchanged (unflagged: still raises, nothing published) |
| `test_engine_switch_exhausted_task1169.py`, `test_create_platform_defaults_off_task1169.py` | claim, duplex | unchanged |
| Recovery suites: `test_task1004_session_receipt.py`, `test_task891_language_declaration.py`, `test_task980_retired_backend_recovery.py`, `test_task1013_session_finished_metric.py`, `test_stream_hygiene.py`, `test_task1006_resolved_spec_only.py`, `test_session_manager_model_wiring.py` | recovery now builds a controller | expected unchanged; a manager double built with `__new__` may lack an attribute `_make_switch_controller` reads. If so, add the attribute to the fixture and record why (outdated fixture, not a regression). |
| `apps/stt/tests/unit/test_streaming.py:420-460` (`SessionMetadata`) | new fields | unchanged (keys asserted individually) |

### Gating (owner rule, as in TASK-1168/1169: lanes never gate)

- **Lanes:** each runs ONLY the test files it creates, RED then GREEN, with the RED line pasted. No `vitest related`, no package suite, no typecheck, lint, build or e2e. A lane that sees an existing test from the map fail reports it; it does not edit it unless the map says so.
- **Stage ③, orchestrator, once, after all three lanes merge into `dev-2.3`:**
  - `pnpm turbo run build lint typecheck test --filter='...[dev-2.3]' --filter='!@arcaai/ui'` (covers `@arcaai/applications`, `apps/api`)
  - `pnpm stt:test`
  - API e2e and the five generated artifacts: **not required** (no route, guard, DTO or OpenAPI change; `dispatchDramatiqJob` and the envelope are internal).
  - Harness replay-compat: not required (no harness change).
  - `packages/ui`: excluded (owner directive 2026-08-19).
- Not checkable without a staged outage: a real engine run-out. The unit tests cover the paths.

## Implementation Summary

Lanes merged into `dev-2.3`: B-PY, B-TS, S (`merge(task-1171): lane …` commits; head of S `53658463c`).

### Gate ③ evidence (once, after TASK-1171 … TASK-1175 all merged into `dev-2.3`)

- `pnpm turbo run build lint typecheck test --filter='...[578a19e64]' --filter='!@arcaai/ui' --concurrency=2 --continue`: 26/27.
  - The one failure was `@arcaai/api#typecheck`, in the TASK-1171 B-TS agent-controller test that lane could not run: an untyped mock. Fixed in `ae9c613c6`. Re-check: `pnpm --filter @arcaai/api typecheck` exits 0, and the test passes 2/2.
- `pnpm stt:test`: 4918 passed, 55 skipped.
- No API route or DTO changed, so no artifacts to regenerate and no e2e (TASK-1171 plan §stage ③).
- Live check on a reduced `stack:dev` (api, stt, stt-worker, nlp, guardrail, admin; no LM Studio model loaded):
  - TASK-1173: HOPE services show version `null` for the local fallback, "Reached through" reads `HOPE vLLM`, and the STT worker is DEGRADED by the STT rule.
  - TASK-1175: platform admin with Global as working tenant, `GET admin/ai-models/opt-outs` → 200 `[]` (was 400).
- Cleanup: dev DB re-seeded, stack and dev infra stopped.
- Rule slips noted:
  - The TASK-1173 lane ran the existing task1168 and task1170 HOPE services tests besides its own (all passed).
  - The TASK-1171 B-PY and S lanes ran only their own files.


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Closed by the owner (Tap Huynh). |
| 2026-11-10 | Merged, gated once, live check; databases reset. Status Review. |
| 2026-11-10 | Plan approved by the owner; lanes started. |
| 2026-11-10 | Ticket opened, number confirmed by the owner. |
| 2026-11-10 | Phase 1–3 written (planning agent, no code run). 17 ACs, OQ-1 … OQ-7 with recommendations, 3 parallel lanes (B-PY, B-TS, S). Found: recovery builds no switch controller (OQ-3); batch flag carried as a Dramatiq message option for rolling-deploy safety (OQ-1). No lane touches `worker.py` or the TASK-1173 files. Waiting for owner approval. |
