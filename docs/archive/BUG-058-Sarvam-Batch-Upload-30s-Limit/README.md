# BUG-058: Live Transcription batch upload fails with the Sarvam agent when audio is longer than 30 seconds

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/58 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Medium. Batch upload with the Sarvam agent is unusable for any real recording; other agents are unaffected |
| Related | BUG-066, BUG-064, BUG-065, BUG-067 (other Live Transcription reports, different causes); TASK-605 (multi-file batch transcription), TASK-433 (playground), TASK-493 / TASK-787 (Sarvam provider), TASK-880 (agent chunking `decoding.chunkLengthSec`) |

## Requirement Analysis
Reported steps: sign in to the Admin Console, Playground > Live Transcription, select tenant, select user, select **Sarvam** as the transcription agent, upload an audio file with the batch upload option. Reproducibility: deterministic (100%) for audio longer than 30 s. Environment: HOPE Admin Console, Windows 11, web client. Expected: the batch upload is transcribed by the Sarvam agent. Actual: upload fails with HTTP 400.

Error text shown in the UI (verbatim from the issue):
`Transcription failed: sarvam transcription error (HTTP 400): {"error":{"message":"Audio duration exceeds the maximum limit of 30 seconds. Please use the batch API for longer audio files.","code":"invalid_request_error","request_id":"20261012_e3009bd0-4d51-4786-b80e-fb647185ebce"}}`

Screenshot: https://github.com/user-attachments/assets/c50388e8-fd7d-4383-aca3-ff18a2529dc1

Comments on the issue: none at the time of reading (2026-10-30). The report gives no audio length, file name, tenant id or job id.

## Current State Evaluation
- The batch job runs in `apps/stt`. The error string is built by `raise_for_cloud_status("sarvam", ...)` (`apps/stt/src/stt/models/cloud_asr.py:124`, format `"{provider} transcription error (HTTP {status}): {detail}"`) and re-wrapped as `Transcription failed: ...` (`apps/stt/src/stt/transcription/batch_service.py:859`, `:878`).
- The Sarvam batch engine sends the WHOLE buffer in one request: `SarvamEngine.run_batch` (`apps/stt/src/stt/processors/asr_engines.py:378-399`) calls `BatchTranscriptionService._run_sarvam_inference` (`batch_service.py:2204-2232`), which calls `sarvam_recognize_utterance(...)` once (`apps/stt/src/stt/streaming/sarvam_asr.py:67-130`). That helper POSTs a single WAV to the REST `/speech-to-text` endpoint (`sarvam_asr.py:116`). Nothing in the helper or `_run_sarvam_inference` checks duration or chunks.
- Chunking exists only on the per-segment path. `batch_service.py:598-612` uses `_run_per_segment_inference` when `processed.vad_applied and processed.segments`; that path sub-splits segments longer than `chunk_length_s` (`batch_service.py:1635-1668`, `_resolve_chunking` at `:113-141`, platform default `chunk_length_sec = 15.0` at `apps/stt/src/stt/pipeline/dto.py:795`). Otherwise the else branch (`batch_service.py:620-633`, "Full-audio ASR (no VAD or no segments detected)") hands the entire audio to `_run_inference` and hence to one Sarvam REST call.
- Which branch a Sarvam job takes depends on whether VAD ran (`apps/stt/src/stt/transcription/preprocessing.py:176-193`, `_apply_vad_smart`). Unverified: whether the Sarvam agent in the reporter's tenant has VAD configured, and whether VAD returned segments for the reporter's file. Even on the VAD branch, a single VAD segment longer than 30 s is split at `chunk_length_s` (15 s default), so the VAD branch should be safe; the full-audio branch is the one that can exceed 30 s.
- The Sarvam REST endpoint documents a 30 s cap and points to its separate asynchronous batch API (message in the issue). HOPE has no Sarvam batch-API client (`grep` for sarvam in `apps/stt/src` shows only the REST helper, the realtime socket `streaming/sarvam_realtime_asr.py`, and the loader).
- Admin console side: batch items are independent jobs created by `apps/admin-console/src/features/playground-live-transcription/lib/batch-queue.ts` (`agentSlug` snapshot at `:232`); the failure is shown from the job error (`components/batch-tab.tsx:336`, `:482`). The console does not validate duration against the chosen agent.

## Root Cause
Hypothesis: `_run_sarvam_inference` has no duration guard or chunking, and the full-audio branch of the batch pipeline passes the whole file to Sarvam's synchronous REST endpoint, which rejects anything over 30 s. Confidence: high for the mechanism (single POST, no chunking, vendor message is explicit); medium for why the VAD/segment path did not rescue this particular job (unverified, needs the job's logs: look for the `VAD segment ... exceeds chunk_length_s` line or its absence for the job id).

