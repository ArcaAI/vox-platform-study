# Lessons — speech-to-text and ASR

Non-obvious findings from building, tuning and operating HOPE's streaming and batch speech-to-text. Each entry is a dated record of what was found; where a fix is named it landed in the ticket cited.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (code references re-checked by `git grep`; measurements are as of their dates and are not re-measured).
See also: [`../../architecture/vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md) (the vLLM Whisper standard), [lessons index](README.md).

## Contents

- [Proving which ASR agent and tier a session used — 2026-09-24, TASK-1002](#proving-which-asr-agent-and-tier-a-session-used--2026-09-24-task-1002)
- [Declaring a language never reached the decoder — 2026-09-09, TASK-938](#declaring-a-language-never-reached-the-decoder--2026-09-09-task-938)
- [A proven STT change that does not fire live — 2026-09-09, TASK-935](#a-proven-stt-change-that-does-not-fire-live--2026-09-09-task-935)
- [Hotwords in the whisper.cpp prompt collapse the ml-en fine-tune — 2026-09-10](#hotwords-in-the-whispercpp-prompt-collapse-the-ml-en-fine-tune--2026-09-10)
- [ml-en fine-tune decode geometry — 2026-09-09..2026-09-21, TASK-934, TASK-994](#ml-en-fine-tune-decode-geometry--2026-09-092026-09-21-task-934-task-994)
- [Offline whisper A/B and measurement recipes — 2026-09-09](#offline-whisper-ab-and-measurement-recipes--2026-09-09)
- [Optional ASR stages degrade, never refuse — 2026-10-06, TASK-1048](#optional-asr-stages-degrade-never-refuse--2026-10-06-task-1048)
- [Recording capture flags and the manifest backfill — 2026-11-05, TASK-1151, TASK-1152](#recording-capture-flags-and-the-manifest-backfill--2026-11-05-task-1151-task-1152)
- [Streaming stays in batch-only mode after a Redis outage — 2026-11-02](#streaming-stays-in-batch-only-mode-after-a-redis-outage--2026-11-02)
- [Batch STT on Temporal: sandbox and test traps — 2026-11-20, TASK-1184](#batch-stt-on-temporal-sandbox-and-test-traps--2026-11-20-task-1184)
- [vLLM Whisper pool: rollout traps — 2026-09-30, TASK-1021](#vllm-whisper-pool-rollout-traps--2026-09-30-task-1021)
- [vLLM Whisper capacity: measurements beyond the standard — 2026-11-10 .. 2026-11-11, TASK-1174, TASK-1176](#vllm-whisper-capacity-measurements-beyond-the-standard--2026-11-10--2026-11-11-task-1174-task-1176)

## Proving which ASR agent and tier a session used — 2026-09-24, [TASK-1002](../../archive/TASK-1002-ASR-Agent-Resolution-Precedence/README.md)

To answer "which ASR model did this consultation use, and why" on a cluster:

- Redis hash `stt:session:<sttSessionId>` holds `consultation_id`, `created_at` and `resolved_spec_json`; its `"source"` is the tier that won (the `AsrSpecAgent.source` literal in `apps/stt/src/stt/pipeline/spec.py` is `explicit | department | tenant | platform-default | workflow`). `stream-session-meta:*` does not carry the agent.
- Loki `{app="hope-stt"} |= "stt.streaming.fingerprint"` gives `agentVersion`, `modelSlug` and `engineBuild` per session.
- API request bodies are not logged, and `TranscriptionJob` rows exist only for batch jobs (streaming sessions are not persisted there).

Resolution order mandated by the owner: client `agentSlug`, then the governing workflow's ASR node (ALaaS relies on this), then the assignment cascade. Trap: `Consultation.metadata.governingEngine.workflowRunId` is the run's `runId`, not `WorkflowRun.id`; look the row up with `findByRunKey(tenantId, 'wf-' + runId, runId)`. Mocked unit tests hid a `findById` miss until a cluster data check. Adding a new `source` value needs the Python `Literal` updated and STT deployed before the gateway, because the spec model is `extra='forbid'`.

## Declaring a language never reached the decoder — 2026-09-09, [TASK-938](../../archive/TASK-938-ASR-Decode-Config-Revert-And-Language-Declaration/README.md)

The console's Live Transcription language picker was inert on every agent-path session. Two axes reach STT: `language` (ISO code) and `languageMode` (closed catalogue: `en`, `ml`, `ml-en`, `vi`, `vi-en`, `auto`), with "mode over language" precedence.

- `create_session` backfilled `language_mode` from the agent's own spec whenever the caller omitted one, so the per-session mode map was never empty and the spec-supplied mode always beat the declaration. A mode supplied by the spec was indistinguishable from one declared by the caller. Fix: promote a declared catalogue language to its mode and backfill only when the caller declared neither (`_language_mode_for_declared_language`).
- On whisper.cpp a code-switch pair pins nothing (pinning the primary biases the secondary's script), so `ml-en` and `auto` both resolve to `language=None`. With both priming-prompt switches off that leaves no language signal and whisper re-runs its own language identification per decode window, which produced "English in, Malayalam out".
- The earlier tests of this chain seeded the per-session mode map by hand and asserted only the downstream resolution, which is why the defect lived underneath them. Test the real `create_session` when the bug could be in how a parameter is decided.
- Triage that beat reading code: compare `HGET stt:session:<id> language_mode` in Redis with the `ASR pipeline loaded for streaming session … language=` log line. Disagreement is the clobber.
- Playground gotcha: the consultation picker shows two auto entries (`__auto__` "Auto (code-switch)" sends nothing; the catalogue `auto` sends `auto`). Both decode unpinned.

**Rule of thumb:** when a UI control does not take effect, check whether a downstream default is backfilled into the same slot the control writes.

## A proven STT change that does not fire live — 2026-09-09, [TASK-935](../../archive/TASK-935-Streaming-Commit-Continuity-And-Clinical-Vocabulary/README.md)

- A harness that constructs the worker by hand proves the code, not the live path. The STT builds a session's pipeline through `SessionManager._load_pipeline_config(runtime_key)`. It used to return the first registered bundle carrying that key, and startup recovery registered the bundles of stale `stt:session:*` Redis records (killed runs, fixtures) before deciding not to recover them. Runtime keys are agent-version ids shared by every session on the agent, so a stale pre-change spec was served to every new session after every restart. Fixed with own-bundle-first lookup and dropping bundles on early exits (`test_task935_spec_bundle_freshness.py`).
- Sanity signal now logged per session: `stt.streaming.lexicon.configured {enabled, term_count, active}`. When a merged STT change does not show live, read that line (or add the equivalent construction-time INFO line for the stage) before theorising, and scan for stale session records (`--scan --pattern 'stt:session:*'`). Delete terminal records before an STT restart.
- Do not run anything CPU-heavy beside a streaming scorecard: one concurrent pytest run turned a clip into WER 1.0 and doubled commit latency.
- A diagnostic `psql` write to a model row's `_metadata` takes effect on the next session with no STT restart; the seed remains the durable place.

## Hotwords in the whisper.cpp prompt collapse the ml-en fine-tune — 2026-09-10

Appending the lexicon's hotwords to the whisper.cpp `initial_prompt` (and switching the priming prompts on) collapsed the served ml-en fine-tune's decode into script garbage, with 6 terms as with 20 ([TASK-935](../../archive/TASK-935-Streaming-Commit-Continuity-And-Clinical-Vocabulary/README.md), regressed and re-fixed in [TASK-946](../../archive/TASK-946-Live-Consultation-Trial-Fixes/README.md)). Offline A/B on the served f16 GGUF, 60-120 s of a consultation recording, 7 s spans, `language=en`: no prompt gave 100% Latin text; hotwords in the prompt 2% Latin; the single-language priming prompt alone lost 43% of the content and echoed the prompt. The carry-forward of previous text (50 words, fed from partials too) makes the collapse sticky.

Consequences: hotwords stay on the wire for the lexicon stage and for engines with a native parameter; `decoding.hotwordsInPrompt` is the per-model switch (default off). Downstream stages behave correctly given garbage: NER answers 200 with no entities, the summary agent returns the right section skeleton with empty content, and the finalizer degrades with "nothing bound to generate from". An empty case note, empty live summary or zero medical entities is therefore a symptom to trace back to the transcript before touching summarization.

Separate and harmless: `Session.ring_buffer` overflow log lines (`apps/stt/src/stt/streaming/session.py`) are steady-state noise from a write-only 30 s window, start exactly 30 s into every session and are not data loss.

## ml-en fine-tune decode geometry — 2026-09-09..2026-09-21, [TASK-934](../../archive/TASK-934-STT-Hyperparameter-Regression-And-Per-Model-Control/README.md), [TASK-994](../../archive/TASK-994-Codeswitch-ML-EN-Chunk-Geometry-And-Decode-Tuning/README.md)

Measured on a 37-clip code-switched set and a 23-clip set, offline through the real adapter and live through the WebSocket gateway:

| Finding | Value |
|---|---|
| `maxDecodeWindowSec` | 7 is a real minimum (U-shaped curve): 30 s windows double Malayalam CER (0.38 to 0.65); at 3 s or less the model hallucinates; at 13 s or more it deletes. Seeded and pinned by `task-934-asr-model-geometry.test.ts` |
| `partialWindowSec` | 15 for the partial; 6 s partials are 31% garbage on English. The two windows are independent knobs; a model-row change reaches new sessions without a restart (`stt.streaming.windows` INFO log). The partial window does reach finals live because the semantic endpointer cuts utterances on the partial hypothesis |
| `audioCtx` (Metal flash-attention build) | must be a multiple of 256: 512/768/1024/1280 all help (CER down 0.05 to 0.11, span time down 25 to 43%); 640 collapses the decode. Seeded 768. Re-confirm on the CUDA build |
| `maxTokens` | never cap on Malayalam: 32-64 deleted 60 to 80% of every span |
| Prior text | no prior text of any kind in the window: the agent `initialPrompt` cost +0.29/+0.26 CER, the pair prompt +0.52, `prevTextContextWords 50` cost 0.117 on multi-final clips; the mechanism is early stop after any `initial_prompt` |
| Concurrency on Metal | none: 4 workers ran slower than serial; run the chunk sweep serially |
| Quantisation | q8_0 is about f16 (+0.015 to 0.025 CER, same speed) |

Two adapter defects were fixed in [TASK-994](../../archive/TASK-994-Codeswitch-ML-EN-Chunk-Geometry-And-Decode-Tuning/README.md): row-level `decode_base` extras were never read, and per-pass thresholds were emitted with the wrong spelling for the wire translator. Propagation: model rows are upserted by `RUN_SEED=safe pnpm db:seed` and read live per session, but the agent is create-only in the seed and must be republished per tenant. Known non-fixes at the time: the discharge fixture's key-term floor stays red (the fine-tune hears "ceftriaxone" as a different word), and `LocalAgreementPolicy` collapses its settled prefix once the partial window slides.

Before touching ml-en decode parameters run the sweep on both labelled sets, then one live arm, and measure the prompt and carry-over axis on code-switched audio, never inferred from English fixtures.

## Offline whisper A/B and measurement recipes — 2026-09-09

- **Offline A/B (minutes, no repo change):** load the served f16 GGUF with `pywhispercpp.model.Model(..., context_params={"use_gpu": True})`, convert PCM16 to float32, cut 7 s spans, call `transcribe(span, temperature=0.0, temperature_inc=0.0, language="en", initial_prompt=<arm>)`, and count Latin letters against the Malayalam block (U+0D00 to U+0D7F). It runs beside the live STT in about 3 to 5 s per arm.
- **Streaming scorecard:** `pytest apps/stt/tests/integration/test_streaming_quality_scorecard.py -k test_streaming_quality_scorecard` against the live stack (bootstrap posts `agentSlug`, never `pipelineId`). **ml-en CER gate:** the `mlen` tests with the eval directory, GGUF path and model slug in `STT_MLEN_EVAL_DIR`, `WHISPER_MLEN_GGUF` and `WHISPER_MLEN_MODEL_SLUG` (about 4 to 11 minutes on the GPU); baselines in `mlen_scorecard_baseline.json` are keyed `<slug>@<window>`; the chunk sweep is `apps/stt/scripts/mlen_chunk_sweep.py --serial-latency`.
- Use the conda env's Python directly; a shell function wrapper for `conda` fails non-interactively.
- The admin profile path works end to end: `PATCH admin/ai-models/:id { asrProfile }` (If-Match) and `PATCH …/platform-default { tasks: [...] }`; model slugs may carry `q8_0`.
- Live drivers reuse `test_streaming_loss_harness` pieces (`_run_one_session`, `compute_metrics`) with `build_scorecard(cer_primary=True)`; arms are made with `POST admin/agents/<slug>/clone`, a full-object PATCH (parameters and instruction are replaced wholesale) and publish. Check `stt_streaming_sessions_active == 0` before each clip.

## Optional ASR stages degrade, never refuse — 2026-10-06, [TASK-1048](../../archive/TASK-1048-ASR-Optional-Stages-Degrade-Not-Refuse/README.md)

Owner rule (2026-10-06): an optional side feature with no model, data or input (diarization, VAD, voice profiles, fallbacks, lexicon) must never break the core ASR path; admins get a warning at configure time and users at use time. [TASK-1048](../../archive/TASK-1048-ASR-Optional-Stages-Degrade-Not-Refuse/README.md) reversed the fail-closed guards of TASK-887, TASK-977 D-3 and TASK-980 for sessions. The platform default speaker model is the SYSTEM setting `stt.diarization.defaultEmbeddingModelSlug` (seeded `wespeaker-voxceleb-resnet34`); a deploy never reseeds, so a cluster needs it set through the registry PUT. Two review traps: a console notice placed in `ParametersForm` behind `scope === 'all'` is never mounted (the real editor is `shared/agent-wizard/simple-parameters.tsx`), and unit tests passed while only a browser check caught it. Locally no ASR agent is publishable (no staged weights, no Sarvam connection), so live ASR checks belong on a cluster.

## Recording capture flags and the manifest backfill — 2026-11-05, [TASK-1151](../../archive/TASK-1151-Consultation-Recording-Capture/README.md), [TASK-1152](../../archive/TASK-1152-Recording-Backfill/README.md)

Streaming consultation recordings depend on `ResolvedAsrSpec.capture`: the tenant `captureMode` wins, then the platform setting `stt.recording.defaultCaptureMode`; a missing field means STT stores no audio. The flags once lived in pipeline YAML and were lost when the resolved spec replaced it ([TASK-861](../../archive/TASK-861-Audio-Pipeline-Retirement/README.md)); tests stayed green because they set `_dual_capture` directly. Sessions before 2026-11-04 19:05 UTC have WAVs in the bucket but no manifest and answer 404 `RECORDING_NOT_READY` until backfilled.

- A new `ResolvedAsrSpec` field needs STT deployed before the gateway (`extra='forbid'`).
- `TenantFrontendConfigRepository.findByTenant` answers null on any error, so never use it where null means "no opinion".
- Backfill ([TASK-1152](../../archive/TASK-1152-Recording-Backfill/README.md), applied on dev 2026-11-05): 315 sessions across 193 consultations registered; 1,385 folders had no consultation because the database dated from about 2026-10-18. Fixed seed ids survive a re-init, so `metadata.json` can name a consultation row that is not the one recorded: compare the recording date with the row's `createdAt`. Do not backfill through `appendRecordingPart` (settled sessions overlap the next part and retries duplicate); use `rebuildRecordingManifest`. On disk `part.1` of a stored object is only the first multipart part, so sum `part.*` before calling a WAV truncated.

## Streaming stays in batch-only mode after a Redis outage — 2026-11-02

If `hope-stt` starts while Redis is down its streaming module never starts and never retries. `/api/v1/health` stays healthy and readiness 200, but `checks.streaming` reads "Streaming module not started (batch-only mode)" (`apps/stt/src/stt/health/api/routes.py`), and the gateway answers 503 "STT streaming service at capacity" for every live session, which misleads: the cause is the un-started module, not capacity. Seen after a Valkey AOF corruption ([TASK-1118](../../archive/TASK-1118-ArcaAI-UAT-Tenant-E2E/README.md) F-22); a rollout restart fixed it. Readiness does not gate on streaming, so Kubernetes never restarts the pod. After any Redis incident check `checks.streaming` before debugging live transcription.

## Batch STT on Temporal: sandbox and test traps — 2026-11-20, [TASK-1184](../../implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/README.md)

From `apps/stt/src/stt/transcription/temporal/`:

1. **Sandbox versus a heavy package `__init__`.** `stt.transcription.__init__` imports the whole batch stack (numpy, batch service, Dramatiq actor). Temporal's workflow sandbox re-imports non-passthrough modules on every run, so a workflow under that package failed validation with "cannot load module more than once per process". `sandbox.batch_workflow_runner()` passes `stt` and `hope_*` through; the worker, tests and `Replayer` must all use it.
2. **Dramatiq default broker on import.** Importing anything under `stt.transcription` declares the `transcribe_file` actor, and with no broker set Dramatiq builds a default Redis broker. A non-Dramatiq process (the Temporal worker) must call `dramatiq.set_broker(StubBroker())` before that import, which is why the entrypoint `stt/temporal_batch_worker.py` lives outside the package.
3. **Time-skipping tests that kill a worker hang on the sticky queue.** After worker 1 shuts down the next workflow task goes to its sticky queue and the time-skipping server does not skip that timeout. Use `max_cached_workflows=0` on test workers, and build a `Worker` under `async with` because one built but never run keeps polling after the environment closes.

## vLLM Whisper pool: rollout traps — 2026-09-30, [TASK-1021](../../archive/TASK-1021-vLLM-General-Inference-Service/README.md)

- vLLM's own transcription handler uses `<|prev|>` (not a Whisper token) and defaults `max_tokens` to 16, so the ASR route wraps the spike's own decoder instead of upstream's handler.
- Before flipping a pool from 0 replicas: write `vllm.pools.asr` (pins) and PATCH the model row with `serving` and `wireModelId` together (engine-served rows 400 without `wireModelId`). The seed is create-only.
- A placeholder all-zero image digest at replicas of 1 or more wedges Argo; the dev pool ships `replicas: 0` until promotion pins a real digest.

## vLLM Whisper capacity: measurements beyond the standard — 2026-11-10 .. 2026-11-11, [TASK-1174](../../archive/TASK-1174-Portable-AI-Inference-Scaling/README.md), [TASK-1176](../../archive/TASK-1176-Realtime-Transcription-Capacity/README.md)

The capacity model (count requests per second, one encoder pass per request, no gain from batching the encoder on a 70 W card) is in [`vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md) (W-1 to W-5, W-9). Findings not stated there, from the dev RTX 2000 Ada:

