
## Summary
#89 has two parts. **Part 1 (a shared writer slows audio):** the code on `dev-2.3` (`7eb72f20c`) still has one shared ioredis writer per gateway pod. That is the normal ioredis design. No measurement so far shows contention: XADD took 11 µs up to 19 streams (whisper.cpp). The reporter's vLLM setup has never been measured, but the metrics that can settle it shipped in `69379bf5e`. **Part 2 (Redis "pods" lost state):** this was an ops mistake, not a code bug. Every Redis client is standalone, so raising the replica count of the standalone Redis StatefulSet creates separate databases. Hash tags alone do not fix that.
What we lack against multi-node best practice: Redis HA, writer backpressure, a gateway session store that works across pods, and fleet-wide admission. Most of these are already planned in TASK-1098.
Next step: ask the reporter for the 3 histograms on their vLLM run, and decide on Sentinel vs Cluster (we recommend Sentinel). No code change is warranted for part 1 until the data shows it.

## Scope and method
Read-only. `hope-v2` `dev-2.3` @ `7eb72f20c`. `hope-v2-deployment` @ `d5ef1fc`. Issue #89 and its 5 comments as of 2026-11-20.
**Load test: NOT RUN.** It needs the STT and vLLM stack on a GPU. Neither the reporter's environment (Arca lab, RTX 6000 Ada, vLLM) nor a GPU is reachable from here, and the `*.taphuynh.dev` cluster is being retired.

## Findings: gateway (apps/api + @arcaai/applications)
| # | Fact | Where |
|---|---|---|
| A1 | Each pod has one shared writer, `writerRedis`, for every XADD (audio and control). Its options are `maxRetriesPerRequest: null`, so the offline queue is unbounded, and no `enableAutoPipelining` | `packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts:214-225,316-347,361-372` |
| A2 | Reads and writes use separate connections. Each result subscriber gets its own reader (a blocking XREADGROUP holds its socket) | same file `:244-250,501-512` |
| A3 | The gateway does not await audio writes. The XADD promise only handles errors, so ioredis pipelines frames back to back on the socket. There is no per-session in-flight cap. A failed XADD increments `droppedAudioFrames` | `apps/api/src/modules/streaming/stt-ws.gateway.ts:2591-2603` |
| A4 | Since BUG-089 there are histograms for submit-to-ack per XADD (client queue included) and for STT result relay lag | `stt-gateway.metrics.ts:139,156`; commit `69379bf5e` (2026-11-06) |
| A5 | Native `WsAdapter`, no Socket.IO. No cross-pod broadcast is needed, because each socket reads its own session's stream | `apps/api/src/main.ts:164-166` |
| A6 | The resume buffer and session state are in pod memory. A resume that lands on another pod is refused explicitly (`freshlyCreated`) and is not silently lost. Only the metadata marks are mirrored to Redis | `stt-ws.gateway.ts:400-406,575-590`; TASK-1098 gap G-5 |
| A7 | The Redis config contract is `{host, port, password}` only, so it has no Sentinel or Cluster form. Every TS client builds `new Redis({...})` | `packages/applications/src/services/baseServices/_meta/config/config.service.ts:298` |

## Findings: STT (apps/stt)
| # | Fact | Where |
|---|---|---|
| S1 | One redis-py client per worker. Its pool is raised to `max_concurrent_streams × 4` | `apps/stt/src/stt/streaming/_runtime.py:31,162,257-261` |
| S2 | Keys are `stt:{audio,result,control}:<id>` with no hash tag. Each stream command touches a single key, so it is cluster-safe per command | `apps/stt/src/stt/streaming/redis_streams.py:74-86,384,808` |
| S3 | Consumed audio is trimmed (`XTRIM MINID`). Streams get a TTL on close (1 h) and session metadata 24 h, so memory stays bounded | `session_manager.py:5509`; `session.py:713-724` |
| S4 | Admission is per pod (`CapacityGuard`), not fleet-wide | `apps/stt/src/stt/streaming/capacity_guard.py:18` |
| S5 | `stt_ingest_lag_seconds` measures the gateway-forward to STT-ingest hop | `apps/stt/src/stt/core/metrics.py:479,485` |