## Owner Decisions

- **OD-1 (2026-10-31, approved by Tap Huynh): use Sarvam's ASYNCHRONOUS batch API** for long audio, not chunking of the synchronous REST call. Vendor reference: Sarvam docs, Speech-to-Text Batch API, job API `v1` (`/speech-to-text/job/v1`): guide https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/batch-api and the endpoint pages https://docs.sarvam.ai/api-reference/speech-to-text/stt/job/{initiate,upload,start,status,download} (read 2026-10-31). Flow: `POST /speech-to-text/job/v1` (`job_parameters`) → `POST …/upload-files` (`job_id`, `files`) → `PUT` the WAV to the presigned `upload_urls[name].file_url` → `POST …/{job_id}/start` → `GET …/{job_id}/status` until `job_state` is `Completed` / `Failed` → `POST …/download-files` → `GET` the presigned `download_urls[name].file_url` (JSON `transcript`, `timestamps.{chunks,start_time_seconds,end_time_seconds}`, `language_code`). Files up to 2 h; chunk-level timestamps only (no word timestamps).
- **OD-2 (config, per rule 09 — no literal, no new env var):**
  - Sync/async cutoff = the Sarvam ASR row's existing `AiModel._metadata.asr.maxDecodeWindowSec` (already on the spec wire as `models.asr.metadata.max_decode_window_sec` → `InferenceConfig.max_decode_window_sec`). Audio ≤ the window → the synchronous REST call (unchanged, fastest for short clips and for VAD per-segment calls). Audio > the window → the async batch job. **Window absent → async** for any length: the SAFE path (correct at every length) but SLOW. Confirmed by the orchestrator 2026-10-31.
  - **One async job per file, never per VAD segment.** When VAD produced segments but Sarvam's per-segment calls could not all stay sync (window absent, or the agent's `chunkLengthSec` > the window), the batch flow skips the per-segment path and sends the whole file to `_run_sarvam_inference`, which runs ONE job for it (`_sarvam_needs_whole_file`). With the seeded 30 s window and the 15 s default chunk, VAD segments keep the sync path.
  - Overall poll deadline = what is LEFT of the job's existing governed budget `stt.transcription.timeoutSeconds` (`settings.transcription_timeout_seconds`, which is also the Dramatiq `TimeLimit` and covers download, VAD and diarization too), measured from actor start (`job_context.job_time_remaining`), minus `DEADLINE_MARGIN_S` (15 s). No new key. Each HTTP call's timeout is `min(_REQUEST_TIMEOUT_S, remaining)`.
  - Poll cadence (how often to check job status — not a clinical or business threshold): option A, chosen by the orchestrator 2026-10-31 — named module constants `POLL_INITIAL_S` / `POLL_MAX_S` in `sarvam_batch.py`, injected as parameters.
  - Seed: `sarvam-saaras-v4` (`packages/database/src/prisma/db_main/seed/ai-models/audio.ts`) now declares `metaData.asr.maxDecodeWindowSec: 30` (the vendor's sync cap, cited in the comment); lane granted ownership of that row by the orchestrator 2026-10-31. The AiModel seed is an UPSERT that re-syncs `metaData` on existing rows when the seed row declares one (`seed/06-ai-models.ts:134` `seedAiModels`, update branch `:174` via `mergeSeedMetaDataForUpdate`; `asr` is not an admin-editable key, so it is written as declared), so a re-seed brings deployed DBs to 30 s.
- Transport margin `DEADLINE_MARGIN_S` (15 s, `sarvam_batch.py`) is a mechanism constant beside the poll cadence: it only makes the poll deadline fire, and the job fail by name, before `TimeLimit` kills the actor.
- **OD-3 (owner, 2026-10-31): option B — the poll cadence is CONFIGURABLE PER MODEL.** `AiModel._metadata.asr` gains optional `batchPollIntervalSec` (1–60 s), `batchPollMaxIntervalSec` (1–300 s) and `batchDeadlineMarginSec` (0–300 s): `AiModelAsrProfile` + `AI_MODEL_ASR_PROFILE_BATCH_RANGES` + `parseAiModelAsrProfile` (`packages/types/src/asr-model-profile.ts`), `AsrSpecModelMetadata` (`packages/types/src/asr-spec.ts`), `specModelMetadata` (`build-resolved-asr-spec.ts`), `AsrProfileRequest` (admin DTO), the pydantic mirror (`spec.py`) → `InferenceConfig.batch_*` → `_run_sarvam_inference`. The named constants `POLL_INITIAL_S` / `POLL_MAX_S` / `DEADLINE_MARGIN_S` stay as the FAIL-SAFE for an absent field (tuning fails safe, rule 06). Seeded on `sarvam-saaras-v4`: 2 / 15 / 15. Editable on the AiModel edit sheet ("ASR defaults"). Parity fixture case `cloudBatchCadenceAndRealtime`.
- Credential: unchanged — `SarvamLoader` resolves the job tenant's `provider_overrides` entry (tenant BYO key wins, SYSTEM connection otherwise); the async client reuses that `CloudRestConfig`. The API key is sent ONLY to the connection's `base_url`, never to the presigned storage URLs.

## Implementation Plan

Acceptance criteria:
1. A Sarvam batch job longer than the row's window (or with no window) is transcribed via the async batch job; no request to the sync `/speech-to-text` endpoint.
2. Audio ≤ the window still uses the sync REST call (no behaviour change).
3. Polling backs off (bounded) and stops at the job budget with a retryable `CloudASRTranscriptionError`.
4. Vendor HTTP errors map to the existing `CloudASR*` taxonomy (`raise_for_cloud_status`); a `Failed` job or a failed file surfaces the vendor `error_message`.
5. The vendor result maps to `RawTranscription` (text, chunk segments with start/end, detected language, wire byte counters).
6. The key never reaches a presigned URL, a log line or an exception text.

Test list (`apps/stt/tests/unit/transcription/test_sarvam_batch_bug058.py`, mocked httpx via `MockTransport`, no real Sarvam):
- client happy path: request sequence + bodies, segments/text/language mapping, byte counters.
- key header present on Sarvam API calls, absent on the presigned PUT/GET; `x-ms-blob-type: BlockBlob` on an Azure container.
- polling: `Pending`/`Running` then `Completed`; sleeps grow and are capped; deadline → `CloudASRTranscriptionError`.
- `Failed` job and failed file (`job_details[].state != Success`) → `CloudASRTranscriptionError` with the vendor message.
- 401/403 → `CloudASRAuthError`, 429 → `CloudASRQuotaError`, transport error → `CloudASRTranscriptionError`.
- routing in `_run_sarvam_inference`: 75 s with window 30 → async; 30.0 s with window 30 → sync; 30.1 s → async; window absent → async.

Test-impact map (stage ②):
| Changed module | Test modules |
|---|---|
| new `stt/transcription/sarvam_batch.py` | `tests/unit/transcription/test_sarvam_batch_bug058.py` |
| `stt/transcription/batch_service.py` (`_run_sarvam_inference`) | the new module above, `tests/unit/test_task959_batch_metering.py`, `tests/unit/test_batch_service.py`, `tests/unit/test_batch_inference_kwargs.py`, `tests/unit/transcription/*` |
| `stt/processors/asr_engines.py` (Sarvam docstring only, if touched) | `tests/unit/processors/test_asr_engines.py` |
| `seed/ai-models/audio.ts` (sarvam row) | `packages/database` `seed/__tests__/ai-model-registry-seed.test.ts` |

Not touched: the OpenAI engine paths (BUG-088), the streaming Sarvam files, any other seed row or schema.

Verification: the stage ② modules above; live check with a real Sarvam key on a ≥ 2 min file (Playground → Live Transcription → Batch).

## Implementation Summary

- New `apps/stt/src/stt/transcription/sarvam_batch.py` — `sarvam_batch_transcribe(...)`: the Sarvam job API v1 flow (init with `model`, `language_code` (normalized, `unknown` when absent), `with_timestamps: true` → upload-files → PUT to the presigned URL (`x-ms-blob-type: BlockBlob` on an Azure container) → start → poll status with exponential backoff `POLL_INITIAL_S` 2 s → cap `POLL_MAX_S` 15 s (OD-2, option A) trimmed to the deadline → download-files → GET presigned JSON). Maps to `{text, segments[{text,start,end}], word_timestamps: [], language, request_bytes, response_bytes, byte_source: wire}`. HTTP errors via `raise_for_cloud_status`, transport via `raise_for_cloud_transport`; a `Failed` job / failed file / deadline raise a retryable `CloudASRTranscriptionError` and count `stt_cloud_asr_errors_total{provider="sarvam",class="transcription"}`.
- `apps/stt/src/stt/transcription/batch_service.py` `_run_sarvam_inference` — sync REST only when `max_decode_window_sec > 0` and duration ≤ it; otherwise the batch job with `deadline_s = transcription_timeout_seconds`. Batch results now carry segments and the detected language into `RawTranscription`. OpenAI path untouched.
- `batch_service.py` `_sarvam_needs_whole_file` + the branch guard in `transcribe`: one async job per file, never per VAD segment.
- Seed: `sarvam-saaras-v4` gains `metaData.asr.maxDecodeWindowSec: 30` and an updated description; `ai-model-registry-seed.test.ts` pins it (RED: `AssertionError: expected undefined to be 30`).
- Not changed: `cloud_asr.py`, `asr_engines.py` (the Sarvam engine already delegates to `_run_sarvam_inference`), streaming Sarvam files.
- Tests: `apps/stt/tests/unit/transcription/test_sarvam_batch_bug058.py` (19 tests); `test_batch_service.py::…test_bug058_sarvam_async_runs_one_job_per_file_not_per_vad_segment` (3 cases; RED: `Expected '_run_inference' to have been called once. Called 0 times.`). `test_task959_batch_metering.py` now declares `max_decode_window_sec=30.0` for its short-audio sync case (absent window now means async).
- RED evidence: before the client existed, collection failed with `ModuleNotFoundError: No module named 'stt.transcription.sarvam_batch'`; with the client but before the routing change, `4 failed, 15 passed` (`TestRouting::test_long_audio_uses_the_async_job` — `AssertionError: Expected mock to not have been awaited. Awaited 1 times.`).
- GREEN: stage ② modules `263 passed`; full `apps/stt/tests/unit/` `4128 passed`; ruff clean; mypy clean on the two changed modules; `hope_worktree_guard --assert apps/stt` exit 0.

Security review fixes (2026-10-31, after merge 3cced692f):
- **SSRF (MEDIUM):** the presigned `upload_urls[…]` / `download_urls[…]` come from the vendor response, and the vendor is whatever a tenant admin set as a BYO connection `baseUrl`. `_assert_public_https` (in `sarvam_batch.py`) now runs before each PUT/GET: `https` required, no userinfo, and the host must be — or resolve ONLY to — globally routable unicast addresses (`ipaddress.is_global`, IPv4-mapped IPv6 unwrapped; loopback, RFC 1918, link-local/metadata, CGNAT, unspecified, reserved, multicast all refused). It fails closed on an unresolvable name. The resolver is injected; tests do no DNS. No host allow-list literal. The guard in `apps/harness/src/harness/tools/egress_guard.py` is service-local (not importable from stt), so this is a small local check; moving it into a `packages/py-*` library is a follow-up. **Residual:** httpx re-resolves at connect time, so DNS rebinding between check and connect is not closed (the harness `PinnedEgressTransport` pattern would close it). The vendor-API `baseUrl` itself is the same trust boundary as the pre-existing sync path and is not changed here.
- **Storage-URL errors (LOW):** a non-2xx from a presigned URL (e.g. 403 = expired signature) is a retryable `CloudASRTranscriptionError` with the status code and host only, never the body and never `CloudASRAuthError`.
- **Abandoned jobs (LOW), known limitation:** Sarvam's job API has no cancel or delete endpoint (initiate, upload, start, status, download only — https://docs.sarvam.ai/api-reference/speech-to-text/llms.txt, read 2026-10-31). A job that misses the deadline stays at the vendor. The deadline error is now `CloudASRJobError` (new, in `NON_RETRYABLE_EXCEPTIONS`), so the broker does not retry and the audio is not uploaded twice. A refused storage URL raises the same class. A `Failed` job stays retryable: the vendor has already finished it.
- Tests: +19 in `test_sarvam_batch_bug058.py` (scheme, 127.0.0.1, 10.x, 169.254.169.254, `[::1]`, `[::ffff:127.0.0.1]`, `[fe80::1]`, 0.0.0.0, userinfo, a name resolving to 10.x / 192.168.x / 100.64.x / fd00::, unresolvable, unsafe download URL, public https accepted, 403 on PUT/GET, storage transport error). RED: every new case failed (`unexpected keyword argument 'resolve'`, guard absent), and the deadline case raised a retryable error.

Correctness review fixes (2026-10-31):
- **A — the deadline could never fire:** it equalled the actor's `TimeLimit`, which also covers download/VAD/diarization, so `TimeLimit` always won. Now `deadline = job_time_remaining(timeoutSeconds) - DEADLINE_MARGIN_S`; `job_context` records the job start (`_JOB_STARTED_AT` ContextVar, set on entry, reset on exit). No budget left → `CloudASRJobError` before anything is uploaded. Each request's timeout is capped by the time remaining; a timeout the cap cut short is the budget running out (non-retryable `CloudASRJobError`), an ordinary timeout stays retryable.
- **B — language:** `RawTranscription.language` is the REQUESTED tag again on the async path (`ml`, `ml-en`), not the vendor's `ml-IN`. `RawTranscription` has no detected-language field, so the vendor code is not carried (no contract field added).
- Tests: +6 (`TestJobBudget`); routing asserts `deadline_s == 600 - DEADLINE_MARGIN_S` and `language == "ml"`. RED: 7 failed (`no attribute 'job_time_remaining'`, `'DEADLINE_MARGIN_S'`, `assert 120.0 == 50.0`, `DID NOT RAISE CloudASRJobError`).

Open items:
1. The seed must be re-run on deployed DBs (orchestrator runs it at close) for the 30 s window to take effect; until then those rows have no window and every Sarvam batch file goes through one async job (correct, slower).
2. OD-3 decided (option B) and implemented, see §Owner Decisions.
4. Follow-up: one shared Python egress guard with pinned DNS (lift `apps/harness` `egress_guard` + `egress_transport` into `packages/py-*`) and use it here.
3. Live check with a real Sarvam key: a ≥ 2 min file through Playground → Live Transcription → Batch; confirm the presigned PUT is accepted (Azure block-blob header) and the output file name/JSON shape match the docs.

## Change History

- 2026-10-30: created from GitHub issue #58 (read-only investigation).
- 2026-10-31: OD-1 (async batch API, Tap Huynh) and OD-2 recorded; plan written.
- 2026-10-31: async batch client + routing implemented (TDD); status Review pending the seed follow-up and a live check.
- 2026-10-31: OD-2 option A confirmed, OD-3 opened; seed row gets the 30 s window; one async job per file on the VAD path.
- 2026-10-31: security review fixes — SSRF guard on presigned URLs, storage-URL errors status-only and not credential errors, non-retryable deadline (`CloudASRJobError`; Sarvam has no cancel endpoint).
- 2026-10-31: correctness review — poll deadline from the remaining job budget minus a margin, per-call timeout capped; requested language tag kept.
- Stage ③ on `dev-2.3` after merges `6f12fdfa5`…`be8ee079a` (orchestrator, 2026-10-31): `turbo run build lint typecheck --filter=...[190db93c3]` 28/28 and `...[3cced692f]` 24/24 green; `turbo run test` (ui excluded per owner directive) — `@arcaai/api` 476 passed, `@arcaai/applications` 1671 passed + 1 PRE-EXISTING failure (`turn-contract.e2e-r20.task1092-w6b`, imports none of the merged files; template library changed by TASK-1102/1106 on 2026-10-30), `@arcaai/database` 2 PRE-EXISTING failures (tenant-scope allow-list 102≠100; `lm-studio` seed URL is localhost; inputs untouched by the merge), `@arcaai/admin-console` load-sensitive axe/timeout failures on unrelated screens that pass in isolation (changed-file related tests 207/207); `pytest apps/stt/tests` 4444 passed; `pytest apps/guardrail` 1224 passed; opus correctness + security review findings fixed in the review-fix merges. Seed applied to the dev DB (`RUN_SEED=safe`): `sarvam-saaras-v4` `_metadata.asr` = `{"maxDecodeWindowSec": 30}` (the seed updates existing rows). Live check with a real Sarvam key still owed; OD-3 open.
- 2026-10-31: OD-3 = B (owner) — per-model poll cadence on `AiModel._metadata.asr`, through the spec contract; constants kept as fail-safe; seeded on sarvam-saaras-v4.
- 2026-10-31: OD-3 review (LOW, security) — the Python spec mirror now enforces the TS DTO bounds exactly (`ASR_PROFILE_BATCH_RANGES` in `spec.py`: interval 1–60 s, max interval 1–300 s, margin 0–300 s, pydantic `Field(ge, le)`), and both `_model_seconds` (batch_service) and `sarvam_batch_transcribe` clamp to the same table, so a 0 never reaches the poll loop. Corrected the comment that called the named constants a floor: they apply only when the model declares nothing. Tests: 7 out-of-range parse refusals, 4 boundary acceptances, caller clamp, client clamp (RED: 10 failed, incl. sleeps `[0.0, 0.0, 0.0]`).
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): PASS — >30 s file takes the Sarvam async batch path (~2.2 s poll); 30 s split not exercised (SYSTEM model lacks asr.maxDecodeWindowSec, seed drift).
- 2026-11-05: Re-verification NOT RUN on `ddcbf4dce`: ArcaAI UAT has no Sarvam agent. See `evidence/reverify-2026-11-05/`.
