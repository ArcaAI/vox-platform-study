# BUG-089: Shared Redis writer connection in the audio bridge suspected as the concurrency bottleneck (and Redis scale-out loses session state)

| Field | Value |
|---|---|
| Status | Review (instrumentation done; the vLLM measurement needs an owner yes) |
| Type | bugfix / performance investigation |
| Source | https://github.com/ArcaAI/project-hope/issues/89 (nitikdias, 2026-10-26, labels `bug`, `bug:performance-resource`; assignee dohuta). Issue title says "BRANCH DEV2.2" |
| Severity | High for the 100-concurrent goal (failures reported beyond about 32 concurrent users), but the root cause is unproven |
| Related | TASK-1098 (partial overlap, see below), TASK-985, BUG-042 |

## Requirement Analysis
Reported title: "Redis Writer Connection Bottleneck in hope-api-gateway During Concurrent Audio Sessions (BRANCH DEV2.2)". Comments: none. No logs, metrics, dashboards or numeric latency figures are attached; everything is qualitative.

Observations from the report:
- During load testing of `hope-api-gateway`, audio is fine at low concurrency.
- Around 16-32 concurrent users PCM chunks "start accumulating/queuing" on the single Redis writer connection used in `streamingAudioBridge.service.ts`; Redis write contention and backpressure rise; beyond 32 users the system fails. End-to-end audio latency increases.
- The reporter suspects connection management, not Redis server capacity.
- A second finding: when Redis was scaled to multiple pods, a request for a session could reach "Redis Pod A" and a later one "Redis Pod B"; the session state existed only on Pod A, so lookups failed. So adding replicas alone does not help.

Proposed directions in the issue (to evaluate, not decided): (1) connection pool; (2) per-session or grouped writer connections; (3) a concurrency-safe writer that keeps per-session ordering; (4) Redis Cluster / shared state so any node can serve a session; (5) key-based routing / session affinity to a node.

The report asks for investigation of the writer implementation and evaluation of those options. It does not give acceptance criteria; proposed ones are in the Plan.

## Current State Evaluation
Branch note: the issue targets dev-2.2; dev-2.2 is frozen. The code below was read on dev-2.3 (`streamingAudioBridge.service.ts` last changed in `8c81c2faf`); whether it differs from the reporter's dev-2.2 build is unverified.
- One `ioredis` writer per `StreamingAudioBridgeService` instance, i.e. one per gateway process: `writerRedis` (`packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts:137-138`, created `:199-208` with `maxRetriesPerRequest: null`). Every session's audio frame goes through `writeAudioFrame` (`:296-330`, `XADD stt:audio:{sid} MAXLEN ~ 10000`, `AUDIO_STREAM_MAXLEN` `:33`) and every control command through `writeControlCommand` (`:340-355`) on that same connection. So the report's premise (shared single writer) is accurate.
- Readers are NOT shared: one `readerRedis` plus a dedicated ioredis per subscriber (`createSubscriberReader`, `:473-488`, tracked in `subscriberReaders` `:156`). So the read side already scales per session; only writes share one connection.
- The code treats the single writer as a correctness feature: `stt-ws.gateway.ts:2205-2207` says the end-of-stream marker is ordered after every forwarded frame "by construction" because XADDs go through the bridge's single FIFO writer. Any pool or multi-writer design must preserve per-session ordering (route a session to a fixed connection) or this guarantee, and the offline-queue "in-order flush" guarantee (`:204-208`), break.
- Backpressure surface: failed XADDs count as `droppedAudioFrames` (`stt-ws.gateway.ts:426`; TASK-1098 cites `:2094`). A slow writer is not awaited per frame ("Not awaited, like every frame", `:2209`), so contention would show as growing ioredis in-flight/offline queue and gateway event-loop lag rather than a visible error. No metric for writer queue depth or XADD latency was found in the file (only throttled health logs, `logWriterHealth` `:682-690`); unverified beyond that read.
- Plausibility check (my arithmetic, not measured): 32 sessions at 20-50 frames/s is roughly 640-1600 XADD/s on one pipelined connection, well below single-instance Redis throughput. ioredis auto-pipelines on one socket, so a connection-level serialisation limit at this load is not obviously the cause. Other candidates are gateway event-loop saturation (JSON/base64 handling, per-frame work), the Redis CPU/`maxmemory` limit, or the STT side. Treat the issue's root cause as an untested hypothesis.
- Redis memory ceiling is a known, separately documented risk: cluster Redis is a single-replica StatefulSet (`maxmemory 512mb`, `noeviction`, AOF) per TASK-1098 §3 (`components/data-tier/redis.yaml` in the deployment repo; not re-read here). Under backlog, 100 sessions x 10000 frames could exceed 512 MB and make every XADD fail (TASK-1098 gap G-6, arithmetic unmeasured). This is another candidate for "failures past ~32 users" and is the cheapest to rule in/out.
- Redis scale-out finding: nothing in the app supports clustered Redis. `getRedisConfig()` returns host/port/password only, and every `new Redis({host, port, password})` is a plain standalone connection (writer `:199`, readers `:229`, `:477`). Scaling the StatefulSet to more pods behind a Service creates independent, unreplicated instances, so Pod A / Pod B inconsistency is the expected result, not a bug in the app. Hypothesis (unverified, deployment manifests not inspected): the reporter scaled replicas without replication/Cluster. Key families (`stt:audio:{sid}`, `stt:control:{sid}`, `stt:result:{sid}`, `stt:session:{sid}`) are separate single-key streams with no hash tags, so Redis Cluster would work for single-key commands, but multi-key Lua (planned fleet admission in TASK-1098 W1) would need `{tag}` design.