## Findings: deployment
| # | Fact | Where (`hope-v2-deployment`) |
|---|---|---|
| D1 | Redis is Valkey 8.1, a standalone StatefulSet with `replicas: 1`: AOF everysec, `maxmemory 512mb noeviction`, limits 1 CPU and 768Mi. It has no Sentinel and no replica | `deployment/k8s/components/data-tier/redis.yaml:29,45,63-80,100-101` |
| D2 | `hope-api`: 1 replica. The HPA scales on CPU 75 % (1–3 in base, 2–5 in prod). It does not scale on session count | `deployment/k8s/base/api.yaml:40,197-237`; `overlays/prod/hpa.yaml:10-11` |
| D3 | The EKS scale-30 component only enlarges the single instance (2gb) | `eks/components/scale-30-users/data-plane.yaml:76-104` |
| D4 | No ingress stickiness for the WS route. This matters because of A6 | grep found no session-affinity annotations |

## Verdict on #89
- **Part 1.** The cause the issue states does not hold. Redis runs commands one at a time on one thread, so adding connections adds no server-side parallelism. Each socket keeps its own order, so a pool lets frames of one session reorder unless sessions are pinned to connections. That fits the head-of-line blocking @nitikdias saw with a pool.
  Load: 100 streams × 32 KB/s is about 3.2 MB/s, at 5k–12k XADD/s. That is far below what one socket and one Valkey can handle. Before Redis, the per-pod limit is the Node event loop. Reported delay is therefore elsewhere (decode, the 20-stream guard, admission) until `stt_gateway_audio_xadd_seconds` says otherwise. It has **not been shown for vLLM**.
- **Part 2.** It reproduces only if someone scales D1 above 1. That makes N independent databases behind one Service. The fix is a topology with a single source of truth (primary + Sentinel, or Cluster with cluster-aware clients), not more replicas. Hash tags (`stt:{<id>}:audio`) help **only** with Redis Cluster plus cluster-mode clients. Today that is neither the TS nor the Python client. Hash tags are also a wire-contract change across TS and Python.

## Gaps vs multi-node best practice
1. No Redis HA. Redis is a single point of failure for streaming, BullMQ, Dramatiq and admission (D1, A7).
2. No backpressure on the writer. The ioredis command and offline queues are unbounded, and there is no queue-depth gauge (A1, A3). A Redis stall makes the gateway heap grow instead of shedding load.
3. A resume works only on the same pod, and there is no stickiness (A6, D4). Every rollout of the api breaks live sessions.
4. Admission is per pod (S4), and the HPA does not scale on sessions (D2).
5. The `noeviction` 512 MB limit is fixed, with no alert on it (D1; TASK-1098 B6).
6. Not gaps: separate reader and writer connections, single-key stream commands, MAXLEN plus MINID trimming, consumer groups with XAUTOCLAIM, no pub/sub on the audio path, and the writer-latency metrics.

## Recommended plan (sized per rule 01)
| Step | What | Tier |
|---|---|---|
| P0 | Get `stt_gateway_audio_xadd_seconds`, `stt_ingest_lag_seconds` and `stt_gateway_relay_lag_seconds` p95 from the vLLM run at 16, 32 and 64 streams, plus vLLM request time. Decide part 1 from that data. Raise `stt.streaming.maxConcurrent` first, or the 20-stream guard hides the writer | ops, no code |
| P1 | Runbook note: never scale `hope-redis` replicas | Trivial (docs) |
| P2 | Writer queue-depth gauge (`commandQueue` + `offlineQueue`), a per-session in-flight cap that closes the session with an explicit WS code, and `enableAutoPipelining` behind a measurement | Standard (applications + api) |
| P3 | Redis HA with Valkey primary + replica + Sentinel. Extend `getRedisConfig` to a sentinel form, along with ioredis `sentinels` and redis-py `Sentinel`. Do not use Cluster: the dataset is 90 MB, and Cluster brings CROSSSLOT rules to BullMQ and Dramatiq | Major (config contract, infra/deploy, TS + Py) |
| P4 | Gateway session store in Redis + fleet admission + scaling on sessions | Major: already TASK-1098 W1 (OD-3, G-5) |
| P5 | Hash tags and Redis Cluster | Only if one node cannot keep up after P0/P3. Major (wire contract) |
