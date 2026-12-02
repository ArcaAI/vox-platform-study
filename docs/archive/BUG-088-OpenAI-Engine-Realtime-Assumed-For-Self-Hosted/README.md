# BUG-088: OpenAI-format ASR always opens the Realtime WebSocket, breaking self-hosted OpenAI-compatible STT servers

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/88 (nitikdias, 2026-10-23, no labels; assignee dohuta) |
| Severity | Medium. Only affects a self-hosted OpenAI-compatible endpoint configured under the `OPENAI` format. Official OpenAI and the `vllm` format are unaffected. The session fails to open; no data is lost |
| Related | TASK-998 (duplex cloud ASR), TASK-1021 (vLLM ASR pool, `VllmEngine`), BUG-042 |

## Requirement Analysis
Reported title: "OpenAiEngine.make_streaming_session assumes all OpenAI-format models support Realtime WebSockets, breaking self-hosted OpenAI-compatible servers (vLLM / Ollama)". Comments: none.

Reporter's account (branch not stated; the commit it cites, `8a21f524c` "TASK-998", does not resolve in this checkout, the closest is `b387a887e feat(task-998): drive cloud ASR through the duplex engine path`):
- `make_streaming_session()` is used for every model with the `OPENAI` format, including self-hosted backends (vLLM serving Whisper, Ollama, LocalAI) that expose only `POST /v1/audio/transcriptions`.
- With a custom `base_url` (example: `http://192.168.112.2:9000/v1`, model `openai/whisper-large-v3-turbo`, started with `vllm serve openai/whisper-large-v3-turbo --port 9000`), the session manager takes the duplex path, skips local VAD/chunking, and connects to `ws://<host>:9000/v1/realtime?intent=transcription`.
- The server answers `403`, `404` or `502`, and the stream crashes instead of falling back to chunked REST via `make_streaming_callable()`.
- Repro: configure an STT pipeline with the `OPENAI` format and that `base_url`, then open a streaming session at `/ws/stt/stream` through the gateway.

Expected: official OpenAI Realtime keeps using `make_streaming_session()`; REST-only compatible backends use local VAD + chunking + `POST /v1/audio/transcriptions` via `make_streaming_callable()`; no `/v1/realtime` connection unless the backend supports it; existing official-OpenAI behaviour unchanged; regression test for a custom `base_url` REST-only backend.

Reporter's file path and names are slightly off: the class is `OpenAIEngine` and the session logic is in `apps/stt/src/stt/streaming/session_manager.py`, not `session/session_manager.py`.

## Current State Evaluation
Verified on dev-2.3 (the behaviour is NOT already fixed):
- `OpenAIEngine.make_streaming_session` (`apps/stt/src/stt/processors/asr_engines.py:471-488`) resolves the duplex factory and returns a session unconditionally. It never looks at `CloudRestConfig.base_url`. The only `None` return is a missing adapter module (`_resolve_duplex_factory`, `:36-60`).
- The factory `make_openai_duplex_session` (`apps/stt/src/stt/streaming/openai_realtime_asr.py:972`) builds the socket URL from `config.base_url` (`_realtime_ws_url`, `:265-282`: `https`→`wss`, `http`→`ws`, appends `/realtime?intent=transcription`). Its docstring says this is deliberate so a proxy or Azure-OpenAI-style endpoint can be pointed at it, so a custom `base_url` is a supported shape of the realtime path, not an accident.
- The loader (`apps/stt/src/stt/models/openai_loader.py:73-99`) requires `base_url` from the BYO override; the loader docstring (`:6-9`) says REST is `POST {base_url}/audio/transcriptions`. Nothing records whether the endpoint implements Realtime. `CloudRestConfig` (`apps/stt/src/stt/models/cloud_asr.py:33-45`) has no capability field; `extra` is a free dict.
- Selection: `_probe_duplex_session` (`session_manager.py:3525-3575`) calls `engine.make_streaming_session` whenever `probe_duplex=True` (`:1058`). A non-`None` session is registered, and assembly then skips Silero VAD and the semantic endpointer (`:1060-1075`) and calls `duplex.open()` (`:1151`).
- Failure mode: an `open()` error is re-raised after best-effort cleanup (`:1151-1166`) and "reaches `create_session`'s existing fallback path" (comment `:1146-1149`). So the session only survives if the agent has a configured fallback engine; with none, the session fails to open. This differs slightly from the reporter's "crashes mid-stream"; whether the 403/404/502 appears at open or later is unverified.
- The related self-hosted path already exists on dev-2.3: `VllmEngine` (`asr_engines.py:632-690`, `ASR_FORMAT_TO_NAME[VLLM]` at `:82`) does REST-only per-utterance streaming against the in-cluster `apps/vllm` service (`apps/vllm/src/hope_vllm`, OpenAI wire `POST /v1/audio/transcriptions`, TASK-1021). It does not override `make_streaming_session` (base returns `None`, `:122-139`), so it never attempts Realtime. A vLLM Whisper backend modelled with the `vllm` format avoids this bug; the bug bites only when the same server is configured as `OPENAI` format with a custom `base_url`.
- Other engines that opt out of duplex by not overriding: `AzureFoundryEngine` (`asr_engines.py:624-630`) documents exactly this precedent ("shares X's name, not its realtime transport").
- Tests: no existing test of `OpenAIEngine.make_streaming_session` with a non-OpenAI `base_url` was found (searched `apps/stt/tests` for realtime/duplex/base_url; hits are unrelated). Marked unverified beyond that grep.

