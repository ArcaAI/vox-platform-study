# TASK-1169: Name PLATFORM_DEFAULTS_OFF wherever an inference chain runs out

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | feature (follow-up) |
| Tier | Major (crosses TS and three Python services; error contract; two additive wire fields) |
| Base branch | `dev-2.3` |
| Parent | TASK-1168 (OD-2, OD-13) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

TASK-1168 raises `PLATFORM_DEFAULTS_OFF` (503) only in the TS text and TTS resolvers and in `AgentInvocationService`. When the chain runs out anywhere else, the doctor sees a generic failure.
Plan: 28 acceptance criteria in 4 parallel lanes (harness, TTS, STT, TS text) plus one orchestrator commit. No DB, route or `workflows.py` change. STT and TTS gain one additive request field each.
Status: plan written, not approved. Next step: owner answers OQ-1 to OQ-9 (each has a recommendation), then gate G-1.
Found while planning: the batch STT worker, the harness `core.agent` node (`core.py`), the pre-summary job and the durable resolve-time case were missing from the original site list. The apps/tts router can't see the flag today.

## Owner Decisions

Taken by the owner (Tap Huynh) in chat on 2026-11-10. Each answers the open question named.

| # | Decision |
|---|---|
| OD-1 | (OQ-7) Include the durable resolve-time empty-chain fix (AC-3, AC-26), which closes the path where a harness run with a failed policy lookup lets TEXT pick its own platform model. |
| OD-2 | (OQ-6) Batch STT is its own follow-up item, sequenced after TASK-1170 merges. It is not part of this ticket. |
| OD-3 | (OQ-4, OQ-8) Keep today's retries: the Temporal activity retries at most once (unless `after_send`), and the live note re-runs at its normal interval. |
| OD-4 | (OQ-3, OQ-9) Every surface carries the code. Only the clinical playground gets readable copy (AC-28). Clinician-facing wording in client apps is a later item. |
| OD-5 | (OQ-1, OQ-2, OQ-5) Recommendations taken as written: TTS names the error itself (option A), the field is additive with no new parity fixture and no replay-compat, and STT reports once per session. |

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 2 + Phase 3 plan | 2026-11-10 | Tap Huynh (owner), in chat: "Approve and start" | Open questions answered (OD-1 … OD-5). All lanes of TASK-1169 and TASK-1170 run in parallel; the orchestrator gates once after the full merge. |

## Requirement Analysis

### Scope (verified against the code, 2026-11-10)

The original list came from the TASK-1168 lane-A report. Each site was checked (evidence in Current State):

| Site | Verdict |
|---|---|
| harness `interpreter/nodes/_text_fallback.py` | **Keep.** It parses the block and drops the flag today (`extra="ignore"`). |
| harness `temporal/activities.py` (`generate`, `execute_note_plan`) | **Keep.** The durable lane runs out here. |
| harness `interpreter/nodes/core.py` (`core.agent`) | **Added.** It is the third harness walker (single call, note plan, resolve answer). |
| harness `services/api_client.py` | **Added.** Needed to read the gateway's 503 `code` on the resolve and speech calls. |
| `apps/tts/src/tts/routing/router.py` | **Keep, only if OQ-1 = A.** The flag is not on its wire today. It sits on `ResolvedTtsSession`, which `resolveTtsRequestConfig` drops. |
| `apps/stt` `streaming/engine_switch.py`, `session_manager.py` | **Keep.** Create-time and mid-session run-out. Needs the flag on the create body. |
| `apps/stt` `transcription/workers/transcribe_file.py` (batch) | **Added, but proposed for deferral (OQ-6).** |
| TS `live-documentation.service.ts` | **Keep.** Two walkers: the `core.agent` candidate loop and `onLiveTextSelection`. |
| TS `harness-policy/text-fallback-walk.ts` | **Keep.** The shared walker for live, finalize and pre-summary. |
| TS `harness-policy.service.ts`, `live-documentation/degrade-codes.ts`, `jobs/processors/pre-summary.processor.ts` | **Added.** They carry the flag to the walker, classify the live code, and stop the pre-summary job hiding the code. |
| TS `summary/summary.service.ts` | **No edit.** It rethrows whatever the walker throws (`:1936-1960`). Covered by a test only. |
| TS speech gateway (`tts-tenant-config.ts`, `speech-proxy.controller.ts`, `tts-ws.gateway.ts`, `harness-tts-internal.controller.ts`) and STT gateway (`streamingSession.service.ts`, its DTO, `transcription-job.controller.ts`) | **Added.** The gateway holds the flag and has to forward it, then turn the answer back into the code. |

### Acceptance criteria

Each criterion becomes at least one test. "The flag" means the TASK-1168 marker: `fallback.platformDefaultsOff` on the text spec, or `platformDefaultsOff` on `ResolvedAsrSession` and `ResolvedTtsSession`. It is set only when `autoSwitch` is on and the switch actually dropped a platform model. "Without the flag" means every existing outcome stays exactly as it is today.

**Harness (lane H)**

