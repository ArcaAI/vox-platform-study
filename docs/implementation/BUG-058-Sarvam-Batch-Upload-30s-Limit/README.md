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
  - Sync/async cutoff = the Sarvam ASR row's existing `AiModel._metadata.asr.maxDecodeWindowSec` (already on the spec wire as `models.asr.metadata.max_decode_window_sec` → `InferenceConfig.max_decode_window_sec`). Audio ≤ the window → the synchronous REST call (unchanged, fastest for short clips and for VAD per-segment calls). Audio > the window → the async batch job. **Window absent → async** for any length (the only path that is correct at every length; slower).
  - Overall poll deadline = the job's existing governed budget `stt.transcription.timeoutSeconds` (`settings.transcription_timeout_seconds`, which is also the Dramatiq `TimeLimit`). No new key.
  - Poll interval: bounded exponential backoff. **Open with the orchestrator/owner:** (A) a schedule declared in the client as mechanism constants, or (B) new optional `AsrSpecModelMetadata` fields (needs `packages/types`, the gateway spec builder and the parity fixture — outside this lane). Built as (A) with the values injected as parameters, so (B) is a source-only change.
  - **Seed follow-up (outside this lane, STOP condition reported):** `sarvam-saaras-v4` (`packages/database/src/prisma/db_main/seed/ai-models/audio.ts:676`) declares no window; it should carry `metaData.asr.maxDecodeWindowSec: 30` (the vendor's sync cap), so short audio and VAD segments keep the sync path.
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

Not touched: the OpenAI engine paths (BUG-088), the streaming Sarvam files, `packages/database/**`.

Verification: the stage ② modules above; live check with a real Sarvam key on a ≥ 2 min file (Playground → Live Transcription → Batch).

## Implementation Summary

- New `apps/stt/src/stt/transcription/sarvam_batch.py` — `sarvam_batch_transcribe(...)`: the Sarvam job API v1 flow (init with `model`, `language_code` (normalized, `unknown` when absent), `with_timestamps: true` → upload-files → PUT to the presigned URL (`x-ms-blob-type: BlockBlob` on an Azure container) → start → poll status with exponential backoff `POLL_INITIAL_S` 2 s → cap `POLL_MAX_S` 15 s (OD-2 option A, pending) trimmed to the deadline → download-files → GET presigned JSON). Maps to `{text, segments[{text,start,end}], word_timestamps: [], language, request_bytes, response_bytes, byte_source: wire}`. HTTP errors via `raise_for_cloud_status`, transport via `raise_for_cloud_transport`; a `Failed` job / failed file / deadline raise a retryable `CloudASRTranscriptionError` and count `stt_cloud_asr_errors_total{provider="sarvam",class="transcription"}`.
- `apps/stt/src/stt/transcription/batch_service.py` `_run_sarvam_inference` — sync REST only when `max_decode_window_sec > 0` and duration ≤ it; otherwise the batch job with `deadline_s = transcription_timeout_seconds`. Batch results now carry segments and the detected language into `RawTranscription`. OpenAI path untouched.
- Not changed: `cloud_asr.py`, `asr_engines.py` (the Sarvam engine already delegates to `_run_sarvam_inference`), streaming Sarvam files, `packages/database/**`.
- Tests: `apps/stt/tests/unit/transcription/test_sarvam_batch_bug058.py` (19 tests). `test_task959_batch_metering.py` now declares `max_decode_window_sec=30.0` for its short-audio sync case (absent window now means async).
- RED evidence: before the client existed, collection failed with `ModuleNotFoundError: No module named 'stt.transcription.sarvam_batch'`; with the client but before the routing change, `4 failed, 15 passed` (`TestRouting::test_long_audio_uses_the_async_job` — `AssertionError: Expected mock to not have been awaited. Awaited 1 times.`).
- GREEN: stage ② modules `263 passed`; full `apps/stt/tests/unit/` `4128 passed`; ruff clean; mypy clean on the two changed modules; `hope_worktree_guard --assert apps/stt` exit 0.

Open items:
1. Seed: `sarvam-saaras-v4` should declare `metaData.asr.maxDecodeWindowSec: 30` (packages/database, outside this lane). Until then every Sarvam batch call — including VAD per-segment calls — goes through the async job (correct, slower, more vendor calls).
2. OD-2 poll-interval home (option A constants vs B wire fields) awaits the owner.
3. Live check with a real Sarvam key: a ≥ 2 min file through Playground → Live Transcription → Batch; confirm the presigned PUT is accepted (Azure block-blob header) and the output file name/JSON shape match the docs.

## Change History

- 2026-10-30: created from GitHub issue #58 (read-only investigation).
- 2026-10-31: OD-1 (async batch API, Tap Huynh) and OD-2 recorded; plan written.
- 2026-10-31: async batch client + routing implemented (TDD); status Review pending the seed follow-up and a live check.
