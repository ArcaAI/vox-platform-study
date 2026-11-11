# TASK-1176: Realtime transcription capacity on the dev cluster (investigation)

| | |
|---|---|
| Status | Completed. Closed by the owner on 2026-11-11 ("Close it", in the TASK-1176 session) with the open points of §20 recorded. Investigation and E1, §4 to §11; plan P1 live on dev and proven, §12 and §17; standard and change set, §13; two waves of lanes merged, gated, pushed and verified on dev, §13.7, §16, §17.6, §18; decisions, §14; lane B2 as a design only, §15; encoder-context spike, §19 |
| Type | investigation, then implementation. Product code changed in `apps/stt`, `apps/vllm`, `packages/types`, `packages/applications`, `packages/database` (seed); on dev one content row changed (a new version of the Global playground agent, §17.1) |
| Tier | Standard for this pass. The proposals in §7 carry risk flags (config tier, infra, model load) and are sized there |
| Branch | `dev-2.3`, pushed as `58cb7023e` on 2026-11-11 (docs after that are local) |
| Date | 2026-11-11 |
| Ticket number | TASK-1176, confirmed by the owner on 2026-11-11 (§14.3, D-1) |
| Requested by | Owner, through the TASK-1174 session ("as many concurrent realtime users as possible on the existing dev hardware") |
| Related | TASK-1174 §8.9 and §8.11 (the measurements this ticket explains), TASK-1164 (vLLM ASR serving), TASK-1098 (100 concurrent), TASK-934 / TASK-994 (partial and final windows, `audioCtx`) |

## Summary

- **Now: 8 live sessions on dev at the adopted bar** (final text p95 at most 1.0 s; measured 0.92 and 0.94 s), with the playground agent at a 1000 ms partial interval since 2026-11-11 (§17). Before that change: 6 to 7 at the same bar, 8 at p95 1.2 to 1.7 s. These are figures for bursts of about 100 s. **Sustained, dev is limited by heat, not by latency:** 4 sessions held for ten minutes, 6 sessions reached the 88 °C guard in four minutes, with latency flat in both (§17.5).
- **The limit is GPU 0, counted in requests, not in audio.** The card finishes about 11 to 12 Whisper requests per second whatever their length, because every request pays one full 30-second encoder pass. The engine encodes one audio per step by default; a spike that let it batch gave no gain on this card (§5.1). One live session asks for about 1.6 requests per second.
- The "eightfold gap" to the direct bench is fully explained by request count: a bench stream sends 0.14 requests per second, a live session 1.25 to 1.6. The gateway, Redis, the speech service, batching and LM Studio explain none of it.
- Three levers raise it: fewer requests per session (partial cadence, finals first), a cheaper request (shorter encoder context), a second pool on GPU 1. Ranked in §7.
- Experiment E1 (partial interval 500 to 1000 ms, run and reverted, §11): final text p95 0.87 s instead of 1.38 s at 8 sessions and 1.74 s instead of 3.63 s at 12. That is worth about 2 to 3 more sessions at the same bar. The setting is now permanent on the playground agent and proven with two runs per cell at 8, 10, 11 and 12 sessions (§17.3). The code is pushed and live on dev since 2026-11-11, with no regression and the new series verified under load (§18). The encoder-context spike (§19) found 1.9 to 2.6 times the request rate with a 15 s or 10 s context, but a loss of accuracy in Malayalam mode, so it is not usable as a straight swap. Open for the owner: the design of §15, whether to pursue a 15 s fine-tune, and the cooling question behind the sustained figure.

## 1. Requirement analysis

**Goal.** Say how many concurrent realtime transcription users the dev cluster carries today, where the capacity is lost between the direct pool bench (64 streams) and the live path (8 sessions), and what would raise it on the existing hardware.

**Acceptance criteria**

| # | Given / When / Then | Where |
|---|---|---|
| AC-1 | Given the code on `dev-2.3`, when one realtime session is traced, then every hop is listed with transport, buffering, windowing, limits and `file:line` | §2, §3 |
| AC-2 | Given dev idle, when 1, 4 and 8 live sessions run, then time per stage (gateway, speech service, pool queue, engine) and CPU and memory per pod are recorded with evidence | §4.2, §4.4 |
| AC-3 | Given the direct bench reaches 78 audio-seconds per second, when the live path is compared, then each candidate cause of the gap has a share and a measurement or a stated inference | §5 |
| AC-4 | Given the measurements, then one capacity figure for today is stated with its limiting factor | §6 |
| AC-5 | Then options are ranked with expected gain, quality and latency effect, effort, risk and config tier | §7 |
| AC-6 | Then dev is left as found | §10 |

**Out of scope.** Changing product code, any dev setting, model or workload; the production card (A6000); cloud speech engines; batch transcription.

**Assumptions.** "Usable" means final text p95 of about 1.2 s or better after the end of the audio it covers (the level TASK-1174 called the limit). The synthetic encounters (`TASK-1118 .../testdata/audio`) stand in for a consultation; real speech density will differ (§6).

## 2. The path of one realtime session

Agent under test: `realtime-transcription-vllm` version 1 in the Global tenant. Its resolved spec was read from the newest dev session (Redis `stt:session:<id>`, field `resolved_spec_json`, secrets scrubbed): model `arcaai-whisper-large-ml-en-vllm` (float16, no quantisation, `maxModelLen` 448, model metadata `partialWindowSec` 7, no `maxDecodeWindowSec`), `streaming.partialIntervalMs` 500, `streaming.endpointing` `semantic`, `streaming.maxUtteranceSec` 60, voice detection model off (`audioFrontEnd.vad.enabled` false, `minSilenceMs` 350), punctuation model on for finals, fallback chain = the whisper.cpp row with `audioCtx` 768.

| # | Hop | Transport and reuse | Buffering, windowing | Limits, timeouts, retries | Where |
|---|---|---|---|---|---|
| 1 | Client to gateway | One WebSocket per session, `/ws/stt/stream`; raw binary PCM16 16 kHz mono frames, 80 ms each in the load driver (12.5 frames/s); JSON only for control | none in the client; no voice detection or endpointing in the SDK | single-use ticket per connect; ping 20 s, 2 misses | `packages/vox-node/src/core/realtime-stt-socket.ts:176,287-293`; `scripts/load/stt-concurrency/session.ts:326-345`; `apps/api/src/modules/streaming/stt-ws.gateway.ts:602,1710` |
| 2 | Session open | `POST /api/v1/audio/transcription-jobs/stream/session`, then gateway `POST {STT_URL}/internal/streaming/sessions` with the resolved spec | - | create timeout 60 s (setting); tenant quota 429; vendor slot 429; speech service full gives 503 | `apps/api/.../transcription-job.controller.ts:956`; `packages/applications/src/services/stt/streaming/streamingSession.service.ts:381-420,483-516` |
| 3 | Gateway to Redis | One shared writer connection; one `XADD` per audio frame into the session's audio stream, raw bytes, fire and forget | stream capped `MAXLEN ~ 10000` | no retry; a failed write counts a dropped frame | `stt-ws.gateway.ts:2580`; `streamingAudioBridge.service.ts:35,307-327` |
| 4 | Redis to speech service | Consumer group `stt-ingest`, `XREADGROUP` count 100, block 5 s; frames handled one after another on the event loop | per-session utterance buffer; 300 ms pre-speech ring | **session cap 20** per speech-service process on this hardware profile (`max_concurrent_streams=20`), overridable by the platform setting `stt.streaming.maxConcurrent` | `apps/stt/src/stt/streaming/redis_streams.py:52,280,386-389`; `session_manager.py:705,5569`; `execution_profile.py:196-214`; `core/control_plane.py:106` |
| 5 | Segmentation | In process, on the event loop, per 32 ms frame (energy segmenter here, because the agent turns the Silero model off) | speech frames are buffered; silence is never sent to the engine; an utterance ends after 350 ms of silence, or earlier when the semantic endpointer cuts, or at 60 s | - | `preprocessor.py:740,887-905,1264-1300`; `session_manager.py:1054-1097` |
| 6 | Partial request | One HTTP `POST /v1/audio/transcriptions` to `hope-vllm-asr:8867`; **a new HTTP client and TCP connection per request** (by design, so a retry can reach a sibling replica) | audio = the last `partialWindowSec` (7 s) of the open utterance, re-encoded to WAV each time; multipart upload | at most one partial in flight per session; a new one is skipped while the previous is running; a final cancels it; timeout 30 s | `preprocessor.py:132,135,144,1228-1300`; `session_manager.py:5366-5383,5589`; `vllm_asr.py:88-94,205,227-235` |
| 7 | Final request | Same route | audio = the **whole utterance**, including everything the partials already decoded; split only above 30 s (no `maxDecodeWindowSec` on this row) | per-session queue of 64, 1 s put timeout then drop; retries 1 within 8 s on 429 or transient 503 | `session_manager.py:4545,5604-5628`; `inference.py:1219-1252`; `vllm_asr.py:292-307` |
| 8 | Pool wrapper | FastAPI, one worker; WAV parse and resample in a thread; lease on the engine | no queue in the wrapper | lease cap = `maxNumSeqs` 64 x `inflightFactor` 2 = 128, then 429; no request timeout; a client disconnect is polled every 0.25 s and aborts the decode (status 499) | `apps/vllm/src/hope_vllm/api/endpoints/openai_transcriptions.py:90,164-174,309-313`; `engine/pool.py:131-137,685-688`; `engine/base.py:19` |
| 9 | Engine | vLLM 0.33.0 `AsyncLLM` in process, one engine core process on GPU 0 | audio padded to 30 s (`chunk_length` 30, 1500 encoder positions); greedy decode, `max_tokens` = 448 minus prompt | `dtype` float16, `max_num_seqs` 64, `enforce_eager` false, `limit_mm_per_prompt` audio 1; nothing else set | `engine/vllm_backend.py:245-287,332-356`; model `config.json` (32 encoder layers, 4 decoder layers, width 1280) |
| 10 | Back to the client | Speech service `XADD` to the result stream; gateway `XREADGROUP` (count 100, block 500 ms) per session; `JSON.stringify` to the socket | partials of one utterance are coalesced on a slow socket; finals never; resume buffer 200 | egress high-water mark 32 KiB (setting) | `redis_streams.py:513-521`; `streamingAudioBridge.service.ts:27,556-563`; `stt-ws.gateway.ts:188,261,1907` |

There is no per-tenant cap on this path other than the monthly quota check at session open. The gateway has no session cap of its own.

Tracing: one trace per session links the gateway's `stt.stream.session` span to every `POST /v1/audio/transcriptions` span in `hope-vllm-asr` (example trace `5e392fbb1509d73d51920c3d9d4877b`, Tempo). The speech service forwards the trace headers and creates no span, so its own time is visible only through metrics.

## 3. Why one live session produces 0.7 to 1.6 engine requests per second

1. While a person speaks, the preprocessor offers a partial every `partialIntervalMs` of wall time (500 ms on this agent; code default 400 ms at `preprocessor.py:132`) once the utterance holds 0.5 s of audio (`preprocessor.py:135`).
2. A partial is sent only if the session's previous partial has returned (`session_manager.py:5381-5383`). So the partial rate per session is `1 / max(0.5 s, engine round trip)` while speaking.
3. Each utterance ends in one final that decodes the whole utterance again (`preprocessor.py` `_emit_utterance`, `session_manager.py:5604-5628`).
4. Measured on the test audio: 0.26 to 0.29 finals per session-second (one utterance every 3.6 s), plus 1.33 partials per session-second when the engine is fast. That is **1.6 requests per session-second, 5.7 requests per utterance**.
5. Under load the engine round trip grows past 0.5 s, step 2 stretches the partial cadence, and the rate falls: 1.25 per session at 8 sessions, 0.74 at 16. The "0.7 to 1.3" in TASK-1174 is this throttled range; the unthrottled demand is 1.6.

Audio per request: a partial carries the open utterance so far, at most 7 s; a final carries the utterance (about 2 to 4 s here). The pool exports no audio-seconds counter, so the live figure is inferred from token counts (10 to 16 generated tokens per request against 26.5 for a 7 s bench window): about 2 to 4 audio-seconds per request, and each second of speech is decoded 3 to 5 times. As §5 shows, the amount of audio in a request does not set the cost.

### 3.1 What the vLLM path inherited from the whisper.cpp agent, and what it did not

whisper.cpp decodes one request at a time per model and cannot batch. The owner asked (through the TASK-1174 session) that the vLLM path not be built on that assumption. What was found:

| Inherited | Where | Consequence on vLLM |
|---|---|---|
| The agent's parameters, copied verbatim: partial interval 500 ms, partial window 7 s, semantic endpointing, 60 s utterance cap, voice-detection model off, `beamSize` 5, word timestamps on | `packages/database/src/prisma/db_main/seed/25-agents.ts:1356-1359` (`parameters: ASR_PARAMETERS`, "one variable between the two agents") | Every number was tuned on whisper.cpp (TASK-934, TASK-994). On vLLM the cadence costs more than there (§11), and `beamSize` and word timestamps are not served at all (standard W-23) |
| The strategy of re-decoding the open utterance for every partial, with a tail window that "bounds per-partial decode cost on long utterances" | `apps/stt/src/stt/streaming/preprocessor.py:136-144`. On whisper.cpp the cost of a request is also mostly fixed, but smaller: that row runs a fixed encoder context of 768 positions (`audioCtx` on the model row; `apps/stt/src/stt/streaming/whisper_cpp_asr.py:423-429`), about half a full pass, and one decode at a time | On vLLM a request costs a full 1500-position encoder pass whatever its length (§4.3), and requests from all sessions arrive together. Bounding the window bounds only the decoder's share; the number of requests is what counts. (The TASK-1174 session described the inherited cost model as "a request costs its audio length"; read here, the code's assumption is narrower: that the window bounds the cost. Neither engine charges by audio length for the encoder) |
| One partial in flight per session, skipped while busy | `apps/stt/src/stt/streaming/session_manager.py:5366-5383` | Harmless and still useful. It is a per-session rule; nothing bounds the pool as a whole (standard W-18) |
| An engine configuration that does not ask the engine to batch what whisper.cpp could never batch | `apps/vllm/src/hope_vllm/engine/vllm_backend.py:335-357`: no `max_num_batched_tokens` | The encoder runs one audio per step. Measured afterwards: on this card that costs nothing (§5.1) |
| A whisper.cpp fallback, although the seed declares `fallbackModelSlugs: []` "so a silent failover to another runtime cannot hide the failures the spike exists to find" (`25-agents.ts:1353-1355`) | Added at resolve time by the inference order of TASK-1150: after the agent's own (empty) chain come the tenant's task default and then the **platform task default**. `AsrAgentResolverService` collects them (`packages/applications/src/services/stt/agent-resolver/asr-agent-resolver.service.ts:672-784`) and `build-resolved-asr-spec.ts:874-891` writes them into `fallback.chain` with `candidateKind: 'platform-default'`. On dev that default is `arcaai-whisper-large-ml-en-gguf` | With `autoSwitch` on and `switchAfterConsecutiveFailures` 3 (both in the live spec, §2), three failed vLLM calls in a session move it to whisper.cpp inside the speech-service pod, a model that is not loaded on dev today (`LivePathModelNotLoaded`). The seed's stated intent no longer holds at run time. No switch happened in any run of this ticket (`activeEngine` was `primary` in every session) |

| Not inherited | Where |
|---|---|
| The whisper.cpp model lock (one decode at a time per model) is not on this path | `apps/stt/src/stt/streaming/whisper_cpp_asr.py:134-143` is not reached; the vLLM adapter awaits an HTTP call per request and requests from different sessions overlap freely (`session_manager.py:4180-4215`, `vllm_asr.py:227-235`) |
| No thread hop and no in-process model | the vLLM adapter is plain async I/O |
| Only one helper of the whisper.cpp adapter is reused: the stateless splitter that cuts long audio at a quiet frame | `apps/stt/src/stt/streaming/vllm_asr.py:296-310` (`_split_spans` on a bare instance, no model state) |

## 4. Measurements

### 4.1 Method

- Baseline before any load (00:57 UTC): GPU 0 and GPU 1 at 0 %, 46 to 47 °C, `hope_vllm_inflight` 0, engine queue 0. Firing alerts: `LivePathModelNotLoaded` for 6 models (standing, from before this work). Nothing else firing or pending.
- **Per-stage readings for 1, 4, 8 and 16 sessions and for 64 and 96 direct streams were taken from dev Prometheus history of the TASK-1174 §8.11 run** (00:26 to 00:51 UTC the same night, same build, same agent, same audio). Re-running those steps would have added heat and no information.
- New load in this ticket (01:05 to 01:30 UTC): live 6 and 8 sessions for 100 s each with node-side sampling (GPU clock, power, fan, throttle flags every 15 s; per-process and per-thread CPU every 5 s); direct pool with 2 s windows at 16 and 24 streams, and 28 s windows at 96 streams.
- Tools as in TASK-1174: `pnpm load:stt-concurrency` from the workstation (dev super-admin session in the Global tenant), `apps/vllm/scripts/bench_concurrency.py` inside the `hope-stt` pod (the internal token stayed in the pod). Synthetic audio only.
- Heat guard on every step: GPU 0 sampled every 15 s, load stopped at 88 °C twice in a row. It never fired; the highest reading was 85 °C. Each step started at 50 °C or below.
- Script used for the readings: `evidence/stage-readings.py`.

### 4.2 Time per stage, live path

Mean per engine request unless marked. Columns 1, 4, 8, 16 are the 00:37 to 00:51 run; 6 and 8* are this ticket's runs.