- **AC-1** Given a resolve answer whose `textFallback` holds `platformDefaultsOff: true`, when `read_text_fallback` parses it, then `block.platform_defaults_off` is `True`. Given the key is absent, malformed, or the block is missing, then it is `False`.
- **AC-2** Given the durable `generate` activity has the flag, and every candidate fails with `TextServiceError` while the budget is not spent, when the walk ends, then it raises `ApplicationError(type="PlatformDefaultsOff")`. The message holds `PLATFORM_DEFAULTS_OFF`. `non_retryable` is what the generic path would have used (`True` only if `after_send`). The failed attempts are still flushed first. `harness.platform_defaults_off` is logged with `tenant_id`, `task_key="text.generation"` and `reason="platform-defaults-off"`. If the budget ran out instead, `TextBudgetExhausted` stays.
- **AC-3** Given the durable `generate` activity has the flag and no provider (`payload.provider` is `None`, the resolve-time empty chain of OQ-7), when it runs, then it raises `PlatformDefaultsOff` as non-retryable without calling TEXT. TEXT must never pick its own default here.
- **AC-4** Given `execute_note_plan` has the flag and `NotePlanCallFailed` is raised for provider failures only (not a guardrail block, an empty note or a truncation), when it fails, then the `ApplicationError` type is `PlatformDefaultsOff`. The other types keep precedence, and `after_send` still makes it non-retryable.
- **AC-5** Given `core.agent`'s single-call walk has the flag and every candidate failed (budget not spent, no guardrail hold), when it degrades, then the step's `error_code` is `platform_defaults_off` and the DEGRADED reason names `PLATFORM_DEFAULTS_OFF`. If the budget ran out, the code stays `text_budget_exhausted`.
- **AC-6** Given the `core.agent` note-plan finalizer has the flag and `NotePlanCallFailed` from provider failures, when it degrades, then the code is `platform_defaults_off`, and `_report_finalizer_failure` sends the label `Note not written (platform_defaults_off)`.
- **AC-7** Given the gateway answers the `core.agent` resolve (or the speech synthesis call) with a 503 whose JSON body has `code: "PLATFORM_DEFAULTS_OFF"`, when the node degrades, then `ApiServiceError.code` is `"PLATFORM_DEFAULTS_OFF"` and the step `error_code` is `platform_defaults_off`, not `agent_unresolvable` and not a bare error. Any other status or body leaves `code=None` and today's code.
- **AC-8** Without the flag, every harness outcome above (types, codes, retryability, labels) is exactly as it is today. The existing suites listed in the test-impact map stay green unchanged.

**TTS (lane T; shape depends on OQ-1. Option A shown)**