### TASK-1098 overlap (checked `docs/implementation/TASK-1098-Platform-Scaling-100-Concurrent/README.md`)
Partial, and it does NOT cover this ticket's core item:
- Covered: scale-out of gateway session state to Redis (W1 item 1, OD-3), fleet-wide admission via Redis counters (W1 item 2), Redis memory sizing and alert (W1 item 6, gap G-6, B6), W0 load measurements for the knee per engine. The 100-stream target and the 429/admission behaviour live there.
- Mentioned but not planned: TASK-1098 §3.1 records "One shared ioredis writer" and the XADD `MAXLEN 10000` as a finding, but no W-item changes the writer, pools connections, or measures XADD latency/queue depth.
- Explicitly deferred: Redis HA/Sentinel/replica is a follow-up "once there is a second node" (TASK-1098 risk table and the scaling section). Horizontal Redis scaling and Cluster/key routing are therefore not in TASK-1098.
- Consequence: this ticket's evidence (a measurement of writer behaviour at 16-32+ sessions) is a useful input to TASK-1098 W0 and should be sequenced with it, not duplicated. Note TASK-1098 W1 changes the same files (`streamingAudioBridge.service.ts`, `stt-ws.gateway.ts`), so lanes must not run in parallel on them.

## Root Cause
Unproven. Working hypothesis from the issue: PCM chunks from all concurrent sessions are serialised through the single `writerRedis` connection, causing queueing and backpressure past ~16-32 sessions. Confidence: low to medium. The shared writer is real (verified), but no evidence (queue depth, XADD latency, event-loop lag, Redis `INFO` memory/CPU) shows it is the limiting factor, and the load is low for a pipelined Redis connection. Competing candidates: gateway event-loop saturation, Redis `maxmemory`/`noeviction` rejection, STT-side capacity. Step 1 of the plan is to establish this before changing the design. The Redis-scale-out failure has a high-confidence explanation (standalone, unreplicated pods behind a Service).

## Implementation Plan
Phase 0 (measure first, no behaviour change; ties into TASK-1098 W0):
- Add writer metrics in the bridge: ioredis `commandQueue.length` and `offlineQueue.length`, XADD latency histogram, per-process in-flight XADD count, gateway event-loop lag gauge (TASK-1098 W0.2 lists an event-loop lag gauge).
- Reproduce with the existing load tooling at 16/32/48/64 sessions; record Redis `INFO` (used_memory, instantaneous_ops_per_sec, blocked_clients, CPU), gateway CPU/event-loop lag, `droppedAudioFrames`.
- Decision gate: only if writer queue depth / XADD latency shows contention proceed to Phase 1; otherwise re-target the ticket at the measured cause (and fold the memory-ceiling case into TASK-1098 W1 item 6).

