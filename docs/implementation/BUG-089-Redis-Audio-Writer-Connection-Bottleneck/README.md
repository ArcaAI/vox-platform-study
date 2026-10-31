# BUG-089: Shared Redis writer connection in the audio bridge suspected as the concurrency bottleneck (and Redis scale-out loses session state)

| Field | Value |
|---|---|
| Status | Completed (absorbed into TASK-1098 W0/W1) |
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
Not started.

## Change History

- 2026-10-30: created from GitHub issue #89 (read-only investigation).
- 2026-10-31: OD-1 decided by the orchestrator under owner delegation: measure first. This ticket is absorbed into TASK-1098 (W0 measures the Redis audio writer against the 32+ concurrent failure; W1 sizes the pool/scale-out only on that evidence). OD-2 (Redis Cluster/Sentinel vs single instance) stays deferred, as TASK-1098 already records. No code change under this ticket; the open reporter questions (environment, failure signature) move to TASK-1098 W0.
