# BUG-058: Live Transcription batch upload fails with the Sarvam agent when audio is longer than 30 seconds

| Field | Value |
|---|---|
| Status | Pending |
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

## Implementation Plan
TDD tests first (apps/stt, pytest):
1. `_run_sarvam_inference` with 75 s of samples: assert the helper is called with windows of at most `chunk_length_s` (<= 30 s hard ceiling), with timestamps offset and text joined in order. Fails today (one call with 75 s).
2. Same for the full-audio branch of `transcribe_file` with VAD disabled (no segments): assert no single Sarvam request exceeds the cap.
3. Boundary test: audio of exactly 30.0 s and 30.1 s.
4. Failure isolation: one window returning HTTP 429 or 5xx surfaces the existing `CloudASR*` error and does not return a partial transcript silently.
5. Admin-console (optional): batch row shows a clear, actionable message if the job fails with a duration error (only if the owner chooses to keep a guard in the UI).

File order:
1. `apps/stt/src/stt/transcription/batch_service.py`: `_run_sarvam_inference` windows the samples (reuse `_resolve_chunking` and the existing overlap de-duplication around `:338-360`) instead of a single call; keep `request_bytes`/`response_bytes` accounting summed across windows.
2. Decide the cap source: a governed setting or the agent's `decoding.chunkLengthSec` (rule 09: no hardcoded configuration; the 30 s is a vendor limit, so it should come from the `AiModel`/provider metadata, not a literal). Owner decision OD-1.
3. Tests above.

Verification: `pnpm stt:test:unit`, `pnpm stt:lint`, `pnpm stt:typecheck`; then a live check in Playground > Live Transcription > Batch with a 2 min file and the Sarvam agent.

## Risks / Open Questions (owner)
- OD-1: chunk the synchronous REST call (simple, uses the existing sliding-window logic, cost per window) versus integrate Sarvam's asynchronous batch API (the vendor's recommendation, better for long files, new client and polling). Which one?
- OD-2: where the 30 s limit lives (model metadata versus agent `decoding.chunkLengthSec`), per the no-hardcoded-config rule.
- Chunk boundaries can cut words; stride/overlap and de-duplication quality for Indic scripts needs a listening check.
- Does the same limit hit the OpenAI engine (`_run_openai_inference`, `batch_service.py:2234`)? Unverified; OpenAI has a file size cap rather than a duration cap.
- Missing from the report: audio length, job id, tenant. Ask the reporter for the job id so the stt worker log can confirm which branch ran.

## Implementation Summary
Not started.

## Change History

- 2026-10-30: created from GitHub issue #58 (read-only investigation).