Phase 1 (if confirmed), TDD in `packages/applications` (Vitest, mocked ioredis):
1. Per-session ordering: frames and the end-of-stream marker for one session are written in order even with N writers (a session maps to a fixed connection, e.g. hash of sessionId).
2. N sessions spread across the pool; a stalled connection does not block sessions on another.
3. Offline-queue / reconnect semantics preserved per connection (in-order flush, no audio dropped on a blip).
4. Pool size is governed config (db-config / global-kv setting), not an env var or literal; closing releases all connections (`disconnect` path `:259-267`).
5. `writeControlCommand` for a session uses the same connection as its audio.

File order:
1. `streamingAudioBridge.service.ts`: writer pool + session→connection mapping; update the ordering comment at `stt-ws.gateway.ts:2205`.
2. Settings descriptor for pool size (`packages/applications/src/services/settings-registry/descriptors/`).
3. Metrics registration; Grafana panel in the deployment/observability config (separate repo, via Git).
4. Update TASK-1098 ticket cross-reference.

Phase 2 (separate decision, likely a different ticket): Redis horizontal scaling. Options: Redis Cluster with `{sessionId}` hash tags and ioredis `Cluster` client (needs a wrapper where `getRedisConfig` currently returns host/port), or keep single Redis and fix memory. Belongs with TASK-1098's deferred HA follow-up; requires deployment-repo changes.

Verification: `pnpm --filter @arcaai/applications test` and `build`, `pnpm api:build`, `pnpm lint`; load test before/after with the Phase 0 metrics pasted as evidence (rule 01 Phase 5).

## Risks / Open Questions (owner)
- OD-1: is this ticket a Phase 0 measurement-only task, to be absorbed into TASK-1098 W0/W1, or does the owner want the writer pool built regardless? Recommendation: measure first.
- OD-2: Redis scale-out: Cluster, Sentinel/replica, or stay single-instance with a larger `maxmemory`? Deferred in TASK-1098 until a second node exists.
- Per-session ordering and the end-of-stream guarantee must survive any pool design (correctness risk for clinical audio).
- The reporter's environment is unknown (dev-2.2 build, Redis replica count, load generator, Redis resource limits, whether 512 MB `noeviction` was hit). Need these, plus any Redis/gateway metrics from the failed runs.
- "Failures beyond 32" are unspecified (errors? dropped frames? session close codes?). Need the failure signature.
- Is dev-2.2 identical to dev-2.3 in this file? Unverified.

## Implementation Summary

### Conclusion (updated 2026-11-07)
The reporter was right that a Redis connection limit exists, but it is on the STT read side, not the gateway writer. redis-py 8.1.0 (in the lockfile since 2026-08-15, on `dev-2.2` too) caps a pool at 100 and raises when it is full, and each STT session parks two blocking readers on one shared client, so a pod admitting up to 100 streams fails from about 50. Fixed by sizing the pool from capacity. The gateway writer needs no pool, and the whisper.cpp sweep could not see this because its capacity guard stops near 20.

Still inferred: this reproduces the limit in a harness, not in the full stack, and failures start near 50, not the reported 32. Other per-session connections may lower the real threshold, but the reporter's failure signature is still unknown.

### Real Redis, real read path (GPU VM, Xeon Platinum 8168, 2026-11-07)
Valkey 8.1 on an isolated port with the cluster's settings (AOF `everysec`, 512 MB, `noeviction`), real ioredis on one connection, redis-py 8.1.0 with hiredis, per session one `XREADGROUP` + `XACK` reader running real Silero and one control `XREAD`, all on one asyncio loop. 50 frames/s of 640 B, 20 s per row. Lag is `now - ts`, the `stt_ingest_lag_seconds` definition. It leaves out the rest of the STT frame path, so real lag will be higher.

| Sessions | Pool | XADD p99 ms | Read lag p50 ms | Read lag p99 ms | `MaxConnectionsError` |
|---|---|---|---|---|---|
| 32 | default | 0.79 | 1.8 | 7.9 | 0 |
| 48 | default | 0.61 | 18.9 | 38.8 | 0 |
| 52 | default | 0.66 | 24.2 | 50.7 | **88** |
| 64 | default | 0.73 | 37.3 | 110.7 | **616** |
| 52 | 1024 | 0.63 | 23.7 | 48.7 | 0 |
| 64 | 1024 | 0.70 | 39.3 | 95.8 | 0 |
| 100 | 1024 | 1.01 | 187.9 | 361.7 | 0 |
| 150 | 1024 | 11.2 | 1930.7 | 5555.4 | 0 |

