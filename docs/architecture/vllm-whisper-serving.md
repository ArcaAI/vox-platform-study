# Serving Whisper-family models on vLLM: recommended practices

The accepted standard for serving Whisper-family speech-to-text models on `apps/vllm` (port 8867) and calling them for realtime transcription.

Last verified: 2026-11-30 against hope-v2@9454ba28f — status, scope and file existence only. The **[C]** code citations are dated evidence from 2026-11-11; several `apps/stt` line numbers have drifted since (search the cited file for the named symbol), and the "HOPE today" column is the 2026-11-11 snapshot.

See also: [overview.md](./overview.md#2-service-topology) · [model-and-config-plane.md](./model-and-config-plane.md) · [`apps/vllm/README.md`](../../apps/vllm/README.md)

| | |
|---|---|
| Status | Standard. Accepted by the owner on 2026-11-11 ([TASK-1176](../archive/TASK-1176-Realtime-Transcription-Capacity/README.md), decision D-8). Written for TASK-1176; this is the one copy |
| Scope | Whisper-family speech-to-text models (large-v3, large-v3-turbo and their fine-tunes) served by `apps/vllm`, and the callers that use them for realtime transcription (`apps/stt`, the agent parameters, the model row, the pool deployment). Other inference tasks on vLLM are out of scope by owner decision (2026-11-11: "for other inference tasks, we will discuss later in another ticket") |
| Evidence | **[M]** measured on dev in TASK-1176 (section of its README given). **[C]** read from the code at the cited line, as of 2026-11-11. **[V]** read from the vLLM 0.33.0 sources installed in the dev pool pod. **[S-n]** an external source, listed in §10 with its link and how far it was verified |
| How to use it | Every practice has a rule, the reason, and where HOPE stood on 2026-11-11: **Meets**, **Partly**, or **Gap**. The gaps, the change that closes each and their progress are tracked in the TASK-1176 README (§13 and §14), not here; "README" below always means `docs/archive/TASK-1176-Realtime-Transcription-Capacity/README.md` |
| Changing it | A practice changes on a measurement or a source, recorded in a ticket; the "HOPE today" column is a snapshot and is refreshed when a ticket closes a gap |

## 1. The cost model: everything else follows from it

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-1 | **Count capacity in requests per second, not in audio seconds or streams.** One request = one encoder pass over a fixed 30-second window, whatever audio it carries, plus a small cost per generated token | [M] §4.3: 2 s, 7 s and 28 s requests all stop at 11 to 12 requests/s on dev GPU 0; 96 audio-s/s keeps up in 28 s pieces, 24 audio-s/s saturates the card in 2 s pieces. The model's `preprocessor_config.json` has `chunk_length` 30; [V] the processor fixes the audio token count at `max_source_positions` = 1500 (`vllm/model_executor/models/whisper.py:714-715`). [S-1]: Whisper is "trained on 30-second audio chunks" | **Gap** in how we size: [TASK-1174](../archive/TASK-1174-Portable-AI-Inference-Scaling/README.md) sized in audio seconds and bench streams. Fixed in the docs of this ticket; the dashboards and the scaling standard still speak of saturation and streams |
| W-2 | **Know the split between encoder and decoder for the model you serve.** For a turbo model (32 encoder layers, 4 decoder layers) the encoder is about 80 % of a short request; for a long request the token count matters too | [M] idle request: 78 ms prefill for every length; decode 21 ms at 8 tokens, 226 ms at 81 tokens. [S-2]: turbo reduces the decoder "from 32 to 4" layers | **Meets** (measured, README §4.3) |
| W-3 | **Measure the knee on the target card, on the live path and on the direct path, with a short and a long window.** Take the healthy budget as about 80 % of the knee | [M] dev: knee 11 to 12 requests/s, healthy 9 to 10. Numbers do not carry to another card | **Partly**: done for dev; not done for the production card |
| W-4 | **Know whether batching the encoder helps on your card, by measuring it.** The engine admits audio into a step against a token budget (`max_num_batched_tokens`, default 2048 for an in-process engine); one Whisper audio counts as 1500, so by default the encoder runs one audio per step and `max_num_seqs` batches only the decoder. Run the same load with budgets of 1, 4, 16 and 64 audios per step before sizing a pool on a new card | [V] `vllm/config/scheduler.py:41,306-307`; `vllm/v1/core/sched/scheduler.py:2154-2199`; `vllm/v1/core/encoder_cache_manager.py:403-413`; the encoder batches when given several inputs (`whisper.py:568-592`). [M] on dev GPU 0 the four budgets gave 11.2 / 11.25 / 11.25 / 11.2 requests/s at 16 in flight and 11.45 to 12.75 at 64, with equal latency, and the largest budget cost 3 GiB more memory (TASK-1174 README §8.12) | **Partly**: measured on dev, where it gives no gain, so nothing is set there. Not measured on the production card; the model row has no field for it yet, to be added only if a larger card gains [C] `apps/vllm/src/hope_vllm/engine/vllm_backend.py:335-357` |
| W-4b | **Know every engine a session can end up on.** A fallback added by the platform's inference order is part of the serving path and must be sized, loaded and tested like the primary, or switched off for that agent | [C] the resolved spec of the vLLM agent carries the whisper.cpp platform default as a fallback although the agent declares none (README §3.1) | **Gap**: the fallback model is not loaded on dev, and nobody decided that this agent should fail over to it |
| W-5 | **GPU utilisation is not a saturation signal.** Use request latency p95 and the engine queue; watch power cap and temperature beside them | [M] util reads 97 to 100 % from 6 sessions while latency is still fine; the card is power-capped at 70 W from the first second | **Meets** for alerts (signal v2, TASK-1174); dashboards do not show the power-cap flag or the clock |

## 2. Model artifact and the model row

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-6 | Serve from a local directory with a checksum, in the checkpoint's own precision (float16); never hand the engine a repository id | reproducible, no pull at run time | **Meets** [C] `apps/vllm/src/hope_vllm/engine/vllm_backend.py:343-347`; resolved spec `localPath`, `checksum` |
| W-7 | Set the decoder budget explicitly: `max_model_len` 448 for Whisper and `max_tokens` = 448 minus the prompt tokens on every request | the engine's default of 16 tokens truncates silently | **Meets** [C] `vllm_backend.py:190-197,250-254` |
| W-8 | Quantise only what the engine has a method for and only after an accuracy run; treat fp8 as hardware-specific | fp8 needs compute capability 8.9; the production A6000 has none | **Meets** [C] `vllm_backend.py:96-140` (refused by name before weights move) |
| W-9 | **A shorter encoder context is a model variant, not a flag.** It needs its own directory (`config.json`, `preprocessor_config.json`, a sliced position table), its own model row, and an accuracy run on every language the tenant uses | it changes what the model sees. [V] the encoder already slices its position table to the input length (`whisper.py:576`), but the processor does not shorten the input. whisper.cpp exposes it as `audio_ctx`; this fine-tune runs at 768 there ([TASK-994](../archive/TASK-994-Codeswitch-ML-EN-Chunk-Geometry-And-Decode-Tuning/README.md)). [S-6]: halving gave about twice the speed in informal tests and contexts below about 512 were reported unstable; no accuracy data | **Gap** (not available on vLLM; README §7 option 3). Needs owner approval to load a model |
| W-10 | Put every per-model decode fact on the model row, not in code: partial window, final decode window, context, precision, sequence limit, memory | one place to tune, per engine | **Partly**: the vLLM row has `partialWindowSec` 7 and no `maxDecodeWindowSec`, so finals up to 30 s go out as one request; on whisper.cpp 7 s finals were measurably better for Malayalam ([TASK-934](../archive/TASK-934-STT-Hyperparameter-Regression-And-Per-Model-Control/README.md)). Not measured on vLLM |

## 3. Engine and service configuration

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-11 | One engine process per GPU; size its memory from the row; keep the multimodal limit at one audio per prompt; keep request logging off | isolation, PHI | **Meets** [C] `vllm_backend.py:340-356`; live: `gpu_memory_utilization` 0.313, KV cache for 66 sequences |
| W-11b | Decide the multimodal processor cache on purpose: speech input never repeats, so the cache (4 GiB by default) cannot hit | [S-7]: caching can be disabled with `mm_processor_cache_gb=0` when it brings no benefit. [M] `vllm:mm_cache_queries_total` read 0 over 12,379 requests on dev, so today's cost is unmeasured | **Partly**: not set; changing it rebuilds the engine, which is a model reload and needs approval |
| W-12 | Become ready only after the engine is resident and warm; drain in-flight requests on shutdown | no cold first request, no cut decodes on a roll | **Meets** [C] `apps/vllm/src/hope_vllm/main.py:77,125-132,170,227` (drain 25 s) |
| W-13 | **Give finals priority over partials inside the engine.** Run the scheduler in priority mode and pass a priority per request | under pressure the engine should spend its encoder passes on the text that is kept | **Gap**: scheduling is first come first served and the request carries no kind [C] `vllm_backend.py:259-268,343-356`. [V] the engine supports it: `AsyncLLM.generate(..., priority=0)` (`vllm/v1/engine/async_llm.py:739`) and the engine argument `scheduling_policy` (`vllm/engine/arg_utils.py:767`; [S-7] choices `fcfs`, `priority`). Switching the policy rebuilds the engine (a model reload) |
| W-14 | **Admit no more than the card can finish in time.** Put the in-flight limit near the measured knee, not at twice `max_num_seqs` | [M] the limit is 128; users already wait 8 s with 14 to 19 requests in flight | **Gap** [C] `apps/vllm/src/hope_vllm/engine/pool.py:131-137`. A lower limit turns overload into 429 and, for the caller, into the fallback chain, so it must come together with W-18 |
| W-15 | Notice a caller that went away and abort its decode | frees the slot for a request somebody still wants | **Meets** [C] `api/endpoints/openai_transcriptions.py:90,111-128`; `vllm_backend.py:270-274` |
| W-16 | Bound every request in time on the server as well as on the client | a stuck decode must not hold a lease for ever | **Partly**: the client stops at 30 s (`apps/stt/src/stt/models/vllm_loader.py:37`); the service has no request timeout of its own |

## 4. The shape of a request (the caller's side)

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-17 | **Never send silence.** Gate with voice or energy detection before the engine | Whisper invents text on silence, and every request costs a full encoder pass. [S-4]: other Whisper runtimes filter non-speech before decoding for the same reason | **Meets** [C] `apps/stt/src/stt/streaming/preprocessor.py:887-905` |
| W-18 | **Finals first.** Under pressure a partial is skipped, never queued, and never delays a final. The caller keeps a bounded number of requests in flight per pool with room reserved for finals | [M] at 12 and 16 sessions finals wait 3.6 s and 8 s behind partials; halving the excess at 12 sessions halved final p95 (§11 R-3) | **Gap** on 2026-11-11: one partial per session may always be in flight, and the per-pool limit reserves nothing for finals (dev carries `max_concurrent` 32 from the seed, far above what one process puts in flight) [C] `session_manager.py:5366-5383`; `vllm_asr.py`. Closed in code by TASK-1176 lane C; the reserve is not set anywhere yet |
| W-19 | **Refresh tentative text no faster than the engine can afford.** On vLLM set the partial interval to 1000 ms or more; never below the engine's round trip | [M] §11: 1000 ms instead of 500 ms cut requests per session-second from 1.27 to 0.95 and final p95 at 8 sessions from 1.38 s to 0.87 s, with no loss in semantic endpointing | **Gap**: 500 ms on the vLLM agent. Planned as P1 (README §12) |
| W-20 | Keep each request at or under 30 s and split long finals at a quiet point before sending | the route refuses longer audio; a cut inside a word costs accuracy | **Meets** [C] `vllm_asr.py:292-307` |
| W-21 | Always send the language; decode at temperature 0; send no previous text for this fine-tune | An explicit language avoids an extra detection pass ([S-5]: detection encodes the audio a second time); prior text hurt this fine-tune (TASK-994) | **Meets** [C] `vllm_asr.py:195-213`; `inference.py:1406-1425` |
| W-22 | Do not start work that is about to be thrown away | [M] 5 to 7 % of requests at 8 sessions and 17 % at 16 were cancelled by their own final after the encoder had run | **Partly**: cancellation works; nothing stops a partial from being sent just before the final |
| W-23 | **Say what the engine does not do.** A parameter the engine ignores must be marked unsupported in the resolved spec and visible in the console | [C] HOPE's own route decodes greedily and returns no segments or word timestamps (`openai_transcriptions.py:366-376`; `vllm_asr.py:282`), yet the resolved spec reports `beamSize` 5 with source `agent` and `wordTimestamps` true. whisper.cpp already gets `unsupported:whisper.cpp` (`build-resolved-asr-spec.ts:522-536`). Upstream offers more than we use: [V] segment timestamps (`whisper.py:830`), [S-5] beam search on its own transcription route; word timestamps are still open upstream [S-5] | **Gap** |
| W-24 | One connection per request is acceptable while it is what spreads load across pool instances; revisit only with a client-side balancer | [M] the whole non-GPU overhead is 15 to 30 ms | **Meets** by design [C] `vllm_asr.py:88-94` |

## 5. Realtime on a model that does not stream

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-25 | Re-decode a bounded tail for partials and commit only text that two consecutive hypotheses agree on | the published way to turn Whisper into a realtime system. [S-3]: LocalAgreement outputs "the longest common prefix" of consecutive hypotheses; a minimum chunk size "controls the latency and quality"; when an update takes longer than it, the next one runs at once on the accumulated audio (our skip-if-busy rule); the reference setting is 1 s | **Meets** [C] `session_manager.py:5399-5444` (LocalAgreement-2), partial window 7 s |
| W-26 | The final decodes the whole utterance again and is the only text that is kept | accuracy: the final sees complete context | **Meets** |
| W-27 | End utterances on meaning as well as on silence, and measure the share of each | shorter, more natural finals | **Meets** [M] 40 to 52 % semantic cuts (§11 R-5) |
| W-28 | The cadence is agent content, per tenant; the platform ships a default that fits the engine's cost model | owner rule: content is cloned, tenants own it | **Partly**: one shared constant serves whisper.cpp and vLLM agents alike (`25-agents.ts:633`) |

## 6. Capacity, admission and scale-out

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-29 | State capacity as sessions = healthy request budget divided by requests per session-second, and re-derive it when the cadence, the model or the card changes | [M] 9.5 / 1.27 = about 8; 9.5 / 0.95 = about 10 | **Meets** in this ticket; not yet in the scaling standard |
| W-30 | The session limit of the speech service is configuration, sized from W-29, never a literal tied to a GPU name | [C] `execution_profile.py:196-214` gives 20 for an "RTX A2000" profile; the engine is remote | **Gap** (the override `stt.streaming.maxConcurrent` exists; the default is the literal) |
| W-31 | Scale out with one pool instance per GPU behind one Service | requests spread per connection | **Meets** by design; a second instance on dev is README §7 option 4 and needs owner approval |
| W-32 | Size and test for the length of a real clinic session, not for a burst | [M] the card is at 83 to 90 °C after 100 s and still warming | **Gap** (README §8 E3 not run) |

## 7. Observability

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-33 | Export what the cost model needs: requests by kind (partial or final), audio seconds per request, tokens per request, cancelled requests | so capacity is read, not inferred | **Gap**: no kind label and no audio-seconds series; audio per request was inferred from tokens (README §3) |
| W-34 | Alert and scale on request latency p95 and the engine queue | W-5 | **Meets** (TASK-1174 signal v2) |
| W-35 | Give the speech service its own span around the engine call | today its time is visible only as a difference of two histograms | **Gap** [C] headers are forwarded, no span is created |
| W-36 | Measure how late audio arrives at the speech service, not only how fast it is consumed | [M] §11 U-1: two sessions' audio came about 10 s late and no metric showed it | **Gap** |
| W-37 | Keep truncation and finish-reason accounting | a decoder that stops early is otherwise a silent success | **Meets** [M] 9 suspected in 12,379 requests |
| W-37b | Know which of Whisper's own hallucination guards the path lacks | [S-1] the reference decoder retries at higher temperature on a high compression ratio or low log-probability and drops text on a high no-speech probability. A single greedy pass has none of them | **Partly**: the path relies on silence gating (W-17), the truncation check (W-37) and the speech service's hallucination filter; that is a deliberate trade and should be re-checked on any accuracy run |

## 8. Operations, safety and change control

| # | Practice | Why | HOPE today |
|---|---|---|---|
| W-38 | Loading, unloading or downloading a model needs the owner's approval naming the model | owner rule | **Meets** (process) |
| W-39 | No transcript text in logs, metrics or traces; informational log level in every served environment | PHI; cost | **Partly**: logs carry lengths and hashes, not text. On dev the speech service logs at debug level (15,418 lines in 115 s at 8 sessions, including HTTP client internals); cause not established |
| W-40 | Tenant header and service token on every internal call; only the speech services may reach the pool | owner rule; network policy | **Meets** [C] `vllm_asr.py:144-152`; deployment `vllm-pool/networkpolicy.yaml:40-47` |
| W-41 | Any change that can alter text (window, context, precision, model) is accepted on an accuracy run per language; a change that alters only timing is accepted on the load proof | E1 measured timing only (§11 U-2) | **Meets** as a rule; apply it to P1 and every later phase |
| W-42 | Change an agent by publishing a new version and roll back by re-activating the old one | published versions are immutable; proven in E1 | **Meets** |

## 9. The rest of the realtime path (recommended practices outside vLLM)

These parts are not the limit today. The practices are recorded so they are followed when the limit moves.

| # | Part | Practice | HOPE today |
|---|---|---|---|
| R-1 | SDK and gateway | Raw binary audio frames, one write per frame, no awaiting the write | **Meets** [M] 0.5 ms per frame |
| R-2 | Gateway | Coalesce tentative text on a slow socket, never finals | **Meets** [C] `stt-ws.gateway.ts:319-325` |
| R-3 | Speech service | Keep per-frame work off the critical path of other sessions: one event loop carries segmentation, resampling, WAV encoding and post-processing for every session | **Partly** [M] 2.5 to 3 % of a core per session, so one process ends near 35 to 40 sessions; plan replicas before that (HPA max is 1) |
| R-4 | Speech service | Session limit from configuration (W-30) | **Gap** |
| R-5 | Engine core | Watch the engine's scheduling thread | **Meets** today [M] 47 % of a core at 10 requests/s; it ends near 20 requests/s |
| R-6 | Load tests | Synthetic audio only; a heat guard; record counts and timings; repeat a step that shows late audio | **Meets** (this ticket) |
| R-7 | Load driver | Name the measurement for what it is: receipt time minus send time of the frame at the transcript's end | **Partly**: the field is called `eouToFinalMs` |
| R-8 | Hardware | Dedicated card per pool, cooling sized for sustained full power | **Partly** [M] GPU 0 is dedicated; thermal headroom is about two minutes |

## 10. Sources

Research pass of 2026-11-11. No documentation page for vLLM 0.33 was found; pages for 0.32.0 and the current development docs were used, and every fact this standard depends on was re-read in the 0.33.0 sources installed in the dev pool pod ([V] above). Web pages were read through a summarising fetcher, so quotations are as that tool returned them.

| ID | Source | Used for | Confidence |
|---|---|---|---|
| S-1 | Whisper paper, arXiv 2212.04356 (https://ar5iv.labs.arxiv.org/html/2212.04356) | 30-second training window; temperature fallback and no-speech thresholds; beam search with 5 beams | high |
| S-2 | Model card `openai/whisper-large-v3-turbo` (https://huggingface.co/openai/whisper-large-v3-turbo) | 4 decoder layers instead of 32; example decoding thresholds | high |
| S-3 | "Turning Whisper into Real-Time Transcription System", arXiv 2307.14743 (https://ar5iv.labs.arxiv.org/html/2307.14743) and https://github.com/ufal/whisper_streaming | LocalAgreement, minimum chunk size, behaviour when an update is slow, voice detection option | high |
| S-4 | faster-whisper README (https://github.com/SYSTRAN/faster-whisper) | voice-activity filtering before decode, on by default for batched use | high |
| S-5 | vLLM speech-to-text docs, 0.32.0 and development (https://docs.vllm.ai/en/v0.32.0/serving/online_serving/speech_to_text/, https://docs.vllm.ai/en/latest/serving/online_serving/speech_to_text/) and the Whisper follow-up tracker (https://github.com/vllm-project/vllm/issues/25750) | response formats, beam search on the upstream route, streaming flag, file limits; upstream's own statement that the transcription path is still being optimised and that the encoder cache is not yet used for encoder-decoder models; language detection costs a second encode; word timestamps open | high for the doc pages, medium for the tracker |
| S-6 | whisper.cpp issue 137 (https://github.com/ggml-org/whisper.cpp/issues/137) | reduced audio context: speed and instability reports | medium (user reports, no accuracy data) |
| S-7 | vLLM engine arguments and optimisation pages (https://docs.vllm.ai/en/latest/configuration/engine_args/, https://docs.vllm.ai/en/latest/configuration/optimization/) | `--scheduling-policy`, `--mm-processor-cache-gb`, `--enforce-eager` | high |
| S-8 | vLLM metrics pages (https://docs.vllm.ai/en/latest/usage/metrics/, https://docs.vllm.ai/en/latest/design/metrics/) | meaning of the queue, prefill and decode series used in README §4 | high |

Looked for and not found, so no practice here rests on it: vLLM guidance on readiness and graceful shutdown; an upstream statement on padding or variable-length encoder input for Whisper; CUDA-graph or compile behaviour of the Whisper encoder; quantisation support statements for Whisper (checkpoints exist on the model hub; no statement in the docs); which models the `/v1/realtime` route serves (only a causal model is documented; Whisper is not named).

Upstream facts worth tracking, because they would change this standard: an encoder cache for encoder-decoder models (would make repeated partials cheaper), variable-length encoder input (would replace W-9), word timestamps (would close part of W-23).