## Root Cause
`OpenAIEngine.make_streaming_session` treats "format is OPENAI" as "backend speaks the Realtime protocol". The engine has no signal distinguishing api.openai.com / Azure OpenAI (Realtime-capable) from a REST-only OpenAI-compatible server, because the model/connection row carries only `base_url`. Confidence: high for the mechanism (code read), medium that it explains every symptom the reporter lists (the 502 and the "crash" timing are unverified; not reproduced).

## Implementation Plan
Depends on OD-1 below; the plan assumes the capability is declared per model/connection, resolved by the gateway into the session spec (no env var, no hostname sniffing, per rules 00/09 "no hardcoded configuration").

TDD tests first (`apps/stt/tests/unit/`, pytest):
1. `OpenAIEngine.make_streaming_session` returns `None` for a `CloudRestConfig` whose capability says realtime is unsupported (REST-only custom `base_url`), so `_probe_duplex_session` registers nothing.
2. Same call returns a session for the official endpoint / a config that declares realtime support (backwards compatibility, acceptance criterion 1).
3. Session-assembly test: with a REST-only OpenAI config the manager builds Silero VAD + endpointer and the `make_streaming_callable` path, and `websockets.connect` is never called (acceptance criterion 5).
4. Callable path posts to `{base_url}/audio/transcriptions` (existing `_make_openai_callable`) for the custom `base_url`.
5. Contract test: the new capability field round-trips through `ResolvedAsrSpec` (`apps/stt/src/stt/pipeline/spec.py` and its TS mirror `packages/types/src/asr-spec.ts`, fixture `tests/contracts/resolved-asr-spec.fixture.json`) if the declaration travels in the spec.

File order:
1. Decide and add the capability declaration (OD-1): candidates are an `AiModel._metadata` field or an `AiProviderConnection` attribute, resolved tenant → SYSTEM.
2. If it travels in the spec: `packages/types/src/asr-spec.ts` → gateway `AsrAgentResolverService` → `apps/stt/src/stt/pipeline/spec.py` → `models/openai_loader.py` / `CloudRestConfig`.
3. `apps/stt/src/stt/processors/asr_engines.py`: gate `OpenAIEngine.make_streaming_session` on the capability (default for an unspecified, custom-`base_url` row decided under OD-2).
4. Tests above, then docs: add a note to the `apps/stt` README / TASK-998 ticket Change History.

Verification: `pnpm stt:test:unit` (new tests green, paste output), `pnpm stt:lint`, `pnpm stt:typecheck`; if the spec changed, `pnpm --filter @arcaai/types build` and the parity contract test; manual check against a local `vllm serve openai/whisper-large-v3-turbo --port 9000` configured as OPENAI format.

## Owner Decisions (orchestrator under owner delegation, 2026-10-31)
- **OD-1:** the capability is declared on the MODEL, in the same contract as BUG-058 OD-3: optional `supportsRealtime: boolean` on `AiModel._metadata.asr`, carried to `ResolvedAsrSpec.models.asr.metadata.supportsRealtime` → `InferenceConfig.supports_realtime`. No hostname sniffing.
- **OD-2:** absent → REST-only (safe default). Seeded `true` on the official `openai-gpt4o-transcribe` row so today's official path keeps the Realtime socket. Self-hosted / proxy OPENAI rows stay REST unless an admin turns it on (AiModel edit sheet → ASR defaults → "Supports the OpenAI Realtime WebSocket").
- **OD-3:** a failed Realtime `open()` does NOT silently degrade to REST: selection stays fail-closed, and the session reaches `create_session`'s existing fallback path as before. A vLLM-served Whisper endpoint should use the `vllm` format (TASK-1021 `VllmEngine`, REST-only by design); Ollama / LocalAI stay OPENAI format with `supportsRealtime` unset.