At 12.5 frames/s of 2560 B the 150-session row is much the same (p50 1897 ms), so at that level the limit is audio volume, not frame count: VAD alone is about 1.08 cores at 150 sessions. XADD ack stayed flat and no write failed. In these runs the errors landed on the control readers, which in production means a finalize or cancel read delayed by the 1 s retry; which command hits a full pool depends on timing. The `TimeoutError` entries in the raw output are the benign blocking-read timeout that `redis_streams.py` already treats as an empty read.

### CUDA vLLM (GPU VM, RTX 2000 Ada, pinned `vllm/vllm-openai:v0.30.0`, 2026-11-07)
Named fp16 model, memory capped at 35 percent of GPU 0, `bench_concurrency.py` straight against vLLM, 7 s windows. 5,383 requests, no 4xx or 5xx.

| Cadence | Streams | Latency p50 ms | Commit p99 ms | Audio s/s | Keeps up |
|---|---|---|---|---|---|
| New window every 7 s | 32 | 174 | 800 | 32.0 | yes |
| New window every 7 s | 64 | 356 | 2157 | 63.8 | yes |
| New window every 1 s | 8 | 273 | 2299 | 55.9 | yes |
| New window every 1 s | 16 | 1263 | 29875 | 73.7 | no |
| New window every 1 s | 32 | 2392 | 87919 | 75.5 | no |

This supports the reporter: with finals only, even this small GPU keeps up at 64 streams. Re-decoding a 7 s window every second tops out near 76 audio-seconds per second, so partial cadence is the lever on GPU. How closely 1 s windows match live partials was not measured. Results do not transfer to an RTX 6000 Ada.

### Same CPU timings on the Xeon
Silero 0.23 ms per frame (about 139 sessions per core, against 315 on the M3 Max), which fits the loop saturating between 100 and 150 sessions above. `httpx.AsyncClient` per request 8.78 ms, 0.05 ms with a shared context. Not the 32-session cause, but VAD on the loop is the next ceiling for the TASK-1098 100-stream goal.

### Local writer measurement
Real ioredis, the bridge's XADD arguments, unawaited frames, against a single-threaded stub in a separate process (12 µs per command, the cluster's measured average). 6 s per row on a shared laptop. It measures the client and the connection, not a real Redis. Latency is submit to ack, in ms.

| Streams x frames/s | XADD/s | Connections | p50 | p99 | Max |
|---|---|---|---|---|---|
| 32 x 50 | 1565 | 1 | 0.31 | 2.60 | 7.95 |
| 100 x 50 | 4878 | 1 | 0.28 | 1.88 | 19.55 |
| 200 x 50 | 9695 | 1 | 0.39 | 4.71 | 30.97 |
| 100 x 125 | 11734 | 1 | 0.39 | 5.06 | 19.16 |
| 32 x 50 | 1541 | 4 | 0.31 | 17.22 | 18.06 |
| 100 x 50 | 4874 | 4 | 0.28 | 5.73 | 13.29 |
| 200 x 50 | 9719 | 4 | 0.34 | 4.34 | 19.70 |
| 100 x 50, server stalls 100 ms each second | 4858 | 1 | 0.33 | 88.50 | 101.49 |
| same | 4871 | 4 | 0.35 | 99.39 | 107.39 |
| 100 x 50, server 200 µs per command | 4885 | 1 | 19.65 | 37.46 | 44.67 |
| same | 4899 | 4 | 26.01 | 51.69 | 62.92 |

Redis runs commands on one thread, so a slow or stalled server delays every connection equally. A pool would also put the single-FIFO ordering of the end-of-stream marker at risk, for no gain.