- **Encoder context trim costs accuracy.** Derived copies of `arcaai-whisper-large-ml-en-vllm` with the position table cut from 1500 to 750 (15 s) and 500 (10 s) gave 11.4, 22.2 and 30.2 requests/s at 16 in flight (p95 1.75, 0.85, 0.66 s). WER on 232 synthetic windows: English mode 13.3 / 13.4 / 14.3%; Malayalam mode (what the live path sends) 14.6 / 17.8 / 18.7%, excluding windows that ran to the token limit (1 at 15 s, 5 at 10 s; with them the 10 s copy reads 46 to 51%). About one window in five changes at 15 s, more often for the worse. A trimmed copy must not be registered as a served model; reopen only as a fine-tune at that context, accepted on real code-switched audio of known, non-patient origin. The public Malayalam sets were in the fine-tune's training data, so identical output on them proves nothing. Detail: `SPIKE-encoder-context.md` in the [TASK-1176](../../archive/TASK-1176-Realtime-Transcription-Capacity/README.md) folder.
- **The in-flight gauge is not an early overload signal.** `hope_vllm_inflight / hope_vllm_inflight_limit` read 0.02 healthy, 0.75 at 96 overloaded bench streams and at most 0.13 on the overloaded live path. Never choose a scale or alert threshold from the admission cap; measure the knee on the target card and on the live path.
- **Percentile thresholds only mean something at a histogram bucket boundary.** The all-request latency rule could not separate 8 from 10 live sessions because its histogram jumps from 0.5 to 1.0 s and interpolation pins the reading just under 1.0. `hope_vllm_decode_request_seconds{decode="final"}` p95 over 2 minutes did (8 sessions 0.70-0.82 s, 10 sessions 1.12-1.24 s). The pool's request time is not the user's wait.
- **Live capacity is the request budget divided by requests per session.** A session costs about 0.95 requests/s at a 1000 ms `partialIntervalMs` (1.28 at 500 ms); 8 live sessions met the 1.0 s final-text bar, 10 missed it. An agent change applies to the next session with no restart; roll back with `POST /admin/agents/{old version id}/activate`.
- **Heat limits sustained load, and no scaling signal sees it.** Dev GPU 0 reaches 91 to 92 °C at full load; guard load tests (stop at 88 °C, cool to 50 °C between heavy steps, steps of about 100 s).
- **GPU 0 is shared in practice.** Workflow runs drive the NLP guard model on GPU 0 in bursts, and the NLP process's GPU memory grows with use and is not returned (2.3 to 9.0 GiB in a day; 1.7 GiB after a pod restart). A capacity figure holds only while the GPU is quiet; check its process list before and during any load test. The pool rolls with `maxSurge: 0`, so a rollout never holds two engines.
- **Public-path artifacts in laptop load runs.** `pnpm load:stt-concurrency` driven from a laptop through the public hostname showed mid-stream WebSocket closes (code 1006) while the tunnel still counted every request open, and late audio because the gateway received 129 to 135 frames/s instead of the 137.5 sent. Both arise before the gateway. Per step, compare `rate(stt_gateway_audio_xadd_seconds_count)` with sessions x 12.5 and check lost sessions before counting a step; run each cell twice (above 8 sessions the final p95 of identical steps differs by up to 1 s); keep the laptop awake; to separate the public path from the cluster, run the driver from a LAN host.
- Each Argo sync of the deployment repo bumped `residency_admission_rejections_total{reason="insufficient_memory"}` by about 5 within a minute (cause not established).