## Risks / Open Questions (owner)
- OD-1: where does "supports Realtime" live (model metadata vs connection vs derived from `base_url` host)? Host sniffing is rejected by the config rules; a declared field needs an admin-console toggle or default.
- OD-2: default for existing OPENAI rows with a custom `base_url`: assume REST-only (safe, loses the OD-1 realtime path for Azure-OpenAI / proxy users) or assume Realtime (keeps today's behaviour, leaves the bug)? Is any tenant currently relying on a proxied Realtime endpoint? Unknown.
- Should a failed realtime `open()` with no fallback engine degrade to REST automatically instead of failing the session? That would mask selection errors (selection is fail-closed), so likely no; needs a decision.
- Should the reporter's setup simply move to the `vllm` format (TASK-1021) and the docs say so? That does not cover Ollama / LocalAI, which have no dedicated format.
- Reporter's branch and environment are not stated; the cited commit is missing here, so which branch it was observed on is unconfirmed.

## Implementation Summary
- `OpenAIEngine.make_streaming_session` (`apps/stt/src/stt/processors/asr_engines.py`) returns `None` unless `inference_config.supports_realtime is True`, so `_probe_duplex_session` registers nothing and the session builds local VAD + the `make_streaming_callable` REST path (`POST {base_url}/audio/transcriptions`). No `session_manager.py` change was needed.
- Contract: `supportsRealtime` on `AiModelAsrProfile` (parsed strictly: a non-boolean is dropped and named), `AsrSpecModelMetadata` (TS) and its pydantic mirror (`StrictBool`, so `"yes"` is contract drift, not `true`), the spec builder, the admin `AsrProfileRequest` (`@IsBoolean`), and the admin-console ASR defaults form (switch; tri-state so an explicit `false` round-trips and an undeclared one stays absent). Shared with BUG-058 OD-3 (the batch poll cadence fields).
- Seed: `openai-gpt4o-transcribe` → `metaData.asr.supportsRealtime: true`; `sarvam-saaras-v4` → the OD-3 cadence. A re-seed upserts `metaData` on existing rows.
- Tests: `apps/stt/tests/unit/test_bug088_od3_model_capabilities.py` (REST-only custom `base_url` → no duplex session and the factory is never called; declared → duplex session; REST callable still served; spec → `InferenceConfig` mapping; strict-bool drift; Sarvam cadence from the model with constants as the floor). TS: `asr-model-profile.bug088-od3.test.ts`, `aiModel.asr-profile.bug088-od3.test.ts`, `asr-defaults-fields.bug088-od3.test.ts`, parity fixture case `cloudBatchCadenceAndRealtime` + assertion, seed assertions.
- RED: Python `9 failed, 1 passed` (incl. `assert <MagicMock name='make_openai_duplex_session()'> is None` — the bug reproduced); types `4` failed; DTO `5` failed against the original DTO; admin form `3` failed; seed `expected { maxDecodeWindowSec: 30 } to match object { batchPollIntervalSec: 2, … }`.
- Not done: a manual check against a live `vllm serve` / Ollama server configured as OPENAI format.



## Change History

- 2026-10-30: created from GitHub issue #88 (read-only investigation).
- 2026-10-31: OD-1..OD-3 decided (orchestrator under owner delegation); `supportsRealtime` model capability implemented with BUG-058 OD-3 in one contract change; status Review.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS in-pod; live NOT RUN (no model has supportsRealtime on dev).
- 2026-11-04: Cluster check: `openai-gpt4o-transcribe` had no `supportsRealtime`, because a deploy does not refresh seed data. Migration `20261104100000_bug_088_openai_transcribe_supports_realtime` sets it where absent; dry run in a rolled-back transaction updated 1 row. The stt/openai connection is disabled on the cluster, so nothing was affected.
- 2026-11-04: Migration applied on the cluster (`dev-454d4d73`): the row now reads `supportsRealtime: true`. The socket path was not exercised live, because the stt/openai connection is disabled and has no key.