### Cluster read (Prometheus, read-only, no load generated)
- `sum(stt_ingest_lag_seconds_count)` is **0**: the series was registered and unit-tested under TASK-985, but `observe_ingest_lag` had no production caller. The gateway to STT hop has never been measured.
- The sweep's "XADD 11.2 µs" comes from Redis itself, so it cannot see a backlog in the client queue or on the socket. It does not by itself clear the writer; the local table above is the better evidence.
- 2026-11-04 05:14 to 05:34 UTC: decodes held at about 2 to 3.4 per second from 8 to 20 streams, with mean timed inference of 1.8 to 6.6 s. So decode does cap whisper.cpp, but EOU to final p50 reached 77 s at 16 streams, and about 70 s of that sits outside the inference timer and is unattributed.
- `hope-stt` CPU stayed near 1.2 cores from 8 to 20 streams. That fits one saturated thread, but cannot say which one.
- Correction to the #89 result comment: `Ring buffer overflow` is not evidence of a limit. That buffer is a write-only diagnostic window (TASK-946, `session.py`).

### Event-loop hypothesis: VAD ruled out as the main cause on this CPU (2026-11-07)
`StreamingPreprocessor.feed` is `async` but never awaits, so resample, denoise and Silero ONNX run synchronously on STT's one event loop (`preprocessor.py:665`, `silero_service.py:75`), and `preprocess_pool_size` has no consumer. Saturating that loop at 32 sessions would need about 1 ms per 32 ms frame. Measured with the owner's approval on an M3 Max, one ONNX thread, the real `SileroVADService` and `StreamingPreprocessor`, real speech, no denoiser (the seeded agent has `denoise.enabled: false`):

| Measure | Result |
|---|---|
| `process_chunk` per frame | p50 0.089 ms, p99 0.13 ms |
| `feed()` per 32 ms of audio | 0.101 ms, about 315 sessions per core |
| 32 sessions, real time, one loop (15 s) | 0.2 cores, frame lag p99 1.7 ms |
| 100 sessions | 0.54 cores, p99 0.9 ms |
| 200 sessions | 0.69 cores, p99 0.8 ms |

That is about 10 times below the cost needed, so a server core would have to be about 10 times slower for VAD alone to explain #89. One 170 ms p99 at 64 sessions did not recur at higher counts; the laptop was busy (load 8 to 16). Weights were the cached `silero_vad.onnx`, not the `onnx-community` file production pulls. Not covered: Redis reads, `record_frame`, persistence, partial and final dispatch, GIL contention from decode threads, a tenant with denoise on.

### TLS context per vLLM request (fixed)
`vllm_asr.py` built a new `httpx.AsyncClient` for every request, so each call rebuilds a TLS context on the event loop, even for plain HTTP, and opens a new connection. Measured here: 4.5 ms mean, against 0.12 ms with a shared context. At about 2 requests per session per second (assumed, not measured), 32 sessions would spend near 0.3 s of each loop second on this on an M3 Max. `openai_compatible_asr.py:97` already pools its client. Fixed by sharing one context. The connection stays per request on purpose, because the `draining` retry must be able to reach a sibling replica. Nothing ties this to #89 directly.

### What changed
- `_runtime.py`: the streaming Redis pool is raised to 4 connections per admitted session when that exceeds the client default, after the control-plane override (`test_streaming_redis_pool_bug089.py`). `test_streaming_runtime_retry.py` fixtures now supply a client, because the builder touches it.
- `vllm_asr.py`: one shared TLS context (`test_vllm_http_client_bug089.py`).
- `stt_ingest_lag_seconds` is now observed on every frame (`session_manager.py`, `_on_frame`). `AudioFrame.ts` is stamped at submission, so it spans writer, Redis, and the wait for STT to read.
- New `stt_gateway_audio_xadd_seconds`, submit to ack, on successful audio writes (`streamingAudioBridge.service.ts`, `stt-gateway.metrics.ts`). Rejected writes stay on `stt_gateway_audio_ingest_dropped_total`.
- Tests: `apps/stt/tests/unit/streaming/test_ingest_lag_bug089.py`, `streamingAudioBridge.xadd-ack.bug089.test.ts`.

### The breakdown #89 asked for
| Hop | Series |
|---|---|
| Client to gateway | Not measured server-side; load driver only |
| Gateway to Redis ack | `stt_gateway_audio_xadd_seconds` (new) |
| Gateway forward to STT read | `stt_ingest_lag_seconds` (now live; includes the row above) |
| STT queue before decode | Not measured directly; the remainder of commit latency |
| Inference, vLLM included | `stt_streaming_inference_latency_seconds` |
| Redis result to gateway | `stt_gateway_relay_lag_seconds` |
| Whole path to final | `stt_gateway_commit_latency_seconds` |