| Stage | 1 | 4 | 6 | 8 | 8* | 16 |
|---|---|---|---|---|---|---|
| Gateway: frame received to Redis `XADD` done | 0.5 ms | 0.4 ms | 0.5 ms | 0.4 ms | 1.0 ms | 0.5 ms |
| Redis to speech service (ingest lag, mean / p95 bucket) | 1.1 / 48 ms | 1.2 / 48 ms | 1.2 / 48 ms | 1.7 / 48 ms | 2.5 / 48 ms | 2.1 / 48 ms |
| Speech service around the engine call (its latency minus the pool's) | 15 ms | 10 ms | 19 ms | 22 ms | 29 ms | 142 ms |
| Pool: wait in the engine queue | 0 | 1 ms | 9 ms | 33 ms | 22 ms | 278 ms |
| Engine: encoder pass and first token ("prefill") | 77 ms | 94 ms | 108 ms | 134 ms | 126 ms | 162 ms |
| Engine: remaining tokens ("decode", shares the card with other requests' encoder passes) | 22 ms | 101 ms | 197 ms | 318 ms | 308 ms | 880 ms |
| Pool request, mean / p95 | 0.12 / 0.24 s | 0.23 / 0.47 s | 0.36 / 0.88 s | 0.54 / 0.99 s | 0.51 / 0.98 s | 1.31 / 2.76 s |
| Result relay, speech service to gateway | 0.3 ms | 0.3 ms | 0.5 ms | 0.3 ms | 11 ms | 0.5 ms |
| Gateway commit latency, mean / p95 | 0.25 / 0.48 s | 0.40 / 0.85 s | 0.56 / 0.99 s | 0.74 / 1.48 s | 0.72 / 1.45 s | 2.70 / 9.33 s |
| Driver: end of audio span to final, p50 / p95 | 0.22 / 0.31 s | 0.33 / 0.53 s | 0.48 / 0.73 s | 0.65 / 1.18 s | 0.68 / 1.67 s | 1.75 / 8.0 s |
| Driver: partial latency p50 / p95 | - | - | 0.44 / 0.71 s | - | 0.59 / 1.11 s | - |

Reading: at every load, everything outside the GPU adds 15 to 30 ms. The time is in the engine, and it grows because requests wait for each other's encoder pass.

### 4.3 Request rate and GPU, live path and direct pool

| Step | Engine requests/s (per session or stream) | Cancelled (499) per s | Tokens per request | Finals per s | GPU 0 util avg | GPU 0 power avg | GPU 0 max temp |
|---|---|---|---|---|---|---|---|
| Live 1 | 1.62 (1.62) | 0 | 10.1 | 0.29 | low | 29 W | 59 °C |
| Live 4 | 6.73 (1.68) | 0 | 14.1 | 1.07 | 70 % | 54 W | 82 °C |
| Live 6 | 9.05 (1.51) | 0.18 | 16.2 | 1.55 | 84 % | 65 W | 83 °C |
| Live 8 | 9.98 (1.25) | 0.68 | 14.7 | 2.20 | 98 % | 64 W | 88 °C |
| Live 8* | 10.17 (1.27) | 0.50 | 15.0 | 2.10 | 92 % | 68 W | 85 °C |
| Live 16 | 11.8 (0.74) | 2.0 | 15.8 | 4.22 | 100 % | 69 W | 81 °C (75 s) |
| Direct 64 x 7 s windows | 7.0 to 9.1 (0.14) | 0 | 26.5 | - | 92 % | 66 W | 84 °C |
| Direct 96 x 7 s windows | 11.0 (0.11, falling behind) | 0 | 26.5 | - | 100 % | 69 W | 89 °C |
| **Direct 16 x 2 s windows** | 8.0 (0.5) = 16 audio-s/s | 0 | 8.4 | - | 82 to 86 % | 62 W | 75 °C |
| **Direct 24 x 2 s windows** | 11.9 (0.5) = 24 audio-s/s | 0 | 8.6 | - | 97 to 100 % | 69 W | 80 °C |
| **Direct 96 x 28 s windows** | 3.4 (0.036) = **96 audio-s/s** | 0 | 80.7 | - | 49 to 77 % | 52 to 58 W | 75 °C |

Direct bench results of the three new steps:

| Streams x window | Requests OK | Latency p50 / p95 / p99 | Audio decoded per second | Keeps up |
|---|---|---|---|---|
| 16 x 2 s | 480 / 480 | 0.12 / 0.13 / 0.25 s | 16.0 | yes |
| 24 x 2 s | 720 / 720 | 0.76 / 1.13 / 2.49 s | 23.8 | yes, 1.5 s behind at the end: at the knee |
| 96 x 28 s | 288 / 288 | 0.32 / 0.46 / 0.52 s | 96.1 | yes |

**The test that decides it.** If the card's limit were audio (78 audio-seconds per second), then 24 streams of 2 s windows (24 audio-s/s) would be easy and 96 streams of 28 s windows (96 audio-s/s) would fail. The opposite happened: 24 audio-s/s in 2 s pieces put the card at 100 % with latency rising to 1.1 s, and 96 audio-s/s in 28 s pieces ran at half load with p99 0.52 s. **The limit is about 11 to 12 requests per second**, reached at 96 x 7 s (11.0), 24 x 2 s (11.9) and 16 live sessions (11.8).

Why: the served model is a large-v3-turbo fine-tune (32 encoder layers, 4 decoder layers). The feature extractor pads every request to 30 s, so the encoder always runs 1500 positions. An idle request of 2 s audio spends 78 ms in prefill and 21 ms in decode; a 28 s one spends 78 ms and 226 ms. Throughput is the same at 4, 10 and 27 sequences running together. The cause is in the engine (it admits one new audio per scheduler step, so in these runs the encoder never saw more than one audio at a time), and the proof that this is not what holds the card back came from a spike of the TASK-1174 session: with the encoder allowed to batch 4, 16 or 64 audios the card finished the same 11 to 12 requests per second (§5.1).

### 4.4 CPU, memory and the load driver

Pod CPU in cores (Prometheus), limits in brackets:

| Pod | 1 | 4 | 6 | 8 | 16 | Memory at 16 |
|---|---|---|---|---|---|---|
| `hope-api` (2) | 0.04 | 0.06 | 0.07 | 0.07 | 0.13 | 705 MiB of 2 GiB |
| `hope-stt` (8) | 0.05 | 0.14 | 0.19 | 0.22 | 0.35 | 571 MiB of 24 GiB |
| `hope-vllm-asr-gpu0` (4) | 0.17 | 0.61 | 0.62 | 0.75 | 0.82 | 3.7 GiB of 12 GiB |
| `hope-redis-0` | 0.01 | 0.03 | 0.04 | 0.04 | 0.08 | 85 MiB |

CPU throttling: 0 for the speech service and the pool, at most 1.7 % of periods for the gateway. Memory is flat.

Per process and thread on the node, at 6 and 8 sessions: engine core main thread 48 % and 47 % of one core; pool API process 24 % and 25 %; speech-service event loop 18 % and 21 %; gateway 7 % and 12 %.

The load driver: pacing lag p95 1 to 2 ms, every frame sent and accepted, no dropped partials, all sessions closed with code 1000.

**None of these is the limit today.** Two will be next: the speech-service event loop costs about 2.5 to 3 % of a core per session, so one process ends near 35 to 40 sessions; the engine core thread is at about 47 % for 10 requests per second, so it ends near 20 requests per second.

### 4.5 The card itself

| Fact | Reading | Source |
|---|---|---|
| What is on GPU 0 | Only the vLLM engine core, 5,090 MiB of 16,380 | `nvidia-smi` per process |
| What is on GPU 1 | LM Studio's two `llama-server` processes, 1,830 + 6,472 MiB; 8,067 MiB free | same |
| GPU 1 during every load step | 0 % util, 7 W, 45 to 48 °C | DCGM, node samples |
| Power | Limit 70 W, which is also the card's maximum. From the first seconds of load the "power cap" flag is set (`clocks_event_reasons` 0x4) and the clock sits at 1.8 to 2.4 GHz of 3.1 GHz | node samples |
| Temperature | Driver target 88 °C; hard limits about 8 to 15 °C above. From 50 °C the card reaches 83 to 85 °C in 100 s at 6 to 8 sessions and is still rising; the fan goes from 30 % to 58 to 66 % in that time | node samples, `nvidia-smi -q` |

So GPU 0 is **not** shared with LM Studio today (TASK-1174 assumed it was). The card is held back by its 70 W power limit from the start, which is its design, and by temperature only after about two minutes of full load. No sample at or above 88 °C was taken in this ticket, so what the driver does to the clock at the target temperature is not measured.

**GPU 1 could carry a second pool by memory**: the engine needs 5.1 GiB and 8.1 GiB is free. It would share the card's compute with the two LM Studio models whenever notes are generated. Nothing was moved.

## 5. Where the capacity goes

64 direct streams and 8 live sessions put the same load on the card: 9.1 and 10.0 requests per second. The gap is in how many requests one user causes.

| Candidate cause | Share of the gap | Basis |
|---|---|---|
| Requests per user: 1.25 to 1.6 per second live against 0.14 per second in the bench | **all of it** (factor 8.75 at 8 sessions, 11 unthrottled) | measured: §4.3 |
| of which: partials that re-decode the open utterance, 4.7 per utterance on top of the final | factor 5.7 | measured: 1.33 partials and 0.28 finals per session-second |
| of which: utterances of 3.6 s against 7 s bench windows | factor 1.9 | measured: finals per second |
| Request size (audio seconds per request) | none | measured: 2 s, 7 s and 28 s requests hit the same 11 to 12 requests/s limit; long requests cost more only through their tokens |
| Batching efficiency inside vLLM | none on this card | Cause: the encoder runs one audio per scheduler step, because vLLM's default `max_num_batched_tokens` is 2048 and one audio counts 1500 (§5.1). Proof: a spike that raised the budget to 6000, 24000 and 96000 gave 11.2 to 11.25 requests/s at 16 in flight in every column, against 11.2 at the default (TASK-1174 README §8.12). Consistent with the pool runs: 11.0 requests/s with about 27 running, 11.8 with about 10 |
| Hops outside the GPU (gateway, Redis, speech service, HTTP connect per request) | none of the capacity; 15 to 30 ms of latency per request | measured: §4.2, §4.4 |
| GPU 0 shared with LM Studio | none | measured: LM Studio is on GPU 1 |
| Thermal throttling | none within 100 s steps; unknown for sustained load | measured for the short steps; not measured beyond |
| Work thrown away: partials cancelled by their final (status 499) | 5 to 7 % of requests at 8 sessions, 17 % at 16 | measured |

The 78 audio-seconds per second from the direct bench is 11 requests per second times a 7 s window. It is a property of the bench's window, not of the card.

### 5.1 The engine encodes one audio per scheduler step (finding of the TASK-1174 session, checked here 2026-11-11)

Raised by the TASK-1174 session on the owner's question whether the vLLM path was built on whisper.cpp assumptions. Re-read here in the vLLM 0.33.0 sources inside the dev pool pod (read-only) and in HOPE's code; this session agrees with every step of the reading.

| Step | Source |
|---|---|
| HOPE builds the engine without `max_num_batched_tokens` | `apps/vllm/src/hope_vllm/engine/vllm_backend.py:335-357` |
| `AsyncLLM.from_engine_args` runs with usage context `ENGINE_CONTEXT` | `vllm/v1/engine/async_llm.py:283-288` |
| The defaults table has entries only for the `LLM` class and the OpenAI API server, so the value falls back to 2048 | `vllm/engine/arg_utils.py:2940-3039, 3166-3175`; `vllm/config/scheduler.py:41` |
| The encoder budget per step equals `max_num_batched_tokens` (or the largest single item, if that is larger): 2048 | `vllm/config/scheduler.py:306-307`; `vllm/v1/core/encoder_cache_manager.py:373-380` |
| One Whisper audio counts as 1500 embeddings | `vllm/model_executor/models/whisper.py:714-715` |
| For an encoder-decoder model the scheduler refuses an audio that is larger than the remaining budget and subtracts 1500 for each one it admits. After one audio 548 remain, so a second never fits in the same step | `vllm/v1/core/sched/scheduler.py:287-288, 2154-2199`; `encoder_cache_manager.py:403-413` |
| The encoder and the runner can batch several audios when they are given them | `whisper.py:568-592` (inputs are stacked and run through the layers together); `vllm/v1/worker/gpu_model_runner.py:2753, 2943` |

So `maxNumSeqs` 64 batches only the decoder. The encoder, which is about 80 % of a live request, runs at batch size 1.

It fits the measurements. At 96 direct streams the engine made 11.07 scheduler steps per second and finished 11.04 requests per second: one request admitted per step. One step took about 90 ms, which is one encoder pass (78 ms) plus the decode step for about 27 running sequences. And 19 to 27 sequences ran while 51 to 69 waited, although the limit is 64.

**Measured by the TASK-1174 session (2026-11-11, TASK-1174 README §8.12, evidence `docs/implementation/TASK-1174-Portable-AI-Inference-Scaling/evidence/2026-11-11-encoder-batch-spike*`).** A standalone vLLM 0.33.0 process on the GPU host, the same checkpoint and engine arguments, closed loop with 7 s windows. Requests completed per second for budgets 2048 / 6000 / 24000 / 96000 (1, 4, 16, 64 audios per step): 11.2 / 11.25 / 11.25 / 11.2 at 16 requests in flight, and 11.45 / 12.0 / 12.75 / 12.1 at 64. Latency was the same in every column. The 64-audio budget needed 9.5 GiB instead of 6.5 GiB to start.

**What follows.** The one-audio-per-step mechanism is real, and lifting it buys nothing on this card: one encoder pass already uses the card's compute. The capacity figure of this ticket stands (11 to 12 requests per second, healthy budget 9 to 10), and so do the ranking and the session estimates in §7. A larger card may gain where this 70 W card does not; that is a measurement to repeat there (§9 Q9), not something to assume either way.

## 6. Capacity today

| Bar | Live sessions on dev | Basis |
|---|---|---|
| Final text p95 under 0.75 s | 6 | measured once (0.73 s) |
| **Final text p95 at most 1.0 s: the bar adopted by the owner on 2026-11-11 (§14, D-2)** | **6 to 7** | between the 6-session reading (0.73 s) and the 8-session readings (1.18 to 1.67 s); 7 was not run |
| **The same bar, with the 1000 ms partial interval (live on the playground agent since 2026-11-11)** | **8** | measured twice: 0.92 and 0.94 s; 10 sessions read 1.18 and 1.24 s (§17.3) |
| Held for ten minutes under the 88 °C guard, 1000 ms | 4 yes, 6 no | §17.5: latency flat in both; 6 sessions reached 88 °C in four minutes |
| Final text p95 about 1.2 to 1.7 s (the TASK-1174 "limit") | **8** | measured three times: 1.18, 1.64, 1.67 s |
| Sessions accepted at all | 20 | speech-service cap (`max_concurrent_streams`), read from the session response; not exercised, since the brief stopped at 16 |
| At 16 | finals p95 8 s | measured (TASK-1174) |

**Limiting factor: GPU 0 completes about 11 to 12 Whisper requests per second, each one a full 30-second encoder pass, and a live session wants 1.6.** A healthy budget is about 9 to 10 requests per second. The limit is compute per request: letting the encoder batch did not raise it (§5.1).

Two cautions. Every figure is for a step of about 100 s from a cool card; at 6 or more sessions the card is at 83 to 90 °C by then and still warming, so the sustained figure may be lower and is not measured. And the test audio is nearly continuous speech; a real consultation with pauses asks for fewer requests per second, so 8 is on the cautious side for real use.

## 7. Options to raise capacity

Estimates use: budget of 9.5 healthy requests per second on GPU 0, 0.28 finals per session-second, and the same latency bar as "8 today". Everything past "today" is inferred from the model in §3 and §4.3 unless marked.

Checked on 2026-11-11: the request budget does not depend on the engine's encoder batching on this card (§5.1), so the counts below need no condition on it.

| # | Option | What changes and where | Expected sessions on GPU 0 | Quality and latency | Effort, risk | Kind |
|---|---|---|---|---|---|---|
| 1 | Slower partial refresh (**measured, §11**) | Agent parameter `streaming.partialIntervalMs` (content: the tenant's `Agent` row; schema range 100 to 5000 at `packages/workflow-contract/src/agent-schemas.ts:640`; seed 500 at `packages/database/src/prisma/db_main/seed/25-agents.ts:633`). 500 to 1000 ms gives about 0.95 requests per session-second; 1500 ms about 0.75 | **about 10 to 11** at 1000 ms (measured at 8 and 12, interpolated between), about 13 at 1500 ms (inferred) | Finals unchanged in content (not measured). Tentative text arrived about every 1.5 s per session instead of every 1.1 s. The share of semantic cuts did not fall (§11 R-5) | minutes; low risk; reversible | configuration only |
| 2 | Finals first, partials only when there is room | `apps/stt`: finals never wait behind partials; a partial is skipped (not queued) when the engine round trip or in-flight count for the pool is above a threshold. Optionally vLLM priority scheduling (`apps/vllm/src/hope_vllm/engine/vllm_backend.py:343-356`, per-request priority) | **16 to 20** with finals on time and the partial refresh stretching to 2 to 3 s at the top; finals alone would allow about 30 | Under load the tentative text gets slower instead of the final text getting late. No change when lightly loaded | 2 to 4 days with tests; medium risk (streaming loop) | code |
| 3 | Cheaper request: shorter encoder context | A variant of the same fine-tune with the encoder limited to 10 or 15 s (500 or 750 positions) instead of 30 s, registered as its own `AiModel` row (configuration, SYSTEM). vLLM's encoder already slices positions to the input length (`whisper.py:576` in vLLM 0.33.0) but its processor fixes the length at `max_source_positions` (`whisper.py:714-715`), so the variant needs its own `config.json` and `preprocessor_config.json` and a sliced position table. The whisper.cpp row of this fine-tune already runs `audioCtx` 768 (TASK-994) | request cost about 95 ms to about 56 ms (15 s) or 43 ms (10 s): **budget x1.7 to x2.2**, so about 14 to 17 alone, about 20 with option 1 (the engine core thread, about 20 requests per second, becomes the next limit) | Must be measured on the ml, en and code-switch sets before use; requests longer than the context must be split, so `partialWindowSec` and the final window must fit | 2 to 3 days spike and evaluation, then registry work; medium risk (accuracy); **needs owner approval to load a model** | model variant plus small code or registry work |
| 4 | Second pool on GPU 1 | Deployment repo: an `asr-gpu1` instance from `components/vllm-instance` with `CUDA_VISIBLE_DEVICES` "1". The Service `hope-vllm-asr` already selects every instance of the pool, and the speech service opens a connection per request, so requests spread across both | **up to x2** while LM Studio is idle | Speech and note generation slow each other when both run; GPU 1 gets as hot as GPU 0 | hours; medium risk (LLM latency, residency admission); **needs owner approval to load a model on GPU 1** | deployment configuration |
| 5 | Cooling of the GPU node | Hardware or host: airflow, fan curve. Not a repo change | no gain for short bursts; decides whether any figure holds for a whole clinic session | - | owner's hardware | hardware |
| 6 | Raise the session cap | Platform setting `stt.streaming.maxConcurrent` (`global-kv`); the cap reads 20 today, the value of the hardware-profile literal (`execution_profile.py:212`); whether the setting is also set was not checked | needed for anything above 20 | - | minutes | configuration only |
| 7 | More speech-service processes | `hope-stt` replicas (HPA max is 1 today) | needed above about 35 to 40 sessions | - | not sized here | deployment configuration |

Looked at and not recommended for capacity:

| Idea | Finding |
|---|---|
| `maxNumSeqs`, the lease cap and the encoder batch budget | The engine runs 3 to 5 sequences at 8 sessions against a limit of 64, and `maxNumSeqs` batches only the decoder. The encoder runs one audio per step by vLLM's default `max_num_batched_tokens` of 2048; a spike showed that raising it gives no gain on this card (TASK-1174 README §8.12; §5.1) and it costs memory. Lowering the lease cap by itself would only turn overload into 429 and a switch to the whisper.cpp platform default (§3.1) |
| Sending only new audio, shorter partial window | No gain while every request is padded to 30 s: a 2 s request costs the same encoder pass as a 7 s one. It becomes useful only together with option 3. Whisper keeps no state between requests, so there is no decoder state to reuse |
| Endpointing so silence is not decoded | Already so: only speech frames are buffered and sent |
| Precision and quantisation | Served as float16. The code maps `fp8`, `awq` and `gptq` (`vllm_backend.py:96-140`); fp8 needs a quantised checkpoint, its gain for this encoder is not measured, and it cannot run on the production A6000. Not ranked |
| Connection reuse to the pool | Would save a few ms of the 15 to 30 ms overhead and would stop requests spreading across pool instances. Leave |
| Removing a hop (Redis, the pool wrapper) | The hops cost under 30 ms and under one CPU core in total. No capacity in it |
| Dedicating GPU 0 | It already is dedicated |

**Recommended order and the session count after each step** (dev, GPU 0, short bursts; the first two rows are measured):

| Step | Sessions |
|---|---|
| Today | 8 (measured) |
| 1. Partial interval 1000 ms on the vLLM agent | about 10 to 11 (8 and 12 measured, §11). **Proof (§17.3): 8 at the 1.0 s bar; 10 reads 1.2 s** |
| 2. Finals first, adaptive partials; cap raised (options 2, 6) | 16 to 20 |
| 3. Shorter encoder context (option 3) | about 20 at a steady 1 s refresh; 30 or more with adaptive partials. **Spike result (§19, 2026-11-11):** the request rate does rise 1.9 times (15 s) and 2.6 times (10 s), but a copy made by trimming the position table loses accuracy in Malayalam mode; a fine-tune at 15 s context would be needed first |
| 4. Second pool on GPU 1 (options 4, 7) | about 40 while the LLM is idle |

## 8. Proposed implementation plan

Nothing here is approved. Each phase is its own change with its own gates.

| Phase | Content | Tests or proof | Gate |
|---|---|---|---|
| P0 | Owner answers §9 | - | - |
| P1 | Experiment E1 (done, §11), then the 1000 ms interval made permanent on the vLLM agent: planned in §12 | same load before and after: requests per session-second, final and partial latency at 8 and 12 sessions | owner approval per change |
| P2 | `apps/stt`: finals-first and load-aware partials; counter `stt_streaming_partials_skipped_total` by reason. Test list: a partial is skipped, not queued, above the pressure threshold; a final is sent while partials are being shed; cadence returns when pressure ends; no change below the threshold. Test-impact map to be built from `_fire_partial`, `_cancel_partial` and the vLLM adapter tests | unit tests in `apps/stt/tests`, then the live sweep at 8, 12, 16 | Standard tier, one approval gate |
| P3 | Shorter-context model variant: spike on the GPU host (`ssh gpu`, GPU 0 only, per the owner's GPU rule), accuracy against the TASK-994 sets, then registration as a new model row | error rates per language beside today's row; direct bench requests per second | owner approval naming the model; Major (model, config tier) |
| P4 | Second pool instance, session cap, speech-service replicas (deployment repo) | live sweep with LM Studio idle and with a note generating | owner approval; Major (infra) |
| P5 | Observability: audio-seconds counter and a partial or final label on the pool's request metrics; a span in the speech service around the engine call | rule tests; dashboard | Standard |

**Experiments that need only configuration, waiting for approval**

| ID | Change | Revert | Measure |
|---|---|---|---|
| E1 (**done and reverted, §11**) | `parameters.streaming.partialIntervalMs` 500 to 1000 on the agent `realtime-transcription-vllm` in the Global tenant (`50000000-…`), through the admin agent API. TASK-1174 found no real use of this agent on dev | set 500 again the same way (if the edit creates agent versions, two extra versions remain in the Global tenant) | live 8 and 12 sessions, 100 s each, before and after, same audio and guard |
| E3 | No setting changes: hold 4 and then 6 live sessions for up to 10 minutes under the 88 °C guard | none needed | whether the card settles below 88 °C, and the clock and latency once warm. Exceeds the 100 s step rule, hence listed here |

## 9. Open questions for the owner

| # | Question | Recommended answer |
|---|---|---|
| Q1 | Is TASK-1176 the right number for this ticket? | Yes (1175 was the highest in `docs/implementation` and `git log`) |
| Q2 | Which latency bar defines a usable session? | Final text p95 at most 1.0 s after the audio, tentative text refreshed at least every 1.5 s |
| Q3 | Is a tentative-text refresh of 1 s instead of 0.5 s acceptable to clinicians? | Yes as the default for the vLLM agent; keep 0.5 s only where the owner wants it |
| Q4 | Run E1 on the Global test agent? | Answered: approved and run on 2026-11-11 (§11). Follow-up planned in §12, with its own questions (§12.7) |
| Q5 | May a shorter-context copy of the served fine-tune be loaded on GPU 0 of the GPU host for a spike (under 10 GiB, removed afterwards)? | Yes, after P1 and P2 are decided |
| Q6 | May a second speech pool share GPU 1 with LM Studio on dev? | Only after option 3, and with a latency check on note generation |
| Q7 | Can the GPU node's cooling be improved, and may E3 run? | Yes to E3; cooling is the owner's call |
| Q8 | Should the same study be repeated on the production card? | Yes before any production sizing: the request-count finding carries over, the numbers do not |
| Q9 | On a larger card, should the encoder batch budget be measured before the pool is sized? | Yes: repeat the four-budget run of TASK-1174 README §8.12 there (`max_num_batched_tokens` 2048, 6000, 24000, 96000). This 70 W card gained nothing; a larger one may. Only if it gains does the budget become a sizing field of the model row |

## 10. Implementation summary (this pass)

- Path mapped from code (§2, §3); resolved spec read from dev Redis with secrets scrubbed.
- Per-stage readings for 1, 4, 8, 16 sessions and two direct steps taken from Prometheus history of the TASK-1174 run; new runs for 6 and 8 sessions and three direct steps (§4).
- Cause of the gap established by a direct test with 2 s and 28 s windows (§4.3, §5).
- No product code, setting, model or workload changed. No approval was needed or recorded.

**Not run, and why**

| Item | Reason |
|---|---|
| Sustained capacity (thermal steady state) | steps are limited to about 100 s; proposed as E3 |
| Behaviour above 16 sessions and the refusal at the cap of 20 | the brief limits live load to 16 |
| Any option in §7 other than E1 | each needs the owner's approval |
| The production card | out of scope |
| Clock behaviour at or above 88 °C | no sample reached 88 °C |

**Left on dev:** 64 short realtime sessions of synthetic audio in the Global tenant from the test user (14 in the investigation, 50 in E1), on top of those from TASK-1174, and one deprecated agent version row from E1 (§11). Test files removed from the `hope-stt` pod (checked after each direct step); temporary kubeconfig deleted; GPU 0 idle and cooling; alerts as at the start.

**Evidence** (`evidence/`, counts and timings only)

| File | Content |
|---|---|
| `2026-11-11-stage-readings-0025-0050-run.json` | per-stage readings for direct 64, direct 96, live 1, 4, 8, 16 |
| `2026-11-11-stage-readings-0105-0130-run.json` | the same for live 6, live 8*, direct 2 s x 16, 2 s x 24, 28 s x 96 |
| `2026-11-11-live-6.{md,json}`, `2026-11-11-live-8.{md,json}` | load driver reports |
| `2026-11-11-live-{6,8}-gpu-samples.log`, `2026-11-11-direct-*-gpu-samples.log` | GPU temperature, util, power, fan, clock, throttle flags every 15 s |
| `2026-11-11-live-{6,8}-node-cpu.log` | per-process (`P`) and per-thread (`T`) CPU every 5 s |
| `2026-11-11-direct-w2-n16.json`, `-w2-n24.json`, `-w28-n96.json` | direct bench results |
| `stage-readings.py` | the reader used for the two readings files |

## 11. Experiment E1: partial interval 500 to 1000 ms (2026-11-11, run and reverted)

**Approval record.** 2026-11-11, first relayed by the TASK-1174 session, then given by the owner in this session ("Approved, please go ahead"). The relayed wording: asked "Run the partial-interval experiment (500 to 1000 ms) on the Global test agent?", the owner answered "Yes, run it". Scope: E1 only (set 1000 on the agent `realtime-transcription-vllm` in the Global tenant through the admin agent API, measure, set back to 500). E3, the model spike, GPU 1 and every other change are not approved.

**State before any change** (read 02:12 UTC through `GET /admin/agents`)

| Fact | Value |
|---|---|
| Dev idle | GPU 0 at 0 % and 43 °C, GPU 1 at 0 %, `hope_vllm_inflight` 0, no active speech session, alerts unchanged (`LivePathModelNotLoaded` x 6) |
| Agent row | id `9c000000-0000-0000-0006-000000000001`, tenant Global, version 1 (the only version), `PUBLISHED`, active, row version `"1"`, updated 2026-10-18T08:10:42Z, published 2026-09-08, compiled-config checksum `sha256:8b3d51ce…183a` |
| Value | `parameters.streaming.partialIntervalMs` = 500 (`partialWindowSec` 7, `endpointing` semantic, `maxUtteranceSec` 60) |
| Shared with anyone | No. The row belongs to the Global tenant only (agents are cloned per tenant). No published workflow uses it (`GET /admin/agents/{slug}/versions/1/usage`: count 0) and none of Global's 5 agent assignments names it (its speech assignment is `realtime-transcription`). It is reached only by an explicit `agentSlug` |

**How the change and the revert work** (`apps/api/src/modules/agent-admin/agent-admin.controller.ts:190-300`). A published version cannot be edited. The change is: branch a draft version 2 from version 1 (`POST /admin/agents/{id}/versions`), patch its parameters (`PATCH`, `If-Match`), publish it (which makes it the active version). The revert is `POST /admin/agents/{version 1 id}/activate`: it moves the active pointer back and does not touch version 1's published content. Version 2 then stays behind and is deprecated. Version 1's row version and update time change when the pointer moves; its content does not.

**Baseline at 500 ms** (02:13 to 02:20 UTC, 100 s per step, same audio, guard at 88 °C twice in a row, each step from 50 °C or below)

| Reading | 8 sessions | 12 sessions |
|---|---|---|
| Sessions started / lost | 8 / 0 | 12 / 0 |
| End of audio span to final, p50 / p95 | 0.65 / 1.38 s | 1.11 / 3.63 s |
| Partial latency, p50 / p95 | 0.63 / 1.15 s | 1.00 / 2.17 s |
| Finals / partials received | 231 / 716 | 338 / 637 |
| Engine requests per second | 10.2 | 11.1 |
| Engine requests per session-second | 1.27 | 0.92 |
| Cancelled requests (499) per second | 0.65 | 1.28 |
| Engine request mean / p95 | 0.51 / 0.98 s | 0.89 / 1.97 s |
| Gateway commit latency p95 | 1.48 s | 4.06 s |
| Finals per second, by reason: semantic / silence timer | 0.88 / 1.30 | 1.05 / 2.12 |
| GPU 0 utilisation avg, peak temperature | 98 %, 83 °C | 100 %, 87 °C |
| Refusals (429 / 503) | 0 | 0 |
| Close codes | 1000 x 8 | 1000 x 12 |

The guard did not fire. At 12 sessions the engine is at its limit (11.1 requests per second) and the skip-if-busy rule has already stretched the partial cadence to 0.92 requests per session-second, the level the 1000 ms setting is expected to give by itself; finals wait behind partials (p95 3.6 s). Under load fewer utterances end on a semantic cut (40 % at 8 sessions, 33 % at 12).

**The change** (02:31:05 to 02:31:06 UTC, log in `evidence/2026-11-11-e1-agent-change.log`)

| Step | Result |
|---|---|
| Branch version 2 from version 1 | 201, draft `01a1c871-d538-7763-8b27-fe6c85f139fe` |
| Patch `parameters.streaming.partialIntervalMs` to 1000 (`If-Match "1"`) | 200; the only parameter difference to version 1 |
| Publish and activate version 2 | 200; version 1 stays `PUBLISHED`, no longer active. Advisory warning `LANGUAGE_MODE_DEGRADED` (the agent's `ml-en` mode on this engine; not caused by this change) |
| Compiled configuration, version 1 against version 2 | `parameters.streaming.partialIntervalMs` 500 to 1000, plus a `requiredVariables` key that today's compiler adds; nothing else |

**Did the running path use it?** Yes, at once, with no restart and no cache to clear. A session opened 15 s after the publish carried agent version 2 and `streaming.partialIntervalMs` 1000 in its resolved spec (read from Redis `stt:session:<id>`), and the engine request rate at 8 sessions fell from 10.2 to 7.4 per second. GPU processes and memory were unchanged (5,090 MiB on GPU 0, LM Studio's two on GPU 1): no model was loaded.

**Before and after** (100 s per step, same audio, same guard, each step from 50 °C or below; the guard never fired)

| Reading | 8 at 500 ms | 8 at 1000 ms, run 1 | 8 at 1000 ms, run 2 | 12 at 500 ms | 12 at 1000 ms |
|---|---|---|---|---|---|
| Time (UTC) | 02:13 | 02:31 | 02:43 | 02:18 | 02:36 |
| Sessions started / lost | 8 / 0 | 8 / 0 | 8 / 0 | 12 / 0 | 12 / 0 |
| End of audio span to final, p50 / p95 | 0.65 / 1.38 s | 0.42 / 7.16 s (see U-1) | **0.40 / 0.87 s** | 1.11 / 3.63 s | **0.82 / 1.74 s** |
| Partial latency, p50 / p95 | 0.63 / 1.15 s | 0.40 / 1.32 s | 0.40 / 0.80 s | 1.00 / 2.17 s | 0.70 / 1.60 s |
| Finals / partials received | 231 / 716 | 228 / 499 | 236 / 521 | 338 / 637 | 354 / 610 |
| Engine requests per second | 10.2 | 7.4 | 7.7 | 11.1 | 10.7 |
| Engine requests per session-second | 1.27 | 0.93 | 0.96 | 0.92 | 0.89 |
| Cancelled requests (499) per second | 0.65 | 0.17 | 0.13 | 1.28 | 0.92 |
| Engine request mean / p95 | 0.51 / 0.98 s | 0.31 / 0.80 s | 0.34 / 0.88 s | 0.89 / 1.97 s | 0.67 / 1.73 s |
| Gateway commit latency p95 | 1.48 s | 0.94 s | 0.97 s | 4.06 s | 2.10 s |
| Tokens per engine request | 14.9 | 17.4 | 18.0 | 14.8 | 16.1 |
| Finals per second by reason: semantic / silence timer | 0.88 / 1.30 | 1.03 / 1.08 | 1.17 / 1.07 | 1.05 / 2.12 | 1.18 / 2.25 |
| GPU 0 utilisation avg, power avg, peak temperature | 98 %, 66 W, 83 °C | 58 %, 52 W, 83 °C | 66 %, 59 W, 84 °C | 100 %, 69 W, 87 °C | 96 %, 61 W, 87 °C |
| Refusals (429 / 503), dropped utterances | 0, 0 | 0, 0 | 0, 0 | 0, 0 | 0, 0 |
| Close codes | 1000 x 8 | 1000 x 8 | 1000 x 8 | 1000 x 12 | 1000 x 12 |

**Findings**

| # | Finding |
|---|---|
| R-1 | **The setting does what §3 predicts.** Requests per session-second fell from 1.27 to 0.93 to 0.96 at 8 sessions (predicted about 0.95). The card went from saturated (98 %) to about 60 to 65 % |
| R-2 | **Latency at 8 sessions improved by about a third**: final p95 1.38 s to 0.87 s, partial p95 1.15 s to 0.80 s, engine p95 0.98 s to 0.88 s. Eight sessions at 1000 ms behave like six at 500 ms (0.73 s, §4.2) |
| R-3 | **At 12 sessions final p95 halved**, 3.63 s to 1.74 s, although the request rate hardly moved (11.1 to 10.7 per second): load had already stretched the cadence to 0.92 per session-second, and the setting removed the last excess at the knee (engine queue wait 121 ms to 36 ms, cancelled requests 1.28 to 0.92 per second). Twelve sessions are still at the card's limit (96 %) |
| R-4 | **The estimate "about 11 sessions" holds, a little on the high side.** At the bar met by 8 sessions today (p95 1.2 to 1.7 s over four runs), linear interpolation between the 8 and 12 readings (0.87 and 1.74 s) gives 9.5 to 11.8 sessions, about 10 for tonight's baseline value of 1.38 s. 10 and 11 were not run. One run per cell; run-to-run spread at 8 sessions and 500 ms alone is 1.18 to 1.67 s |
| R-5 | **Endpointing did not get worse.** The share of utterances ended by a semantic cut rose from 40 % to 49 to 52 % at 8 sessions and stayed at 33 to 34 % at 12. The endpointer more often had no hypothesis yet (`no_hypothesis` 11.6 to about 16.5 decisions per second) and less often one that was too short (`too_short` 9.4 to about 4.3). The number of finals did not change (231, 228, 236) |
| R-6 | **The cost to the user is the refresh rate of tentative text**: 716 partials became about 510 at 8 sessions (one per 1.5 s per session instead of one per 1.1 s). Each partial carries more new words (tokens per request 14.9 to about 17.7) |
| U-1 | **Unexpected, and not caused by the setting: two of the eight sessions in run 1 stalled for about 10 s.** Their audio reached the speech service about 10 s late and then in a burst (the preprocessor's stream clock in the debug log fell 10 to 11 s behind wall time at 02:32:32 to 02:32:42 and caught up within 4 s). The speech service's per-frame ingest lag stayed under 0.5 s and engine latency was normal the whole time, so the delay arose before the gateway wrote the frames to Redis: on the load driver's connection or the gateway socket. Cause not established. The other six sessions had p95 0.64 to 1.9 s. The step was repeated once (run 2) and was clean |
| U-2 | No transcript content was compared; this experiment measured timing and counts only. Finals decode the whole utterance either way (§2 row 7), so their content should not depend on the interval, but that is not measured here |

**Revert** (02:45:33 UTC)

| Check | Result |
|---|---|
| `POST /admin/agents/{version 1}/activate` | 200; version 1 `PUBLISHED`, active, `partialIntervalMs` 500 |
| Version 1 read back | same compiled-config checksum `sha256:8b3d51ce…183a`, row version still `"1"`, published date unchanged; `updatedAt` is now 2026-11-11T02:45:33Z (the pointer move) |
| Version 2 | deprecated (`DEPRECATED`, not active, 1000 ms). It remains as a row in the Global tenant |
| New session after the revert (02:49:29) | resolved spec carries agent version 1 and `partialIntervalMs` 500 |
| Short run, 2 sessions, 60 s | 3.2 engine requests per second = 1.6 per session-second, the value before the experiment (§3); final p50 / p95 0.25 / 0.46 s |
| Usage and assignments | unchanged: no workflow and no assignment names the agent |

**Residue on dev.** One extra agent version row (version 2, deprecated) on `realtime-transcription-vllm` in the Global tenant; 50 short realtime sessions of synthetic audio from the test user (8, 12, 8, 12, 8, 2). No setting, model or workload differs from before the experiment.

Evidence: `evidence/2026-11-11-e1-base500-live-{8,12}.*`, `…-e1-ms1000-live-{8,8b,12}.*`, `…-e1-revert500-live-2.*` (driver reports and GPU samples), `2026-11-11-e1-stage-readings.json`, `2026-11-11-e1-agent-change.log`.

## 12. Plan P1: make the 1000 ms partial interval permanent for the vLLM realtime agent (approved under D-5 and D-6; done on dev and proven, §17)

**Request.** 2026-11-11, relayed by the TASK-1174 session: asked "Make the 1000 ms partial interval permanent for the vLLM realtime agent?", the owner answered "Yes, plan it". This section is the plan. Nothing in it has been done: no seed edit, no agent row, no dev write.

**Tier and risk flags.** Standard: one package (`packages/database`, seed and its test) plus one content row on dev. No risk flag applies: no schema, no route or contract, no tenancy or authorisation change, no config tier or cascade change (an agent parameter is content), no infra. One approval gate. It becomes Major only if the owner widens it to promotion into SYSTEM (Q5).

### 12.1 Scope

Agents that carry `parameters.streaming.partialIntervalMs`, in the seed and as live rows on dev (read 2026-11-11 through `GET /admin/agents?task=SPEECH_TO_TEXT` per tenant; 7 tenants):

| Agent slug | Engine and model | Seed | Live rows on dev | Value | Matches its source? |
|---|---|---|---|---|---|
| `realtime-transcription-vllm` | vLLM, `arcaai-whisper-large-ml-en-vllm` | `GLOBAL_PLAYGROUND_ONLY_AGENT_SPECS`, Global only, `parameters: ASR_PARAMETERS` (`packages/database/src/prisma/db_main/seed/25-agents.ts:1343-1366`) | Global only: version 1 `PUBLISHED`, active; version 2 `DEPRECATED` (left by E1, 1000) | 500 (active) | Global is the author; no source |
| `realtime-transcription` | whisper.cpp, `arcaai-whisper-large-ml-en-gguf` | SYSTEM and Global, `parameters: ASR_PARAMETERS` (`25-agents.ts:1020-1058`) | SYSTEM, Global, and a clone in each of BCMCH, ArcaAI UAT, Test, Checkpoint E2E, ArcaAI: all version 1 | 500 everywhere | yes: every clone names `realtime-transcription` version 1 of SYSTEM and carries the same interval, window and endpointing |
| `realtime-transcription-en` | faster-whisper, `faster-whisper-large-v3-turbo-int8` | SYSTEM and Global, `ASR_PARAMETERS` with English pinned (`25-agents.ts:1059-1078`) | none on dev (the seed is create-only and dev was seeded before this agent was added) | 500 in the seed | - |

Speech agents without the parameter: `uat-realtime-scribe` (whisper.cpp; ArcaAI UAT and Checkpoint E2E) and the Sarvam cloud agents (BCMCH, ArcaAI). An agent that states no interval runs on the speech service's code default of 400 ms (`apps/stt/src/stt/streaming/preprocessor.py:132`).

The shared constant: `ASR_PARAMETERS.streaming` = `{ partialIntervalMs: 500, partialWindowSec: 7, endpointing: 'semantic', maxUtteranceSec: 60 }` (`25-agents.ts:633`), used by all three seeded speech agents.

**In scope:** exactly one agent, `realtime-transcription-vllm` in the Global tenant: its seed spec and its live row on dev. It is the only agent on dev whose model is served by vLLM.

**What this change does not do.** The agent is playground-only: no customer tenant holds it, nothing is assigned to it, and it is reached only by naming its slug. Making 1000 ms permanent therefore raises capacity for **no customer tenant today**. It fixes the default that any later use of the vLLM engine starts from, and it keeps dev and a fresh environment the same.

**Build status (2026-11-11).** The seed change and its test (lane A, §13.3) are being built locally on the recommended answers of §12.7, as the coordinating session advised: the change is reversible and is not pushed. The owner has not yet confirmed those answers; until then this plan is not approved, and the live dev row and the load proof do not start.

**Not in scope:** `realtime-transcription` and `realtime-transcription-en` (whisper.cpp and faster-whisper, in every tenant), `ASR_PARAMETERS` itself, `uat-realtime-scribe`, the 400 ms code default, the schema range. Their cost model is different (in-process engines, `audioCtx` 768 on whisper.cpp) and E1 measured none of them.

### 12.2 The path for each row

| Row | Path | Why |
|---|---|---|
| Live dev row, Global `realtime-transcription-vllm` | A new agent version through the admin API, as in E1: branch, publish, activate (`apps/api/src/modules/agent-admin/agent-admin.controller.ts:190-287`). A published version cannot be edited. Branch from the deprecated version 2 (already 1000, the content E1 measured) so no patch is needed; the result is version 3, active | Global is where content is authored. The seed cannot do it: it skips a row whose id exists (`25-agents.ts:1732-1737`) |
| Seed | The vLLM spec gets its own parameters: `ASR_PARAMETERS` with only `streaming.partialIntervalMs` set to 1000. The comment at `25-agents.ts:1356-1357` ("verbatim, one variable between the two agents") is rewritten: two deliberate differences, the engine and the partial cadence, with the reason (§5: on vLLM every request pays a full encoder pass) | So a fresh environment matches dev. On a fresh database the value arrives as version 1; on dev it is version 3. The version number differs between environments, the active content does not |
| SYSTEM | No row, none created. The agent is playground-only by design (`25-agents.ts:1332-1342`): no SYSTEM copy, no assignment, no workflow | Promotion (`POST /admin/agents/promote-to-system`) would make it platform content that every new tenant receives. That is a separate owner decision (Q5), not part of "make the interval permanent" |
| Customer tenants | Nothing to do. No tenant holds the agent, and the reference-set sync cannot deliver it because SYSTEM has no copy | - |

How the general content path would behave, for the record (it is not used here): promotion copies the Global version into SYSTEM as a new version and publishes it (`apps/api/src/modules/agent-promotion/agent-promote-to-system.controller.ts:38`). `POST /admin/tenants/:id/reference-set/sync` is missing-only: a tenant that already carries the slug is skipped without being read, patched or re-published, edited or not; `refresh-locked` is declared but not implemented (`packages/applications/src/services/tenant/reference-set/tenant-reference-set.service.ts:226-232, 525-526`; `apps/api/src/modules/tenant/tenant-reference-set.controller.ts:32-45`). So a promoted change reaches new tenants only; an existing tenant needs its own new version, by its admin or by `POST /admin/agents/:slug/sync`, which lands a draft (`agent-admin.controller.ts:480-489`).

**What a live session sees.** The spec is resolved when the session opens and is stored with it. A session already running keeps 500 until it closes; a session opened after the publish gets the new version at once, with no restart and no cache to clear (measured in E1, 15 s after the publish).

**Schema and code default: leave both.** `packages/workflow-contract/src/agent-schemas.ts:640` declares a range (100 to 5000), not a default, and 1000 is inside it. The 400 ms code default applies to every agent on every engine that states no interval; changing it would alter the whisper.cpp agents, which is outside this request and unmeasured.

### 12.3 Acceptance criteria and tests

| # | Given / When / Then | Proven by |
|---|---|---|
| AC-1 | Given the seed specs, when the Global `realtime-transcription-vllm` spec is read, then `parameters.streaming.partialIntervalMs` is 1000 and every other parameter equals `ASR_PARAMETERS` | new unit test in `packages/database/src/prisma/db_main/seed/__tests__/task-1021-vllm-seed.test.ts` (seen RED first) |
| AC-2 | Given the seed, then `ASR_PARAMETERS.streaming.partialIntervalMs` is still 500 and the two other speech agents still use `ASR_PARAMETERS` | existing `task-994-asr-agent-prompt.test.ts:34-35`, unchanged; one new assertion that the two specs reference the shared constant |
| AC-3 | Given the seed spec with 1000, when it passes the publish gate, then there is no `ERROR` finding | existing test `task-1021-vllm-seed.test.ts:166-195`, unchanged |
| AC-4 | Given dev after the rollout, when a new session names the agent, then its resolved spec carries the new active version and 1000; a session opened before keeps 500 until it closes | live read of `stt:session:<id>` before and after, one session held open across the publish |
| AC-5 | Given 8 live sessions at 1000 ms, then requests per session-second are at most 1.0 and final p95 is at most 1.0 s, in both runs | load proof (§12.5); E1 read 0.93 to 0.96 and 0.87 s |
| AC-6 | Given 8, 10, 11 and 12 sessions before and after, then the highest count whose final p95 meets the bar of P1-Q2 in both runs is recorded as the new capacity. Expected from E1: 8 to 9 at a bar of 1.0 s, about 10 at 1.4 s | load proof |
| AC-7 | Given the rollout, then no agent row of any other tenant and no other agent of Global changed | agent listing per tenant before and after (the read used for §12.1) |
| AC-8 | Given the revert, when the previous version is re-activated, then a new session resolves 500 and the request rate returns to about 1.6 per session-second | as E1 |

**Test-impact map** (found with `git grep` on `partialIntervalMs`, `ASR_PARAMETERS`, `VLLM_ASR_AGENT_SLUG`, `GLOBAL_PLAYGROUND_ONLY_AGENT_SPECS`, `realtime-transcription-vllm`)

| File | What it pins | Effect |
|---|---|---|
| `packages/database/src/prisma/db_main/seed/__tests__/task-1021-vllm-seed.test.ts` | the vLLM agent's seed row, its playground-only status, the publish gate | **edit**: add AC-1 |
| `packages/database/src/prisma/db_main/seed/__tests__/task-994-asr-agent-prompt.test.ts:34-35` | `ASR_PARAMETERS.streaming` = 7 s and 500 ms | none: the constant does not change |
| `apps/stt/tests/integration/test_seed_geometry_parity.py` | parses the `ASR_PARAMETERS` block of the seed and compares it with a captured fingerprint (skips today: the fingerprint is all null) | none: the override sits outside that block. Run it once to confirm the parser still isolates the block |
| `packages/database/src/prisma/db_main/seed/__tests__/task-1036-agent-prompt-pins.test.ts`, `packages/workflow-contract/src/__tests__/seed-safety.task1036.test.ts` | prompt pins and workflow compile checksums; they iterate the playground specs | none expected: no workflow names the agent and the prompt is untouched. Confirmed by the stage ② run, not by reading |
| `packages/database/scripts/regen-workflow-seeds.ts:48,122` | regenerates workflow seed artifacts from the agent specs | none expected, same reason; `gen` checks must stay clean |
| `tests/contracts/resolved-asr-spec.fixture.json` | hand-written contract cases; the vLLM case carries `partialIntervalMs: null`, others 500 as sample input | none: not derived from the seed |
| `packages/workflow-contract/src/__tests__/agent-schemas.task863.test.ts:148`, `agent-schemas.task876.test.ts:151,169`, `apps/stt/tests/unit/pipeline/test_task877_spec_wiring.py:58-59`, `apps/admin-console/src/shared/agent-parameters/__tests__/agent-parameters-view.test.tsx:18` | 500 as a sample value in schema, mapping and view tests | none: samples, not the agent |
| `packages/applications/src/services/stt/agent-resolver/__tests__/asr-agent-resolver.task1021.test.ts:95-127` | resolution by the slug | none |
| Docs | no document outside this ticket and TASK-1174 states the agent's interval | none |

Size of the change: 2 files in the product repo (`25-agents.ts`, `task-1021-vllm-seed.test.ts`), 2 new assertions, 0 existing tests edited or deleted, plus this README. No migration, no generated artifact, no API change.

### 12.4 Rollout and revert on dev

| Step | Action | Check |
|---|---|---|
| 0 | Confirm dev idle; read the agent rows per tenant (the §12.1 read) and keep it as the "before" | GPU 0 at 0 %, `hope_vllm_inflight` 0; row list saved as evidence |
| 1 | Baseline load at 500 ms (§12.5) | - |
| 2 | Open one session and keep it running across step 3 | its resolved spec says version 1, 500 |
| 3 | `POST /admin/agents/{version 2 id}/versions`, then `POST /admin/agents/{version 3 id}/publish` with activation | version 3 `PUBLISHED`, active, 1000; version 1 `PUBLISHED`, not active; compiled-config difference to version 1 is the interval only (plus the `requiredVariables` key seen in E1) |
| 4 | The held session still shows 500; a new one shows version 3 and 1000 | AC-4 |
| 5 | Load at 1000 ms (§12.5) | AC-5, AC-6 |
| 6 | Read the agent rows per tenant again | AC-7 |
| 7 | Seed change and test, gates, commit locally. The push is the owner's call: a push to `dev-2.3` rebuilds every image and restarts the dev model pods, and the seed change by itself changes nothing on dev (create-only) | stage ② and ③ output in this README |

**Revert:** `POST /admin/agents/{version 1 id}/activate`, then deprecate version 3; verify as in E1 (row read back, new session resolves 500, short run at about 1.6 requests per session-second). The seed change is reverted with its commit.

**What stays behind on dev:** version rows only. After rollout: version 1 (published, inactive), version 2 (deprecated, from E1), version 3 (active). After a revert: version 3 deprecated as well. Published versions are never edited or removed by this plan.

**Production (note only).** Before the production pool is sized, the encoder batch budget should be measured on that card (§9 Q9). Production has its own database and the seed will not alter an existing row there. If the agent exists in production's Global tenant, the same three API calls apply, by whoever operates production; if it does not, the seed creates it with 1000 on first seeding. Whether production serves the vLLM pool at all is outside this ticket.

### 12.5 Proof

Same driver, audio, agent and heat guard as E1 (stop at 88 °C twice in a row, each step from 50 °C or below, about 100 s per step, at most 16 sessions).

| Cell | 500 ms (before) | 1000 ms (after) |
|---|---|---|
| 8 sessions | 2 runs | 2 runs |
| 10 sessions | 2 runs | 2 runs |
| 11 sessions | 2 runs | 2 runs |
| 12 sessions | 2 runs | 2 runs |

16 steps, about 6 to 7 minutes each with cooling: roughly two hours of GPU 0 on dev, no other GPU work at the same time. Recorded per step, as in §11: sessions started and lost, final and partial latency p50 and p95, engine requests per second and per session-second, engine request p95, cancelled requests, finals by reason, GPU utilisation and peak temperature, refusals. A step in which a session's audio arrives late (the U-1 pattern: the preprocessor clock behind wall time while ingest lag stays under 0.5 s) is repeated once and both results are kept.

### 12.6 Gates

| Stage | Runs |
|---|---|
| ① | the edited test file |
| ② | `pnpm exec dotenv -e .env.test -- vitest related packages/database/src/prisma/db_main/seed/25-agents.ts --run`; `typecheck` and `lint` of `packages/database`; `apps/stt/tests/integration/test_seed_geometry_parity.py` once |
| ③ | `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `gen:*:check`. No e2e, no migration, no Python service suite (no Python source changes) |

### 12.7 Open questions for the owner

| # | Question | Recommended answer |
|---|---|---|
| P1-Q1 | Which rows? | Only Global `realtime-transcription-vllm` (live row and seed). No customer tenant holds it, so there is no tenant list to choose |
| P1-Q2 | Is a tentative-text refresh of about 1.5 s per session (1.1 s today under the same load) acceptable to clinicians, and which final-text bar decides AC-6? | Yes. **One bar for the whole ticket: final p95 at most 1.0 s** (the same as §9 Q2 and AC-5). The bar decides the capacity number: at 1.0 s today's capacity is 6 to 7 sessions and becomes 8 to 9 with 1000 ms; at 1.4 s it is 8 and becomes about 10. An earlier version of this row recommended 1.4 s while §9 Q2 said 1.0 s; that inconsistency was pointed out by the coordinating session and is removed here |
| P1-Q3 | 1000 ms or another value? | 1000. It is the only value measured. 1500 is inferred to give about 13 sessions and would need its own run before being chosen |
| P1-Q4 | The deprecated version 2 in Global: reuse or leave? | Branch the new version from it and leave it deprecated as the record of E1. It cannot be re-activated (a deprecated version must be branched) |
| P1-Q5 | Should the agent stay playground-only, or be promoted to SYSTEM so tenants receive it? | Stay playground-only in this change. Promotion is a product decision about offering the vLLM engine to tenants and belongs in its own ticket |
| P1-Q6 | May the proof use GPU 0 on dev for about two hours? | Yes, at a time when no other session needs the card |
| P1-Q7 | Should the seed change be pushed by itself? | No: keep it local until the next real push, since a push restarts the dev model pods and the seed change does nothing on dev |

## 13. Best practices and the change set that follows from them (2026-11-11)

**Owner instruction, given in this session on 2026-11-11:** "best practices for vLLM to serve whisper family models first. for other inference tasks, we will discuss later in another ticket. for the rest, make sure we have recommended best practices to be followed. make sure all findings, experiment results are captured and documented in detail, then you can align and collaborate closely with sub-agents or sub-sessions using appropriate model-effort tier to start making changes. keep in mind, always discuss with the master session if there is any."

How it is read here: (1) write the standard for Whisper-family models on vLLM, and recommended practices for the rest of the realtime path; (2) other inference tasks on vLLM are out of scope; (3) changes may start, in lanes with a fitting model tier, after the change set is aligned with the session that owns TASK-1174 (the "master session"). Open points go to that session, not around it.

### 13.1 The standard

[`docs/architecture/vllm-whisper-serving.md`](../../architecture/vllm-whisper-serving.md) (moved there on 2026-11-11, decision D-8; a pointer file remains in this folder): 45 practices for vLLM and Whisper (W-1 to W-42, with W-4b, W-11b and W-37b) and 8 for the rest of the path (R-1 to R-8). Each has its reason, its evidence (measured here, read from HOPE code, read from the installed vLLM 0.33.0 sources, or an external source) and HOPE's standing. External research was done by a research agent on the mid tier; every vLLM fact the standard depends on was then re-read in the sources installed in the dev pool pod.

Standing of the 53 practices: 27 met, 12 partly met, 14 gaps (W-4 rewritten twice on 2026-11-11, last after the spike in §5.1; W-4b added).

### 13.2 Gaps and the change that closes each

| Practice | Gap | Change | Kind | Lane |
|---|---|---|---|---|
| W-19, W-28 | vLLM agent refreshes partials every 500 ms | 1000 ms in the seed spec and on the live dev row | seed + content row | A (plan §12) |
| W-4 | the encoder batches one audio per step; measured on dev: lifting it gives no gain (§5.1) | none on dev. On a larger card: measure first (§9 Q9); a model-row field only if it gains | measurement on the target card | not in the first wave |
| W-4b | the session can switch to whisper.cpp through the platform default although the agent declares no fallback (§3.1) | owner decision: keep the platform default as a safety net, or let an agent opt out | decision first | not in the first wave |
| W-13 | no priority for finals in the engine | the pool reads a decode kind per request and passes a priority to `AsyncLLM.generate`; the engine's scheduling policy comes from the model row | code in `apps/vllm`; enabling it rebuilds the engine | B |
| W-33 | no audio-seconds series, no partial or final split | new counters on the pool: audio seconds and requests by decode kind | code in `apps/vllm` | B |
| W-16 | no server-side request timeout | a bound from configuration | code in `apps/vllm` | B |
| W-18, W-22 | partials compete with finals; no per-pool bound | the vLLM adapter keeps a bounded number in flight per pool with slots reserved for finals; a partial is skipped when no partial slot is free; a counter for skipped partials | code in `apps/stt` | C |
| W-35 | no span for the speech service's engine call | a span around the call | code in `apps/stt` | C |
| W-36 | late audio is invisible | a stream-clock lag series in the speech service | code in `apps/stt` | C |
| W-23 | `beamSize` and `wordTimestamps` shown as served on vLLM | mark them `unsupported:vllm` in the resolved spec, as for whisper.cpp | code in `packages/applications`, contract fixture | D |
| W-30, R-4 | session limit is a literal tied to a GPU name | the default comes from the platform setting, sized from §6 | code in `apps/stt` + a setting | E, later |
| W-14 | in-flight limit far above the knee | lower `vllm.pools` `inflightFactor` or the row's `maxNumSeqs` | dev configuration, after C | F, later, needs approval |
| W-10 | no final decode window on the vLLM row | measure 7 s against 30 s finals for accuracy, then set the row | accuracy run + configuration | G, later |
| W-9 | no shorter-context variant | spike on the GPU host, accuracy run, new model row | model variant | H, needs approval to load a model |
| W-11b | processor cache left at its default | set it to 0 with the next engine rebuild, after a memory reading | engine argument | with B's rollout |
| W-5, W-34 | dashboards speak of saturation and streams; no power-cap or clock panel | panels and wording in the deployment repo | deployment repo | I, with the master session |
| W-3, W-32 | no reading on the production card; no sustained run | E3 and a production run | tests | owner |
| W-39 | speech service logs at debug level on dev | find the cause, set informational level | configuration | J, small |
| W-1, W-29 | the scaling standard counts streams | hand the wording to the master session for `docs/inference-scaling.md` | docs | with the master session |

### 13.3 Proposed lanes for the first wave

Worktrees off `dev-2.3`, one writer per file, lanes stop at gate ②, one gate ③ after the merge. Tier per `.claude/rules/14-multi-agent-worktrees.md` §1.

| Lane | Content | Files it owns | Agent, tier, effort | Why that tier |
|---|---|---|---|---|
| A | Plan §12: seed spec and its test | `packages/database/src/prisma/db_main/seed/25-agents.ts`, `seed/__tests__/task-1021-vllm-seed.test.ts` | `hope-lane`, mid tier, low | two files, exact instructions |
| B | Pool: decode kind and priority, counters, request timeout | `apps/vllm/src/hope_vllm/api/endpoints/openai_transcriptions.py`, `engine/base.py`, `engine/vllm_backend.py`, `core/metrics.py`, `spec.py`, their tests, `apps/vllm/README.md` | `hope-lane-deep`, top tier, medium | route contract and engine behaviour |
| C | Speech service: finals first, bounded in-flight, skipped-partial counter, span, stream-clock lag | `apps/stt/src/stt/streaming/vllm_asr.py`, `streaming/session_manager.py` (partial dispatch only), `core/metrics.py`, `models/vllm_loader.py`, their tests | `hope-lane-deep`, top tier, high | the streaming loop is the riskiest code in the path |
| D | Resolved spec says what vLLM does not do | `packages/applications/src/services/stt/agent-resolver/build-resolved-asr-spec.ts`, its tests, `tests/contracts/resolved-asr-spec.fixture.json`, `apps/stt/src/stt/pipeline/spec.py` only if the mirror needs it | `hope-lane`, mid tier, medium | one function, one fixture |
| Review | correctness and security lenses on the merged wave | read-only | `hope-reviewer`, top tier, high | the verdict we act on |

**Contract frozen before B and C start** (an addition to the pool's route contract C-3; extended on 2026-11-11 with the conditions of the coordinating session, marked "new")

| Item | Value |
|---|---|
| Request header | `X-Hope-Decode-Kind`: `partial`, `final` or `batch` (amended after review, 2026-11-11: `batch` marks the windows of a file transcription, so they are not counted as live finals). Absent or any other value is treated as `final`. Sent only by the platform's own vLLM adapter; a tenant's own endpoint never receives it. The header is unauthenticated: it is for observation, never for metering or billing, and a later priority policy must not trust it without an authenticated caller identity |
| Priority | `final` 0, `partial` 10 (the engine serves the lower value first). **Not built in this wave** (see the next row); lane B only records the kind |
| Scheduling policy | serving spec `engine.schedulingPolicy`: `fcfs` (default, also when absent) or `priority`, from the model row. Never an environment variable. **Moved to a later lane (B2)**: the serving spec is a cross-language contract (`apps/vllm/src/hope_vllm/spec.py:50-68` forbids unknown fields; the gateway writes it), the policy cannot be switched on before the preemption check and the owner's approval anyway, and keeping lane B inside `apps/vllm` keeps it additive |
| Before the priority policy is ever enabled (new) | check what vLLM does to a preempted Whisper request (a re-encode would waste a full pass) and measure it; enabling it rebuilds the engine, which needs the owner's approval naming the model |
| Existing pool series (new) | no change of name or labels to `hope_vllm_request_seconds{route,kind}`, `hope_vllm_requests_total`, `hope_vllm_inflight`, `hope_vllm_inflight_limit`, `hope_vllm_queue_depth`; `kind="asr"` stays for partials and finals alike. Lane B does not touch `engine/pool.py`; `test_inflight_limit_metric_task1174.py` (16 tests) stays green |
| New pool series | `hope_vllm_decode_requests_total{model,decode,status}`, `hope_vllm_audio_seconds_total{model,decode}` and (new) `hope_vllm_decode_request_seconds{model,decode}` with its own buckets (0.05, 0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 5.0, 7.5, 10, 15, 30, 60 s: the 1.0 s final-text bar and the 1.5 s refresh bar are boundaries; asked by TASK-1174 on 2026-11-11, before the first push); `decode` = `partial`, `final`, `batch`. The last one lets the live final's latency be read by itself |
| Server-side timeout (new detail) | from the pool's configuration entry (`vllm.pools`), field `requestTimeoutS`; absent = no timeout, which is today's behaviour. On expiry the decode is aborted in the engine, the lease is released, and the route answers **504** with error code `decode_timeout`. The speech service does not retry a 504; it counts as one failed call. **Moved to lane B2** as well: `vllm.pools` is validated on both sides against `tests/contracts/vllm-default-pools.fixture.json` and by the gateway's setting descriptor |
| New speech-service series | `stt_streaming_partials_skipped_total{pool,reason}` with `reason` = `no_slot` (not sent) or `retry_no_slot` (sent once, refused by the pool, no room on the retry); `stt_vllm_slot_wait_seconds{pool,decode}` (histogram), sampled once per attempt and per window after the slot is taken, so its count is not a number of decodes and a wait ended by cancellation is not recorded; `pool` is the pool Service name taken from the connection's host (for example `hope-vllm-asr`), never a URL. `stt_streaming_stream_clock_lag_seconds` (histogram) comes with lane C2 |
| Caller limits | per pool, from the connection entry: `max_concurrent` (exists; a value below one slot now means unbounded instead of a pool that never admits) and a new `reserved_for_finals`. Unset = unbounded, today's behaviour. The bound is per speech-service process and event loop, so it multiplies with replicas, and the batch worker is a separate process with its own bound. While a final waits for a slot every partial on that process and pool is skipped: tentative text pauses until the queue of finals clears. `batch` is admitted like a final for now |
| Rule for switching the caller limits on (new) | `max_concurrent` and `reserved_for_finals` are not set on any environment's connection before the TASK-1174 rules read `stt_streaming_partials_skipped_total` and `stt_vllm_slot_wait_seconds`. A bound in the speech service moves overload out of the engine: engine latency and engine queue, the inputs of the scale signal and the capacity alert, would stay low at capacity while partials are skipped. Merging the code changes no signal; the rule change belongs to TASK-1174, in the deployment repo, after these series exist |

**Wave status (2026-11-11).** A and B started on the coordinating session's go-ahead. C and D wait for the answer of the session working on inference providers about files in flight (`session_manager.py`, `vllm_asr.py`, `build-resolved-asr-spec.ts`). Lane B was narrowed before it started: it records the decode kind and adds the three new pool series, inside `apps/vllm` only (`api/endpoints/openai_transcriptions.py`, `core/metrics.py`, a new test file, `apps/vllm/README.md`). It changes no contract that another language reads. Because of that it runs on the mid tier (`hope-lane`), not the top tier first planned; the priority policy and the timeout wait for lane B2, which crosses into the gateway.

Tier and risk flags of the wave: **Major** (crosses `apps/vllm`, `apps/stt` and `packages`; internal route contract; a spec contract fixture). Gates: stage ③ over changed packages and dependents, `pnpm stt:test`, `pnpm vllm:test`, the contract tests; no migration, no e2e route change.

**What the wave does not do by itself.** Nothing changes on dev until images are built and rolled, which needs a push (it restarts the dev model pods) and, for the priority policy and the processor cache, an engine rebuild (a model reload). Both are the owner's call. The live part of lane A is a dev write of its own (§12.4).

### 13.4 Alignment with the master session (answered 2026-11-11)

| # | Point | Answer |
|---|---|---|
| Q-B1 | Home of the standard | `docs/architecture/vllm-whisper-serving.md` once the owner accepts the standard. The pointer line in `.claude/rules/06-python-services.md` edits a project instruction file and needs the owner's explicit yes, given in this session. **Open with the owner** |
| Q-B2 | Files of the other session | The shared checkout is clean and no worktree holds unmerged work on this ticket's files. The providers session was asked whether it has work in flight or planned on them; its answer is forwarded when it comes. C and D wait for it |
| Q-B3 | Size of the wave | A and B now; C and D on the answer "none"; a named file makes that lane wait |
| Q-B4 | Lane A on the recommended answers | The coordinating session cannot approve for the owner. Its advice: build the seed change and test locally (reversible, unpushed), record that it rests on the recommended answers (§12), fix the bar inconsistency (done) and say that the agent is playground-only (done). The live dev row and the proof wait for the owner. **Open with the owner** |
| Q-B5 | Metrics | New series only, with the conditions now in the contract (§13.3). Wording and panels for W-1, W-29, W-5 and W-34 are taken into TASK-1174 |
| Q-B6 | Merge | Target `dev-2.3`, to be stated to the owner by this session (rule 14 §5). Worktrees are made by hand from the current tip with the merge-base checked. The coordinating session is told before a merge in the primary checkout. Known noise at gate ③: `test_bench_concurrency.py` (wall-clock) and `vllm:format:check` on the untouched `apps/vllm/scripts/bench_correctness.py`. **Open with the owner** |
| Q-B7 | Ticket number | Not the coordinating session's to confirm; no other TASK-1176 exists. **Open with the owner** |
| Q-B8 | Encoder batch budget | Settled by the spike: not built (§5.1) |

### 13.5 First wave: lanes A and B built (2026-11-11), not merged

Both lanes ran in hand-made worktrees cut from `dev-2.3` at `7b5b9393d` (merge-base equal to the tip, checked by each lane before its first commit) and stopped at gate ②. The orchestrating session read both diffs and re-ran the tests itself.

| | Lane A | Lane B |
|---|---|---|
| Branch, head | `task-1176-a-seed`, `38bd855c4` | `task-1176-b-vllm`, `7fe0ede2b` (first commit `d411293cc`, then the `batch` kind after review) |
| Worktree | `../hope-v2-task-1176-a` | `../hope-v2-task-1176-b` |
| Agent, tier, effort | `hope-lane`, mid tier, low | `hope-lane`, mid tier, medium (planned on the top tier; lowered when the lane was narrowed to additive work inside one service) |
| Files | `packages/database/src/prisma/db_main/seed/25-agents.ts` (+7 -3), `seed/__tests__/task-1021-vllm-seed.test.ts` (+22) | `apps/vllm/src/hope_vllm/api/endpoints/openai_transcriptions.py` (+27 -3), `core/metrics.py` (+19), new `tests/unit/test_decode_kind_task1176.py` (+120), `apps/vllm/README.md` (+11) |
| What it does | the vLLM agent's seed spec is `ASR_PARAMETERS` with only `streaming.partialIntervalMs` 1000; `ASR_PARAMETERS` and the other agents stay at 500 | the route reads `X-Hope-Decode-Kind` (`partial`, anything else is `final`) and records it in three new series; no existing series, no engine call and no response changes |
| RED first | 2 failed, 20 passed: `"partialIntervalMs": 1000` expected, 500 received | 10 failed, 2 passed: `module 'hope_vllm.core.metrics' has no attribute 'DECODE_REQUESTS_TOTAL'` |
| GREEN | 22 passed (the lane); 26 passed with `task-994-asr-agent-prompt.test.ts` (re-run by the orchestrator) | 12 passed (the lane) |
| Gate ② | `vitest related 25-agents.ts`: 843 tests passed in 35 files; `typecheck` clean; `lint` 0 errors (77 warnings, none in the two files); `test_seed_geometry_parity.py` 5 passed, 1 skipped, the same before and after | `pytest apps/vllm/src/hope_vllm/tests/unit`: 507 passed (re-run by the orchestrator: 507 passed in 14.7 s), including the 16 tests of `test_inflight_limit_metric_task1174.py`; `ruff` clean; `mypy` clean (36 files) |
| NOT RUN | 7 related test files could not be collected in the worktree (no build output of `@arcaai/workflow-contract` and `@arcaai/json-schema-subset` there): `task-1006-transcript-ingress`, `task-1020-same-day-return`, `task-1036-workflow-seeds-data-contract`, `task-1140-uat-agents-workflows`, `task-930-reference-set-workflows`, `task-930-workflow-seeds`, `task-951-arcaai-two-schemas`. They run at gate ③ in the primary checkout after the merge | nothing |
| Known noise | - | `black --check` fails on the untouched `apps/vllm/scripts/bench_correctness.py` (the lane's own files pass) |

Where the new pool series are observed: all three in the `finally` of `create_transcription` (`openai_transcriptions.py`, about lines 273 to 287 on the lane branch), beside the existing counters and with the same `model` and `status` values; audio seconds only for a 200. A request refused before the model is resolved is counted under `model="unresolved"`, the value the existing counter already uses.

**Second half of the wave (2026-11-11): lanes C and D started** after the coordinating session reported the collision check clear (the providers session answered "None"). Worktrees `../hope-v2-task-1176-c` (`task-1176-c-stt`) and `../hope-v2-task-1176-d` (`task-1176-d-spec`), cut from `dev-2.3` at `b9bb14e21`. Both were scoped again from the code before they started:

| Lane | Scope as started | What moved out, and why |
|---|---|---|
| C, `hope-lane-deep`, top tier, high effort | The vLLM adapter sends `X-Hope-Decode-Kind`; a per-pool bound with slots reserved for finals (unset = today's behaviour); a skipped partial is not an engine failure; the two new series with the `pool` label. Files: `apps/stt/src/stt/streaming/vllm_asr.py`, `models/vllm_loader.py`, `streaming/inference.py` (passing the kind only), `streaming/session_manager.py` (partial dispatch only), `core/metrics.py`, new tests, `apps/stt/README.md` | The span around the engine call and the stream-clock lag series become lane C2 after the merge: they touch the per-frame path of `session_manager.py`, and one file gets one writer at a time. The gateway side of `reserved_for_finals` is a later lane and is **Major**: `max_concurrent` comes from the column `AiProviderConnection.maxConcurrent` (`packages/applications/src/services/ai-provider-connection/ai-provider-connection.service.ts:1540`), so the new limit needs a schema decision |
| D, `hope-lane`, mid tier, medium effort | A `vllm` entry in `UNSUPPORTED_DECODE_KNOBS` (`packages/types/src/asr-spec.ts:334`), decided knob by knob from the adapter and the route; tests in `packages/types` and in the builder's test file | The stamp is driven by that table, so `build-resolved-asr-spec.ts` itself does not change. `wordTimestamps` is covered only if it is a knob the table already knows (it is, for two cloud engines) |

**Lanes C and D built (2026-11-11), not merged.** Read and re-run by the orchestrating session as for A and B.

| | Lane C | Lane D |
|---|---|---|
| Branch, head | `task-1176-c-stt`, `2238e9551` (three commits: `60299b96f`, the latency-sample fix `4619f8504`, the review follow-ups) | `task-1176-d-spec`, `a97df78e2` |
| Worktree | `../hope-v2-task-1176-c` | `../hope-v2-task-1176-d` |
| Files | `apps/stt/src/stt/streaming/vllm_asr.py`, `models/vllm_loader.py`, `streaming/inference.py`, `core/metrics.py`, three new test files (`tests/unit/test_task1176_vllm_finals_first.py`, `test_task1176_vllm_loader_reserved.py`, `tests/unit/streaming/test_task1176_partial_skip.py`), `apps/stt/README.md`; about +1,260 lines, of which about 950 are tests. `session_manager.py` was not touched | `packages/types/src/asr-spec.ts` (+29), new `packages/types/src/__tests__/asr-spec.unsupported-knobs-vllm.task1176.test.ts`, one case added to the builder's test file |
| What it does | Every vLLM request carries `X-Hope-Decode-Kind`. With `max_concurrent` set on the pool's connection, partials may hold at most `max_concurrent` minus `reserved_for_finals` slots and are skipped when there is no room right now; finals wait for the next slot in arrival order. With `max_concurrent` unset nothing is bounded or skipped, as today. Two new series with the `pool` label | The resolved spec stamps `unsupported:vllm` on ten decode knobs the vLLM route has no field for: `beamSize`, `wordTimestamps`, `compressionRatioThreshold`, `noRepeatNgramSize`, `conditionOnPrevTokens`, `entropyThreshold`, `singleSegment`, `suppressBlank`, `suppressNonSpeechTokens`, `audioCtx`. Values still travel; only the provenance changes |
| Design choices of the lane | The kind travels as a context variable set around the engine call (`inference.py`), because the vLLM callable is built in `session_manager.py` with a fixed signature. A skip is a dedicated exception, `PartialSkipped`, that is neither a cloud nor a model error; `process_partial` turns it into an empty partial, so nothing is published for that tick | `temperature`, `initialPrompt`, `prevTextContextWords` and `maxTokens` are deliberately not listed: the route or the decode request has a field for each, so they are wiring gaps, not engine gaps (the table's own rule) |
| RED first | collection error and 16 failed (`'VllmAsrConfig' object has no attribute 'reserved_for_finals'`, `KeyError: 'X-Hope-Decode-Kind'`, ...); for the fix: `assert 1.0 == 0.0` on the latency sample count | types test 11 failed, 5 passed; builder test `expected 'agent' to be 'unsupported:vllm'` |
| GREEN | 47 passed in the three new files | types test 16 passed |
| Gate ② | full `apps/stt/tests/unit`: 4,713 passed (re-run by the orchestrator: 4,713 passed in 58.7 s); `ruff` clean; `black` clean on the lane's files | `vitest related packages/types/src/asr-spec.ts`: 71 passed in 5 files; `typecheck` of `@arcaai/types` clean |
| NOT RUN or not green here | - | The builder test stays RED in the worktree for a known reason: `packages/applications` resolves `@arcaai/types` through the primary checkout's built output, which does not contain the change. It must go green at gate ③ after the merge and a build. `@arcaai/types` has no `lint` script |
| Known noise | `mypy` reports 1 error, `apps/stt/src/stt/streaming/_runtime.py:258`, which the primary checkout reports too; `black --check` on the whole service flags 41 files the lane did not write | - |

Found during review of lane C by the orchestrating session and fixed in the lane (`4619f8504`): a skipped partial added a near-zero sample to `model_inference_latency_seconds`, which would have made that series read better exactly when the pool is overloaded. `track_model_inference` now takes the exception types that mean "no inference ran" and records no latency for them.

Checked for lane C: the `pool` label can only come from a platform-written address. `stt/vllm` is a platform-managed provider and a tenant row for it is refused (`packages/applications/src/services/ai-provider-connection/constants.ts:170-176`). The tenant's own endpoint path (`openai_compatible_asr.py`) builds its own headers and does not receive the new header.

Follow-ups reported by the lanes, not fixed:

| # | Follow-up | Where |
|---|---|---|
| F-1 | The vLLM adapter always sends `temperature` 0, so an agent's `temperature` never reaches a route that accepts it | `apps/stt/src/stt/streaming/vllm_asr.py`, the form fields |
| F-2 | The gateway does not forward `reserved_for_finals`; nothing sets it today, which is the intended default (the gateway side is the later, Major lane) | `ai-provider-connection.service.ts:1540` |
| F-3 | More decode knobs may have no path on vLLM and were not audited: `logprobThreshold`, `noSpeechThreshold`, `hotwords`, `bestOf`, `suppressTokens` | `packages/types/src/asr-spec.ts` |
| F-4 | The independent review of the four branches is recorded in §13.6 | - |

**Lane D against the shared contract (checked 2026-11-11 at the coordinating session's request).** `packages/types` has dependents, so gate ③ must run them (`--filter=...[<base>]`), not only the package. The two things that must stay in step with the table do: the Python mirror takes any `unsupported:<library>` value by pattern and has no copy of the table (`apps/stt/src/stt/pipeline/spec.py:132-134`), and no case in `tests/contracts/resolved-asr-spec.fixture.json` sets one of the ten knobs on a vLLM chain (its vLLM case has `beamSize` null and only `temperature` in `sources`), so the fixture needs no change. The file itself was clear of other work (last change `a6c956e95`, TASK-1151).

**Not done yet, in order:**

| Step | Waits for |
|---|---|
| ~~Merge A, B, C and D into `dev-2.3`, then gate ③~~ | done, §13.7 |
| Lane C2 (span around the engine call, stream-clock lag series) | lane C merged |
| Lane B2 (priority policy, server-side timeout) | lanes B and D merged; the preemption check; owner approval for the engine rebuild |
| Live dev row of plan §12 and the load proof | the owner's answers to §12.7 |
| Any effect on dev | a push (it restarts the dev model pods), the owner's call |

### 13.6 Independent review of the four branches (2026-11-11, before the merge)

Two read-only reviewers on the top tier, one lens each: correctness (high effort; it ran the lanes' tests and a probe of its own) and security, tenancy and PHI (medium effort). **No blocker in any lane.** The correctness reviewer confirmed on the environment's Python 3.11.15 that the limiter cannot leak a slot or admit a partial ahead of a waiting final, that an unset `max_concurrent` leaves every path as before except the new header and the slot-wait sample, and that a final can never be skipped. The security reviewer confirmed that no platform header reaches a tenant's own endpoint, that no label can be minted from caller input, and that no new log line carries text, audio or identifiers above debug level.

| # | Finding | Lane | Decision |
|---|---|---|---|
| RV-1 | A partial that was sent, got a 429 and found no room on its retry was counted as "not sent" | C | **Fixed** (`2238e9551`): its own reason `retry_no_slot`; wording corrected everywhere; test added |
| RV-2 | `max_concurrent` 0.5 became a zero-slot pool in which finals wait for ever (older than this lane) | C | **Fixed**: a value below one slot means unbounded, with a warning |
| RV-3 | Two test assertions could not fail (partials never feed the engine-switch controller) | C | **Fixed**: removed; the real guards are named in the test |
| RV-4 | Batch windows were labelled `final`, so the "final" latency and slot-wait series mixed file transcription with live finals | B, C | **Fixed**: third kind `batch` on both sides (`7fe0ede2b`, `2238e9551`); the batch call site passes it |
| RV-5 | The slot-wait histogram is per attempt and per window, and does not record waits ended by cancellation | C | **Documented** in the contract, the code and the service README; the TASK-1174 session is told, because its rules will read the series |
| RV-6 | While a final waits, all partials on that process and pool are skipped, whatever `reserved_for_finals` says | C | **By design** (finals first); documented |
| RV-7 | A partial split into several windows would count one skip per window and send one window anyway | C | **Not reachable today** (partials go out as one window); documented |
| RV-8 | Two live configurations for one pool that disagree on `max_concurrent` rebuild the limiter on each call (older than this lane) | C | **Recorded**; arises only while old and new sessions overlap after a connection edit |
| RV-9 | The decode kind comes from an unauthenticated header, so nothing that meters, bills or prioritises may trust it as it is | B | **Contract amended** (observation only); a condition for lane B2 |
| RV-10 | The bound is per pool and process, not per tenant: one tenant's many sessions can use the whole partial share, and a large file transcription in the same process would queue as finals | C | **Recorded as a condition** for switching the limits on: batch needs its own slots or the lowest priority first (lane B2), and fairness between tenants is an open design point. No effect today: no environment sets the limits, and the batch worker is its own process |
| RV-11 | The `wordTimestamps` entry of the `vllm` list never fires: the builder gives that flag no provenance key | D | **Open**: standard W-23 is closed for `beamSize` and the other eight knobs, not for word timestamps. Needs a small builder change (a later lane) |
| RV-12 | `temperature` is not listed although the adapter always sends 0 | D | **Kept** as decided by the lane (a wiring gap, follow-up F-1) |
| RV-13 | `stt.vllm.model_bound` logs the pool's address at info level; credentials inside a platform URL would be printed (older than this lane) | C | **Recorded**; platform-written value, no change made |

Gates after the follow-ups, re-run by the orchestrating session: `apps/stt/tests/unit` 4,732 passed; `apps/vllm/src/hope_vllm/tests/unit` 509 passed; `ruff` clean on both; `mypy` clean on `apps/vllm` and the one known error on `apps/stt`.

Tier note: lane C and the correctness review ran on the top tier at high effort because the streaming loop is where a mistake costs most; they produced the only defects found (one by the orchestrator, four by the reviewer). Lanes A, B and D ran on the mid tier and needed no rework beyond the contract amendment.

### 13.7 Merge and gate ③ (2026-11-11)

**Approval.** The owner answered "Yes, merge locally" in this session to the question "Merge the four lanes into dev-2.3 locally (no push) and run gate 3?". Target branch `dev-2.3`; nothing pushed. The coordinating session was told before the merge and after it.

**Merge.** Four merge commits on `dev-2.3`, on top of `f2e1d0f70`, no conflicts (the lanes share no file): `2d1417040` (lane a), `6f0475c4c` (lane b), `9014262a1` (lane c), `abb60d0d3` (lane d). 18 files, +1,722 -34.

**Gate ③, run once on `abb60d0d3`.**

| Check | Command | Result |
|---|---|---|
| Orchestrator gate, changed scope | `GATE_BASE=f2e1d0f70 scripts/gate.sh --changed --keep-going` | `ruff` ok, `api-typecheck` ok (31 s), `lint` ok (61 s), `api-artifacts` ok (87 s; no committed artifact changed), `api-checks` ok, `ts-unit` ok (47 files, 1,162 tests), `db-test` **1 test failed** of 2,789 (see below) |
| Changed packages and every dependent | `pnpm turbo run build lint typecheck test --filter='...[f2e1d0f70]' --continue` | 41 of 43 tasks successful in 11 min 29 s; every `build`, `lint` and `typecheck` green. Tests: `@arcaai/types` 353 passed, `utils` 169, `vox-node` 995, `domains` 2,329, `vox` 3,627, `api` 6,112, `applications` 25,477; `database` 2,788 of 2,789; `admin-console` 7,192 of 7,195 (see below) |
| Lane D's builder test, now against the rebuilt types package | `vitest run …/build-resolved-asr-spec.test.ts …/asr-spec.unsupported-knobs-vllm.task1176.test.ts` | 122 passed. The test that stayed RED in the worktree is green |
| Lane A's seven files that could not run in the worktree, with the two seed tests | `vitest run` on the nine files | 173 passed |
| Speech service | `pytest apps/stt/tests/unit` | 4,732 passed |
| Pool | `pytest apps/vllm/src/hope_vllm/tests` | 509 passed |
| Python lint and types | `ruff check` on both services; `mypy` on both | `ruff` clean; `mypy` clean on `apps/vllm`; on `apps/stt` the one error that `dev-2.3` had before (`_runtime.py:258`) |

**Failures, both examined, neither caused by this ticket.**

| Failure | Reading | Evidence |
|---|---|---|
| `packages/database/.../seed/__tests__/config-plane-seed.test.ts` › "enables the built-in-local llm rows, the in-process TTS engine and the weight-fetch plane Day-1": the test expects `deployment:gitlab` among the enabled SYSTEM connections and the seed no longer enables it | An outdated expectation left by TASK-1165 (`6ff46fa91`, "GitLab connection ships empty"). It fails locally since that commit, which is already on `origin/dev-2.3` (`bd13c9967`); the last pipeline (#1659) built and promoted with it present, so CI either does not run this test or does not gate on it. Whether a push would be blocked by it is therefore not established. Not touched here: the fix belongs to TASK-1165 | The same test fails in the same way on the branch `task-1176-d-spec`, which has none of this ticket's seed changes; reproduced by the coordinating session on `abb60d0d3` (1 of 30, line 190) |
| `apps/admin-console`: three tests in `connection-models-editor.limit.test.tsx`, `add-endpoint-wizard.test.tsx` and `settings-registry-screen.test.tsx` failed inside the 43-task parallel run | Timing under machine load: each took 5 to 16 s there | The three files pass alone on the same tree: 73 passed |

Evidence: `evidence/2026-11-11-gate3-orchestrator-gate.txt` (the gate's step table) and `evidence/2026-11-11-gate3-turbo-dependents-summary.txt` (task and test totals of the dependents run).

**NOT RUN:** end-to-end API tests (no route or authorisation change), integration tests (no integration code), `packages/ui` tests (excluded by owner directive), anything on the dev cluster.

**After the merge.** The four worktrees and their branches are removed (merged, nothing left in them). Nothing on dev has changed: the code reaches dev only with a push, which restarts the dev model pods and is the owner's call. With it, and with no limit set anywhere, the only visible effects are the new header and the new metric series; the seed change affects fresh environments only.

## 14. Pending decisions, with the recommended practice for each (2026-11-11, for the owner's review)

Requested by the owner: "for those pending, suggest best practice and recommendations, then I'll review and make approval before moving further". Nothing below is started. Each row can be approved, changed or declined by its number.

### 14.1 Decisions

| # | Decision | Best practice | Recommendation | What approving sets in motion |
|---|---|---|---|---|
| D-1 | Ticket number | One number per ticket, confirmed by the owner before more work lands under it | Confirm TASK-1176 | The "proposed" marks are removed |
| D-2 | The service level that defines a usable session | State it as what the user sees, on the live path, and take capacity as the highest session count that meets it in two runs | Final text p95 at most 1.0 s after the audio it covers; tentative text refreshed at least every 1.5 s. One bar for the whole ticket | Capacity is restated against it: 6 to 7 sessions today, 8 to 9 expected with 1000 ms |
| D-3 | Push of the merged first wave to `dev-2.3` | Push once, with everything that is ready, at a time when nobody is testing on dev; run the pipeline's own validate commands for every Python service locally first; check the result on dev afterwards | Approve one push, after D-4. Together with the local documentation commits of TASK-1174 | About 45 minutes of pipeline and a restart of the dev model pods. Afterwards a check that the new header and series are live and nothing else changed |
| D-4 | The seed test that fails since TASK-1165 (`config-plane-seed.test.ts`) | A known red test is fixed or its expectation corrected by the ticket that caused it, before more work is pushed over it | Have TASK-1165 correct the expectation (one line) before the push. If the owner prefers, push anyway: the last pipeline promoted with it present | A small change under TASK-1165, not by this ticket |
| D-5 | Plan §12: 1000 ms permanent on the vLLM agent (live dev row and load proof; the seed is already merged) | Change content by publishing a new version; prove a timing change with the same load before and after, twice per cell | Approve with the recommended answers of §12.7: only the Global playground agent, 1000 ms, branch from the deprecated version 2, stay playground-only, proof at 8, 10, 11, 12 sessions | One dev write (a new agent version, reversible by re-activating version 1) and about two hours of GPU 0 on dev |
| D-6 | The whisper.cpp fallback that the platform adds to the vLLM agent (§3.1) | Every engine a session can end up on is sized, loaded and tested, or it is switched off for that agent | For the playground agent: set `fallback.autoSwitch` to false in the same new version as D-5, which restores the seed's stated intent to measure one engine. Decide the safety net for tenants when the vLLM engine is offered to them | One more parameter in the D-5 version and in the seed spec |
| D-7 | Sustained capacity (experiment E3) | Size for the length of a real clinic session, not for a burst | Approve: hold 4 and then 6 sessions for up to 10 minutes each under the 88 °C guard, in the same GPU window as D-5 | About 25 minutes of GPU 0; no setting changes |
| D-8 | Home of the standard | One source of truth in the architecture docs, with a pointer where engineers and agents will meet it | Move it to `docs/architecture/vllm-whisper-serving.md`, leave a pointer in this folder, and add one line to `.claude/rules/06-python-services.md` | Two documentation edits; the second touches a project instruction file and needs an explicit yes |
| D-9 | Lane C2: a span around the engine call and a late-audio series in the speech service | Every hop is traceable; lateness of input is measured, not inferred (§11 U-1) | Approve. Standard tier, one lane, speech service only | A lane in a worktree, gate ②, review, local merge |
| D-10 | Lane D2: mark `wordTimestamps` as not served on vLLM and send the agent's `temperature` | The resolved spec says what the engine does not do; a setting the route accepts is wired, not ignored | Approve. Small, mid tier | A lane touching the spec builder, the contract fixture and the adapter |
| D-11 | Debug-level logging of the speech service on dev | Informational level in every served environment | Approve a look for the cause and the fix (expected: one environment value in the deployment repo) | A small deployment-repo change, or none if it is intentional |
| D-12 | Lane B2: finals priority in the engine, a server-side timeout, the gateway side of `reserved_for_finals`, separate treatment of batch | Design before build for anything that crosses services and the schema; switch a limit on only after its signal is watched | Approve the **design** only (a plan under this ticket, top tier). Recommended design points: `reservedForFinals` as a column beside `AiProviderConnection.maxConcurrent`; the timeout as `vllm.pools[*].requestTimeoutS`; batch on its own slots and the lowest priority; the decode kind trusted only behind the service token and never used for metering; the preemption check before the policy is enabled | A written plan with its own approval gate. No code, no migration yet |
| D-13 | Switching the caller limits on (dev first) | Choose limits from measurement, one change at a time, with a revert | Not yet. After D-12 is built and the TASK-1174 rules read the new series, run it as an experiment like E1: start with `max_concurrent` 8 and `reserved_for_finals` 2, measure 12 and 16 sessions, revert | Nothing now |
| D-14 | A model variant with a shorter encoder context (option 3) | A change that can alter text is accepted on an accuracy run per language before anything else | Approve a spike on the GPU host: a derived copy of `arcaai-whisper-large-ml-en-vllm` with a 15 s and a 10 s context, on GPU 0, under 10 GiB, removed afterwards; throughput by the direct bench and accuracy on the TASK-994 sets. In the same run, measure 7 s against 30 s final windows on the current model (standard W-10) | Loading a second copy of that model on GPU 0 for the spike: this is the approval naming the model. No dev pool change |
| D-15 | A second speech pool on GPU 1 (option 4) | Do not share a card between latency-sensitive workloads without measuring both | Not now. Revisit after D-13 and D-14; it is the cheapest lever only if the LLM is idle while clinicians speak | Nothing now |
| D-16 | The speech-service session limit of 20 (a literal tied to a GPU name) | A limit is configuration sized from measurement | Leave at 20 until capacity passes it; replace the literal by the platform setting inside lane B2 | Nothing now |
| D-17 | Production sizing | Numbers from one card do not carry to another | Before production is sized: the same live and direct runs on the production card, including the four-budget encoder run (§9 Q9) | A separate, owner-scheduled measurement |

### 14.2 Recommended order

| Step | Decisions | Risk | Needs |
|---|---|---|---|
| 1 | D-1, D-2, D-8 | none (documents) | a yes |
| 2 | D-4, then D-3 | dev model pods restart once | a yes for the push |
| 3 | D-5 with D-6, and D-7 in the same window | one reversible dev write; about 2.5 hours of GPU 0 | a yes naming the agent change |
| 4 | D-9, D-10, D-11 in parallel | low; local until the next push | a yes |
| 5 | D-12 design, then its own approval; D-13 after it | Major (schema, two services) | a yes for the design only |
| 6 | D-14 | a model copy on GPU 0 for the spike | a yes naming the model |
| 7 | D-17; D-15 and D-16 when their conditions are met | - | owner's schedule |

What the steps are expected to give on dev GPU 0, at the D-2 bar, from the measurements so far: 6 to 7 sessions today; 8 to 9 after step 3; finals that stay on time beyond that after steps 5 (how far is measured in D-13); a further factor of about 1.7 to 2.2 on the request budget if D-14 holds its accuracy. Only "today" and "after step 3 at 8 and 12 sessions" are measured.

### 14.3 Approval record (2026-11-11)

The owner, in this session, after reading §14: "approved all recommendations, please go ahead, you are allowed to align, collaborate and assign sub-sessions or agents using appropriate model-effort tier for maximizing parallel tasks".

Read as: every recommendation of §14.1 is approved as written, in the order of §14.2. In particular: D-1 the ticket number; D-2 the bar (final text p95 at most 1.0 s, tentative text at least every 1.5 s); D-3 one push to `dev-2.3` after D-4; D-5 and D-6 one new version of the agent `realtime-transcription-vllm` in the Global tenant (1000 ms, automatic failover off) and the load proof; D-7 the two holds under the heat guard; D-8 the move of the standard and the one pointer line in `.claude/rules/06-python-services.md`; D-9, D-10, D-11 the small lanes; D-12 the design only; D-14 a spike that loads a second, derived copy of `arcaai-whisper-large-ml-en-vllm` on GPU 0 of the GPU host and removes it afterwards. D-13, D-15, D-16 stay "not now", as recommended. D-4 is asked of the session that coordinates TASK-1165's family.

Capacity restated at the adopted bar: 6 to 7 sessions on dev today (§6).

### 14.4 Progress on the approved decisions

| # | State on 2026-11-11 | Evidence |
|---|---|---|
| D-1 | Done | header of this README |
| D-2 | Done | §6, §12.7 |
| D-8 | Done | the standard is `docs/architecture/vllm-whisper-serving.md`; a pointer file stays in this folder; one line added to `.claude/rules/06-python-services.md` under "Gateway Integration & Auth" |
| D-11 | Cause found, no change made here | The dev overlay of the deployment repo merges `DEBUG=true`, `LOG_LEVEL=debug`, `NODE_ENV=development` into the platform configuration of every service (`hope-v2-deployment/deployment/k8s/overlays/dev/kustomization.yaml:76543-76545`; the base has `LOG_LEVEL=info`). It is deliberate and platform-wide, so it is not "one wrong value". Narrow option, handed to the TASK-1174 session for its next deployment-repo change: `STT_LOG_LEVEL=info` for the speech service on dev (the logging package reads the service's own variable first, `packages/py-obs/src/hope_obs/config.py:131-134`), which keeps debug everywhere else and makes load tests carry the production log cost |
| D-3 | Done: pushed as `58cb7023e` at 10:33 UTC by the TASK-1177 session on the owner's instruction to it; rolled out by 11:27 UTC; verified under load | §18 |
| D-4 | Done by the TASK-1165 owner, `357abc728` (local): the `deployment:gitlab` entry was an outdated expectation since BUG-101, not a seed regression | routed by the TASK-1174 session; the test passes in gate ③ |
| D-5 | Done | §17.1 to §17.3: version 3 live, proof with two counted runs per cell |
| D-6 | Done on dev (version 3) and in the seed (lane A2, §16) | §17.1; a new session shows fallback kind `none` |
| D-7 | Done | §17.5: 4 sessions held ten minutes; 6 sessions stopped by the guard after four |
| D-9, D-10 | Built, reviewed, merged locally, gated | §16, §17.6 |
| D-12 | Design written; B2-Q10 answered by the TASK-1174 session | §15 |
| D-14 | Done (`5169733ff`): throughput ×1.9 and ×2.6, accuracy loss in Malayalam mode, verdict "not as a straight swap"; three fine-grained steps not run | §19, `SPIKE-encoder-context.md` |

Environment note for every reading from here on: since some time in the three hours before 05:40 UTC the NLP service holds a model on GPU 0 (2,308 MiB, `nlp.app`), beside the pool's engine (5,090 MiB). GPU 0 was idle for the 30 minutes before the proof started and neither the NLP nor the guardrail service handled a request in that time. It is memory only unless that service gets work; each proof step is checked for that.

## 15. Plan for lane B2 (design only; approved as a design under D-12, not approved to build)

Written on 2026-11-11 by a planning agent on the top tier at high effort, read-only, from the code on `dev-2.3`; edited here only for length. **Tier: Major** (database schema, an internal route and spec contract read by TypeScript and Python, a configuration tier, an engine rebuild). Approval gates, each separate: G1 this plan; G2 a preemption spike on the GPU host (it loads a second copy of `arcaai-whisper-large-ml-en-vllm` on GPU 0); G3 the push; G4 the engine rebuild that switches the policy on; G5 every dev configuration write, one at a time, each with its revert.

### 15.1 Design per part

| Part | Design | Crosses a language boundary |
|---|---|---|
| P-1 Finals before partials in the engine | Model row `_metadata.serving.schedulingPolicy` (`fcfs` or `priority`) travels in the serving spec (`packages/types/src/serving-spec.ts:51-65,110,118-127`; builder `build-resolved-serving-spec.ts:39-48`; write DTO `serving-facts.request.ts:96-127`). **The gateway leaves the key out when it is null and the Python side defaults it to `fcfs`** (`apps/vllm/src/hope_vllm/spec.py:56-67`); otherwise a gateway that rolls first sends a key the strict model refuses and every decode fails. `_engine_args` passes it (`vllm_backend.py:343-358`); the engine shape gains it (`engine/pool.py:203-209`), so a policy edit re-warms the engine through the existing path. `DecodeRequest.priority` (`engine/base.py:46-55`) is passed to `generate` only when the engine was built with `priority`. Fixed mapping: final 0, partial 10, batch 20 | serving spec, its fixture, the residency heartbeat shape |
| P-1 Trust | The service-auth middleware (`api/middleware/auth.py:69-94`) marks a request as coming from a service caller only after the token was accepted. The route turns the decode kind into a priority only with that mark; otherwise 0. The kind is never used for metering. No tenant can reach the pool | no |
| P-1 Open, with its own gate | What vLLM 0.33.0 does to a preempted encoder-decoder request under `priority` (is the encoder output kept or computed again?) is not known. To read in the installed sources (`v1/core/sched/scheduler.py`, `request_queue.py`, `encoder_cache_manager.py`) and to measure in a spike before the policy is enabled | - |
| P-2 Server-side timeout | `vllm.pools[*].requestTimeoutS`, optional, above 0 and at most 30 (below the caller's 30 s). Python: `core/control_plane.py:105-132`, `core/pools.py:17-29`. Gateway: `vllm.descriptors.ts:80-115`, the pool DTO and service (`vllm-pools.dto.ts:10-65`, `vllm-pools.service.ts:53-58,203-212`). The route wraps only the decode (`openai_transcriptions.py:174`), not the lease or a cold build. On expiry the existing cancellation path aborts the decode, the lease is released, and the route answers 504 `decode_timeout` (`openai_errors.py:41-48`). The default-pools fixture does not change | `vllm.pools`, both validators |
| P-2 Speech service | Already correct, a test only: a 504 is not retried (`vllm_asr.py`), becomes a transcription error and counts one failure toward the engine switch | the 504 code |
| P-3 Gateway side of the reserve | **A nullable column `reservedForFinals` beside `maxConcurrent`** (`ai-provider-connection.prisma:102-105`). Rejected alternatives: the free-form `extraJson` (it passes through today, but cannot be validated against the cap and has no console field) and a platform setting (it would separate the reserve from the per-connection cap it is a part of). Allowed on `stt/vllm` only; 0 ≤ reserve < cap checked on the merged row, so lowering the cap below a stored reserve is refused; `max_concurrent` and `reserved_for_finals` become reserved keys of `extraJson` | wire key `reserved_for_finals` |
| P-4 Batch | Engine priority 20 (the lowest). In the caller's limiter batch waits, is never skipped, holds at most cap minus reserve, and is admitted after a waiting final. Batch runs only in the batch worker process, so across processes the engine priority is the only ordering | header (exists) |
| P-5 Session limit | `stt.streaming.maxConcurrent` gets the default 20 in its descriptor (`service-runtime.descriptors.ts:18,44,255-258`) and in a Python constant pinned to it; the hardware-profile literals are removed (`execution_profile.py:166,189,212,245,284,377`; `_runtime.py:221-247`) | descriptor default |

### 15.2 Acceptance criteria

| # | Given / When / Then | Lowest-layer test |
|---|---|---|
| 1 | a row without a policy / the spec is built / no key on the wire, Python reads `fcfs`, the engine is built `fcfs` | `build-resolved-serving-spec.test.ts`, `test_spec.py`, `test_vllm_backend.py` |
| 2 | policy `priority` / built / the engine argument is `priority`; a changed policy re-warms the engine | `test_vllm_backend.py`, `test_pool_rewarm.py` |
| 3 | a priority engine and an authenticated caller / partial, final, batch, unknown kind / priority 10, 0, 20, 0 | new `test_priority_task1176.py` |
| 4 | an `fcfs` engine / any header / no priority passed | same |
| 5 | a request without the service-caller mark / priority 0 | same, and the auth tests |
| 6 | a policy of `foo` on the model row → 400 naming the field; `priority` alone → 200 and the memory setting is kept | `aiModel.serving-facts-write.task1021.test.ts` |
| 7 | built `fcfs`, wanted `priority` / the shape check says "not current" | `vllm-residency.heartbeat-v2.task1165.test.ts` |
| 8 | `requestTimeoutS` T and a decode longer than T / 504 `decode_timeout`, abort called, in-flight back to 0, the status label is 504 | `test_openai_transcriptions.py` |
| 9 | no timeout set / a long decode / 200 | same |
| 10 | a cold build longer than T / the request is served | `test_engine_pool.py` |
| 11 | `requestTimeoutS` 0, 31 or a string / refused on both sides; the default fixture unchanged | `test_control_plane.py`, `vllm.descriptors.task1021.test.ts` |
| 12 | a pool update without the field / kept; with null / cleared | `vllm-pools.service.task1165.test.ts` |
| 13 | the speech service receives a 504 / one HTTP call, a typed error, one switch failure | `test_task1176_vllm_finals_first.py` |
| 14 | reserve below the cap on `stt/vllm` → stored and sent; reserve at or above the cap, a reserve without a cap, or another provider → 400 | new `ai-provider-connection.reserved-finals.task1176.test.ts` |
| 15 | stored reserve 2, the cap is patched to 2 / 400 | same |
| 16 | `extraJson` carrying one of the two keys / 400 on write, dropped on read | `ai-provider-connection.self-host.task1150.test.ts` |
| 17 | a reset of the row / the reserve is kept | new test |
| 18 | cap 2, a final and a batch window wait / the final is admitted first; batch is never skipped | `test_task1176_partial_skip.py` |
| 19 | no served value, every hardware profile / 20; a served N / N | `test_streaming.py`, `test_execution_profile_review_task1055.py` |

### 15.3 Test-impact map

Found with `git grep` on: `engine_shape`, `ENGINE_KEYS`, `isResolvedServingSpec`, `resolved-serving-spec.fixture`, `vllm-residency-heartbeat.v2`, `vllm-default-pools.fixture`, `inflightFactor`, `POOL_FIELDS`, `TYPE_BY_STATUS`, `maxConcurrent`, `max_concurrent`, `PROVIDER_EXTRA_RESERVED_KEYS`, `max_concurrent_streams`, `stt.streaming.maxConcurrent`, `X-Hope-Decode-Kind`.

| Area | Files that change |
|---|---|
| Contract fixtures | `tests/contracts/resolved-serving-spec.fixture.json` (one new case), `vllm-residency-heartbeat.v2.fixture.json`. The default-pools fixture stays as it is |
| `apps/vllm` | `test_spec.py`, `tests/payloads.py`, `test_vllm_backend.py`, `test_pool_rewarm.py`, `test_residency_heartbeat.py`, `test_control_plane.py`, `test_config.py`, `test_openai_transcriptions.py`, `test_engine_pool.py`, `test_serving_spec_client.py`, `scripts/stub_control_plane.py`. `test_inflight_limit_metric_task1174.py` stays green with no edit |
| TypeScript | `serving-spec.fixture.test.ts`, `build-resolved-serving-spec.test.ts`, `aiModel.serving-facts-write.task1021.test.ts`, the two `vllm-residency` task-1165 tests, the two `vllm.descriptors` tests, `vllm-pools.service.task1165.test.ts`, `AiProviderConnectionEntityMapper.test.ts`, the `ai-provider-connection` task-1150 and task-958 tests, `effective-config.service.test.ts`, `task-1021-vllm-seed.test.ts` |
| `apps/stt` | `test_streaming.py:501-547`, `test_execution_profile_review_task1055.py:56-80`, `test_session_manager_model_wiring.py:1714`, `test_task799_descriptor_parity.py`, the `test_task1176_*` files |
| Console | the serving sheet, pool form and reshape tests of TASK-1165; the provider fixtures and cards of TASK-1166 |
| Generated | `apps/api/openapi.json`, `route-manifest.json`, the console's two OpenAPI files, `vox-node/src/resources/admin/schemas.ts`, `env-surface.generated.md` if a setting's description changes |
| End-to-end | `ai-provider-connections.spec.ts`, `admin-providers.spec.ts`, `task-890-ai-model-catalogue.spec.ts` |

### 15.4 Lanes

| Step or lane | Owns | Tier |
|---|---|---|
| 0, orchestrator | the two fixtures, the contract text, the Prisma column and its migration (shadow database, rule 02), the generated models | - |
| V, pool | `spec.py`, `engine/{base,vllm_backend,transcription_adapter}.py`, `engine/pool.py` (the shape only), `core/{pools,control_plane}.py`, the transcription route, the auth middleware, `openai_errors.py`, the stub control plane, tests, README | top tier, high: it decides cancellation and timeout behaviour |
| T, contracts and gateway | `packages/types/src/serving-spec.ts`; the serving-spec builder, DTOs and mapper; the residency and pools DTOs and service; `vllm.descriptors.ts`; the console's model and residency features | mid tier, medium: mechanical once the contract is frozen |
| C, connection column | the domain entity, factory and mapper; the connection DTOs, mapper, service and extras; the seed; the console's provider features | mid tier, medium |
| S, speech service | the limiter in `vllm_asr.py`, `execution_profile.py`, `_runtime.py`, `runtime_limits.py`, settings, the descriptor default, tests | top tier, high: the limiter |
| Review | correctness; security and trust (the middleware mark, the reserved keys) | top tier |
| Spike (gate G2) | read the vLLM sources; `fcfs` against `priority` with 4.7 partials per final at 16 and 64 in flight; preemption count, final and partial p95, requests per second | top tier, high |

Merge order: V, T, C, S in any order (no shared file), then the generated artifacts once, then gate ③ with dependents, both Python suites, an empty migration drift, the generation checks, the three end-to-end specs and the console gates for three forms.

### 15.5 Rollout and measurement

| What | How it reaches dev |
|---|---|
| All code | one push (G3). The wire stays as today until a row or a pool field is written |
| The column | the migration job that runs before each sync |
| Policy `priority` | a serving-facts update of `arcaai-whisper-large-ml-en-vllm`: an engine rebuild (G4), only after the spike (G2). The memory budget cannot hold two engines, so the rebuild drains first and answers 503 meanwhile: do it with no live sessions. Revert: set `fcfs` (another rebuild) |
| `requestTimeoutS` | not set on dev in this lane |
| Caller limits | not changed on any environment before the TASK-1174 rules read `stt_streaming_partials_skipped_total` and `stt_vllm_slot_wait_seconds` |

Measurement (decision D-13), same heat guard as every run in this ticket: M0 as deployed, 12 and 16 sessions, two runs each; M1 cap 8 and reserve 2 (G5), then revert; M2 policy `priority` with the limits as deployed (G4); M3 both, only if each helped. "Better" at 12 sessions: final text p95 at most 1.0 s in both runs, tentative text at least every 1.5 s with the skip rate reported, no lost session, no refusal, no engine switch. At 16 a lower final p95 than M0 is reported whether or not it meets the bar.

### 15.6 Open questions for the owner

| # | Question | Recommended answer |
|---|---|---|
| B2-Q1 | Python accepts an absent policy and the gateway omits it when null? | Yes; it keeps one push safe |
| B2-Q2 | Priority values in code or in configuration? | Code (0, 10, 20): a fixed vocabulary, not a tuning value |
| B2-Q3 | Upper bound of `requestTimeoutS`? | 30 s; not set on dev now |
| B2-Q4 | A column for the reserve? | Yes |
| B2-Q5 | Make the two keys reserved in `extraJson`? | Yes |
| B2-Q6 | The seed sets `maxConcurrent` 32 on the platform's `stt/vllm` row, and dev has it (§15.7). Keep, lower or clear it? | Keep 32 until M1 gives a measured value; do not seed a different number without one |
| B2-Q7 | Default session limit? | 20. Production runs a 100-session profile today, so a production value must be written before this reaches production |
| B2-Q8 | Batch: its own share of slots, or the lowest priority? | The lowest priority |
| B2-Q9 | Does a 504 count toward the engine-switch failure count? | Yes |
| B2-Q10 | The TASK-1174 latency rule reads every decode kind; with priority on, partials will dominate it | **Answered by the TASK-1174 session (2026-11-11).** Once engine priority is on, its rules stop reading the mixed histogram and read two things: the final's latency (`hope_vllm_decode_request_seconds{decode="final"}`) against the final-text bar of 1.0 s, and partial staleness (partial latency, or the skipped-partial rate per pool) against the refresh bar of 1.5 s; `batch` is left out of both. It writes that rule change in the deployment repo. Its sequencing condition, reworded after §15.7: no change of `maxConcurrent`, no `reserved_for_finals` and no engine priority on any environment before the TASK-1174 rules read the new series; the existing 32 stays. For that reason the decode histogram got its own buckets with 0.75, 1.0 and 1.5 s as boundaries before the first push (`72ff4089a`). Added after the proof of §17 (TASK-1174 §8.14): the threshold on the final's pool latency cannot be the 1.0 s bar itself, because the pool's request time is shorter than the user's wait for final text. Today's rule read 0.98 to 1.00 s and stayed quiet at 8 sessions with 500 ms and at 9 and 10 sessions with 1000 ms, where the final's p95 was 1.18 to 1.44 s. The threshold is set from one reading on dev after the push: the final-decode p95 at 8 and at 10 sessions. **Reading taken (§18.2; TASK-1174 §8.16):** over 2-minute windows the final-decode p95 is 0.70 to 0.82 s at 8 sessions and 1.12 to 1.24 s at 10, 0 to 0.2 s below the driver's figure, so the TASK-1174 session withdrew "cannot be the bar itself" and proposes 1.0 s on the pool's final-decode p95 over 2 minutes, `batch` left out, queue and saturation terms kept, no partial term yet. Its evidence is two cells; 9 sessions was not measured with the new series. The proposal is before the owner, not built and not approved; the sequencing condition above stands |

Not determined from the code: the behaviour of vLLM 0.33.0 under `priority` (the reason for G2); whether an edit of the model row's metadata changes the runtime key or only the shape (either way it rebuilds); whether a batch 504 makes the batch job retry as a whole. Side finding: the connection's `timeoutS` column is never forwarded to the speech service, which therefore always uses its 30 s default.

### 15.7 Correction found while planning: dev already has a caller limit of 32

Read on 2026-11-11 through `GET /admin/providers/stt/vllm` (SYSTEM): `maxConcurrent` 32, no timeout, no extras; the seed sets it (`packages/database/src/prisma/db_main/seed/17-ai-provider-connection.ts:593`). Earlier text of this ticket said the per-pool limit was unset on every environment (§2 row 6 "the per-pool limit is unset" in the standard's W-18, §13.3 "unset = today's behaviour", §13.5). That is wrong for dev.

What it means: the speech service has kept at most 32 requests in flight per process all along. No run of this ticket came near it (at 16 sessions the pool saw 17 in flight on average), so no measurement is affected. With lane C on dev, the one behaviour that changes at this value is that a partial is skipped instead of waiting once 32 requests are in flight in one process; `reserved_for_finals` is not set, so no slot is reserved. The TASK-1174 session is told, because its rule ("no limit before the rules read the new series") assumed there was none.

## 16. Second wave: lanes C2, D2 and A2 (2026-11-11), merged locally

Approved under D-9, D-10 and D-6. Built in hand-made worktrees cut from `dev-2.3` at `d49fbe580`, verified by the orchestrating session, reviewed, merged; gate ③ for this wave runs after the GPU proof of §17 so the load driver is not disturbed.

| | Lane C2 (D-9, and the temperature half of D-10) | Lane D2 (D-10) | Lane A2 (D-6, seed half) |
|---|---|---|---|
| Agent, tier, effort | `hope-lane-deep`, top tier, medium | `hope-lane`, mid tier, medium | `hope-lane`, mid tier, low |
| Branch head | `task-1176-c2-stt` `f04ae6608` (4 commits) | `task-1176-d2-spec` `03749c4f4` | `task-1176-a2-seed` `236638fb7` |
| Merge commit | `26c1f0162` | `57abd7cdb` | `36494f398` |
| Files | `apps/stt/src/stt/streaming/vllm_asr.py`, `streaming/session.py`, `streaming/session_manager.py`, `core/metrics.py`, `transcription/batch_service.py` (one call site), three new test files, `apps/stt/README.md` | `packages/applications/src/services/stt/agent-resolver/build-resolved-asr-spec.ts`, a new test file, three cases of `tests/contracts/resolved-asr-spec.fixture.json` | `packages/database/src/prisma/db_main/seed/25-agents.ts`, `seed/__tests__/task-1021-vllm-seed.test.ts` |
| What it does | (1) A client span `stt.vllm.transcribe` around each attempt to the pool, with a fixed set of attributes (pool, decode kind, attempt, model, status code, audio seconds) and no text, audio, tenant, session or address. (2) `stt_streaming_stream_clock_lag_seconds`: how far a session's audio clock has fallen behind wall time, against the smallest offset of the last 30 audio-seconds, sampled about once a second; pause, resume and a sequence gap start it afresh. (3) The agent's temperature reaches the request (clamped to 0 to 1; 0 when the agent states none) | When an agent asks for word timestamps the resolved spec records who asked (`sources.wordTimestamps`), so the existing table stamps `unsupported:<engine>` for vLLM, Sarvam and OpenAI. Nothing is recorded when the flag is off | The playground vLLM agent's seed parameters carry `fallback.autoSwitch: false`; every other agent keeps `true` |
| RED first | span: `assert [] == [0, 1]`; lag: `assert 29.99 < 0.05` (pause), `9.99` (gap); temperature: `assert '0' == '0.3'` | 4 failed, 2 passed (the stamp and the `agent` cases read `undefined`) | 2 failed, 21 passed |
| Gate ② | full `apps/stt/tests/unit`: 4,770 passed; `ruff` clean; `mypy` only the known error; re-run by the orchestrator: the three test files and `tests/unit/streaming`, 1,134 passed | builder tests 284 passed; the fixture's TypeScript and Python consumers pass (34 and 72); `typecheck` clean. One `vitest related` run did not finish (it pulled in unrelated suites and hung; the process is gone): NOT RUN, covered at gate ③ | the two seed test files, 27 passed, including the publish-gate test; `typecheck` clean |
| After the merge (light checks on `36494f398`) | 1,199 passed (`tests/unit/streaming` and the task files) | 307 passed (the resolver tests and the seed test) | same run |

**Review** (one reviewer, top tier, high effort, both lenses): no blocker.

| # | Finding | Decision |
|---|---|---|
| RW-1 | Audio lost on the client side (dropped under backpressure, or in a reconnect) leaves no sequence gap, so the first version of the lag series carried it as lag for the rest of the session | **Fixed** (`f04ae6608`): lag is measured against a sliding minimum; 2 s lost for good counts for about 30 s, then reads 0 |
| RW-2 | A client clock 0.1 % slow built 1.8 s of false lag over 30 minutes | **Fixed** by the same change: at most 0.03 s |
| RW-3 | Lateness that is already there at the first frame is not measured | **By design**, documented: the series shows lateness that develops during a session |
| RW-4 | With tracing on, the HTTP client's own span sits between this span and the pool's and carries the address, as before | **Documented**; the "no address" guarantee is for this span only |
| RW-5 | `temperature` of plus infinity was sent as 0 | **Fixed** (clamped to 1) |
| RW-6 | The tenant's own-endpoint adapter (`openai_compatible_asr.py:179`) still sends a fixed temperature of 0 | **Follow-up F-6**, not in this lane |
| RW-7 | Every session start of an agent that asks for beam search or word timestamps on vLLM now logs a warning whose first words blame the model row, although the setting is the agent's | **Follow-up F-5**: correct the wording, or stop asking: the playground agent could drop both settings in a later version |
| RW-8 | The contract fixture's vLLM case names the library `transformers`; the real row says `vllm`, so only a unit test covers the vLLM stamp | **Follow-up F-7**: add a fixture case |
| RW-9 | With `autoSwitch` off the resolver does not append the platform default at all (`asr-agent-resolver.service.ts:282`), and the engine-switch code returns early | **Confirms D-6** does what was intended |

Design choice of the lane worth knowing: the 30-second window of the lag series advances with audio, not with wall time, so a stall longer than the window is still reported in full (a 45 s stall reads 45 s).

## 17. Plan P1 on dev, the load proof and the heat holds (2026-11-11, D-5, D-6, D-7)

### 17.1 What was changed on dev

One content row, in the Global playground tenant only, through the admin API (owner approval of §14.3):

| Version of `realtime-transcription-vllm` | State after | Partial interval | Automatic failover |
|---|---|---|---|
| 1 `9c000000-0000-0000-0006-000000000001` | published, not active | 500 ms | on |
| 2 `01a1c871-d538-7763-8b27-fe6c85f139fe` (from E1) | deprecated | 1000 ms | on |
| **3 `01a1c960-1acf-718c-9efd-56b1ed8b1fa6`** | **published and active since 06:51:21 UTC** | **1000 ms** | **off** |

Version 3 was branched from version 2, edited as a draft and published with activation. The difference between the parameters of version 1 and version 3 is exactly two values (`streaming.partialIntervalMs` 500 to 1000, `fallback.autoSwitch` true to false); the compiled configuration differs in those two and the `requiredVariables` key already seen in E1. Log: `evidence/2026-11-11-p1-agent-version-3-publish.log`.

**Revert:** `POST /admin/agents/9c000000-0000-0000-0006-000000000001/activate`, then deprecate version 3. It takes effect on the next session, with no restart.

| Criterion of §12.3 | Result |
|---|---|
| AC-1 to AC-3 (seed) | Met by lanes A and A2; tests green in gate ③ (§13.7, §17.6) |
| AC-4 | New-session half met: at 06:56:56 UTC a new session resolved version 3, 1000 ms, fallback kind `none`, empty chain. **The held-session half was NOT RUN**: no session was kept open across the publish. E1 showed the same mechanism (a change applies to the next session) |
| AC-5 | **Met.** 8 sessions: 0.94 to 0.95 requests per session-second, final text p95 0.92 and 0.94 s (two complete runs) |
| AC-6 | **New capacity at the 1.0 s bar: 8 sessions.** 10 sessions do not meet it (1.18 and 1.24 s) |
| AC-7 | Met. The list of speech agents per tenant, read before and after, differs only in Global's vLLM agent (version 3 added and active, version 1 inactive): `evidence/2026-11-11-p1-speech-agents-per-tenant.txt` and `...-after.txt` |
| AC-8 | Not exercised: there was no revert |

### 17.2 Method

Same driver, audio, agent and heat guard as E1: `pnpm load:stt-concurrency` from the orchestrating Mac through the public hostname, 33 synthetic recordings, 100 s per step, sessions started 250 ms apart, each step from a card at 50 °C or below, GPU 0 sampled every 15 s. The 500 ms phase ran from 05:40 to 06:51 UTC on version 1, the 1000 ms phase from 06:56 to 08:15 UTC on version 3. Pool and GPU readings are for the 80 s that end 100 s after the step's start (`evidence/2026-11-11-p1-e3-stage-readings.json`, script `evidence/stage-readings-v2.py`). Per-step reports: `evidence/2026-11-11-p1-<interval>-<sessions>-r<run>.{md,json}` with the GPU samples beside them; one line per step in `evidence/2026-11-11-p1-e3-steps-table.txt`.

A step is not counted when the sessions that ran were not the sessions asked for, or when audio reached the gateway late. Such steps were repeated once and both results are kept (§12.5).

### 17.3 Results

Final text and tentative text are the driver's latencies (end of utterance to final; partial latency), p50 / p95 in seconds.

**500 ms (version 1, before)**

| Sessions | Run | Final text | Tentative text | Pool requests/s | Per session-second | Pool request p95 | Cancelled/s | GPU 0 peak | Counted |
|---|---|---|---|---|---|---|---|---|---|
| 8 | 1 | 0.68 / 1.42 | 0.62 / 1.04 | 10.3 | 1.28 | 0.98 s | 0.5 | 83 °C | yes |
| 8 | 2 | 0.68 / 1.44 | 0.63 / 1.04 | 10.2 | 1.28 | 1.00 s | 0.8 | 85 °C | yes |
| 10 | 1 | 0.93 / 2.35 | 0.84 / 1.80 | 11.1 | 1.10 | 1.75 s | 1.1 | 84 °C | yes, with a flag: the NLP guard model worked on the same card during this step (9 inference batches) |
| 10 | 2 | 0.91 / 2.10 | 0.83 / 1.55 | 10.9 | 1.09 | 1.76 s | 1.1 | 82 °C | yes |
| 11 | 1 | 1.08 / 17.16 | 1.02 / 28.43 | 11.2 | 1.02 | 1.83 s | 1.4 | 84 °C | **no**: audio late before the gateway (§17.4) |
| 11 | 2 | 1.01 / 2.55 | 0.89 / 1.88 | 11.2 | 1.02 | 1.87 s | 1.4 | 82 °C | yes |
| 11 | 3 | 1.02 / 2.50 | 0.91 / 2.01 | 11.0 | 1.00 | 1.89 s | 1.5 | 82 °C | yes |
| 12 | 1 | 1.15 / 3.26 | 1.03 / 2.03 | 11.3 | 0.94 | 1.92 s | 1.8 | 86 °C | yes; two sessions had one final of 14.2 and 8.8 s, with every frame at the gateway on time |
| 12 | 2 | 1.03 / 2.30 | 0.97 / 2.02 | 11.3 | 0.94 | 1.93 s | 1.6 | 86 °C | yes, with a flag: two connections closed 89 s into the 100 s (§17.4) |

**1000 ms (version 3, after)**

| Sessions | Run | Final text | Tentative text | Pool requests/s | Per session-second | Pool request p95 | Cancelled/s | GPU 0 peak | Counted |
|---|---|---|---|---|---|---|---|---|---|
| 8 | 1 | 0.45 / 0.92 | 0.44 / 0.82 | 7.6 | 0.95 | 0.87 s | 0.2 | 80 °C | yes |
| 8 | 2 | 0.46 / 0.89 | 0.47 / 0.87 | - | - | - | - | 83 °C | **no**: the Mac that drives the load slept 90 s into the step; all eight connections closed |
| 8 | 3 | 0.40 / 0.94 | 0.41 / 0.74 | 7.5 | 0.94 | 0.86 s | 0.1 | 77 °C | yes |
| 9 | (10, run 1) | 0.70 / 1.36 | 0.65 / 1.21 | 8.6 | 0.95 | 0.94 s | 0.2 | 83 °C | as 9 sessions: one connection closed 3 s in |
| 10 | 2 | 0.58 / 1.18 | 0.51 / 1.03 | 9.4 | 0.94 | 0.96 s | 0.4 | 81 °C | yes |
| 10 | 3 | 0.59 / 1.24 | 0.50 / 0.97 | 9.5 | 0.95 | 0.97 s | 0.4 | 79 °C | yes |
| 11 | 1 | 0.82 / 2.18 | 0.75 / 1.81 | 10.2 | 0.92 | 1.42 s | 0.8 | 88 °C | yes |
| 11 | 2 | 0.44 / 1.14 | 0.42 / 0.81 | 7.7 | 0.96 | 0.88 s | 0.3 | 83 °C | **no**: three connections closed 17 s in; 8 sessions ran |
| 11 | 3 | 0.69 / 1.47 | 0.59 / 1.18 | 10.3 | 0.94 | 1.40 s | 0.7 | 85 °C | yes |
| 12 | 1 | 0.89 / 2.12 | 0.74 / 1.50 | 10.6 | 0.88 | 1.79 s | 0.9 | 86 °C | yes |
| 12 | 2 | 0.83 / 1.79 | 0.73 / 1.54 | 10.6 | 0.88 | 1.76 s | 1.0 | 83 °C | yes |

**Before and after, final text p95 of the counted runs**

| Sessions | 500 ms | 1000 ms | At the 1.0 s bar |
|---|---|---|---|
| 8 | 1.42, 1.44 s | **0.92, 0.94 s** | 500 ms fails, **1000 ms passes** |
| 9 | not run | 1.36 s (one run) | fails |
| 10 | 2.35, 2.10 s | 1.18, 1.24 s | both fail |
| 11 | 2.55, 2.50 s | 2.18, 1.47 s | both fail |
| 12 | 3.26, 2.30 s | 2.12, 1.79 s | both fail |

What the numbers say:

- **Capacity on dev at the adopted bar is now 8 sessions, up from 6 to 7.** At 8 sessions the pool receives 7.5 requests per second, below its healthy budget of 9 to 10. At 10 sessions it receives 9.4 to 9.5 and the final's p95 is already 1.2 s; at 11 and 12 it is at its ceiling (10.2 to 10.6).
- **The gain is the request rate, as predicted.** Requests per session-second fell from 1.28 to 0.95 at 8 sessions. At 500 ms the rate per session falls as sessions are added (1.28, 1.10, 1.02, 0.94) only because partials are skipped while the pool is busy; at 1000 ms it stays at 0.88 to 0.95.
- **Above the bar it still helps.** At 10 to 12 sessions the final's p95 fell by 0.4 to 1.2 s.
- **Run-to-run spread is large above 8 sessions.** The two counted runs of one cell differ by up to 1.0 s at 500 ms and 0.7 s at 1000 ms. One run per cell would have been misleading.
- **Tentative text.** The driver reports how late a partial is, not the gap between two partials, so the "at least every 1.5 s" half of the bar is not measured directly. Partial latency p95 at 8 sessions is 0.74 to 0.82 s on top of the 1.0 s interval.
- No session was refused, no audio was dropped by the gateway or the speech service, and the pool rejected nothing in any step.
- **Other work on GPU 0 (corrected after a second reading).** The NLP service's process sits on GPU 0 beside the engine. Counted per window with NLP inference batches and guardrail requests: 16 of 17 windows are clean. **One is not: 500 ms, 10 sessions, run 1 overlapped 9 NLP inference batches and 27 guardrail requests** (its final p95 was 2.35 s, run 2 read 2.10 s). Every 1000 ms step and both heat holds are clean. A first reading used the wrong counters (NER windows, documents, computed screen windows) and said "no work in any window". The work is real workflow traffic on dev from another party (bursts at about 05:40 to 06:20 UTC and from 09:40 UTC on); see §17.7.

### 17.4 Three things about the test path that the proof exposed

They belong to the path between the load driver and the cluster, not to the capacity result, and each decided which steps count.

| # | What happened | What is established | What is not |
|---|---|---|---|
| T-1 | The Mac that drives the load slept from about 07:30 to 07:36 UTC, mid-step. Keep-awake was requested afterwards | Local event; the tunnel re-registered two connections at 07:32, while no step was running | - |
| T-2 | Connections closed mid-stream with code 1006 in three steps: two of 12 at about 06:42:36 (89 s in), one of 10 at about 07:04:43 (3 s in), three of 11 at about 07:44:18 (17 s in). Where more than one closed, they closed at the same instant | The closes are between the driver and the Cloudflare edge. Checked for the third event: the tunnel kept reporting all 11 requests open after three clients had seen the close (`cloudflared_tunnel_concurrent_requests_per_tunnel` stayed at 11 to the end of the step), and neither the gateway nor a tunnel pod restarted. For all three: the tunnel's registration counter did not move between 02:06 and 07:32 UTC or after 07:33 | Whether the cause is the Mac's internet link or the edge. After the wake at 07:36 the driver's connection setup time fell from about 350 to 500 ms to about 200 ms, so its network path changed during the proof |
| T-3 | The late-audio pattern of §4 (U-1) recurred once: 11 sessions at 500 ms, run 1, final p95 17 s | **The audio is late before the gateway writes it to Redis.** In that step the gateway received 129 to 135 frames per second for the whole step instead of the 137.5 that were sent; in the two clean 11-session steps it received 137.3 to 137.7. The driver sent on time (pacing p95 1 ms, send buffer at most 2,560 bytes). So Redis, the speech service and the pool are ruled out | Which of the four remaining parts holds the audio back: the driver's uplink, the Cloudflare edge, the tunnel, or the gateway's socket read |

Follow-up F-8 (not started): run the same driver from a host on the cluster's LAN, without the Cloudflare tunnel, for the same cells. If the stalls and the closes disappear, the public path causes them, and the capacity numbers of this ticket are unaffected either way. After the push, `stt_streaming_stream_clock_lag_seconds` (lane C2) shows the same lateness from the server side for every session, including real ones.

Steps that ran after the path change (10 run 2 and 3, 11 run 3, 12 run 2, 8 run 3) read 0.04 to 0.12 s lower at p50 than their earlier counterparts. At 8 sessions p95 is unchanged (0.92 before, 0.94 after), so the verdict at the bar does not depend on it.

### 17.5 Heat holds (E3, D-7)

Two holds at the 1000 ms setting, each planned for 10 minutes, each from 50 °C, guard at 88 °C twice in a row.

| | 4 sessions | 6 sessions |
|---|---|---|
| Ran | **10 minutes, complete** (08:19 to 08:29 UTC) | **stopped by the guard after 4 min 4 s** (08:35 to 08:39 UTC) |
| Final text p50 / p95 | 0.29 / 0.61 s | 0.33 / 0.61 s up to the stop |
| Tentative text p50 / p95 | 0.28 / 0.52 s | 0.33 / 0.59 s |
| Pool requests/s, per minute | 3.7 to 4.0 (0.96 per session-second) | 5.7 to 5.8 |
| Pool request p50 / p95, per minute | 0.19 to 0.20 s / 0.41 to 0.48 s, flat for ten minutes | 0.20 to 0.22 s / 0.47 to 0.49 s, flat |
| GPU 0 temperature | 78 °C after 1 min, 83 °C after 3, then 83 to 87 °C to the end (15 s samples; the cluster's exporter caught 89 °C once) | 80 °C after 1 min, 86 °C after 2, 88 °C after 3, 89 °C at the stop |
| Fan, highest | 64 % | 66 % |
| Clock, lowest under load | 1,770 MHz | 1,755 MHz |
| Throttle reasons reported by the card | power cap only | power cap only |

What the holds say:

- **Latency does not degrade with heat in either hold.** The pool's per-minute p50 and p95 are flat from the first minute to the last.
- **4 sessions can be held for ten minutes under the guard; 6 cannot.** Six sessions (5.8 requests per second) reach 88 °C in three to four minutes.
- **The guard's 88 °C is the card's own target temperature** (`nvidia-smi -q`: "GPU Target Temperature: 88 C"). The card regulates towards it: it never reported a thermal slowdown, only its 70 W power cap, and its fan stayed at 66 % or less. So the guard stops a hold at the temperature the card is built to sit at under sustained load. Whether dev may run at that temperature for long periods is the owner's hardware decision (D-15, D-16 stay "not now"); with the guard as it is, the sustained figure on dev is between 4 and 6 sessions, and the 8-session capacity of §17.3 is a figure for bursts of about 100 s.
- The cooling questions of §9 therefore decide the sustained number on dev, not the software.

### 17.6 Gate ③ for the second wave (on `72ff4089a`, base `d6a137d03`)

Run once, after the last merge and the bucket change, at low priority beside the repeat steps (driver pacing p95 stayed at 1 to 3 ms).

| Gate | Result |
|---|---|
| `scripts/gate.sh --changed` | all seven steps ok (`ruff`, API typecheck, lint, API artifacts and checks, database tests, TypeScript unit) — `evidence/2026-11-11-gate3b-orchestrator-gate.txt` |
| `pnpm turbo run build lint typecheck test --filter='...[d6a137d03]' --continue` | 23 of 23 tasks; database 2,790, domains 2,329, api 6,112, applications 25,483 tests passed — `evidence/2026-11-11-gate3b-turbo-dependents-summary.txt`. The TASK-1165 seed expectation that failed in §13.7 passes since `357abc728` (that ticket's own fix) |
| `apps/stt/tests/unit` | 4,770 passed. In a first run, while this machine was also running the readings job, one TASK-1172 test (`test_ac2_second_boot_in_same_process_does_not_start_again`) failed; it passes alone (7 of 7) and in the second full run. It waits on a thread and is timing-sensitive; not from this ticket |
| `apps/vllm` tests | 510 passed |
| `ruff check`, the pipeline's `lint-python` commands for all six services plus `apps/vllm` | all pass |
| `mypy` | `apps/stt`: the one known error (`_runtime.py:258`); `apps/vllm`: the known import errors of the engine packages, unchanged |
| Covered here for lane D2 | its `vitest related` run that did not finish in the lane (§16) |

One change after the review of §16, at the request of the TASK-1174 session and before any push: `hope_vllm_decode_request_seconds` has its own buckets with 0.75, 1.0 and 1.5 s as boundaries (`72ff4089a`; RED first: the shared buckets had neither 0.75 nor 1.5). `_LATENCY_BUCKETS` and every existing histogram are unchanged, and a test pins both.

### 17.7 GPU 0 is shared with the NLP guard model whenever workflows run on dev

Found on 2026-11-11 while the spike and the push were in progress.

| Time (UTC) | NLP process on GPU 0 | GPU 0 total | What preceded it |
|---|---|---|---|
| before 05:40 | 2,308 MiB | 7,408 MiB | - |
| from about 05:50 | 3,966 MiB | 9,066 MiB | burst of `guard/classify` and `guard/pii` calls, 05:40 to 06:20 |
| about 10:30 | 5,162 MiB | 10,262 MiB | bursts from 09:40 on; 42 and 35 documents in the two ten-minute steps after 10:20 |
| about 10:50 | 8,962 MiB | 14,062 MiB | the same traffic continuing |

- **The cause is use, not a new model.** The NLP service reports the same two resident models throughout (`fastino/GLiNER2-Guardrails-PII-Multi`, 1,172 MiB, and `blaze999/Medical-NER`, 702 MiB, by its own estimate). Its process's memory on the card grows with the work it is given and is not returned; it holds 8,962 MiB for about 1,900 MiB of models.
- **The traffic is workflow runs by another party.** In the two hours to 11:22 UTC: 16 workflow runs started, 43 text generations, 289 judge calls, 44 inbound and 43 outbound guardrail screens, 128 medical validations. Who ran them is not established; neither this session, the spike nor the TASK-1177 session did.
- **What it means for capacity on dev.** The pool does not have GPU 0 to itself. A consultation that is transcribed live and then summarised puts the guard model's work on the same card as the pool. And with the NLP process at 8,962 MiB only about 2.3 GiB of the card is free beside the pool engine, where 7.3 GiB was free in the morning. A second engine on GPU 0 (the spike of D-14, or a preemption spike for lane B2) does not fit until the NLP pod restarts.
- Follow-up F-9 (not started, another ticket's area): bound the NLP process's memory on the card (a cap, or release after large inputs), and decide whether the guard model belongs on the card that serves realtime transcription.

## 18. The push and what was verified on dev afterwards (2026-11-11, D-3)

**The push.** `dev-2.3` was pushed to origin at 10:33 UTC as `58cb7023e` by the TASK-1177 session ("Fact-ledger admin controls"), on the owner's instruction to that session. It carried every local commit: both waves of this ticket (code head `72ff4089a`), the TASK-1165 test fix, the TASK-1174 docs and TASK-1177. That is the one push of D-3; this session did not push. At that moment no load of this ticket was running and the spike had nothing on GPU 0. Gate ③ of this ticket covered `72ff4089a` (§17.6); the TASK-1177 commits above it were gated by their own session. The notice to the TASK-1174 session, which it had asked to get just before the push, went out as the push landed.

| Step | When (UTC) | Evidence |
|---|---|---|
| Pipeline #1662 on `58cb7023e` | started 10:33, `promote-dev` finished 11:15:53 | deployment repo commit `4d653f6`; one scan job timed out on a download and passed on retry (reported by the TASK-1177 session) |
| Pool, speech service and worker, NLP, text, guardrail, TTS pods replaced | by 11:24:39 | new pool pod `hope-vllm-asr-gpu0-846f4fc9f7-ktwz6`, 0 restarts; `hope_vllm_inflight_limit` 128 |
| Database migration job, gateway and harness replaced | by 11:26:58 | `hope-db-migrate` complete; gateway on the promoted digest |
| GPU 0 through the rollout | old engine and old NLP process gone before either new one loaded; no out-of-memory | the TASK-1174 session's 30 s log (`TASK-1174-…/evidence/2026-11-11-push-rollout-gpu0-per-process.txt`) |
| Agent rows | unchanged by the deploy: version 1 still 500 ms and inactive, version 3 active | read through the admin API at 11:27; the seed is create-only |

**Behaviour change in the push, stated as such:** the speech service now sends the agent's decoding temperature to the pool (lane C2). The playground agent's temperature is 0, so its requests are the same as before; tokens per request are unchanged (17.3 before and after at 8 sessions).

### 18.1 The new series and the span, under load

Five 100 s steps on the playground agent, same driver and heat guard. Readings are for the last 80 s of each step (`evidence/2026-11-11-post-push-new-series-readings.txt`, `…-post-push-stage-readings.json`, per-step reports `2026-11-11-post-*`).

| What | Verified |
|---|---|
| `hope_vllm_decode_requests_total{model,decode,status}` | yes: `final` 200, `partial` 200 and `partial` 499 (cancelled partials are now visible by themselves) |
| `hope_vllm_decode_request_seconds{model,decode}` with its own buckets | yes: boundaries 0.05, 0.1, 0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 3.0, 5.0, 7.5, 10, 15, 30, 60 |
| `hope_vllm_audio_seconds_total{model,decode}` | yes: at 8 sessions 8.6 audio-seconds per second in finals, 14.8 in partials |
| `stt_vllm_slot_wait_seconds{pool,decode}` | yes: 0 at p95 in every step (the caller limit of 32 was never approached) |
| `stt_streaming_partials_skipped_total{pool,reason}` | no sample, as expected: nothing was skipped |
| `stt_streaming_stream_clock_lag_seconds` | yes, and it did its job in the first hour (§18.2) |
| Span `stt.vllm.transcribe` | yes: in Tempo under the session's trace, one per attempt, with the status code |
| Existing series, the TASK-1174 rules, alert and dashboard | unchanged (checked by the TASK-1174 session, its README §8.15) |

### 18.2 Latency after the push

| Step (UTC) | Sessions that ran | Final text p50 / p95 (driver) | Final decode at the pool p50 / p95 | Partial decode p50 / p95 | Late audio (`stream_clock_lag` p95) | Counted |
|---|---|---|---|---|---|---|
| 11:27:19 to 11:29:03 | 8 | 0.79 / 8.60 s | 0.36 / 0.87 s | 0.34 / 0.71 s | **8.7 s for the first 45 s** | no |
| 11:33:21 to 11:35:04 | 10 | 0.81 / 4.66 s | 0.45 / 1.24 s | 0.41 / 0.90 s | **12 to 21 s in the last 30 s** | no |
| 11:39:50 to 11:41:33 | 6 (two connections closed at the start) | 0.33 / 0.59 s | 0.21 / 0.48 s | 0.21 / 0.46 s | 0.05 s | as 6 sessions |
| 11:46:06 to 11:47:50 | 10 | **0.59 / 1.42 s** | 0.46 / 1.19 s | 0.44 / 0.91 s | 0.05 s, one sample of 1.3 s | yes |
| 11:52:52 to 11:54:35 | 8 | **0.42 / 0.86 s** | 0.28 / 0.86 s | 0.32 / 0.69 s | 0.05 to 0.16 s | yes |

- **No regression.** The two clean steps match the readings before the push: 8 sessions 0.42 / 0.86 s (0.45 / 0.92 and 0.40 / 0.94 s before), 10 sessions p50 0.59 s (0.58 and 0.59 s before) with p95 1.42 s (1.18 and 1.24 s before; this step had one late-audio sample). The 6-session reading equals the 6-session hold of §17.5 (0.33 / 0.61 s). Pool request rate, pool latency and tokens per request are the same as before. No NLP or guardrail work ran in any of the five windows.
- **The first two steps were hit by late audio, and the new series showed it from the server side.** In the first, which started 20 s after the new gateway pod became ready, the driver's own send buffer backed up (376 KB; it had never exceeded 2.5 KB) and the gateway received 105 to 116 frames per second instead of a steady 100. In the second the gateway's intake dipped to 98 and then burst to 158 against 125. The pool's own latency was normal in both. This is the pattern of §17.4 T-3: the audio is late before the gateway. Whether the gateway's restart played a part in the first step is not established.
- **The final's latency at the pool separates the cells the mixed histogram did not.** It read 0.86 s at p95 where the bar is met (8 sessions) and 1.19 to 1.24 s where it is missed (10 sessions), while the mixed request histogram read 0.85 to 0.99 s in all of them. Both windows were sent to the TASK-1174 session for its alert threshold (§15.6, B2-Q10). Two cells are thin evidence for a threshold.

## 19. Encoder-context spike (D-14): result

Run in its own session; full write-up in [`SPIKE-encoder-context.md`](SPIKE-encoder-context.md) (`5169733ff`), evidence `evidence/2026-11-11-ctx-spike-*`. The figures below were recomputed here from its two result files and agree with its report.

Three engines, built and measured the same way in one run (3.5 GiB each, one process per step, loaded only after GPU 0 cooled to 50 °C): the served model with its 30 s encoder context, and two derived copies with the position table cut to 15 s and 10 s. They compare with each other, not with the dev pool's numbers.

| Encoder context | Requests/s at 16 in flight, 7 s windows | p50 / p95 | Prefill | WER, English mode | WER, Malayalam mode | Windows changed vs 30 s (en / ml) | Token-limit hits | Loops |
|---|---|---|---|---|---|---|---|---|
| 30 s (served) | 11.4 | 1.25 / 1.75 s | 149 ms | 13.3 % | 14.6 % | 0 / 0 | 0 | 1 |
| 15 s | 22.2 | 0.60 / 0.85 s | 93 ms | 13.4 % | 17.8 % (24.9 % with the one capped window) | 40 / 49 of 232 | 1 | 1 |
| 10 s | 30.2 | 0.45 / 0.66 s | 70 ms | 14.3 % (45.7 %) | 18.7 % (51.4 %) | 53 / 65 of 232 | 5 | 7 |

- **Throughput: the prediction holds, and more.** A shorter context gives 1.9 times (15 s) and 2.6 times (10 s) the requests per second with half or less of the latency. At one request in flight the prefill falls from 76 to 39 and 36 ms.
- **Accuracy: a copy made only by trimming the position table is not the same model.** In the Malayalam mode the live path uses, the 15 s copy changes about one window in five, more often for the worse (24 worse, 7 better), costs about 3 points of WER, and one window runs to the token limit. The 10 s copy is worse on every count and adds runaway outputs in both modes.
- **The noise floor is zero**: a second load of the 30 s model decoded all 494 windows identically, so every changed window is a real difference.
- **Limits of the evidence**: 232 synthetic windows of 1 to 7 s in two language modes. The 30 public Malayalam clips are identical on all three engines but the model was trained on them, so they show nothing. No code-switched audio of known, non-patient origin was available.
- **Verdict: not as a straight swap.** Option 3 of §7 stays the largest lever on this card, but it needs a fine-tune of the served model at 15 s context, proven on real code-switched audio, before it can be considered. That is a new decision for the owner, with a training run and a test set that do not exist today.
- **Not run** (stopped under the memory rule when the NLP process grew, §17.7; the verdict set was complete): the 10 s copy on 2 s windows, the one-window-versus-7-s-windows check (W-10) on the served model, and one extra English-mode baseline step.
- **Clean-up**: no spike process is left; the derived checkpoints and the spike's working folder on the GPU host are removed (3.0 GB); small temporary files in `/tmp` of the host (under 1 MB) were not removed because a pattern delete there was refused.

## 20. Closure (2026-11-11)

**Closed by the owner** in the TASK-1176 session on 2026-11-11, answering "Close TASK-1176 as it stands?" with "Close it".

| Closure check | State |
|---|---|
| Every acceptance criterion of plan P1 maps to a test or a measurement | Yes (§17.1), with two exceptions stated there: the held-session half of AC-4 was not run, and AC-8 (revert) was not exercised |
| Test-impact map done, related tests updated in the same commits | Yes (§12.3, §13.5, §16) |
| Gates ② and ③ run once each, outputs in evidence | Yes (§13.7, §17.6); NOT RUN items are listed where they occur |
| Pushed and verified where that applies | Yes (§18): `58cb7023e`, rolled out and verified under load |
| Documents | This README, the standard `docs/architecture/vllm-whisper-serving.md`, the spike write-up. Commits made after the push (from `57f09e08f` on) are docs only and local; they go out with the next real push of `dev-2.3` |

**Left on dev by this ticket:** version 3 of the Global playground agent `realtime-transcription-vllm` (1000 ms, automatic failover off), active. Revert: `POST /admin/agents/9c000000-0000-0000-0006-000000000001/activate`.

**Open points handed on, none started, each needs its own ticket or decision:**

| # | Open point | Where |
|---|---|---|
| O-1 | Lane B2 (engine priority, server-side timeout, reserve for finals): a design only; needs the owner's approval to build, and the TASK-1174 rule change first | §15 |
| O-2 | A fine-tune of the served model at 15 s encoder context, accepted on real code-switched audio of known, non-patient origin | §19 |
| O-3 | Cooling and the 88 °C guard, which decide the sustained figure on dev (4 to 6 sessions) | §17.5 |
| O-4 | GPU 0 is shared with the NLP guard model; its process's memory grows with use (F-9) | §17.7 |
| O-5 | The alert threshold on the final-decode p95 (1.0 s over 2 minutes), proposed by the TASK-1174 session | §15.6, TASK-1174 §8.16 |
| O-6 | Follow-ups F-5 to F-8: warning wording for unsupported agent settings, temperature in the tenant's own-endpoint adapter, a contract fixture case with `libraryName: vllm`, the load driver from a LAN host | §16, §17.4 |
| O-7 | Production: repeat the encoder-batch measurement on its card before sizing a pool; the 100-session profile needs a written session limit | §9 Q9, §15.6 B2-Q7 |

## Change History

| Date | Change |
|---|---|
| 2026-11-11 | Ticket created; investigation run and written up. Status Review, waiting for the owner on §9 |
| 2026-11-11 | E1 approved by the owner (relayed). Pre-change state recorded and baseline at 500 ms run for 8 and 12 sessions (§11). The change to 1000 ms was not applied: the write needs the owner's approval in this session |
| 2026-11-11 | Owner approved E1 in this session. Version 2 with 1000 ms published, measured at 8 and 12 sessions, version 1 re-activated and verified, version 2 deprecated. Results in §11; summary, §7 and §8 updated |
| 2026-11-11 | Plan P1 added (§12): scope from the seed and from dev (read-only), path per row, acceptance criteria, test-impact map, rollout, proof, open questions. Nothing changed on dev or in code |
| 2026-11-11 | Owner instruction recorded (§13). Standard written (`BEST-PRACTICES-vllm-whisper-serving.md`), gaps mapped to changes, first wave of lanes and its contract proposed; alignment with the master session requested before any lane starts |
| 2026-11-11 | Correction after a finding of the TASK-1174 session, checked here in the vLLM 0.33.0 sources: the engine encodes one audio per scheduler step (§5.1). Summary, §4.3, §5, §6 and §7 corrected: the 11 to 12 requests per second are the ceiling of today's engine setting, not of the card; "batching: none" withdrawn; option 8 added; every session estimate marked conditional. §3.1 added: what the vLLM path inherited from the whisper.cpp agent, including where the whisper.cpp fallback comes from |
| 2026-11-11 | Spike result from the TASK-1174 session taken in (TASK-1174 README §8.12): batching the encoder gives no gain on this card. Summary, §4.3, §5, §5.1, §6 and §7 now state the cause and the proof; the temporary option 8 and the condition on the session estimates are withdrawn, ranking and estimates stand as first written; §9 Q9 and the production note ask for the same run on a larger card; §3.1 kept |
| 2026-11-11 | Alignment answered by the coordinating session (§13.4). Contract extended with its conditions (§13.3): existing series untouched, final-latency histogram, pool label and slot-wait series, rule for switching the caller limits on, timeout status, preemption check. Plan P1: one bar (final p95 at most 1.0 s) everywhere, playground-only stated, build status recorded. Lanes A and B started |
| 2026-11-11 | Lane B narrowed to `apps/vllm`. Lanes A (`38bd855c4`) and B (`d411293cc`) built in worktrees, gate ② green, verified by the orchestrator, not merged (§13.5) |
| 2026-11-11 | Lanes C (`4619f8504`) and D (`a97df78e2`) built in worktrees after the collision check came back clear; gate ② green and re-run by the orchestrator; one defect found in review of lane C and fixed in the lane (latency sample on a skipped partial). Independent review of the four branches started. Not merged (§13.5) |
| 2026-11-11 | Independent review of the four branches: no blocker, 13 findings (§13.6). Four fixed in the lanes (lane B `7fe0ede2b`, lane C `2238e9551`), the contract amended (third decode kind `batch`, skip reason `retry_no_slot`, header is observation only), the rest documented or recorded as conditions for later lanes. Gates re-run: 4,732 and 509 unit tests pass |
| 2026-11-11 | Owner approved the local merge. Four lanes merged into `dev-2.3` (`2d1417040`, `6f0475c4c`, `9014262a1`, `abb60d0d3`), not pushed. Gate ③ run once on `abb60d0d3` (§13.7): everything of this ticket green; two unrelated failures examined (one outdated expectation from TASK-1165, three load-sensitive console tests that pass alone). Worktrees removed |
| 2026-11-11 | Pending decisions collected with the recommended practice for each (§14), at the owner's request, for review and approval. Nothing started |
| 2026-11-11 | Owner approved every recommendation of §14 (§14.3). Ticket number confirmed; the bar of D-2 adopted; work started in the order of §14.2 |
| 2026-11-11 | Standard moved (D-8), D-11 cause recorded (§14.4). Plan for lane B2 written (§15, design only). Correction: dev already carries a caller limit of 32 on the `stt/vllm` connection (§15.7) |
| 2026-11-11 | Second wave built, reviewed and merged locally (§16): lane C2 `26c1f0162`, D2 `57abd7cdb`, A2 `36494f398`. Two review findings on the late-audio series fixed in the lane. The D-14 spike runs in its own session (`ctx-spike`), GPU work held until the load proof ends |
| 2026-11-11 | Plan P1 done on dev (§17): version 3 of the Global playground agent published and active (1000 ms, automatic failover off). Load proof at 8, 10, 11 and 12 sessions before and after, two counted runs per cell, three steps repeated: capacity at the 1.0 s bar is 8 sessions. Heat holds: 4 sessions held ten minutes, 6 stopped by the guard after four; latency flat in both; the guard's 88 °C is the card's own target temperature. Late audio narrowed to the path before the gateway; mid-stream closes placed between the driver and the Cloudflare edge (§17.4) |
| 2026-11-11 | D-4 done by the TASK-1165 owner (`357abc728`). `hope_vllm_decode_request_seconds` given its own buckets at the request of the TASK-1174 session (`72ff4089a`); B2-Q10 answered (§15.6). Gate ③ for the second wave green on `72ff4089a` (§17.6). GPU 0 handed to the encoder-context spike at 08:41 UTC. Not pushed |
| 2026-11-11 | GPU 0 found to be shared with the NLP guard model under workflow traffic; its process grew from 2.3 to 9.0 GiB during the day (§17.7). Correction to §17.3: one proof window (500 ms, 10 sessions, run 1) overlapped NLP work; the first reading had used the wrong counters |
| 2026-11-11 | Pushed as `58cb7023e` by the TASK-1177 session (D-3), rolled out by 11:27 UTC. New series and span verified under load; two clean steps show no regression; two steps hit by late audio, shown by the new lag series (§18). Encoder-context spike verified against its evidence and summarised (§19) |
| 2026-11-11 | B2-Q10: threshold proposed at 1.0 s on the final-decode p95 (TASK-1174 §8.16). **Ticket closed by the owner**; open points recorded in §20 |