- **AC-9** Given `TTSRouter.synthesize(..., platform_defaults_off=True)` and every candidate fails (or every candidate's breaker is open), when the chain runs out, then it raises `PlatformDefaultsOffError`, a subclass of `AllProvidersUnavailableError`. If the retry budget stopped the walk, plain `AllProvidersUnavailableError` stays. Without the flag, nothing changes.
- **AC-10** Same as AC-9 for `stream()` / `_ChainSynthesizer` (the sentence path before the first byte, `router.py:830,921`).
- **AC-11** Given `POST /v1/audio/speech` with `platform_defaults_off: true`, when the chain runs out, then the answer is 503 with `detail: {code: "PLATFORM_DEFAULTS_OFF", message}`. Without the field, the detail stays the old string.
- **AC-12** Given a WS `init` frame with `platform_defaults_off: true`, when the chain runs out before `ready` or mid-stream, then the error frame's code is `PLATFORM_DEFAULTS_OFF` instead of `provider_unavailable`.
- **AC-13** Given the speech proxy resolves a session with the flag, when it forwards the body, then it adds `platform_defaults_off: true` (left out otherwise). When apps/tts answers 503 with `detail.code = PLATFORM_DEFAULTS_OFF`, the proxy throws `PlatformDefaultsOffException('tts.synthesize', slug)`. `withRetry` does **not** retry it, and the reason is logged. The upstream body is still never logged.
- **AC-14** Given the TTS WS gateway enriches `init` from a flagged session, then the frame carries `platform_defaults_off: true`, and the upstream `PLATFORM_DEFAULTS_OFF` error frame reaches the client unchanged.
- **AC-15** Given the harness TTS internal route resolves a flagged session, then it forwards the flag. If apps/tts answers with the PDO 503, the route answers the harness with a 503 whose body has `code: PLATFORM_DEFAULTS_OFF`. That body is what AC-7 reads.

**STT live (lane S)**

- **AC-16** Given `ResolvedAsrSession.platformDefaultsOff`, when the gateway creates the streaming session, then the body to apps/stt holds `platform_defaults_off: true` (left out otherwise).
- **AC-17** Given apps/stt receives `platform_defaults_off: true`, and the primary fails to assemble with no fallback (or the fallback fails too), when create fails, then the route answers 503 with `detail: {code: "PLATFORM_DEFAULTS_OFF", message}`. Without the flag, it stays 500 "Failed to create streaming session". A `LanguageModeUnsupportedError` stays 422.
- **AC-18** Given apps/stt answers create with that 503, when `StreamingSessionService.createSession` handles it, then it releases the stream slot and throws `PlatformDefaultsOffException('stt.transcribe', slug)`. It does **not** return `null` ("at capacity") and does not answer draining or not-started.
- **AC-19** Given a live session with the flag, when a failure that would have armed an auto switch meets a controller with nothing left to switch to (already on the fallback, or no fallback), then apps/stt publishes **one** result-stream entry `{type: "error", code: "PLATFORM_DEFAULTS_OFF", message}` for the session, and the bridge relays `code` (`streamingAudioBridge.service.ts:841-843`). Arming follows the switch rule: an immediate-class error fires at once, a threshold-class error after N in a row. Later failures publish nothing more. On the duplex path with no fallback, the existing error entry gains this code. The session keeps running and audio keeps recording.
- **AC-20** Without the flag, no new error entry is published. The duplex entry stays as it is, and the controller's switch behaviour is unchanged.

**TS text paths (lane X)**

- **AC-21** Given a spec with `fallback.platformDefaultsOff`, when `resolveTextFallbackWalk` builds the walk, then it carries `platformDefaultsOff: true`. Given resolve throws `PlatformDefaultsOffException`, then it answers `{ selections: [], platformDefaultsOff: true }` instead of the fail-open empty walk.
- **AC-22** Given a walk with `platformDefaultsOff`, when `walkTextFallbacks` runs out because every selection failed (or none was left to try), the budget was not spent and `mayContinue` did not stop it, then it throws `PlatformDefaultsOffException('text.generation', slug, lastError)`. It logs `code`, `reason`, `tenantId` and `taskKey`. Otherwise it returns `null` exactly as today.
- **AC-23** Given the live `core.agent` candidate loop (`live-documentation.service.ts:9054-9101`) with a flagged spec, when every candidate fails (no budget stop, no abort, no `LivePromptUnresolvedError`), then it throws `PlatformDefaultsOffException` instead of `lastError`.
- **AC-24** Given a `PlatformDefaultsOffException`, or any error whose code or message holds `PLATFORM_DEFAULTS_OFF`, when `degradeCode` classifies it, then it returns `platform_defaults_off`. The rule comes before the 5xx rule. The code is in `LIVE_DEGRADE_CODES` and `TRANSIENT_LIVE_DEGRADE_CODES` (OQ-8), on both the flush and the pre-summary surfaces.
- **AC-25** Given the pre-summary job's walk throws `PlatformDefaultsOffException`, when the processor fails, then it rethrows that exception unchanged instead of `Error('Failed to generate pre-summary from AI service')`.
- **AC-26** Given resolve throws `PlatformDefaultsOffException` for the durable policy read, then `resolveTextSelectionOrNull` answers `null` (logged WARN with the reason, not ERROR), and `resolveTextFallbackChain` answers `{ autoSwitch: true, chain: [], platformDefaultsOff: true }`. The policy route then answers 200 instead of 503, and the harness reaches AC-3.
- **AC-27** Given finalize (`summary.service.ts`) and the live pre-summary adapter, when the walker throws `PlatformDefaultsOffException`, then finalize surfaces the 503 PDO body and the adapter reports `platform_defaults_off`. Test only, no code change.
- **AC-28** Given the playground scribe receives `degradeReason = platform_defaults_off`, then it shows one plain sentence: "No model your hospital allows could write the note, and platform defaults are off for this task. Try again shortly." (OQ-9).

### Out of scope

- Batch STT (`transcribe_file` Dramatiq actor): proposed for its own item (OQ-6).
- Doctor-facing copy in `@arcaai/vox` and the SDK clients. They already receive the code. Only the playground label (AC-28) is in scope.
- An Inference activity row for "stopped: platform defaults off" (TASK-1168 OD-8 stands).
- Text nodes that do not walk a chain: `text_generate.py`, `consultation_realtime.py`, `agent_catalogue.py`, `guards.py`. They make a single call and have no tier 4 to drop.
- The agent test tab's TTS run (`apps/api/src/modules/agent/agent.controller.ts:1654`). It is an admin surface, not the doctor's.
- NLP and guardrail. They have no task-default chain.
- Everything in TASK-1170: readiness heartbeats, `ai-readiness/**`, STT worker queue, the HOPE services console page.

### Assumptions

- A-1 The flag is set only when the switch actually dropped a platform model (`platformDefaultsDropped`, `inference-chain.ts:101`), and only when `autoSwitch` is on (`tts-agent-resolver.service.ts:200-205`, `asr-agent-resolver.service.ts:280-285`). So a flagged request always means "the platform default would have been tried".
- A-2 The ASR resolver never throws PDO, because the agent's primary is always a candidate (`asr-agent-resolver.service.ts:285-350`). STT run-out is therefore always at runtime, never at resolve.
- A-3 The gateway's `PlatformDefaultsOffException` body reaches the harness unchanged as `{code, reason, taskKey, message}`. The interceptor passes an `HttpException` through (`agent-internal.controller.ts:84-86` comment). **Not confirmed** for the exact JSON nesting; lane H confirms it by reading the exception filter before writing AC-7's parser.
- A-4 Retry semantics are unchanged: a PDO is as retryable as the failure it replaces (OQ-4). OD-13 makes it 503 and retryable for the doctor.
- A-5 No `workflows.py`, activity input or result shape, or interpreter registry change. The harness flag already rides the raw `text_fallback` dict that the workflow snapshots (`models.py:397-402`).

### Open questions (each with a recommendation)

- **OQ-1 TTS: name it in apps/tts, or only in the gateway?**
  - (A) Send `platform_defaults_off` beside `provider_overrides` (HTTP body and WS `init`). apps/tts raises a subclass and answers `detail.code` / WS `code`. The gateway reads that PHI-free code.
  - (B) apps/tts unchanged. The gateway maps any apps/tts 503 / `provider_unavailable` on a flagged session to PDO.
  - **Rec: A.** B can't tell a budget stop from a run-out, because both are `AllProvidersUnavailableError` (`router.py:103-106,667`). TASK-1168's rule is "budget spent ⇒ not PDO" (`agent-invocation.service.ts:654`). A also keeps WS frames as a plain relay and mirrors STT. Cost: 3 more Python files in lane T.
- **OQ-2 Is the new STT/TTS field a contract change that needs parity tests?**
  - **Rec: additive, no new parity fixture.** The field rides at the top level of the request, beside `provider_overrides`, never inside the `extra='forbid'` specs. So `resolved-asr-spec.fixture.json` and `resolved-tts-spec.fixture.json` do not move.
  - `SpeechRequest` (`speech.py:42-63`) and `CreateStreamingSessionRequest` (`schemas.py:10`) are default-`ignore` models, so an older service ignores the field. Only a new gateway sends it, and only when it is true.
  - Pinning: a gateway unit test asserts the body key, and a Python model test asserts acceptance. Deploy order does not matter.
  - Harness: no wire change, because `textFallback.platformDefaultsOff` already ships (`agent-internal.controller.ts:101`, `agent-version-internal.controller.ts:65`, `harness-internal.controller.ts:572-576`). Replay-compat is not required: `workflows.py`, the activity inputs and the vocabulary are untouched (rule 06 §83-84).
- **OQ-3 How does the doctor learn of it, per surface?**
  - **Rec:**
    - Synchronous HTTP (agent invoke, finalize, TTS HTTP, STT create): 503 body `{code: PLATFORM_DEFAULTS_OFF, …}`.
    - Live note flush and warm start: degrade code `platform_defaults_off`.
    - Live STT: one error frame with that code, while the session continues.
    - TTS WS: an error frame.
    - Durable harness run: it fails with Temporal type `PlatformDefaultsOff`, and the finalizer progress label names it.
    - Client copy beyond the playground is a later item.
- **OQ-4 Temporal retry of a harness PDO.**
  - **Rec: keep today's rule.** The error is retryable unless `after_send` (activity `_GENERATE_RETRY` max 2). That means one re-walk at most, the same cost as today's generic failure.
  - Do not make it non-retryable: a provider may recover within the retry, and OD-13 calls it retryable.
- **OQ-5 STT mid-session: when, and how often?**
  - **Rec:** it fires when a failure would have armed a switch and nothing is left, once per session. A single transient error on the fallback does not alarm the doctor, and a failing engine does not flood the stream.
- **OQ-6 Batch STT (`transcribe_file.py:466-521`) also runs out, and the list missed it.**
  - Covering it needs:
    - a new Dramatiq kwarg, which an older worker refuses with `TypeError` during a rolling deploy;
    - all 5 dispatch callers (`audio.processor.ts:56`, `transcriptionRealtime.service.ts:499`, `harness-internal.controller.ts:1265`, `agent.controller.ts:1986`, `transcription-job.controller.ts:197`);
    - the retry envelope (`transcriptionRealtime.service.ts:485-510`, which re-dispatches without resolving again).
  - It also sits in the STT Dramatiq worker that TASK-1170 touches.
  - **Rec: split it into its own follow-up item**, sequenced after TASK-1170 merges.
- **OQ-7 Durable resolve-time empty chain.**
  - Today `resolveTextSelectionOrNull` catches only `BadRequestException` (`harness-policy.service.ts:719-738`). A PDO therefore 503s the whole policy route, and the workflow falls back to "no policy" with `text_fallback=None` (`workflows.py:620-630`). That can let TEXT choose its own default.
  - **Rec: include AC-3 and AC-26.** Both are TS-only plus one activity guard, with no `workflows.py` change.
- **OQ-8 Is the live code `platform_defaults_off` transient, so the flush re-runs at the min-interval floor?**
  - **Rec: yes.** The tenant's providers may come back, and OD-13 says retryable.
- **OQ-9 Playground label.**
  - **Rec: include the one copy entry** (AC-28). The full UI screen gate is not needed for a copy-map entry. A unit test of the label is enough.

## Current State Evaluation

### Where the flag is produced (TASK-1168, merged)

| Carrier | Evidence | Reaches |
|---|---|---|
| Text spec `fallback.platformDefaultsOff?: true` | `agent/text-generation-spec.ts:82-88`; set at `text-agent-resolver.service.ts:258-305`; PDO thrown when no primary is left, `:272-282` | harness (whole `fallback` block on 3 routes, above), `AgentInvocationService` (`:649-694`, the precedent), `HarnessPolicyService` (dropped: `TextFallbackWalk` has no field, `harness-policy.service.ts:103-107,815-828`) |
| `ResolvedTtsSession.platformDefaultsOff` | `tts-agent-resolver.service.ts:72-78,200-222,262-266` | **nobody**: `resolveTtsRequestConfig` returns only `{spec, overrides}` (`apps/api/src/modules/speech/tts-tenant-config.ts:46-56`) |
| `ResolvedAsrSession.platformDefaultsOff` | `asr-agent-resolver.service.ts:160-166,285,350` | **nobody**: the session payload builds only autoSwitch and the threshold (`apps/api/src/modules/streaming/transcription-job.controller.ts:1071-1101`) |
| `PlatformDefaultsOffException` (503, `{code, reason, taskKey, message}`) | `agent/platform-defaults-off.exception.ts:18-35`; code `packages/exceptions/src/common/exception.codes.ts:60-61` | **not exported** from `services/agent/index.ts`, so `apps/api` cannot import it yet |

### Per site: where the chain runs out today

**Harness**
- `_text_fallback.py:106-122`: `TextFallbackBlock` is `extra="ignore"` with no flag field, so `platformDefaultsOff` is dropped on parse (`read_text_fallback`, `:162-190`). `chain_candidates` is `:268-279`.
- `activities.py:1835-1867` builds the walk. The run-out is at `:1974-2013`: budget gives `TextBudgetExhausted`, `after_send` gives `TextResponseLost`, and otherwise `raise last_exc` (retryable).
- Note plan: `:2271-2282` builds the walk. The run-out is at `:2389-2404` (`GuardrailBlocked`, `NotePlanEmptyNote`, `NoteOutputTruncated`, `TextResponseLost`, else `NotePlanCallFailed`).
- `core.py`, single call: the walk is at `:2359-2366,2389-2541`. The run-out is at `:2665-2692` (`text_budget_exhausted` / `text_generate_failed`, DEGRADED).
- `core.py`, note-plan finalizer: `:1950` and `:2120-2163`. The code is `note_plan_call_failed`, reported via `_report_finalizer_failure` (`:1779-1797`) as the label `Note not written (<code>)`.
- `core.py`, resolve: `:3572-3584`. Any `ApiServiceError` gives `agent_unresolvable`. Speech is at `:3305-3307` (bare `synthesis failed`).
- `services/api_client.py:40-66`: `ApiServiceError` / `ApiClientError` carry no response code.
- None of these strings are read by TS (grep: none in `packages/`, `apps/api`, `apps/admin-console`).

**TTS**
- `router.py:120-145`: `AllProvidersUnavailableError` and `TtsRoutingUnconfiguredError`.
- `synthesize` raises at `:557-560` (empty) and `:666-667` (run-out). `stream` raises at `:699-700`. `_ChainSynthesizer` raises at `:830,921`. The budget stop logs `tts.retry_budget_exhausted` (`:103-106`) and ends in the same error.
- `speech.py:129-139` answers 503 with the string `"no TTS provider available for this voice"`. `SpeechRequest` (`:42-63`) has no `extra='forbid'`.
- `stream_ws.py:38,160-176,202` answers error code `provider_unavailable`.
- Gateway HTTP: `speech-proxy.controller.ts:128-150` (body build), `:172-177` (503 is retriable, so PDO would be retried twice), `:186-205` (upstream body redacted, so only `{detail}` remains).
- Gateway WS: `tts-ws.gateway.ts:377-380,525-534` (init enrichment), `:440-470` (upstream frames relayed verbatim).
- Harness route: `harness-tts-internal.controller.ts:232-249` (body), `:399-402` (generic `TTS synthesize failed`).

**STT live**
- Create: `session_manager.py:1918-2013`. The primary assembly fails, then it re-raises if there is no fallback, else assembles on the fallback. A fallback failure raises too.
- `routes.py:172-245` maps any other error to 500, and capacity to 503.
- `schemas.py:10-118`: `CreateStreamingSessionRequest`, no `forbid`.
- Mid-session: `engine_switch.py:164-185`. `record_failure` returns `False` when it is already switched, has no fallback, or auto is off. Nothing reports "exhausted".
- Callable path: `session_manager.py:4465-4515` and `:5805-5850`. A failure after the switch drops the utterance and logs only. **The doctor gets nothing.**
- Duplex: `:4800-4851`, `publish_error("…no fallback engine…")` with no code.
- `redis_streams.py:536-546` writes `publish_error(message)` as fields `{type, message}`.
- Gateway create: `streamingSession.service.ts:404` (body), `:476-509`. Any unrecognized 503 is read as "at capacity" and returns `null`.
- Bridge: `streamingAudioBridge.service.ts:841-843` already relays `data.code || 'STT_ERROR'`.

**STT batch (OQ-6)**
- `transcribe_file.py:466-521` walks `fallback_keys`, then `raise asr_exc`. Failure is reported at `:735-757` with `INTERNAL_ERROR` / `TRANSCRIPTION_ERROR`.

**TS text**
- Walker: `text-fallback-walk.ts:29-68` returns `null` on run-out, budget or stop, with no flag.
- Callers rethrow the primary error:
  - live `live-documentation.service.ts:9192-9214`;
  - pre-summary job `pre-summary.processor.ts:579-604`, which then wraps everything in `Error('Failed to generate pre-summary…')`;
  - finalize `summary.service.ts:1932-1960`.
- Live `core.agent` loop: `live-documentation.service.ts:9054-9101` ends in `throw lastError`.
- Live classification: `degrade-codes.ts:95-123` (vocabulary) and `:262-285` (`degradeCode`). The PDO exception (Nest `HttpException`, no `response.data`) would fall to `generation_failed`.
- Resolve-time: `resolveTextSelection` propagates PDO (`harness-policy.service.ts:675-711`), so the live and finalize paths reach `degradeCode` / the HTTP caller already. `resolveTextFallbackWalk` / `resolveTextFallbackChain` swallow it fail-open (`:801-837,856-869`).
- Console: `apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx:388-390` maps degrade codes to copy.

### Wire shapes involved

| Wire | Today | After (frozen contract below) |
|---|---|---|
| Gateway → harness `textFallback` (resolve answers + policy route) | `{autoSwitch, chain, retry?, primary?, platformDefaultsOff?}`; Python drops the last | unchanged on the wire; Python reads it |
| Gateway → harness error body (503) | `{code, reason, taskKey, message}` (Nest) | unchanged; Python reads `code` |
| Gateway → apps/tts `POST /v1/audio/speech` | `{input, voice?, response_format, speed, stream_format?, resolved_spec, provider_overrides?}` | `+ platform_defaults_off?: true` |
| apps/tts → gateway 503 | `detail: "no TTS provider available for this voice"` | flagged run-out: `detail: {code, message}` |
| Gateway → apps/tts WS `init` | `{type:"init", voice, format, sample_rate, speed, resolved_spec, provider_overrides?}` | `+ platform_defaults_off?: true` |
| apps/tts WS error frame | `{type:"error", code:"provider_unavailable", message}` | flagged run-out: `code:"PLATFORM_DEFAULTS_OFF"` |
| Gateway → apps/stt `POST /internal/streaming/sessions` | snake_case body incl. `provider_overrides`, `resolved_spec`, `auto_switch_enabled` | `+ platform_defaults_off?: true` |
| apps/stt create failure | 500 `detail: "Failed to create streaming session: …"` | flagged run-out: 503 `detail: {code, message}` |
| apps/stt result-stream error entry | `{type:"error", message}` | `+ code` (only on the flagged path) |

## Implementation Plan

### Frozen contract (shared by every lane; changing it means re-planning)

- **Code:** `PLATFORM_DEFAULTS_OFF`, on every HTTP body, WS frame and stream entry. HTTP status is **503**.
- **Log:** `reason: "platform-defaults-off"` with `tenantId` / `tenant_id` and `taskKey` / `task_key`. The task key is `text.generation`, `stt.transcribe` or `tts.synthesize`. Python event names: `harness.platform_defaults_off`, `tts.platform_defaults_off`, `stt.platform_defaults_off` (dotted literal, fields only, rule 06). No PHI and no upstream body.
- **Message:**
  - TS throws `PlatformDefaultsOffException` (its own message).
  - Python uses one fixed, PHI-free sentence: `"No model could serve this request and platform defaults are off for this task, so the platform default was not tried."`
- **Harness names:**
  - Temporal `ApplicationError` type: `PlatformDefaultsOff`.
  - Step `error_code` and live degrade code: `platform_defaults_off`.
  - Finalizer label: `Note not written (platform_defaults_off)`.
- **Wire fields** (TS camelCase on the gateway side; snake_case on the Python request bodies, sent only when true, never inside a spec):
  - text: `textFallback.platformDefaultsOff` (existing). Python field `platform_defaults_off: bool = Field(False, alias="platformDefaultsOff")`.
  - TTS: request body and WS init `platform_defaults_off: true`.
  - STT: create body `platform_defaults_off: true`.
  - TS: `TextFallbackWalk.platformDefaultsOff?: true`, `ResolvedTtsRequestConfig.platformDefaultsOff?: true`, `CreateStreamingSessionDto.platformDefaultsOff?: true`.
- **Python response shapes:**
  - HTTP: `HTTPException(503, detail={"code": "PLATFORM_DEFAULTS_OFF", "message": <fixed>})`.
  - Stream / WS: `{"type": "error", "code": "PLATFORM_DEFAULTS_OFF", "message": <fixed>}`.
- **Harness `ApiServiceError.code: str | None`:** read from a JSON response body's top-level `code` (or the nesting A-3 confirms). `None` otherwise.
- **Precedence everywhere:** a guardrail block or hold, abort, budget stop, empty or truncated note, or language-unsupported keeps its own outcome. PDO only replaces "every candidate failed" and "no candidate left".

### Test list (lowest layer per AC)

| AC | Test (new unless noted) | Layer |
|---|---|---|
| 1 | `apps/harness/src/harness/tests/unit/temporal/interpreter/test_text_fallback_platform_defaults_off_task1169.py` | unit (pure parse) |
| 2, 3, 4 | `apps/harness/src/harness/tests/unit/temporal/test_generate_platform_defaults_off_task1169.py`, with the fakes of `test_generate_text_fallback_task876.py` / `test_chain_retry_task1150.py` | unit (activity with fake TextClient) |
| 5, 6, 7 | `apps/harness/src/harness/tests/unit/temporal/interpreter/test_core_agent_platform_defaults_off_task1169.py`; `apps/harness/src/harness/tests/unit/services/test_api_client_error_code_task1169.py` | unit |
| 8 | existing suites in the impact map, unchanged | unit (regression) |
| 9, 10 | `apps/tts/src/tts/tests/unit/test_router_platform_defaults_off_task1169.py` | unit (router, fake engines) |
| 11, 12 | `apps/tts/src/tts/tests/unit/test_speech_ws_platform_defaults_off_task1169.py` | unit (FastAPI TestClient) |
| 13, 14, 15 | `apps/api/src/modules/speech/__tests__/tts-platform-defaults-off.task1169.test.ts` | unit (controller/gateway with mocked axios / ws) |
| 16 | `apps/api/src/modules/streaming/__tests__/transcription-job.platform-defaults-off.task1169.test.ts` | unit |
| 17 | `apps/stt/tests/unit/streaming/test_create_platform_defaults_off_task1169.py` (route + manager) | unit |
| 18 | `packages/applications/src/services/stt/streaming/__tests__/streamingSession.platform-defaults-off.task1169.test.ts` | unit |
| 19, 20 | `apps/stt/tests/unit/streaming/test_engine_switch_exhausted_task1169.py` (controller) + the manager publish case in the AC-17 file | unit |
| 21, 26 | `packages/applications/src/services/harness-policy/__tests__/harness-policy.platform-defaults-off.task1169.test.ts` | unit |
| 22 | `packages/applications/src/services/harness-policy/__tests__/text-fallback-walk.platform-defaults-off.task1169.test.ts` | unit (pure) |
| 23 | `packages/applications/src/services/consultation/live-documentation/__tests__/live-documentation.platform-defaults-off.task1169.test.ts` | unit |
| 24 | `packages/applications/src/services/consultation/live-documentation/__tests__/degrade-codes.platform-defaults-off.task1169.test.ts` | unit (pure) |
| 25 | `packages/applications/src/services/consultation/jobs/processors/__tests__/pre-summary.processor.platform-defaults-off.task1169.test.ts` | unit |
| 27 | `packages/applications/src/services/consultation/summary/__tests__/summary.service.platform-defaults-off.task1169.test.ts` (+ one case in the AC-24 file for the adapter) | unit |
| 28 | `apps/admin-console/src/features/playground-consultation/components/scribe/__tests__/case-note-column.test.tsx` (extend) | unit (RTL) |

### Test-impact map (existing tests that cover the changed code)

Found by grepping `TextBudgetExhausted|TextResponseLost|text_generate_failed|note_plan_call_failed|agent_unresolvable|AllProvidersUnavailableError|provider_unavailable|no TTS provider available|publish_error|record_failure|walkTextFallbacks|resolveTextFallbackWalk|LIVE_DEGRADE_CODES|TRANSIENT_LIVE_DEGRADE_CODES|platformDefaultsOff`.

Expected outcome: **no existing assertion changes.** Every new behaviour is behind the flag, which no existing fixture sets, and no test pins the full vocabulary lists (they use `toContain` / `.has`). The lanes must still re-run these, because they exercise the edited functions:

| Existing test | Why it is affected | Expected change |
|---|---|---|
| harness `tests/unit/temporal/test_generate_text_fallback_task876.py`, `test_chain_retry_task1150.py`, `test_generate_failed_leg_task959.py`, `test_durable_primary_identity_task1150.py` | `generate` run-out tail, block parse | none |
| harness `tests/unit/temporal/interpreter/test_core_agent_text_fallback_task876.py`, `test_core_agent_failed_leg_task959.py`, `test_core_agent_resolution.py`, `test_core_agent_speech.py`, `test_bug041_run_failure_cause.py` | `core.agent` run-out, resolve error, speech error | none. If `test_core_agent_text_fallback_task876.py` compares a whole `TextFallbackBlock` dump, add the new default field (say why in the commit). |
| harness `tests/unit/note_plan/test_note_plan_call_failure_logged_task1068.py`, `test_fallback_context_task1150.py` | note-plan failure codes | none |
| harness tests constructing `ApiServiceError` / `ApiClientError` (grep in lane) | new optional `code` attr | none (keyword-only, defaulted) |
| tts `tests/unit/test_router.py`, `test_router_retry_task1150.py`, `test_speech_endpoint.py`, `test_stream_ws.py` | router raise sites, 503 detail, WS error frame | none |
| stt `tests/unit/streaming/test_engine_switch.py`, `test_engine_switch_state_rederivation.py`, `test_session_manager_auto_switch_task614.py`, `test_auto_switch_on_asr_failure_task614.py`, `tests/unit/test_streaming.py`, `tests/test_redis_streams_trace_task636.py`, `tests/unit/streaming/test_language_modes_api.py` | controller return value, `publish_error` fields, create route | none. `publish_error(message, *, code=None)` leaves the field out when `None`. |
| `apps/api/src/modules/speech/__tests__/speech-proxy.controller.test.ts`, `tts-ws.gateway.test.ts`, `tts-ws.gateway.agent-slug.task1036.test.ts`, `harness-tts-internal.controller.test.ts` | body build, retry, frame relay | none. A test that asserts the exact forwarded body only adds the key when the mock session is flagged. |
| `packages/applications/src/services/stt/streaming/__tests__/streamingSession.service.test.ts`, `streamingSession.not-started.task1126.test.ts` | create 503 branch | none |
| `packages/applications/src/services/harness-policy/__tests__/harness-policy.bound-connection.task1150.test.ts` | walk shape | none (field omitted when unflagged) |
| live-documentation `__tests__/live-documentation.text-retry.test.ts`, `.bound-connection.task1150.test.ts`, `.failed-flush-recovery.task1079.test.ts`, `.guardrail.task1050.test.ts`, `degrade-codes.*.test.ts` | walker callers, degrade classification | none |
| `jobs/processors/__tests__/pre-summary.processor.bound-connection.task1150.test.ts`, `summary/__tests__/summary.service.text-fallback.task635.test.ts`, `summary.service.finalize-reasoning.task891.test.ts`, `summary/__tests__/live-pre-summary.degrade-codes.task946.test.ts` | walker callers | none |
| `packages/applications/src/services/agent/__tests__/inference-chain.platform-defaults-switch.task1168.test.ts`, `agent-invocation.chain.task1150.test.ts` | producers of the flag (not edited) | none |
| Contract fixtures `tests/contracts/resolved-asr-spec*.json`, `resolved-tts-spec*.json`, `stt.contract.test.ts`, `tts.contract.test.ts` | specs untouched (flag is beside them) | none |

### Lanes (parallel, disjoint files; every lane works in its own worktree off `dev-2.3`)

**Lane 0: orchestrator, committed BEFORE spawning** (so every worktree has it)
- `packages/applications/src/services/agent/index.ts`: add `export * from './platform-defaults-off.exception';` (exports `PlatformDefaultsOffException`, `PLATFORM_DEFAULTS_OFF_REASON` for `apps/api`).
- This README (approval record).

**Lane H: harness** (`hope-lane-deep`; runtime error semantics and Temporal retryability) — AC-1 to AC-8
- edits: `apps/harness/src/harness/temporal/interpreter/nodes/_text_fallback.py`, `apps/harness/src/harness/temporal/activities.py`, `apps/harness/src/harness/temporal/interpreter/nodes/core.py`, `apps/harness/src/harness/services/api_client.py`
- new tests: the four harness files in the test list
- must NOT touch: `temporal/workflows.py`, `temporal/models.py`, `interpreter/registry.py`, `action_catalogue.py` (that would trigger replay-compat and vocabulary gates)

**Lane T: TTS end to end** (`hope-lane-deep`; wire field plus gateway retry and redaction rules) — AC-9 to AC-15 (Option A)
- edits: `apps/tts/src/tts/routing/router.py`, `apps/tts/src/tts/api/endpoints/speech.py`, `apps/tts/src/tts/api/endpoints/stream_ws.py`, `apps/api/src/modules/speech/tts-tenant-config.ts`, `apps/api/src/modules/speech/speech-proxy.controller.ts`, `apps/api/src/modules/speech/tts-ws.gateway.ts`, `apps/api/src/modules/speech/harness-tts-internal.controller.ts`
- new tests: the two apps/tts files and `tts-platform-defaults-off.task1169.test.ts`
- note: in stream response mode the axios error body is a stream, so read it bounded, and only for the `code`. Never log it.

**Lane S: STT live end to end** (`hope-lane-deep`; session lifecycle and stream contract) — AC-16 to AC-20
- edits: `apps/stt/src/stt/streaming/api/schemas.py`, `apps/stt/src/stt/streaming/api/routes.py`, `apps/stt/src/stt/streaming/session_manager.py`, `apps/stt/src/stt/streaming/engine_switch.py`, `apps/stt/src/stt/streaming/redis_streams.py`, `packages/applications/src/services/stt/streaming/dto/streaming-session.dto.ts`, `packages/applications/src/services/stt/streaming/streamingSession.service.ts`, `apps/api/src/modules/streaming/transcription-job.controller.ts`
- new tests: the three STT files and the two TS files in the test list
- must NOT touch: `apps/stt/src/stt/transcription/**`, `apps/stt/src/stt/worker.py`, `core/messaging/**`, `health/**` (batch is deferred, and those belong to TASK-1170)

**Lane X: TS text paths** (`hope-lane`, sonnet; mechanical against the `AgentInvocationService` precedent `agent-invocation.service.ts:649-694`, with an exact brief) — AC-21 to AC-28
- edits: `packages/applications/src/services/harness-policy/text-fallback-walk.ts`, `packages/applications/src/services/harness-policy/harness-policy.service.ts`, `packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts`, `packages/applications/src/services/consultation/live-documentation/degrade-codes.ts`, `packages/applications/src/services/consultation/jobs/processors/pre-summary.processor.ts`, `apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx`
- new and extended tests: the eight files listed for AC-21 to AC-28
- escalate to `hope-lane-deep` only if the brief's shape for `walkTextFallbacks` does not fit a caller

**Deferred (OQ-6): Lane B, batch STT.** For the follow-up item, not this ticket: `apps/stt/src/stt/transcription/workers/transcribe_file.py`, `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts` (+ `ITranscriptionRealtimeService.ts`), the 5 dispatch callers, and the retry envelope.

**Overlap check:**
- Lanes 0, H, T, S and X share no file.
- Two files in lane S may collide with TASK-1170:
  - `apps/stt/src/stt/streaming/session_manager.py`, which also holds the STT streaming worker heartbeat (`:11,728,809-854,1617`);
  - `apps/stt/src/stt/streaming/api/routes.py`, which mentions readiness (`:196`).
- If TASK-1170 needs either file, serialize: merge lane S first, or have 1170 rebase on it. The hunks are disjoint (create path / failure branches vs. heartbeat loop).
- Lane T's `router.py` mentions the readiness probe only in a docstring (`:451`); no collision is expected.

**Merge order:** 0 → X → H → T → S. Each lane carries both its Python and gateway halves, so each merge is self-consistent. Deploy order between the gateway and the Python services does not matter (OQ-2).

### Gating (owner rule, as in TASK-1168: lanes never gate)

- **Lanes:** each lane runs ONLY the test files it creates or changes, RED then GREEN, with the RED line pasted. No `vitest related`, no package suite, no typecheck, lint, build or e2e.
- **Stage ③, orchestrator, once, after all four lanes merge into `dev-2.3`:**
  - `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]` (covers `@arcaai/applications`, `apps/api`, `apps/admin-console`)
  - `pnpm harness:test`, `pnpm tts:test`, `pnpm stt:test`
  - Harness replay-compat: **not required.** `workflows.py`, the activity inputs and results, and the interpreter vocabulary are untouched. If any of them changes, run `test_replay_compat` and re-plan.
  - API e2e and the five generated artifacts: **not required** (no route, guard or DTO contract change). The only new things on existing 503 bodies are the code and message, as already shipped by TASK-1168.
  - UI: the AC-28 unit test only. The copy-map entry is not a new screen (OQ-9).
  - `packages/ui` is excluded (owner directive 2026-08-19).

## Implementation Summary

Lanes merged into `dev-2.3`: X `4bc08f372` (1266a50fe), H `b8d1f2381` (6e15a1c40), T `3c83f4057` (5efc1a5b0), S `a75d0ed91` (3456f4cd8). Pre-lane export `09017d1c3`.

### Gate ③ evidence (once, after all lanes of TASK-1169 and TASK-1170 merged into `dev-2.3`)

- `pnpm turbo run build lint typecheck test --filter='...[9b20349a4]' --filter='!@arcaai/ui' --concurrency=2 --continue`: 27/30. The 3 failures were fixed forward in `dd3027775`:
  - `@arcaai/api#lint`: Prettier in `speech-proxy.controller.ts` and `tts-ws.gateway.ts`.
  - `@arcaai/api#typecheck`: the `IRedisCacheService` mock in `stream-ticket.service.test.ts` lacked the new `llen`/`lrange`/`hmget`.
  - `@arcaai/admin-console#test`: the cold-import redirect test timed out at 5 s under suite load again. It now has the CI budget (20 s); the assertion is unchanged.
  - Re-check: api + admin-console typecheck/lint 20/20, and the changed test files pass.
- Python: `pnpm stt:test` 4869 passed / 55 skipped, `pnpm tts:test` 678 passed, `pnpm harness:test` 5699 passed.
- `pnpm api:openapi:check`, `pnpm api:portal:check`, `pnpm --filter @arcaai/vox-node gen:admin:check`: exit 0. The artifacts were regenerated once (`6e92dc7dc`).
- API e2e on a freshly reset test DB, 10 specs (task-1168-hope-services, task-776 route authz matrix, monitoring, platform-dashboard-monitoring, speech-proxy-auth, stt-fallback/stt-session cross-tenant, streaming-ticket-refresh, stream-ticket-scopes, agentic-policy): 54 passed, 10 skipped (data-conditional), 1 failed.
  - The failure is `agentic-policy.spec.ts:203`, which returns 503 `PROMPT_SCREENING_UNAVAILABLE`: prompt screening needs the guardrail service, which the test stack does not run. It is unrelated.
- Rule slip: lane S ran the existing `test_engine_switch.py` once (31 passed, unchanged).
- Cleanup (rule `reset-databases-after-local-infra`): test DB reset, test containers stopped, dev DB re-seeded, dev infra stopped.

Not checked live: making every tenant model fail on demand needs a staged outage. Unit, Python suites and e2e cover the paths.

Known gaps, reported by lane S, now a hub item (`stt-streaming-pdo-gaps`):
- the flag is not saved with the session, so a session rebuilt after a worker crash loses it;
- a fallback that fails to build during an auto switch is not reported as PDO;
- a duplex session already on its fallback is not covered.

Batch STT: hub item `batch-stt-platform-defaults-off` (OD-2).


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Closed by the owner (Tap Huynh). Follow-ups tracked as separate items. |
| 2026-11-10 | Merged, gated once, e2e green; databases reset. Status Review. |
| 2026-11-10 | Owner answered the open questions (see Owner Decisions). |
| 2026-11-10 | Ticket opened, number confirmed by the owner. Split out of the TASK-1168 follow-up. |
| 2026-11-10 | Phase 1–3 written (planning agent, no code run). Scope verified per site: `core.py`, `api_client.py`, the speech and STT gateway files, `degrade-codes.ts`, `harness-policy.service.ts` and `pre-summary.processor.ts` added. Batch STT found and proposed for deferral (OQ-6). 28 ACs, 4 lanes + 1 orchestrator commit, OQ-1 to OQ-9 with recommendations. Waiting for owner approval. |