Replayed frames after a worker recovery inflate ingest lag, so read it on runs without a restart.

### Local vLLM run (2026-11-07, owner-requested, Apple M3 Max)
Model `taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16`, loaded by name at the owner's request. vLLM 0.33.0 with the `vllm-metal` 0.33.0 plugin in a throwaway venv, not `arcaenv`; the repo pins 0.30.0 on CUDA, so this is a different engine build. `apps/vllm/scripts/bench_concurrency.py` straight against vLLM, 7 s windows every 7 s, 40 s per step, one WAV, no `hope_vllm` shell.

| Streams | OK | Latency p50 ms | Commit p99 ms | Audio s/s | Final lag s | Keeps up |
|---|---|---|---|---|---|---|
| 1 | 5/5 | 567 | 1661 | 1.22 | 0.004 | yes |
| 4 | 20/20 | 518 | 1307 | 4.13 | 0.004 | yes |
| 8 | 40/40 | 512 | 1229 | 8.05 | 0.004 | yes |
| 16 | 80/80 | 6478 | 11556 | 12.13 | 3.36 | yes |
| 32 | 160/160 | 16042 | 50341 | 13.09 | 34.93 | no |

What this shows: the model loads and serves on vLLM, with no errors up to 32 streams. What it does not show: anything about Redis, because this path has no gateway, Redis or STT in it, and nothing about CUDA throughput. `vllm_metal/v1/stt_model_runner.py` loops over requests and transcribes each in one shot, with no continuous batching, so the ceiling near 13 audio-seconds per second is this plugin on this Mac. It neither supports nor contradicts the reporter's "vLLM is fast" on an RTX 6000 Ada.

Trap: `vllm serve` on the `/Volumes/aillusion` snapshot fails with `'utf-8' codec can't decode byte 0xb0`. The cause is most likely the macOS `._*` sidecar files there; a folder of symlinks to the real files loaded cleanly.

### Not done
- No full-stack run (real gateway, real STT service and vLLM together), no load test through the cluster's own Redis or STT.
- Other Python `from_url` clients keep the default pool (`guardrail`, `nlp`, `text`, STT `pubsub.py`); none was shown to park per-session readers, not audited further.
- `record_lock_wait` also has no production caller; left alone, out of scope.
- Redis Cluster / Sentinel stays deferred (OD-2).

### Cluster QA on `dev-734675c8` (2026-11-06 UTC, read-only)
Build confirmed from `hope-stt` health: `gitCommitSha` `734675c82`, `ciPipelineId` 1617. Pods `hope-api-68fd679f8f-85wb4`, `hope-stt-5ff57b9544-kxvnq`.

| Check | Result | Evidence |
|---|---|---|
| Both metrics exposed | PASS | `stt_gateway_audio_xadd_seconds` on `hope-api` `/metrics`, `stt_ingest_lag_seconds` on `hope-stt` `/metrics`, both with HELP and buckets |
| Both metrics scraped | PASS | Prometheus returns both, job `api-gateway` and job `stt`, count 0 |
| `_on_frame` observes ingest lag in the deployed code | PASS | `inspect.getsource` on the running module |
| Metrics read sensibly during one session | NOT RUN | No QA credential provided; the read-only UAT key was approved for codegen only. `stt_streaming_sessions_active` peak over 2 h is 0, so no audio has reached this build |
| Redis pool fix deployed | FAIL | `_runtime` has no `_REDIS_CONNECTIONS_PER_SESSION` or `max_connections`; `71437e05e` is not in `dev-2.3` |
| TLS context fix deployed | FAIL | `vllm_asr` has no `_tls_context`; `66109aff1` is not in `dev-2.3` |

`dev-2.3` merged this branch only up to `469e59657`. Dev admits 20 streams (log `max_concurrent: 20`), so the pool limit cannot be reached on dev either way.

**Defect in unmerged `71437e05e`, fixed in the follow-up commit (owner yes, 2026-11-07):** the pool is set to `streams x 4`, which lowers the limit below redis-py's 100 on small profiles: 80 on dev, 20 at 5 streams. Non-session work shares that client, and the change was meant only to raise the limit. The pool now keeps the client's own default as a floor: `max(default, streams x 4)`. Merge both commits together.

Recommendation: keep #89 open.

### Cluster re-check on `dev-1d0c6ecb` (read-only, no load, no new session)
`hope-stt` health reports `0.0.0-dev-2-3.1d0c6ecb`, and `579fda27c` is in `dev-2.3`. Pod `hope-stt-c865b4558-f4l4s`. Checks ran in a fresh process inside the pod, so the server's in-memory pool object was not read.

| Check | Result | Evidence |
|---|---|---|
| Pool limit is `max(client default, streams x 4)` | PASS (source) | `_build_session_manager` holds `pool.max_connections = max(pool.max_connections, streams * _REDIS_CONNECTIONS_PER_SESSION)`; redis-py 8.1.0 default 100, per session 4. 20 streams gives 100, 100 gives 400 |
| TLS context not rebuilt per request | PASS | Deployed `_http_client`, 5 clients, `ssl.create_default_context` called once; `CERT_REQUIRED`, `check_hostname` on. No network call made |
| No pool errors | PASS, weak | 0 `MaxConnectionsError` in the current pod log, but it holds no sessions; dev admits 20, so its limit stays 100 and never bites |
| Metrics during a real session | PARTIAL | Not run by this lane. Prometheus history shows one session, not more than 1 active, on an earlier build; see below |
| Session on `dev-1d0c6ecb` | NOT RUN | Counters are 0 on the new pods; no credential, none requested |

History reading, `max_over_time` over 3 h: 4,884 frames on both `stt_gateway_audio_xadd_seconds` and `stt_ingest_lag_seconds`, an exact match. XADD ack: 4,684 within 1 ms (95.9 percent), 4,855 within 5 ms, all within 50 ms. Ingest lag: all 4,884 within 50 ms, the lowest bucket. So at one stream neither hop adds visible delay. It says nothing about 16 or more streams.

Recommendation: keep #89 open until the Arca lab sweep. The fixes are confirmed present, but no run has exercised the pool above 25 sessions on real STT, or vLLM through the full path.

### Owner decisions
- OD-3: run the sweep at 16, 32 and 48 streams on the Arca lab server after deploying these metrics, reading the table above. That is the reporter's real architecture. The dev cluster is the wrong place: its vLLM ships at `replicas: 0`, and results do not transfer between GPUs. Recommended.
- OD-5: closed 2026-11-07, owner approved and the run is recorded above.
- OD-4: if ingest lag is the hop that climbs, profile the STT event loop before changing anything. Moving VAD off the loop is no longer the expected fix.

## Change History

- 2026-10-30: created from GitHub issue #89 (read-only investigation).
- 2026-10-31: OD-1 decided by the orchestrator under owner delegation: measure first. This ticket is absorbed into TASK-1098 (W0 measures the Redis audio writer against the 32+ concurrent failure; W1 sizes the pool/scale-out only on that evidence). OD-2 (Redis Cluster/Sentinel vs single instance) stays deferred, as TASK-1098 already records. No code change under this ticket; the open reporter questions (environment, failure signature) move to TASK-1098 W0.
- 2026-11-06: reopened to Review for issue #89 follow-up. Established the writer on `dev-2.3`, measured it locally, read the cluster, wired `stt_ingest_lag_seconds` and added `stt_gateway_audio_xadd_seconds`. No pool. OD-3 and OD-4 raised.
- 2026-11-07: owner asked for a local vLLM run on the named fp16 model. Recorded the result and its limits, moved OD-3 to the Arca lab server, raised OD-5.
- 2026-11-07: owner approved the Silero timing. VAD measured at about a tenth of the cost the hypothesis needed, so the hypothesis is withdrawn as the main cause. Recorded the per-request `httpx` client as a smaller candidate.
- 2026-11-07: GPU VM runs. Found and fixed the redis-py pool limit on the STT read side, shared the vLLM TLS context, recorded CUDA vLLM and real Valkey results. VM containers and images removed afterwards.
- 2026-11-06: cluster QA on `dev-734675c8`: metrics exposed and scraped; live session NOT RUN (no QA credential); pool and TLS fixes not in the build; defect recorded in unmerged `71437e05e`.
- 2026-11-07: owner approved the pool floor fix; a small capacity no longer lowers the limit.
- 2026-11-07: re-check on `dev-1d0c6ecb`: pool and TLS fixes confirmed in the running pod; metrics read sensibly on one earlier session from history; no session on this build.
