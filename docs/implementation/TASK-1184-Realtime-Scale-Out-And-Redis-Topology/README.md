# TASK-1184: Realtime scale-out, zero-loss audio and Redis topology (GitHub #89)

| Field | Value |
|---|---|
| Status | **In Progress: Phase 5 (close-out), 2026-11-30.** All waves merged into `dev-2.3`; all 21 lab experiments (E-0 … E-20) done, every defect they found fixed and lab-rechecked unless the report row says otherwise (`results/scaling-experiments-report.md`). Lab torn down and dev restored on the latest build 2026-11-30 (Change History). Left for the owner: the GitHub PR and the #89 reply. Phase 3 plan approved 2026-11-20. |
| Approval | 2026-11-20, Tap Huynh (owner): decisions OD-1 to OD-29 (§8.1). **Phase 3 plan approved 2026-11-20** ("approve"), with permission to run subagents and sessions in parallel at a suitable model and effort (OD-30). OD-31 (per-tenant session cap is platform-admin only) and OD-32 (target GPU unknown: GPU-agnostic design) 2026-11-20. |
| Type | infrastructure + refactor |
| Tier | **Major.** Risk flags: config tier (Redis connection contract), public SDK/WS contract (acks, close codes, resume), infra/deploy (topology, autoscaling, multi-node), PHI (audio durability) |
| Branch | `dev-2.3` (`dev-2.2` frozen) |
| Source | GitHub `arcaai/project-hope#89` "Redis Writer Connection Bottleneck in hope-api-gateway During Concurrent Audio Sessions" (filed 2026-10-26 against dev-2.2) |
| Ticket number | **TASK-1184**. Owner approved "new ticket as recommended" on 2026-11-20. At that time TASK-1183 was the highest number in `docs/implementation/`, `docs/archive/`, `git log --all`, branches and worktrees. Re-scan before the first commit. |
| Scope rule | Owner, 2026-11-20: **this ticket is self-contained.** Capture every relevant detail, finding and task here. Leave the older ticket (TASK-1098) unchanged and do not link work back to it. Where content came from it, this README restates it. |
| Sources | `sources/` holds cited research notes from 2026-11-20. Every claim has a URL, `[V]` marks a claim verified from a primary page, and `UNVERIFIED`/`[U]` marks one that was not. Code facts are cited `path:line` against `dev-2.3` @ `7eb72f20c` and `hope-v2-deployment` @ `d5ef1fc`. |

---

## 0. Summary (≤ 5 lines)
- The single shared Redis writer is **not shown** to be #89's bottleneck. XADD took about 11 µs at 19 streams on whisper.cpp; the vLLM setup has not been measured.
- The multi-pod Redis failure came from scaling a standalone StatefulSet. That created separate databases.
- What actually blocks reliable 100+ session scale-out:
  - gateway session state is per pod, and a rollout aborts sessions;
  - the client gets no end-to-end audio ack, so a Redis restart can lose up to about 1 s, which the owner rejects;
  - Redis has no HA;
  - admission is per pod, and autoscaling uses CPU only.
- The plan has two deployment profiles: **S**, a standalone node, and **M**, multi-node, with an in-place migration from S to M. It also covers zero-loss audio through application acks, Sentinel through the official valkey-helm chart, and resume on any pod.
- It is proven on a simulated multi-node Proxmox cluster before any rollout.
- Decided 2026-11-20 (OD-1 to OD-32, §8.1): Profiles S and M, zero-loss through ack and replay, Cluster-ready now, Longhorn now, data-tier HA in scope. Phase 3 approved the same day.
- State (2026-11-30): every wave is merged into `dev-2.3` and all 21 lab experiments are done (report §3; findings of the last runs in §4.3). Open, not blocking: F-E13-6, F-E6-14/17/19, F-T2R-3/4, F-E15-2, abandoned-session audio retention. 2026-11-30: lab VMs destroyed, dev restored and running `dev-2.3` `6210375d4` (pushed to GitLab with deployment main); close-out waits for the GitHub PR and the #89 reply. Strategy v1: `results/multi-node-scaling-strategy.md`.

---

## 1. Requirement analysis

### 1.1 Problem as reported (#89)
1. Every concurrent audio session shares one Redis writer connection in `streamingAudioBridge.service.ts`. PCM chunks queue on it from 16–32 users, and sessions fail beyond 32.
2. Redis was scaled to several pods, and session state then "disappeared": a request reached pod B while the state was on pod A.
3. The reporter asks for a pool or per-session writers, a concurrency-safe writer, Cluster or shared state, and key affinity. A team comment proposes 4–8 pooled writers, which showed head-of-line blocking in testing, and hash tags such as `stt:{sid}:audio`.

### 1.2 Owner direction (2026-11-20)
- **D-1:** a new ticket, self-contained.
- **D-2:** the production environment does not exist yet, and its hardware is unknown: any GPU model, one GPU or many (OD-32). Use the **Proxmox dev environment to simulate multi-node**.
- **D-3:** prepare a plan for **multi-node experiments**.
- **D-4:** hospital environments are unknown. Ship a **standalone** solution and a **scale-to-multi-node** solution.
- **D-5:** EKS must have a **no-extra-cost** option, so no managed Redis bill.
- **D-6 to D-9:** research and recommend best practice.
- **D-10:** losing about 1 s of audio is **not acceptable** (SLA and quality).
- **D-11:** autoscaling on **CPU, GPU and sessions**.
- **D-12:** agreed, with best practice for rollouts.

### 1.3 Acceptance criteria (Given / When / Then). Each one becomes a test or experiment
| AC | Given | When | Then |
|---|---|---|---|
| AC-1 | A session opened on gateway pod A | The client reconnects and lands on pod B | It resumes with no duplicate and no missing final (seq-continuous). Owner/tenant checks still hold (404-over-403) |
| AC-2 | 20 live sessions on N ≥ 2 gateway pods | A rolling deploy of `hope-api` | 0 sessions lost, 0 audio frames lost, every final delivered once. The client sees only a reconnect |
| AC-3 | Live sessions, Profile S | Redis is killed and restarted | 0 acked audio frames lost. Unacked frames are replayed by the client and deduplicated |
| AC-4 | Live sessions, Profile M | The Redis primary is killed (Sentinel failover) | 0 acked frames lost, failover ≤ target T_fo (set from E-6), and no split-brain writes accepted |
| AC-5 | Fleet at capacity | A new session arrives | It is refused explicitly (HTTP 429 + `Retry-After` on create, or a defined WS close code). Admitted sessions keep their latency SLO |
| AC-6 | Redis stalls (pause or partition) | The gateway keeps receiving audio | Gateway memory stays bounded. The session sheds explicitly (close code + client replay), never silently |
| AC-7 | Load rises past the per-pod session target | — | The gateway and STT scale out on the session/latency signal. Scale-down never cuts a live session |
| AC-8 | Profile M, live sessions on a node | The node is powered off | Sessions on it resume elsewhere within T_node, and acked audio is not lost |
| AC-9 | An unknown hospital cluster | Install Profile S or M | Preflight checks pass or fail with a clear reason (nodes, GPU, storage class, CPU flags, disk latency) |
| AC-10 | Any overlay | Someone sets `hope-redis` replicas > 1 without the HA component | CI rejects the render |
| AC-11 | The reporter's environment or the experiment cluster | A sweep at 16/32/64 streams | Per-hop p50/p95 are published (gateway→Redis ack, ingest lag, decode, relay), so #89 is answered with data |

### 1.4 Out of scope
- TTS (owner rule).
- Model choice. Any model load needs owner approval, naming the model.
- A production environment: no hardware yet, and its GPUs are unknown (D-2, OD-32).
- ~~Postgres, MinIO and Vault HA~~: **in scope since OD-20** (§5.10).

### 1.5 Assumptions
- 16 kHz mono PCM16 = 32 KB/s per session, at 10–125 frames/s.
- 100 sessions ≈ 3.2 MB/s and 5k–12.5k XADD/s.
- Consultations run minutes, up to 30+ min.

---

## 2. Current state (verified, `dev-2.3`)

### 2.1 Realtime path
```
browser / vox-node ──WS /ws/stt/stream──▶ apps/api SttWsGateway (native ws, WsAdapter)
     │ un-awaited XADD stt:audio:{sid} (one shared ioredis writer per pod)
     ▼
Redis Streams (Valkey 8.1 standalone) ──XREADGROUP──▶ apps/stt session_manager ──▶ engine (whisper.cpp | faster-whisper | vLLM | cloud)
     ▲                                                     │ XADD stt:result:{sid}
     └──── gateway XREADGROUP BLOCK 500 ms, one connection per subscriber ◀┘   + segment outbox HTTP → gateway
```

| # | Fact | Evidence |
|---|---|---|
| F-1 | One shared writer per pod for audio and control XADD. `maxRetriesPerRequest: null`, offline queue on, so the queue is unbounded. No autopipelining | `packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts:214-225,316-347,361-372` |
| F-2 | The reader is separate. Each result subscriber gets its own blocking connection | same file `:244-250,501-512` |
| F-3 | Audio XADD is not awaited, so frames pipeline back to back. No per-session in-flight cap. A failed XADD only increments `droppedAudioFrames` and sends `BRIDGE_ERROR` | `apps/api/src/modules/streaming/stt-ws.gateway.ts:2591-2603` |
| F-4 | **No end-to-end audio ack.** The client is never told which frames are durable. Audio replay after reconnect is left to the SDK consumer (`onReconnected`). The SDK resume replays *results* by `lastSeq`, not audio | `stt-ws.gateway.ts:2959-2990`; `packages/agentic-sdk-v2/src/core/SttWebSocketClient.ts:1325-1333` |
| F-5 | Gateway session state, the resume ring (200) and grace timers live in pod memory. A resume landing on another pod is refused explicitly (`freshlyCreated`). Only metadata marks are mirrored to Redis | `stt-ws.gateway.ts:400-406,575-590` |
| F-6 | **SIGTERM aborts every live session.** `onModuleDestroy` calls `removeSession(…, true)`. Rollout settings: preStop `sleep 10`, grace 60 s, maxSurge 1, maxUnavailable 0 | `stt-ws.gateway.ts:870-903`; deployment `deployment/k8s/base/api.yaml:46-56,75` |
| F-7 | `WsAdapter` uses the `ws` default `maxPayload` of 100 MiB | `apps/api/src/main.ts:166` (no `maxPayload` set anywhere) |
| F-8 | Writer metrics exist: `stt_gateway_audio_xadd_seconds` (submit to ack, client queue included), `stt_gateway_relay_lag_seconds`, `stt_ingest_lag_seconds`. **No Prometheus gauge of active sessions on the gateway**: the open-socket count goes only to a Redis key | `stt-gateway.metrics.ts:80,91,139,156`; `apps/stt/src/stt/core/metrics.py:479`; commit `69379bf5e` |
| F-9 | SDK reconnect is **off by default** (`autoReconnect`), with exponential backoff plus 50 % jitter, max 5 attempts, and an episode bounded by `resumeGraceMs` | `SttWebSocketClient.ts:112-146,1171-1172` |
| F-10 | STT: one redis-py client per worker, pool sized `max_concurrent_streams × 4`. Single-key stream commands, no hash tags | `apps/stt/src/stt/streaming/_runtime.py:31,162,257-261`; `redis_streams.py:74-86,384,808` |
| F-11 | STT trims consumed audio (`XTRIM MINID`) and sets stream TTL 1 h and session metadata TTL 24 h on close | `session_manager.py:5509`; `session.py:713-724` |
| F-12 | The raw recording is uploaded at close and is built from frames STT **consumed**. A frame lost in Redis is missing from both transcript and recording | `session_manager.py:6338,7164` |
| F-13 | STT admission is per pod (`CapacityGuard`, asyncio lock over an in-process set). Profile caps are 100/40/20. The RTX 6000 Ada is not matched, so it falls back to 20 (#89 comment) | `apps/stt/src/stt/streaming/capacity_guard.py:18-43`; `execution_profile.py:161-212` |
| F-14 | STT worker id is random per start (`stt-<uuid8>`). There is no periodic orphan sweep | `_runtime.py:265` |
| F-15 | The vLLM ASR client semaphore is unbounded when `max_concurrent` is unset | `apps/stt/src/stt/.../vllm_asr.py:57,61-93` |
| F-16 | whisper.cpp serialises decodes per model per process. faster-whisper batches across sessions (`CrossStreamBatcher`) | `whisper_cpp_asr.py:133-136`; `cross_stream_batcher.py:105-167` |
| F-17 | Egress backpressure: a governed `bufferedAmount` watermark coalesces partials, and finals are never dropped | `stt-ws.gateway.ts:225,267` |

### 2.2 Redis consumers (why topology is a platform change)
| Consumer | Facts |
|---|---|
| Config contract | TS `getRedisConfig()` returns only `{host, port, password}`. All six Python services and vLLM read `REDIS_URL` | `config.service.ts:298`; `apps/*/core/config.py` `redis_url` |
| Connection sites | About 10 `new Redis(...)` in TS (`packages/applications`, `apps/api`). About 10 `from_url`/`Redis(` in Python |
| BullMQ | 29 queue registrations (about 15 queues) inside the gateway |
| Lua / MULTI | About 29 TS files (locks, leases, capacity, idempotency, retention…) |
| Dramatiq | STT batch broker (`apps/stt/src/stt/core/messaging/broker.py`). The gateway hand-builds the Dramatiq wire format (`HSET dramatiq:stt_batch.msgs`, `RPUSH`) in `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts` |
| Streams | `stt:audio|result|control:{sid}` (+ consumer groups), `stt:session:{sid}` hash 24 h, `stt:worker:{wid}` heartbeat 30 s, outbox hashes (90 s lease) |

### 2.3 Deployment (`hope-v2-deployment`)
| Item | Fact | Evidence |
|---|---|---|
| Environments | `dev` is the only live one: **single k3s node** `dell`, a Proxmox VM with 48 vCPU, about 63 GiB and 2× RTX 2000 Ada 16 GB time-sliced to 8 units. `standalone` overlay (in-cluster data tier for hospitals) has no Argo app. `staging`/`prod` are shape only. EKS overlays `aws-dev`/`aws-prod` exist, with no managed Redis overlay | `README.md:162-170,346-357` |
| Redis | Valkey 8.1 StatefulSet `replicas: 1`, AOF `everysec`, RDB off, `maxmemory 512mb noeviction`, limits 1 CPU / 768Mi. EKS scale-30 raises it to 2gb | `components/data-tier/redis.yaml:29,45,63-80,100-101`; `eks/components/scale-30-users/data-plane.yaml:76-104` |
| Gateway | `replicas: 1`. HPA on CPU 75 %: 1–3 in base, 2–5 in prod. No WS stickiness | `base/api.yaml:40,197-237`; `overlays/prod/hpa.yaml:10-11` |
| Storage | Every PVC is `local-path`, so it is pinned to the node | `components/data-tier/redis.yaml:116` |
| Autoscaling | KEDA is **not installed** anywhere. The inference-scaling standard (signals C-1, C-2, C-11a) exists, with scalers off until measured | `docs/inference-scaling.md:3-19,106-142` |

### 2.4 Measurements so far (whisper.cpp, dev, build `dev-915e4970`, 2026-11-04)
| Streams asked | Started | Lost | EOU→final p50 / p95 |
|---|---|---|---|
| 1 | 1 | 0 | 0.3 / 0.7 s |
| 8 | 8 | 0 | 3.1 / 10.4 s |
| 12 | 12 | 0 | 28.0 / 80.1 s |
| 16 | 16 | 0 | 77.3 / 128.0 s |
| 32 | 20 (12 refused 503) | 3 (half-open, 1006) | 94.3 / 140.6 s |

Across the sweep:
- **Redis:** average command time about 12 µs, XADD 11.2 µs, memory peak 90 MB of 512 MB.
- **Gateway:** event-loop p99 ≤ 22 ms.
- **vLLM ASR, direct to the engine (inference-scaling §4):** 64 streams healthy (p99 0.45 s); 96 streams overloaded (p99 9.1 s, queue 37–66).
- **Not measured:** the live path on vLLM end-to-end, and the reporter's RTX 6000 Ada.

---

## 3. Root-cause verdict on #89
| Claim | Verdict | Why |
|---|---|---|
| The shared writer serialises audio | **Not supported** by the data up to 19 streams. Unknown for vLLM | Redis executes commands on one thread, so a pool adds no server parallelism. One socket keeps per-key order; a pool breaks cross-connection order unless sessions are pinned. That explains the HOL seen with the pool (`sources/issue-89-research-ws-gateway.md` §1). Load at 100 sessions is far below one connection and one instance |
| Several Redis pods lost state | **Configuration error** | Replicas need `replicaof`, Sentinel or Cluster. Several StatefulSet replicas are N independent databases (`sources/issue-89-research-redis-topology.md` §1) |
| Hash tags fix it | **No** | They matter only on Redis Cluster with cluster-mode clients, which we do not run. They also change a TS↔Python wire contract |
| What actually limits scale | Decode throughput and the admission cap (F-13, F-16); state per pod (F-5, F-6); no audio ack (F-4); no HA; per-pod admission | §2 |

---

## 4. Best practices (research summary; details and URLs in `sources/`)

### 4.1 Redis topology and HA
1. **HA needs independent failure domains.**
   - Sentinel needs ≥ 3 Sentinels.
   - Cluster needs ≥ 3 primaries, 6 recommended.
   - On one node, neither protects against loss of the node.
   - Source: `research-redis-topology` §1.
2. **Replication is asynchronous.**
   - `WAIT`/`WAITAOF` raise durability, but the docs say explicitly that they do **not** guarantee a write survives a failover.
   - The strongest single-primary setting is `WAITAOF 1 1` + `min-replicas-to-write 1` + a small `min-replicas-max-lag`.
   - `WAITAOF` exists since 7.2, so it is on Valkey 8/9 `[V]`.
   - Valkey 9 adds coordinated failover, but no durability feature was found.
   - Source: `r2-durability-ha` §1–2.
3. **`appendfsync always`** uses group commit, but no primary-source cost figure exists. Measure it on the target disks.
4. **Cluster criteria.**
   - No primary source gives numeric thresholds.
   - 5k–12.5k XADD/s and < 1 GB of data do not justify sharding.
   - Cluster requires:
     - a hash-tag prefix in BullMQ (supported);
     - same-slot keys for every Lua/MULTI;
     - Dramatiq is **not** Cluster-compatible, because its `dispatch.lua` builds keys from ARGV.
   - Source: `r2-durability-ha` §6.
5. **Packaging (late 2026).**
   - **Official `valkey-io/valkey-helm` 1.0.0 GA, 2026-11-13** (verified on its GitHub release, BSD-3). It covers standalone, replication, Sentinel (≥ 2 data pods + 3 Sentinels), persistence, exporter, TLS and PDB.
   - `valkey-operator` 0.9 is alpha, cluster-only and not production-ready.
   - OT-Container-Kit `redis-operator` is mature (Apache-2.0), but Valkey support is UNVERIFIED.
   - **Avoid:** Bitnami (versioned images moved behind a paid tier after 2025-08-28) and Spotahome (archived; verified via GitHub API).
   - Chart warnings: an unplanned failover can lose the last acked writes, and a replica restarted empty can wipe the data set. Replicas must persist.
6. **EKS at no extra cost.** Run the same chart in-cluster on EC2 + gp3.
   - EBS volumes are AZ-bound, so pin each pod's PVC to its AZ and spread with `topologySpreadConstraints` plus a PDB.
   - Hidden cost: cross-AZ replication traffic at about $0.01/GB each way.
   - Estimate: 100 sessions running 24/7 and replicated to 2 replicas ≈ $330/month. Our arithmetic, with unconfirmed assumptions. The real figure scales with session-hours.

### 4.2 Clients (topology-independent connection spec)
- **ioredis:**
  - Sentinel needs `sentinels`, `name`, `sentinelPassword`, `enableTLSForSentinelMode`, and `reconnectOnError` returning `2` on `READONLY`.
  - Blocking readers need `blockingTimeout` plus a finite BLOCK, and must handle `NOGROUP` after a failover.
- **redis-py:**
  - **No sentinel URL scheme**, so config must be structured (`Sentinel.master_for`).
  - **Open bug `redis/redis-py#3874`** (verified open): the asyncio `SentinelConnectionPool` does not re-resolve the master on retries. We need a workaround or wrapper.
- **Dramatiq:** `RedisBroker(client=master_for(...))` works.
- **BullMQ:** works with Sentinel through an ioredis connection.
- Source: `r2-durability-ha` §5.

### 4.3 Write path
1. **One connection plus pipelining** is the documented pattern.
   - `enableAutoPipelining` builds a pipeline **per key**, flushed on `setImmediate`, so order holds within a key, and one session is one key.
   - Re-sending on reconnect may **duplicate** an XADD `[U]`, so carry a per-session seq for dedup.
2. **Backpressure is ours to build:**
   - per-session in-flight cap and global queue cap;
   - shed with an explicit close;
   - `maxPayload` ≈ 64 KB for audio frames `[U arithmetic]`;
   - `ws` `pause()`/`resume()` for inbound.
3. **Benchmark:** 1 connection vs N session-pinned connections, measuring XADD ack p99, event-loop lag and CPU.
- Source: `research-ws-gateway` §1, `r2-autoscale-rollout` §4.

### 4.4 Zero-loss delivery (D-10)
- Every reliable messaging system pairs **producer acks** with **idempotent replay**, whatever the broker topology. Examples: Kafka `acks=all` + idempotent producer, NATS JetStream PubAck + `Nats-Msg-Id` dedup window, MQTT QoS 1.
- Redis cannot give zero loss across failover on its own. **The client must hold unacked audio and replay it.**
- Valkey has no XADD idempotency option; Redis 8.6 IDMP is Redis-only. Dedup must therefore come from either:
  - explicit monotonic entry IDs (a duplicate XADD with an ID ≤ the last ID is rejected), or
  - consumer-side seq dedup.
- Source: `r2-durability-ha` §1.

### 4.5 Rollouts, drain and resume (D-12)
- The rollout sequence:
  1. Readiness false, so the pod stops admitting.
  2. Signal clients to reconnect.
  3. Wait for in-flight work, then exit.
- Close codes (IANA): `1012` Service Restart, `1013` Try Again Later.
- In Discord's protocol a resume is allowed after any close **except** 1000 and 1001, so **do not use 1001 on drain** `[V]`.
- Size the grace period for draining in-flight writes, not for consultation length. LiveKit sets 5 h because it keeps sessions pinned. We externalise state instead.
- Resume on any pod requires these outside pod memory:
  - the session record;
  - the outbound result ring;
  - the inbound audio ack seq;
  - an **ownership lease with an epoch fencing token**, checked in Lua on every write. A bare TTL does not prevent two owners.
- Client reconnect uses jittered backoff, already in the SDK (F-9).
- Source: `r2-autoscale-rollout` §2–3, `research-ws-gateway` §2–3.

### 4.6 Autoscaling (D-11)
- **HPA with several metrics takes the maximum** across them. KEDA passes the HPA `behavior` through; KEDA `fallback` does not cover CPU/memory triggers `[V]`.
- **Gateway signal:** sessions per pod, with CPU and memory as secondary metrics. CPU alone is a weak proxy for a socket-bound process.
- **GPU workers:**
  - GPU utilisation is a poor signal `[U, secondary]`.
  - Under time-slicing, DCGM cannot attribute metrics per container `[V]`.
  - Use slot occupancy, queue/lag and latency. HOPE's own measured standard for vLLM ASR is engine queue + latency p95 (inference-scaling §4).
  - The vLLM production-stack's only KEDA example uses `vllm:num_requests_waiting`.
- **Scale-down** needs a long stabilisation window and must never remove a pod holding sessions without a drain.
- **Node layer:** a fixed pool on-prem. On EKS, Karpenter GPU NodePools (cost). Optional.
- Source: `r2-autoscale-rollout` §1.

### 4.7 Multi-node k3s on Proxmox (D-3, D-4)
1. **k3s HA:**
   - 3 servers with embedded etcd.
   - **SQLite → etcd in place:** restart the existing server with `--cluster-init`, then join more servers `[V]`.
   - Minimums: 2 cores / 2 GB per server and 1 core / 512 MB per agent.
   - Ports: 2379-2380 and UDP 8472.
2. **etcd** is "very sensitive to disk write latency". Put server VMs on a separate datastore and track fsync p99.
3. **GPU passthrough VMs cannot live-migrate.** 2 physical GPUs allow at most 2 GPU nodes. Time-slicing is configured per node by label.
4. **ServiceLB gives no virtual IP.** Use kube-vip or MetalLB (`--disable=servicelb`).
5. **Storage:**
   - `local-path` PVs are pinned to their node.
   - Longhorn recommends 2 replicas and `strict-local` for apps that replicate themselves. So **replicate Valkey and Postgres at the application level, not with block replication underneath**.
   - Longhorn node power-off: NotReady after about 1 min, pods evicted after about 5 min. RWO pods hang unless "Pod Deletion Policy When Node is Down" is set.
6. **Faults:**
   - `qm stop` is a hard power-off; `qm shutdown` is graceful.
   - Chaos Mesh NetworkChaos covers partition, delay and loss.
   - Load: our own real-time PCM driver (`pnpm load:stt-concurrency`). k6 `k6/websockets` binary-frame support is UNVERIFIED, so pilot it first.
7. **Pitfalls:**
   - Restoring one VM snapshot rewinds that etcd member. Use `k3s etcd-snapshot` (every 12 h, keeps 5).
   - Set `balloon: 0` on server, data and GPU VMs.
   - The CPU type must be `host` or `x86-64-v3`: the default `x86-64-v2-AES` has no AVX.
- Source: `r2-multinode`.

---

## 5. Target design (recommendation, pending §8)

### 5.1 Two deployment profiles, one manifest set
| | **Profile S: standalone node** | **Profile M: multi-node** |
|---|---|---|
| Kubernetes | k3s single server. Start with `--cluster-init` (etcd) so S→M needs no datastore change | k3s 3 servers (embedded etcd) + CPU agents + GPU agents (tainted, labelled). kube-vip VIP |
| Redis | Valkey standalone. AOF; `appendfsync` from E-3 (`always` or `everysec` + `WAITAOF 1 0`). Keys already hash-tagged (OD-6) | **Sentinel** (OD-22) via valkey-helm 1.0: primary + 2 replicas + 3 Sentinels, one per node (anti-affinity). `min-replicas-to-write 1`, `WAITAOF 1 1`, persistent replicas on `local-strict`. Valkey Cluster runs only in the lab until valkey-operator 1.0 |
| Audio durability | Application ack + client replay (§5.3) | Same, plus replica acks |
| Gateway | 1 replica allowed. Resume from Redis | ≥ 2 replicas, PDB, KEDA on sessions/pod |
| STT | Per-node GPU workers. Fleet admission in Redis | Same, plus worker lease/handoff |
| Storage | `local-path` | **Two classes (OD-23):**<ul><li>`longhorn-replicated` (Longhorn 1.12.x, v1 engine, 2 replicas, node-down pod deletion policy on) for volumes with no application replication</li><li>`local-strict` for Postgres, Valkey, MinIO (XFS) and etcd</li></ul>Longhorn backups never target a MinIO that itself runs on Longhorn |
| Rollout | Drain + 1012 + resume. A single replica rolls with maxSurge 1 | Same |
| Data tier (OD-20) | <ul><li>Postgres: CNPG `instances: 1`</li><li>MinIO/silo: single drive</li><li>Vault: Raft with 1 voter</li><li>Temporal: 512 shards</li></ul> | <ul><li>**Postgres:** CNPG 3 instances, sync `any 1`, `dataDurability: required` (OD-27), `failoverQuorum`, `Pooler` in transaction mode (Prisma `max_prepared_statements > 0`), migrations and Temporal on `-rw`, Barman Cloud backups</li><li>**MinIO/silo:** distributed across ≥ 4 workers, XFS JBOD</li><li>**Vault:** Raft with 3 voters (5 recommended), auto-unseal (OD-25)</li><li>**Temporal:** ≥ 2 replicas per service, 512 shards, SQL visibility on CNPG</li></ul> |
| Minimum nodes | 1 | **3 servers + ≥ 4 workers** (OD-24) |
| EKS | n/a | Same as M, on EC2 + gp3 across 3 AZs, with `topologySpreadConstraints` (D-5) |

- **S → M migration in place:**
  1. Join servers and agents.
  2. Enable the `ha-data-tier` component, which adds replicas (`replicaof`) and then Sentinels.
  3. Clients switch to Sentinel mode by configuration only (§5.2).
  4. Raise replicas and turn on KEDA.
- **Preflight check (AC-9):**
  - node count and roles;
  - GPU model/driver;
  - storage class;
  - AVX;
  - disk fsync p99;
  - Redis mode vs replica count.

### 5.2 Redis connection spec (D-7)
- **One structured spec**, declared once:
  - `mode: standalone | sentinel`;
  - `endpoints[]`;
  - `sentinelName`;
  - `tls`;
  - secret refs: passwords come from the secret store, never env literals.
- It is a transport bootstrap value, which is allowed in env/config per rule 00.
- TS and Python (`packages/py-env`) each expose **one client factory per role**:

  | Role | Settings |
  |---|---|
  | `command` | finite retries |
  | `audio-writer` | bounded queue + autopipelining after E-2 |
  | `blocking-reader` | `blockingTimeout`, finite BLOCK, NOGROUP recovery |
  | `bullmq` | as BullMQ requires |
  | `broker` | Dramatiq client |

- All ~20 connection sites move to these factories.
- `reconnectOnError` handles READONLY.
- A workaround is required for `redis-py#3874`.
- **`cluster` mode is in the spec** (OD-6): ioredis `Redis.Cluster` (with `natMap` where needed) and redis-py `RedisCluster`. A factory refuses a multi-key command or Lua call whose keys are not same-slot. That check is enforced by a test over every Lua/MULTI site (Q-3).

### 5.3 Zero-loss audio (D-10)
1. **The client numbers each frame** (`seq`, already used for audio) and keeps a bounded replay buffer of unacked frames. Proposal: 30 s ≈ 1 MB per session.
2. **The gateway acks** the highest contiguous seq whose XADD resolved. In Profile M it acks after `WAITAOF`, batched per 100–250 ms rather than per frame.
   - **Gap found 2026-11-20 (strategy v1 review):** the merged ack (W2) fires when XADD resolves; `WAITAOF` is not in the code. Under `everysec` a node power loss can still lose acked audio. Closed by **W2b** after W5b merges (same files): one `WAITAOF` per ack interval on the writer connection (it covers every prior write on that connection), with the level (`none` / `local` / `replica`) as a settings descriptor that Profile M sets to `replica`. E-3 picks Profile S's level.
   - **As built (L-W2b, §10.6):** the wait runs on a SIBLING connection after a probe write, not on the writer. `WAITAOF` blocks its connection, so XADDs behind it would stall (measured: a PING queued behind `WAITAOF 0 1 300` answered after 309 ms). Coverage still holds: `WAITAOF` covers the client's last write by GLOBAL replication offset, and the probe is written after those XADDs resolved. A writer reconnect or an endpoint mismatch is reported as unmet, never as durable.
   - Ack is a new server→client frame `{type:'audio_ack', seq}`: an SDK contract change in both SDKs.
3. **On reconnect or resume**, the client resends frames with `seq > lastAckedSeq`.
4. **Dedup:** pick one of
   - (a) XADD with explicit ID derived from seq, rejected if ≤ last ID; or
   - (b) STT dedups by seq.
   - Option (a) needs a check of the ingest-lag/relay metrics that parse entry IDs. D-14.
5. **SLA statement:** acked audio is never lost. Unacked audio is lost only if client and server fail together. Measured by E-4 to E-8.

### 5.4 Gateway resume on any pod + drain (D-12)
- **Redis session store:**
  - `SessionInfo`;
  - result resume ring (bounded, 200);
  - grace deadline;
  - last audio ack seq;
  - owner lease with epoch fencing (Lua compare-and-set on every owner write).
- Keep the 404-over-403 owner/tenant checks and close 4409 on a duplicate owner.
- **SIGTERM** replaces the abort-all in F-6:
  1. readiness false;
  2. stop admitting;
  3. flush in-flight XADDs and acks;
  4. close sockets with **1012** and a reconnect hint;
  5. release leases;
  6. exit.
- Grace period sized for the drain (measured in E-5), not for consultation length.
- **The SDK** treats 1012/1013 as resumable with jittered backoff. `autoReconnect` stays opt-in or becomes the default (D-15).

### 5.5 STT worker ownership
- **Stable worker identity** = pod name, so restarts within the heartbeat TTL do not orphan sessions (F-14).
- **Periodic orphan sweep** every 10–15 s on every pod, with an **atomic claim** (Lua `SET owner NX PX` with epoch).
- **Drain hand-off** at the next utterance boundary: mark `HANDOFF` on `stt:control`, let a peer claim, then `XAUTOCLAIM` pending audio.
- Seq dedup on the consumer.

### 5.6 Admission and per-tenant caps
- Fleet-wide admission in Redis (Lua counters, global + per-tenant, leases reclaimed from worker heartbeats). It replaces the per-pod `CapacityGuard`.
- Over capacity: HTTP 429 + `Retry-After` on create, and a defined WS close code (1013 with a JSON retry hint; OD-16).
- Governed settings:
  - `stt.capacity.maxStreams` (SYSTEM);
  - `stt.capacity.perTenantMaxStreams` (tenant → SYSTEM cascade; written by platform admins only, OD-31).
- Defaults come from the measured knee at 70–80 %.
- The vLLM client gets a bounded `max_concurrent`, sourced from the serving spec (F-15).
- Add an RTX 6000 Ada execution profile (#89 comment). Its value comes from measurement. It is one example, not the target: any GPU without a measured profile gets the conservative floor until calibrated (OD-32).

### 5.7 Autoscaling (D-11)
| Tier | Primary | Secondary | Scale-down |
|---|---|---|---|
| `hope-api` | `hope_gateway_sessions_active` per pod (new gauge, F-8) | CPU, memory (HPA max of metrics) | Stabilisation ≥ 15–30 min + drain; PDB |
| Live STT (`hope-stt`) | slot occupancy (fleet session gauge / free slots) | EOU→final latency p95 | Only through hand-off (§5.5) |
| vLLM ASR pool | engine queue `hope:inference_replica_waiting:sum` + latency p95 `hope:inference_replica_latency_p95:seconds` (existing standard) | RTF | Existing standard |
| Batch STT | Temporal backlog per pool (§5.8) | job wait | — |
| GPU nodes | Fixed on-prem. On EKS optional Karpenter GPU NodePool | — | — |

- Install KEDA through Argo (Git only).
- Never scale on GPU utilisation.
- Time-slicing gives no memory isolation, so capacity comes from measured slots.
- Thresholds come only from measurement (E-1, E-2, E-9).

### 5.8 Batch transcription off Dramatiq (restated here because it changes the Redis contract)
- Move batch STT to **Temporal**:
  - one activity task queue per GPU pool (`stt-batch-<pool>`);
  - heartbeat checkpoints;
  - bounded retry;
  - cancellation propagated into decode;
  - an encrypting payload codec with claim-check, so no PHI goes in the payload;
  - per-tenant in-flight cap and round-robin release.
- The gateway starts the workflow with `@temporalio/client`, idempotent by job id, and stops hand-building the Dramatiq wire format.
- Behind flag `stt.batch.engine = dramatiq | temporal`. Remove Dramatiq after one stable release.
- Note: a `uv.lock` change rebuilds every Python image.
- Removing Dramatiq takes away the only consumer that is incompatible with Cluster and needs a custom Sentinel client.

### 5.9 Operations
- **Runbook rule:** never scale `hope-redis` replicas without the HA component, enforced by a CI render check (AC-10).
- **Alerts:**
  - Redis memory at 70 % of `maxmemory`;
  - `noeviction` write rejections;
  - AOF errors;
  - failover events;
  - replica lag;
  - `stt_gateway_audio_xadd_seconds` p99;
  - ingest/relay lag;
  - dropped frames.
- **Redis sizing:** measure at 130 streams. Size `maxmemory` against a worst-case backlog. 100 sessions × 10000 frames × 640 B ≈ 640 MB > 512 MB today, so cap MAXLEN per session from capacity.
- **`@Cron` audit:** every cron runs on every gateway pod. Each needs a Redis leader lock (`SET NX PX`) or proof that it is idempotent.

### 5.10 Cluster readiness and data-tier HA (OD-6, OD-18, OD-20, refined by OD-22 to OD-29)
- **Cluster readiness (OD-6):** this is independent of which topology is deployed, and it lands before Profile M.
  1. Hash-tag the session keys: `stt:{<sid>}:audio|result|control|session`. This is a TS↔Python wire contract, so it needs a dual-read window for live sessions (Q-3).
  2. BullMQ gets a hash-tag prefix (Q-3 decides one tag or several).
  3. Audit every Lua/MULTI site for same-slot keys, guarded by a test.
  4. Remove Dramatiq (W5).
  5. Add `cluster` mode to the connection spec.
  6. Run lab experiment E-13 against a Valkey Cluster.
- **Data-tier HA (OD-20):**
  - Postgres (Q-4), MinIO (Q-5), Vault (Q-6) and Temporal (Q-8) each get a Profile M topology, an S → M migration and a failure experiment (E-14).
  - Longhorn is installed in Profile M as `longhorn-replicated`. Self-replicating stores use `local-strict` (OD-23).
- **S → M migrations of the data tier:**

  | Store | Migration |
  |---|---|
  | Postgres | Today's StatefulSet → CNPG through a `pg_basebackup` replica cluster, then promote (near-zero downtime; check collation and image compatibility first). Fallback: `initdb.import` offline. Then `instances: 1 → 3` |
  | Vault | file → raft with an **offline** `vault operator migrate`, then `raft join` for voters 2 and 3. Switch to auto-unseal through a seal migration (existing `vault-seal-migration.md`) |
  | MinIO | a new distributed silo deployment, then an `mc mirror` cutover. A single-drive deployment cannot be expanded (OD-28) |
  | Temporal | new environments get 512 shards on CNPG. **Dev is rebuilt now** (OD-26, W0b) |
  | Valkey | standalone → `replicaof` replicas → Sentinel (valkey-helm), with no key change thanks to the hash tags |
- **Code fixes found by the inventory** (W5b, except where noted):
  - **W1 (OD-29):** replace `KEYS` + multi-key `DEL` in `rate-limiting.service.ts:210`.
  - `REFRESH_TOKEN_CONSUME_LUA` must declare the family key in KEYS.
  - Redesign the lifecycle `PUBLISH`/`ACTIVITY`/`LIVE_REPLAY` scripts, which mix consultation and tenant keys.
  - Tag `RUN_APPEND_LUA` and `PROVIDER_STREAM_ACQUIRE_LUA` per entity.
  - Split the multi-stream `XREAD` in `run-event-stream-hub.ts:391`, or tag it.
  - Tag the `rate_limit:` window pair.
  - Give BullMQ a distinct braced prefix per queue.
  - Make SCAN cluster-aware in 14 TS and 3 Python files.
  - Wire keys shared by TS and Python, changed in step with a dual-read window: `stt:*`, `text:stream`, run-stream keys, `arca:config:invalidate`, the vLLM heartbeat.

---

## 6. Experiment plan: simulated multi-node on Proxmox (D-2, D-3)

### 6.1 Lab topology (OD-17, amended by OD-21)

**Host facts.** Read-only through the Proxmox API on 2026-11-20:
- **Node:** a single Proxmox node `pve-node1`, not clustered. 96 cores, 251.5 GB RAM, of which about 119 GB is free with today's VMs.
- **Storage:**

  | Pool | Type | Size | Free |
  |---|---|---|---|
  | `local-lvm` | lvmthin | 1.67 TB | about 420 GB |
  | `medisk` | dir | 954 GB | about 364 GB |
  | `local` | dir | 94 GB | n/a |

- **VM 200 `ubuntu-live-gpu`** is the dev k3s node:
  - 48 cores, 64 GB, `balloon 0`, CPU `host`, q35/OVMF.
  - Disks on `local-lvm`: 96 GB root and 500 GB data.
  - **GPUs passed through as whole PCIe devices:** `hostpci0 0000:4f:00` and `hostpci1 0000:d5:00`.
- **Other running VMs:**

  | VM | Size |
  |---|---|
  | 201 `rb` | 2c/8G |
  | 400 `master` | 8c/16G |
  | 402 `minio` | 4c/8G |
  | 410 `gitlab` | 8c/16G |
  | 411 `gitlab-runner` | 12c/12G |
  | 420/421 `redis-01/02` | 2c/2G each |
  | 500–502 `database-00..02` | 8c/16G each |

  The redis-01/02 and database-00..02 VMs look like the pre-TASK-847 Proxmox data tier (Patroni and Redis VMs). Whether they are still used is **UNVERIFIED**. Do not touch them without the owner.
- **Templates:** 902 `ubuntu-live-template-2` (8c/16G, 64 GB, CPU `host`, q35/OVMF) is the clone source for lab VMs. 901 is a stopped 64c/128G GPU VM definition. 903 is `alpine-3.23-template`.

**Owner permissions (OD-21, 2026-11-20).** During experiment windows Claude may temporarily stop:
- every app and service;
- Argo CD and Rancher;
- the GPU VM 200.

It may release the GPUs from VM 200 for multi-node GPU experiments, either as one GPU per GPU VM or shared. Every window ends by restoring dev: GPUs re-attached to VM 200, VM 200 started, Argo re-synced, health checked (memory `post-reboot-health-check-recipe`).

| VM | Count | Size | Disk | Notes |
|---|---|---|---|---|
| `lab-srv-1..3` (k3s server + etcd) | 3 | 4c / 8 GB | 64 GB root, planned on `medisk`, **moved to `local-lvm`** (D-E0-1); fsync p99 still above 10 ms, tracked per experiment (D-E0-3, E-0 results) | `balloon 0`, CPU `host`, NTP |
| `lab-cpu-1..2` (agents: gateway, Python services, data tier, Longhorn) | 2 | 12c / 24 GB | 64 GB root + 150 GB data on `local-lvm` (as built, E-0) | Longhorn replica disks |
| `lab-gpu-1..2` (GPU agents) | 2 | 12c / 24 GB | 40 GB root + 120 GB data (model cache) on `local-lvm` | **One GPU per VM** (`hostpci 4f:00` → gpu-1, `d5:00` → gpu-2). Tainted `nvidia.com/gpu`. Time-slicing per node by label |
| `lab-load` (load generator) | 1 | 4c / 8 GB | 30 GB | outside the cluster |

- **Budget:** 64 cores and 152 GB RAM.
  - The CPU-only phase (`lab-gpu-*` off) needs 100 GB, which fits in today's free 119 GB while dev keeps running.
  - The **GPU phase requires VM 200 to be stopped**, which frees 48 cores and 64 GB plus the GPUs. That is about 183 GB free against 152 GB needed.
  - Thin-provisioned disk: about 620 GB worst case. The `local-lvm` share of about 520 GB is tight against 420 GB free, so actual use must be checked before each phase. The fallback is to put the GPU data disks on `medisk`.
- **One GPU per GPU VM** (recommended over sharing):
  - It gives two GPU nodes, so GPU-node loss (E-7) and STT handoff can actually be tested.
  - Sharing one card between VMs would need NVIDIA vGPU (licensed), which is not available. "Sharing" is only time-slicing inside one VM.
- **Synthetic ASR engine:** still built for the CPU-only phase (E-2, E-4 to E-6, E-8, E-13 to E-15). It can never be selected in production.
- **Network:** `vmbr1` (10.10.1.0/24), the same bridge as dev. A kube-vip VIP on a free address in it. The lab is a separate k3s cluster with its own Argo Application and a `lab-multinode` overlay.
- **Window procedure** (each GPU phase):
  1. Announce the window. **Stopping VM 200 also stops the GitHub Actions runners**, which live on VM 200 in `/mnt/data/github-runners` (memory `github-runners-vm200`). Avoid windows while CI is needed, or tell the team first.
  2. Pause Argo auto-sync for dev.
  3. Scale dev workloads down, or stop VM 200 (`qm shutdown 200`).
  4. Remove `hostpci0/1` from VM 200's config, and keep a backup of the config.
  5. Add one hostpci to each `lab-gpu-*`.
  6. Run the experiments.
  7. Reverse every step.
  8. Run the post-reboot health check on dev.

### 6.2 Experiment matrix (each row has a pass/fail tied to an AC)
| ID | Experiment | Method | Measures | Pass |
|---|---|---|---|---|
| E-0 | Baseline lab health | etcd fsync p99, node NotReady→Ready, VIP failover | fsync p99, failover s | etcd fsync p99 below the etcd guide's threshold; VIP < 5 s |
| E-1 | Per-hop latency sweep 16/32/64/100/130 streams (real GPU when available) | `pnpm load:stt-concurrency` | gateway→ack, ingest lag, decode, relay, EOU→final p50/p95 | Publishes AC-11; finds the knee per engine |
| E-2 | Writer: 1 connection vs autopipelining vs N pinned connections | synthetic engine, 100–300 streams | XADD ack p99, event-loop lag, CPU, frame order | Decides D-9 |
| E-3 | `appendfsync always` vs `everysec`+`WAITAOF` | Redis benchmark + live sweep on lab disks | XADD ack p99 at 100 streams | Decides Profile S durability |
| E-4 | Redis kill/restart (Profile S) | `kubectl delete pod` / `kill -9` | acked frames lost, replayed, dup | AC-3: 0 acked lost |
| E-5 | Gateway rolling deploy with 20–50 live sessions | `kubectl rollout restart` | sessions lost, frames lost, finals dup/missing, drain time | AC-2 |
| E-6 | Redis primary failover (Profile M) | kill primary pod; `qm stop` its node | failover s, acked lost, split-brain writes | AC-4 |
| E-7 | Node power-off | `qm stop` on a CPU agent / GPU agent | sessions resumed, time to resume | AC-8 |
| E-8 | Network partition gateway↔Redis | Chaos Mesh NetworkChaos | gateway memory, shed behaviour, recovery | AC-6 |
| E-9 | Autoscale up/down | ramp 0→100→0 sessions, KEDA on | scale latency, sessions cut on scale-down | AC-7 |
| E-10 | Over capacity | N+1 sessions | refusal code, admitted SLO | AC-5 |
| E-11 | S → M migration | install S, then follow §5.1 migration | downtime, data kept | Migration runbook works |
| E-12 | Disk latency on the etcd/Redis datastore | Chaos Mesh IOChaos or a noisy-neighbour VM | elections, XADD p99 | Documented limits for hospital preflight |
| E-13 | Valkey Cluster readiness (OD-6) | Run the full stack against a 3-primary + 3-replica Valkey Cluster; kill a primary | CROSSSLOT errors, failover s, acked frames lost | 0 CROSSSLOT, AC-4 holds on Cluster |
| E-14 | Data-tier HA (OD-20) | Kill the primary and power off the node of Postgres, Vault and MinIO in turn | failover s, RPO, client errors, session impact | Targets set in Q-4 to Q-6 |
| E-15 | Longhorn under load (OD-18) | Write path and fsync p99 with and without Longhorn, plus Longhorn node power-off | latency overhead, volume reattach time | Overhead and reattach within the targets set in Q-7 |
| E-16 | Monitoring under scale (owner, 2026-11-21) | Scale gateway, STT workers, harness workers and the data tier to N; then cause each W7 failure (pod kill, Valkey failover, node stop, partition) | every replica scraped (Prometheus targets up per pod); per-pod series on the dashboards; each matching alert fires inside its `for:` window and resolves after recovery (`SttAudioAckDurabilityUnmet`, Redis failover/replica lag, gateway sessions, ingest/relay lag, CNPG writes paused) | 100 % of replicas scraped; every induced failure raises its alert and clears it; no alert stays silent |
| E-17 | Queue fault tolerance (owner, 2026-11-21) | BullMQ workers ×N with a steady job load: kill a worker mid-job, kill Valkey's primary, scale workers out and in. Batch STT on Temporal (`stt.batch.engine=temporal`): kill the batch worker mid-activity, scale out on backlog (KEDA Temporal scaler) | jobs lost / run twice / stalled, redelivery time, chunk-level resume (W5), backlog drain rate per worker | 0 jobs lost; side effects run once (idempotent); stalled jobs reclaimed; Temporal resumes from the last chunk; backlog drains linearly with workers |
| E-18 | Inference serving scale-out and failover (owner, 2026-11-21) | Gateway ×N behind the ingress, STT realtime workers ×N (synthetic engine in the CPU phase; vLLM pool ×2, one per GPU, on the GPU day); kill a gateway pod, an STT worker, a vLLM replica, and the node under them, with live sessions and batch load | session distribution across replicas, sessions resumed vs dropped, acked audio lost, finals duplicated or missing, request errors and latency during failover, admission caps held fleet-wide | load spreads across replicas; 0 acked audio lost; sessions resume (1012/1013 + replay) with no duplicate finals; inference requests reroute to surviving replicas within the failover target; caps hold |

Run order: E-0 → E-2/E-3 (synthetic) → build W1–W3 → E-4..E-12 → E-1 on GPU. Results are appended to §10.

---

## 7. Implementation plan (waves; layer order per rule 01)

| Wave | Content | Repo | Gate |
|---|---|---|---|
| **W0 Lab + measurement** | Proxmox lab (§6.1), `lab-multinode` overlay, synthetic ASR engine, gateway sessions gauge, E-0, E-2, E-3, E-1 where GPU allows | both | owner approval of D-17; results in §10 |
| **W0b Dev Temporal rebuild (OD-26)** | Steps: <ol><li>inventory in-flight workflows (harness task queue)</li><li>drain them or let them finish (pause new starts)</li><li>back up Temporal's DB</li><li>recreate the Temporal schema with `numHistoryShards: 512` and SQL visibility</li><li>restart workers</li><li>verify the harness end to end</li></ol>Runs in a window under OD-21. Workflow history in dev is not kept beyond the DB backup | deployment + hope-v2 (harness config only if needed) | harness e2e green; owner told the date |
| **W1 Connection spec** | §5.2 factories (TS + py-env), all sites migrated, READONLY/NOGROUP handling, `redis-py#3874` workaround; CI render check (AC-10); runbook rule; **`KEYS` fix in rate limiting (OD-29)** | hope-v2 + deployment | unit tests per role; Sentinel integration test against valkey-helm in test compose |
| **W2 Zero-loss audio + write path** | §5.3 ack/replay/dedup in gateway, both SDKs, STT; bounded queues + shed; `maxPayload`; autopipelining per E-2 | hope-v2 | AC-3, AC-6 tests; SDK contract tests |
| **W3 Resume on any pod + drain** | §5.4 session store, fencing, drain/1012, SDK handling; §5.5 STT ownership | hope-v2 | AC-1, AC-2 (two-instance integration test) |
| **W4 Admission + caps** | §5.6 fleet admission, governed settings, vLLM bound, RTX 6000 Ada profile | hope-v2 | AC-5 |
| **W5 Batch on Temporal** | §5.8 | hope-v2 | replay-compat, kill-mid-activity, fairness tests |
| **W5b Cluster readiness** | §5.10: hash-tagged keys with a dual-read window, BullMQ prefix, Lua/MULTI same-slot audit + test, cluster mode in the spec | hope-v2 | E-13; contract tests TS↔Python for keys |
| **W6b Data-tier HA** | §5.10: Postgres operator, MinIO distributed mode, Vault Raft, Temporal on HA Postgres, Longhorn install; S→M migration runbooks | deployment (+ hope-v2 for Prisma/connection config) | E-14, E-15 |
| **W6 Profiles + autoscaling** | Profile S/M overlays, `ha-data-tier` component (valkey-helm), KEDA install, ScaledObjects §5.7, alerts §5.9, preflight (AC-9), EKS spread | deployment | `kustomize build` all overlays + the 8 deployment CI jobs |
| **W7 Verify** | E-4..E-12 on the lab, E-1 on GPU, then dev rollout. Answer #89 with data | both | §6.2 pass criteria; gate ③ per rule 01 |

- (W0 ∥ W0b) → W1 → (W2 ∥ W4 ∥ W5) → W5b (needs W5) → W3 → W6 ∥ W6b → W7. As run: W3 merged together with W2 (§10.3) before W5b.
- Lanes run in worktrees with disjoint files, per rule 14. The orchestrator owns merges, installs, DB and infra.

### 7.3 Execution lanes (started 2026-11-20)
| Lane | Waves | Where | Owns (files) | Must not touch | Model |
|---|---|---|---|---|---|
| L-LAB | W0 lab build (§6.1), E-0 | Proxmox (`pve-node1`) + `hope-v2-deployment` branch `task-1184-lab` (new `overlays/lab-multinode/` and `components/lab-*` only) | lab VMs `lab-*` (new VMIDs), lab k3s cluster | dev cluster VM 200, Argo/Rancher on dev, legacy VMs 201/400–502, GPUs (CPU-only phase), deployment `base/` | opus |
| L-SYN | W0 code: synthetic ASR engine + gateway `hope_gateway_sessions_active` gauge | hope-v2 worktree, branch `task-1184-w0-synthetic` | `apps/stt/src/stt/streaming/` new engine module + its registration; `packages/applications/src/services/stt/streaming/stt-gateway.metrics.ts` + gauge call sites in `stt-ws.gateway.ts` (gauge lines only) | Redis client construction, `streamingAudioBridge.service.ts` | sonnet |
| L-W1 | W1 connection spec + role factories, all ~20 sites, `redis-py#3874` workaround, `KEYS` fix (OD-29), AC-10 check | hope-v2 worktree `task-1184-w1-redis-spec` (+ a deployment branch `task-1184-w1-render-check` for AC-10) | `packages/applications/src/services/baseServices/redis/**`, `config.service.ts` Redis parts, every `new Redis(` / `from_url(` site, `packages/py-env`, `rateLimiting/**` | `transcriptionRealtime.service.ts` Dramatiq enqueue (L-W5), key names (W5b) | opus |
| L-W5 | W5 batch on Temporal behind `stt.batch.engine` | hope-v2 worktree `task-1184-w5-temporal-batch` | `apps/stt/src/stt/transcription/**` (new workflow and activity), batch dispatch in `packages/applications/src/services/stt/job/**` and `transcriptionRealtime.service.ts`, the new settings descriptor | `apps/stt/src/stt/core/messaging/broker.py` client construction (L-W1); deleting Dramatiq (only after the flag flip, later) | opus |
| L-TMP | W0b dev Temporal rebuild (OD-26) | dev cluster + `hope-v2-deployment` branch `task-1184-w0b-temporal` (`base/temporal.yaml` only) | Temporal config | everything else; **runs the destructive window only after the owner confirms a time** | sonnet |
| L-W10a | W10a E-6 ack/durability fixes (OD-W7-51) | hope-v2 worktree, branch from dev-2.3 `3fa63f0cc` | `packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts` (+ its tests), `apps/api/src/modules/streaming/stt-ws.gateway.ts` ack / pre-ready / TTL-refresh paths (+ tests), `apps/stt/src/stt/streaming/session_manager.py` only if F-E6-5 needs it | Redis client factory, cache service, ticket service, health/readiness (W10b); deployment repo | opus |
| L-W10b | W10b E-6 Redis reconnect + readiness (OD-W7-51) | hope-v2 worktree, branch from dev-2.3 `3fa63f0cc` | `packages/applications/src/services/baseServices/redis/**`, `apps/api/src/modules/auth/stream-ticket.service.ts`, the api health/readiness module (+ tests) | `stt-ws.gateway.ts`, `streamingAudioBridge.service.ts` (W10a); deployment repo | opus |
| L-W10c | W10c Sentinel preStop failover (OD-W7-51) | `hope-v2-deployment` (orchestrator) | Valkey Sentinel preStop script / values | everything else | orchestrator |
| L-W11a | W11a F-E14-1 DB pool after a node loss (OD-W7-54) | hope-v2 worktree from dev-2.3 | `packages/database/**` client/adapter pool options, the api config that builds them, the api health/readiness module (+ tests, descriptors) | API-key guard, transcription job services (W11b) | opus |
| L-W11b | W11b F-E14-2 API-key fault → 503, F-E14-3 batch cap + streaming row close (OD-W7-54) | hope-v2 worktree from dev-2.3 | the API-key guard/strategy and its service, `packages/applications/src/services/stt/job/**` cap and STREAMING lifecycle (+ tests) | `packages/database/**`, health module (W11a) | opus |
| L-W12 | W12 F-E14-8 streaming job row after a slow teardown, F-E14-9 create 500 → 503 in a DB outage (OD-W7-55) | hope-v2 worktree from dev-2.3 `e1a17decb` | `packages/applications/src/services/stt/streaming/streamingSession.service.ts`, `apps/api/src/modules/streaming/session-removal-retry.service.ts`, a new global-kv descriptor for the teardown timeout, the F-E14-9 throw site (+ tests) | `apps/stt/**` (STT stash logic unchanged), `packages/database/**`, the guard/health modules | opus |

- W2, W3, W4, W5b and W6/W6b start after W1 (and W5 for W5b) merge.
- **Close-out checklist (2026-11-21; the ticket closes when every row is done):**

  | # | Step | Waits on | State |
  |---|---|---|---|
  | C-1 | All app waves merged into `dev-2.3` with gate ③ (W1, SYN, W4, W2+W3, W5, W5b, W2b) | — | done (§10.1–§10.6b) |
  | C-2 | Deployment waves merged into `task-1184-lab` with CI (W1 render check, W6, W6b) | — | done (§10.6a) |
  | C-3 | Lab images built from `dev-2.3` (OD-W7-1) | — | pipeline 1741 on `cicd`, commit `1a6d4fe40`: all 17 `build-*` jobs passed (tags `sha-1a6d4fe4`, `cicd-1a6d4fe4`). The pipeline is marked failed only by `scan-vllm`: 5 CRITICAL CVEs, all in `linux-libc-dev` 6.8.0-149 (kernel headers, not exploitable through a container; fixed in 6.8.0-151). The Dockerfile already `--only-upgrade`s it, so a cached layer kept the old package. Fixed in `apps/vllm/Dockerfile` with a version floor that changes the layer and fails the build below 6.8.0-151. **Verified 2026-11-21:** pipeline 1742 (`cicd` `2f9ab3771`, tree = `dev-2.3` @ `5138a9af8`) passed, `scan-vllm` included. vLLM is at 0 replicas in the lab CPU phase. Lab images are now `sha-2f9ab377` |
  | C-4 | Lab image delivery (OD-W7-2, amended) | — | **done 2026-11-21.** `lab-image-sync` (job 33609, pipeline 1742) copied 13 images (`sha-2f9ab377`, 17 GB) into the lab registry `10.10.1.80:5000` (100 GB `medisk` disk on VM 630). Mirror `registry.taphuynh.dev → 10.10.1.80:5000` is on all 7 nodes. A worker pull by digest through the mirror succeeded with no credential. Digests sent to L-LAB to re-pin. Pull path checked 2026-11-21: LAN only, never Cloudflare (lab-cpu-2 pulled `api`, 489 MiB in 46 s ≈ 10.6 MB/s, all from `10.10.1.80`). Dev mirrors to GitLab's LAN endpoint `10.10.1.110:5050` with a pull Secret; the lab mirrors to its own copy with no credential. The owner chose to keep the lab path |
  | C-5 | Lab install S, E-2..E-4, E-11 S→M, then E-5..E-18 (CPU phase) | — | in progress. **Profile S installed 2026-11-21** (`sha-2f9ab377`): preflight S OK; 1-stream smoke 1 started / 0 lost, close 1000, EOU→final p50 384 / p95 782 ms (synthetic engine). Record: `results/W7-hope-s-install.md`. Disk near-miss handled (`local-lvm` 85.9 → 83.9 %, worker roots 60 GB, image GC 60/50 %; stop rule 88 %). Next: E-2 |
  | C-6 | GPU phase: E-1 calibration, GPU half of E-7, vLLM ×2 part of E-18 (OD-W7-9a) | GPUs returned to VM 200 with its exact config before the dev restore | **window open 2026-11-21 ~03:25 UTC:** VM 200 shut down (config backed up to `pve:/root/vm200.conf.before-task1184-gpu-2026-11-21`, copy in lab results), `hostpci0/1` moved to `lab-gpu-1/2` (VMID 624/625, `.75/.76`, `4f:00` / `d5:00`, disks on `medisk`). GPUs stay in the lab through the remaining experiments (Profile M gets 6 workers) |
  | C-7 | Final report `results/scaling-experiments-report.md` + published copy; strategy page updated with measured numbers | C-5, C-6 | skeleton written |
  | C-8 | Merge the results branches (`agent/task-1184-lab-61aac7`, `agent/task-1184-w0b-temporal-86310e`) into `dev-2.3` | owner word | merged 2026-11-21 (owner: "Merge now"): `f1ede38fe`, `a8717269d`, docs only. Later lab results merge again at close |
  | C-9 | Deployment `main`: land `task-1184-lab` (minus lab-only overlays as decided) and `task-1184-w0b-temporal` (512 shards already live in dev) | owner word; Argo dev impact reviewed | open |
  | | *C-9 also carries* deployment `c059119`: `hope-models-publish` gemma sidecar rows pinned to pre-2026-11-03 upstream revisions. Without it, a fresh model publish fails on every environment (report F-p) | | to carry |
  | | *C-9 impact, rendered 2026-11-21 against deployment `main` @ `8c6b0d2`:* `task-1184-lab` changes **0 lines** in dev, staging, prod, standalone, orbstack and aws-dev, and **aws-prod** changes on purpose (standalone `hope-redis` → valkey-helm Sentinel: 2 StatefulSets, PDBs, Services, ConfigMaps). `task-1184-w0b-temporal` adds `NUM_HISTORY_SHARDS=512` to Temporal in dev, staging, prod, standalone, aws-dev and aws-prod (2 lines each). Dev already runs 512. **Risk:** shards are fixed at install, so an existing staging or prod Temporal with another shard count would fail to start once Argo syncs it. Confirm which of those environments have a live Temporal before landing; such an environment needs a W0b-style rebuild window first. | | analysis |
  | C-10 | Dev rollout: push `dev-2.3` to GitLab (promote-dev). W5b deploy order: api before stt/harness, drain BullMQ first | owner window, after C-5 | open |
  | C-11 | GitHub `ArcaAI/project-hope`: PR into `main` without agent-instruction files (rule 01 §Git Remotes) | owner word, after C-10 | open |
  | C-12 | Answer #89 on GitHub with the per-hop data (draft in the hub) | owner word, after C-7 | draft v2 written (hub `issue-89-comment-draft.md`), table pending E-1 |
  | C-13 | W0b rollback state: PVC `hope-temporal-pre512-dump`, DBs `temporal_pre512` / `temporal_visibility_pre512`, out-of-band Jobs | owner decided 2026-11-21: keep until close, remove after the dev rollout (C-10) shows 512 shards healthy; the owner runs the delete (the tool policy blocks destructive commands) | open, scheduled at close |
  | C-14 | Follow-up tickets: remove `W5B-LEGACY-KEYS` one release after W5b is live; the parallel-run flake in `task-959-usage-surface.spec.ts:195`; Temporal 1.25 → 1.32; Postgres pooler adoption audit | — | filed as hub items `task-1184-fu-*` (2026-11-21); repo ticket numbers at close |
  | C-15 | Close: README status Completed, Change History, move to `docs/archive/`, hub cleanup (closing-work rules) | all above | open |
- **Goal (owner, 2026-11-20): finish TASK-1184 and deliver the multi-node scaling best practices and strategy.** The remaining path:

  | Step | Lane | State |
  |---|---|---|
  | W5b Cluster readiness | L-W5b (hope-v2 worktree `task-1184-w5b-cluster-ready`) | started 2026-11-20 |
  | W2b `WAITAOF` in the Profile M ack path (§5.3 gap) | L-W2b (hope-v2 worktree `task-1184-w2b-waitaof`) | gate ② done, not merged (§10.6) |
  | W6 profiles S/M + Sentinel + KEDA + alerts + preflight | L-W6 (deployment worktree, branched from `task-1184-lab`) | render-checked manifests only; the lab deploy is L-LAB's |
  | W6b data-tier HA (CNPG, silo distributed, Vault Raft + auto-unseal, Temporal on CNPG, Longhorn classes) + S→M runbooks | L-W6b (deployment worktree, branched from `task-1184-lab`) | as above |
  | Deploy Profile M to the lab, run E-1 to E-15 (W7) | L-LAB | after W5b, W6 and W6b merge |
  | Strategy and best practices v1 (research-based, measurements marked pending) | orchestrator | `results/multi-node-scaling-strategy.md` |
  | Final scaling experiments report (measured) | orchestrator | `results/scaling-experiments-report.md` |
- **Owner deliverable (2026-11-20):** once the waves have landed properly (merged, gate ③ green, deployed to the lab), produce **the scaling experiments report**. It contains:
  - every experiment result E-0 to E-15, with method, numbers and pass/fail against the AC;
  - findings and root causes, including the answer to #89 with per-hop data;
  - operator instructions: Profile S and M install, the S→M migration, windows and rollback, the backup and restore procedure;
  - best practices: the recommendations of §4 updated with what the lab measured.

  The source lives in the ticket folder (`results/scaling-experiments-report.md`), and a published copy is linked from here. Started by L-W23 (W2 + W3) and L-W4 (W4) on 2026-11-20.
- Each lane stops at gate ② (its own and related tests).
- The orchestrator (this session) runs gate ③ after merging, and only merges on the owner's word.

### 7.1 Test list (one per AC, lowest sufficient layer)
| AC | Test |
|---|---|
| AC-1 | Integration test: two gateway instances, one Redis. Resume on B after open on A |
| AC-2 | Lab E-5 |
| AC-3 | Unit: ack only after XADD resolves. Integration: Redis restart + replay + dedup. Lab E-4 |
| AC-4 | Integration against test-compose Sentinel. Lab E-6 |
| AC-5 | Unit: Lua admission counters. e2e 429 + close code |
| AC-6 | Unit: bounded queue + shed |
| AC-7 | Lab E-9 |
| AC-8 | Lab E-7 |
| AC-9 | Preflight script tests |
| AC-10 | Deployment CI render check |
| AC-11 | Lab and dev E-1 |

### 7.2 Test-impact map (completed 2026-11-20, `dev-2.3` @ `7eb72f20c`)

- Found by `git grep` of the changed symbols, keys, error strings and close codes, over `apps/`, `packages/` and `tests/`. Excluded: `dist/`, `build/`, `coverage/`.
- Each lane re-runs the grep for its own symbols before its first commit, because the tree moves.
- **Kind** says what happens to the test:
  - **U** = update: the expected behaviour changes.
  - **K** = keep: it must stay green unchanged, and proves no regression.
  - **D** = delete: the behaviour is removed.
  - **N** = new tests are needed next to it.

| Wave | Changed surface | Affected tests (files) | Kind |
|---|---|---|---|
| W1 | Redis client construction (`new Redis`, `vi.mock('ioredis')`) moves behind role factories | <ul><li>`packages/applications/src/services/stt/streaming/__tests__/streamingAudioBridge.{service,xadd-ack.bug089,trace.task636,observability.task985,precedence.task1100,capture-fields.task1100,critical-term-flags.task1124}.test.ts`</li><li>`…/stt/streaming/__tests__/session-context-echo.task951.test.ts`</li><li>`…/stt/realtime/__tests__/redisSubscriber.service.test.ts` (+ `redisSubscriber.restart.live.ts`)</li><li>`…/text/streaming/__tests__/text-stream-consumer.service.test.ts`</li><li>`…/baseServices/redis/__tests__/{redis-cache.service,redis-cache.list-reads.task1170,redis.service,redis.service.trace}.test.ts`</li><li>`…/baseServices/serviceHealth/__tests__/{serviceHealthMonitoring.service,serviceHealthMonitoring.version.task1170,stt-v1-health-removal}.test.ts`</li><li>`…/queue-admin/__tests__/queue-events.service.test.ts`</li><li>`apps/api/tests/helpers/test-app-module.ts`</li></ul> | U (mock the factory, not the `ioredis` default export) + N (factory unit tests per role and mode) |
| W1 | `getRedisConfig()` → connection spec | <ul><li>`…/baseServices/_meta/__tests__/config.service.test.ts`</li><li>`…/baseServices/mqtt/__tests__/mqtt.service.test.ts`</li><li>13 `apps/api/src/modules/{workflows,streaming}/__tests__/workflow-*` / `run-event-stream-hub.*` tests that stub `getRedisConfig`</li></ul> | U |
| W1 | Python `REDIS_URL` / `from_url` → `py-env` factory | <ul><li>`apps/stt/tests/unit/{test_settings,test_streaming_redis_pool_bug089,test_streaming_runtime_retry,test_streaming_api,test_pubsub_publisher}.py`</li><li>`apps/stt/tests/{conftest.py,helpers/infra.py}`</li><li>`apps/text/src/text/tests/unit/{test_lifespan,test_task799_config_surface,test_task799_phase0}.py`</li><li>`apps/nlp/tests/test_task799_redis_invalidation_d5.py`</li><li>`apps/vllm/src/hope_vllm/tests/{conftest.py,unit/test_effective_config.py,unit/test_residency_heartbeat.py}`</li></ul> | U + N (`py-env` factory tests, `redis-py#3874` workaround test) |
| W1 | `KEYS` → SCAN in rate limiting (OD-29) | `packages/applications/src/services/baseServices/rateLimiting/__tests__/rate-limiting.service.test.ts`; `apps/api/src/modules/throttle/__tests__/window-only-storage.task993.test.ts` | U + N (no `KEYS` call asserted) |
| W1 | CI render check (AC-10) | deployment `scripts/check-capacity.py` fixtures (new check or a new `check-redis-topology.py`) | N |
| W2 | Audio ack/replay/dedup, bounded queue, `maxPayload` | <ul><li>the 7 `streamingAudioBridge.*` tests above</li><li>16 `apps/api/src/modules/streaming/__tests__/stt-ws.gateway*.test.ts` (notably `stt-ws.gateway.test.ts`, `.reliability.task985`, `.capture-lease`, `.capture-released.task1105`)</li><li>`packages/agentic-sdk-v2/src/core/__tests__/SttWebSocketClient.test.ts`</li><li>`packages/stt/src/__tests__/StreamingBackendSTTProvider.reconnectRing.task985.test.ts`</li><li>`apps/stt/tests/unit/streaming/test_session_frame_seq_continuity.py`</li><li>`apps/stt/tests/unit/streaming/test_ingest_lag_bug089.py`</li><li>e2e `apps/api/tests/e2e/streaming-backpressure-recovery.spec.ts`</li></ul> | U + N (AC-3, AC-6; SDK contract tests for `audio_ack`; STT seq-dedup test) |
| W3 | Resume on any pod, drain 1012, `autoReconnect` default on (OD-15) | <ul><li>`stt-ws.gateway.test.ts` (resume, grace, `onModuleDestroy` abort-all → drain)</li><li>`stt-ws.gateway.reliability.task985.test.ts` (keepalive 1001 → keep, drain 1012 → new)</li><li>`apps/api/src/modules/streaming/__tests__/session-removal-retry.service.test.ts`</li><li>`apps/api/src/modules/streaming/__tests__/transcription-job.reconnect-policy.bug066.test.ts`</li><li>`packages/applications/src/services/stt/streaming/__tests__/stt-reconnect-policy.bug066.test.ts`</li><li>`packages/types/src/__tests__/stt-reconnect-policy.bug066.test.ts`</li><li>`packages/agentic-sdk-v2/src/core/__tests__/{SttWebSocketClient,PluginManager.reconnectPolicy.bug066}.test.ts`</li><li>`apps/admin-console/src/features/playground-live-transcription/api/__tests__/use-live-stt-session.test.tsx`</li><li>`apps/admin-console/src/shared/docs/__tests__/stt-socket-protocol.test.ts` (protocol doc)</li></ul> | U + N (AC-1 two-instance integration test, AC-2 lab) |
| W3 | STT worker identity, orphan sweep, hand-off | `apps/stt/tests/unit/streaming/{test_session_manager_drain_task726,test_finalize_drain,test_session_manager_teardown_*,test_task980_retired_backend_recovery,test_recovery_switch_controller_task1171,test_stream_hygiene}.py` (106 files in `apps/stt/tests/unit/streaming/`; the lane greps `worker_id`/`recover`) | U + N (G-1 to G-3 reproductions first) |
| W4 | Fleet admission replaces `CapacityGuard`; 1013 + 429 | <ul><li>`apps/stt/tests/e2e/test_streaming_sessions_api.py`</li><li>`apps/stt/tests/unit/streaming/{test_execution_profile_review_task1055,test_task1048_degrade_not_refuse}.py`</li><li>capacity-guard unit tests (`capacity_guard` grep)</li><li>`packages/applications/src/services/settings-registry/__tests__/stt-gateway.descriptors.test.ts` (new governed settings)</li></ul> | U + N (AC-5) |
| W5 | Dramatiq → Temporal | 36 files under `apps/stt/tests` + `apps/harness` that mention `dramatiq`/`transcribe_file`/`stt_batch`, notably:<ul><li>`apps/stt/tests/unit/{test_broker,test_dramatiq_queue_layout_task1170,test_job_concurrency,test_gateway_job_claim_task992,test_batch_worker_heartbeat_task1170}.py`</li><li>`apps/stt/tests/{test_worker_heartbeat_task990,test_worker_metrics_task636}.py`</li><li>`apps/harness/src/harness/tests/unit/temporal/test_dispatch_batch_transcription.py`</li><li>`packages/applications/src/services/ai-readiness/__tests__/stt-batch.reader.task1170.test.ts` (reads `dramatiq:stt_batch`)</li><li>admin-console `hope-service-detail.task1168/1170` and `hope-services-group.task1168/1170` (queue display)</li><li>e2e `task-1168-hope-services.spec.ts`</li></ul> | D (Dramatiq broker/layout) after the flag flip; U (readiness, UI, queue-depth); N (workflow replay, kill-mid-activity, fairness) |
| W5b | Hash-tagged `stt:*` keys (TS↔Python wire) | <ul><li>`packages/async-contract/src/__tests__/idempotency.test.ts`</li><li>`packages/py-async-contract/tests/test_idempotency.py`</li><li>`apps/stt/tests/test_redis_streams_trace_task636.py`</li><li>`apps/stt/tests/unit/{test_streaming,test_session_manager_model_wiring,test_task1006_resolved_spec_only}.py`</li><li>`apps/stt/tests/unit/streaming/{test_stream_hygiene,test_task1004_session_receipt,test_task1013_session_finished_metric,test_task891_language_declaration,test_duplex_on_fallback_pdo_task1171}.py`</li><li>`apps/stt/tests/integration/test_streaming_latency_harness.py`</li><li>`packages/applications/src/services/stt/streaming/__tests__/streamingSession.{service,job-rows.task999}.test.ts`</li><li>`…/consultation/live/integration/live-transcript.integration.test.ts`</li><li>`…/workflow-exposure/__tests__/run-audio-transcript.task1042.test.ts`</li><li>`…/usageLedger/__tests__/vocabulary.test.ts`</li><li>e2e `task-635-live-agent-lineage`, `task-932-finalize`, `task-959-compute`</li></ul> | U + N (cross-language key parity test, like the existing async-contract parity) |
| W5b | Lua/MULTI same-slot fixes | <ul><li>`packages/applications/src/services/auth/__tests__/refresh-token.service.test.ts` (family key in KEYS)</li><li>17 lifecycle tests (`lifecycle-event.publisher` grep, e.g. `consultation/lifecycle/integration/lifecycle-tenant-stream.integration.test.ts`, `consultation-approval.*`) for the redesign</li><li>the run-stream family: `apps/api/src/modules/workflows/__tests__/{run-event-stream-hub.sequencer.task1038,workflow-stream.*,workflow-run-completion.*}.test.ts`, `apps/api/src/modules/streaming/__tests__/workflow-ws.gateway.*.test.ts`, the fakes `fake-redis-streams.ts` / `fake-agent-run-redis.ts`, and Python parity `apps/harness/.../interpreter/test_task1038_run_protocol_parity.py`, `test_task1038_run_event_sequencer.py`, `_run_stream_fake.py`</li><li>provider stream capacity (`PROVIDER_STREAM_ACQUIRE` grep)</li><li>`consultation/capture-lock/__tests__/integration/capture-lock.redis.test.ts`</li></ul> | U + N (a test that every Lua call declares all its keys and they share a slot: the §5.2 guard) |
| W5b | BullMQ per-queue braced prefix | `apps/api/tests/helpers/test-app-module.ts`; queue-admin tests; `packages/domains` `JobQueue.enum` consumers (the lane greps `registerQueue`) | U |
| W5b | SCAN cluster-aware | `packages/applications/src/services/baseServices/redis/__tests__/redis-cache.service.test.ts` (the only SCAN test found; the other 13 TS and 3 Python SCAN sites have **no test**) | U + N (characterise each SCAN site first, per rule 01) |
| W6 / W6b | Deployment profiles, valkey-helm, CNPG, silo distributed, Vault Raft, Temporal 512, Longhorn, KEDA | deployment `scripts/check-{capacity,autoscaling,probes,secret-keys,envfrom-coverage,config-refs}.py` and their fixtures; `deployment/k8s/components/inference-autoscaling/examples/render.test.sh` | U + N (profile S/M renders, AC-9 preflight, AC-10) |
| W0b | Dev Temporal rebuild (512 shards) | harness Temporal suites (298 test files under `apps/harness/src/harness/tests` mention `temporal`). **No test change expected**, since shard count is server config. Run the harness e2e (`task-959-workflow.spec.ts` and the BCMCH runner) after the rebuild | K |

**Tests that must stay green with no change (K), as regression proof:**
- 404-over-403 resume ownership in `stt-ws.gateway.test.ts`;
- `apps/api/tests/e2e/*cross-tenant*.spec.ts`;
- finals-never-dropped egress in `stt-ws.gateway.reliability.task985.test.ts`;
- the BUG-089 metrics (`streamingAudioBridge.xadd-ack.bug089.test.ts`, `test_ingest_lag_bug089.py`).

**Coverage gaps found:** 16 of the 17 SCAN/KEYS sites have no test, and the Dramatiq wire format hand-built in TS has no parity test against Python. Both need characterisation tests before they change.

---

## 8. Owner decisions

### 8.1 Decision log (owner: Tap Huynh, 2026-11-20)
**R** = the recommended answer was taken. **≠R** = the owner chose a different option, and its consequences are folded into the plan.

| OD | Topic | Decision | |
|---|---|---|---|
| OD-1 | Ticket | New, self-contained ticket TASK-1184. TASK-1098 is left unchanged and not linked | R |
| OD-2 | Measurement without production hardware | Use the Proxmox dev environment to simulate multi-node. Production is a future environment with unknown GPUs (OD-32). Real-GPU sweeps (E-1) run when GPUs are scheduled for the lab | R |
| OD-3 | Multi-node experiments | Plan approved in direction: §6 lab + matrix | R |
| OD-4 | Hospital deployments | **Profiles S and M** from one manifest set. In-place S→M migration. Preflight check | R |
| OD-5 | EKS | **In-cluster on EC2 + gp3 across 3 AZs** (Profile M). Accept the cross-AZ transfer cost (estimate ~$330/month at 100 sessions 24/7). No ElastiCache | R |
| OD-6 | Redis Cluster | **Plan for Cluster now.** Make the platform Cluster-ready:<ul><li>hash-tagged keys</li><li>BullMQ hash-tag prefix</li><li>Lua/MULTI same-slot audit</li><li>Dramatiq removed (OD-19)</li><li>`cluster` mode in the connection spec (OD-7)</li></ul>Which topology each profile deploys is §8.2 Q-1 | ≠R |
| OD-7 | Connection spec | **One spec with modes standalone, sentinel and cluster**, and role factories in TS + `py-env`. All ~20 sites migrated. Workaround for `redis-py#3874` | R (+cluster per OD-6) |
| OD-8 | Packaging | **valkey-helm 1.0** for standalone/replication/Sentinel. OT redis-operator is the fallback after a Valkey-image check. Cluster packaging is §8.2 Q-2 | R |
| OD-9 | Writer | **One connection + bounded queue + per-session in-flight cap + explicit shed + `maxPayload` ≈ 64 KB.** Autopipelining only after E-2. A pinned pool only if E-2 shows a gain | R |
| OD-10 | Audio loss | **Application ack + client replay.** Ack every 100–250 ms, client buffer 30 s (~1 MB), and `WAITAOF`/`appendfsync` per E-3. Rule: an acked frame is never lost | R |
| OD-13 | Ack/buffer size | Folded into OD-10 | R |
| OD-14 | Dedup | **STT drops frames by seq.** Entry-ID format unchanged | R |
| OD-11 | Autoscaling | **Sessions + latency primary**, CPU/memory secondary (HPA max), never GPU utilisation. Long scale-down window + drain. KEDA through Git | R |
| OD-12 | Rollouts | **Drain + 1012 + resume on any pod**, with fenced ownership | R |
| OD-15 | SDK reconnect | **`autoReconnect` on by default** for realtime capture, in both SDKs | R |
| OD-16 | Close codes | **1012** on drain (never 1001). **1013** + JSON reason + retry hint when over capacity, matching HTTP 429 `Retry-After` | R |
| OD-17 | Lab | **Separate lab k3s cluster:**<ul><li>3 server VMs (separate datastore, `balloon: 0`, CPU `host`)</li><li>2 CPU agents</li><li>a load generator</li><li>a synthetic ASR engine that can never be selected in production</li></ul>GPUs stay on dev. They move to the lab only for E-1, in an owner-scheduled window | R |
| OD-18 | Storage in Profile M | **Longhorn now** (2 replicas). Volumes of services that replicate themselves use `strict-local` or `local-path` + application replication. Longhorn is the default for single-replica stateful volumes | ≠R |
| OD-19 | Carried choices | **All re-confirmed:**<ul><li>batch on Temporal (Dramatiq removed)</li><li>Redis-backed gateway state</li><li>per-tenant caps through governed settings, tenant → SYSTEM cascade</li><li>refuse over capacity</li><li>KEDA through Git only</li></ul> | R |
| OD-20 | Data-tier HA | **In scope:** Postgres, MinIO and Vault HA for Profile M belong to TASK-1184 | ≠R |
| OD-21 | Lab permissions | During experiment windows Claude may temporarily stop every app, service, Argo, Rancher and the GPU VM 200, and may release the GPUs, laid out as one GPU per VM or shared. Dev is restored after each window (§6.1) | owner grant |
| OD-22 | Redis in Profile M | **Sentinel via valkey-helm 1.0.** The code is Cluster-ready (OD-6). Cluster runs only in the lab (E-13) until valkey-operator reaches 1.0 | R |
| OD-23 | Storage classes (refines OD-18) | **Two classes:**<ul><li>`longhorn-replicated` (2 replicas) for volumes with no application replication</li><li>`local-strict` (local-path, or Longhorn 1 replica strict-local) for Postgres, Valkey, MinIO and etcd</li></ul>MinIO on XFS. Vault Raft replicates itself, so it follows the same rule (`local-strict`), clarified 2026-11-20 from `issue-89-r3-minio-vault-longhorn` §7.2 | R |
| OD-24 | Profile M minimum | **3 servers + ≥ 4 workers.** MinIO distributed needs 4 hosts for its production minimum | R |
| OD-25 | Vault | **Auto-unseal:** cloud KMS on EKS; on-prem, Transit from a small dedicated seal Vault or the hospital HSM. **Keep Vault.** Evaluate OpenBao separately | R |
| OD-26 | Temporal shards | **512 for every new environment, AND rebuild dev Temporal now** with 512, after draining in-flight workflows (§7, W0b) | ≠R |
| OD-27 | Postgres when every standby is lost | **`dataDurability: required`**: writes pause, RPO 0, loud alert | R |
| OD-28 | MinIO S→M | **New distributed deployment + `mc mirror` cutover.** Profile S stays single-drive | R |
| OD-29 | `KEYS` in rate limiting | **Fix early in W1**: SCAN or a tracked key set, separate from the Cluster work | R |
| OD-30 | Execution | Phase 3 approved. Parallel execution through subagents and sessions at a suitable model and effort is allowed. Merges into `dev-2.3` and every push still need the owner's word (rule 14 §5) | owner grant |
| OD-31 | Admission | `stt.capacity.perTenantMaxStreams` is set by platform admins only (`globalOnly: true`), per tenant or as the SYSTEM default. Tenant admins cannot raise their own share, because the STT fleet is shared GPU capacity and a raise would come out of every other tenant's share. A documented exception to rule 2's tenant-first posture: the tenant row still wins at resolution, but only a platform admin writes it | owner answer, 2026-11-20 ("Yes, platform-only") |
| OD-32 | GPU hardware | **The target GPU is unknown: any model, one GPU or many** (owner, 2026-11-20, restating D-2/D-4). The design is GPU-agnostic:<ul><li>no profile, default or document names a card as THE target; the earlier "RTX A6000" and the reporter's RTX 6000 Ada are examples</li><li>preflight (AC-9) discovers GPU model, memory, compute capability and count per node</li><li>capacity (`stt.capacity.maxStreams`, `stt.streaming.maxConcurrent`, slots per GPU) comes from a calibration sweep on the target (the E-1 method), with a conservative floor until it is set</li><li>topology scales from 1 GPU (Profile S) to many GPU nodes (Profile M); GPU sharing (time-slicing) is per node by label, never in `base/`</li><li>the lab's two GPUs prove the method and the multi-GPU-node behaviour, not a production number</li></ul> | owner |
| OD-W7-1 | Lab images | Build by pushing the `dev-2.3` tip to the GitLab **`cicd`** branch with `SKIP_TESTS=true` (no promote, no verify, no GitHub backup). Pushing `dev-2.3` itself stays the final dev-rollout step | owner, 2026-11-21 ("Accept all", W7 plan §5) |
| OD-W7-2 | Lab pull credential | ~~The owner creates a read-only GitLab deploy token, kept only as Secret `hope-registry-creds` in the lab~~. **Amended 2026-11-21 (owner: side-load / "use any tools that helps"):** the lab holds **no registry credential**. A manual CI job `lab-image-sync` (`.gitlab/ci/lab-sync.yml`, `cicd` branch only) copies the lab's 13 images with CI's own job credentials, digest-preserving via `crane`, into a plain `registry:2` on `lab-load`. The lab nodes pull through a k3s `registries.yaml` mirror for `registry.taphuynh.dev`. The deploy token `gitlab+deploy-token-4` was pasted in chat and is unused: the owner should revoke it | owner, 2026-11-21 |
| OD-W7-3 | CPU-phase workers | Add `lab-cpu-3/4` (VMID 622/623, 8c/12G, 40 + 40 GB on `local-lvm`), so dev keeps running | owner, 2026-11-21 |
| OD-W7-4 | Path to Profile M | Install Profile S first, run E-2..E-4, then E-11 (S→M by the runbooks) is how the lab reaches M | owner, 2026-11-21 |
| OD-W7-5 | Lab trust and seal | A lab-only CA and a stand-in Transit seal Vault on `lab-load`. Never the dev CA key | owner, 2026-11-21 |
| OD-W7-6 | Re-run rule | Re-run a result whose window has etcd fsync p99 > 50 ms or an etcd leader change it did not cause (adds to D-E0-3) | owner, 2026-11-21 |
| OD-W7-7 | E-12 scope | IOChaos inside the lab only; no noisy neighbour on the NVMe that dev and GitLab share | owner, 2026-11-21 |
| OD-W7-8 | D-E0-2 | Set the lab kube-vip lease to 5/3/1 before E-6/E-7 and re-measure hard-stop VIP failover. **Result** (clean re-run, fsync p99 13–14 ms): 13.0 / 8.7 / 8.7 s vs 19.8 s, still above 5 s. **Follow-up decided 2026-11-21 (owner, option b):** point kube-vip at each server's local API (127.0.0.1) instead of the `kubernetes` Service, then re-measure. **Result:** a valid re-run gave 14.8 / 13.0 / 6.9 s, no gain; the long runs come from the etcd leader-loss stall on the surviving API servers. **Closed 2026-11-21 (owner):** revert (b), keep 5/3/1, and accept a control-plane VIP RTO of **7–15 s hard stop / 4–5 s graceful** (K8s API only, not HOPE traffic); no etcd election tuning | owner, 2026-11-21 |
| OD-W7-9 | GPU window | One owner-chosen day, with the E-1 model named; dev and the GitHub runners are down that day. **Decided 2026-11-21:** it runs right after the CPU-phase experiments (E-2..E-15), confirmed with the owner the day before; E-1 calibrates the **vLLM Whisper** ASR pool (`apps/vllm`, whisper-large-v3-turbo), the path #89's reporter ran. It needs a vLLM image rebuilt with the `linux-libc-dev` floor (`4500ef16c`) first: one more `cicd` build under OD-W7-1 | owner, 2026-11-21 |
| OD-W7-10 | CPU-phase trims | `lmstudio`, `vllm`, `tts`, `text`, `nlp` at 0 replicas in the CPU phase (not on the realtime audio path) | owner, 2026-11-21 |
| OD-W7-11 | Text failover in the CPU phase (E-18) | **Same as dev:** `hope-lmstudio` (LM Studio) serving **`gemma-4-e2b`**, with model files read from the `hope-models` bucket through the same **s3fs** models mount dev uses (`base/` models-mount pattern). Text runs at ×2 against it. No new or different model; loading `gemma-4-e2b` in the lab is the owner's yes (§9.2). Overrides OD-W7-10's 0 for `lmstudio` and `text` | owner, 2026-11-21 |
| OD-W7-12 | NLP/TTS failover in the CPU phase (E-18) | Add a lab models volume on `medisk` now, so the lab's `hope-models` bucket can hold the NLP, TTS and LM Studio weights without using `local-lvm` (85.3 %, 88 % stop rule). NLP and TTS run at ×2 in the CPU phase with the same models as dev. Overrides OD-W7-10's 0 for `nlp` and `tts` | owner, 2026-11-21 |
| OD-W7-9a | GPU window (amends OD-W7-9) | Owner, 2026-11-21: *"for gpu, you can release the gpus in vm 200, then use them for experiments, once things finish, return gpus back to vm 200 before restore the dev-cluster."* Dev is already stopped (§9.1b), so the GPU window can open as soon as the lab is ready. Steps: shut down VM 200 cleanly, back up its config, move `hostpci0`/`hostpci1` to the lab GPU VMs (one GPU per VM), run the GPU experiments, then move the GPUs back to VM 200, restore its config and start it **before** running the dev restore (§9.1b) | owner, 2026-11-21 |
| OD-W7-13 | Lab model cache and private models | Owner, 2026-11-21: set **`HF_HOME` to the `medisk`-backed mount `/mnt/medish`** on the lab workers; **no `HF_TOKEN`** is downloaded or set. Private models (`meta-llama/Llama-Prompt-Guard-2-86M`, the two taphuynh Whisper GGUFs) are loaded **by the platform admin after deployment, by design**, so the lab's publish skips them. Consequence recorded per experiment: guardrail's injection check runs without its model until an admin loads it | owner, 2026-11-21 |
| OD-W7-11a | LM Studio on GPU (amends OD-W7-11) | Owner, 2026-11-21: now that the GPUs are in the lab, LM Studio serves `gemma-4-e2b` **on GPU, time-sliced like dev**: both lab GPU nodes labelled `ts-4` (`components/gpu-sharing`), so LM Studio, vLLM and STT share the cards as in dev. **E-1 calibration runs with LM Studio idle**, so its numbers are not mixed with LLM load; E-18 then runs with everything active | owner, 2026-11-21 |
| OD-W7-11b | E-18 GPU placement | Owner, 2026-11-21: **`ts-8` on lab-gpu-1 for the duration of E-18 only**, so LM Studio keeps dev's 4-unit request and a vLLM replica still fits on the same card. vLLM ×2 then runs one per GPU and E-18 tests losing a whole GPU node. Back to `ts-4` afterwards. Why: dev pools 2 GPUs × 4 = 8 units on one node, the lab has 2 nodes × 4, and units do not pool across nodes | owner, 2026-11-21 |
| OD-W7-14 | E-4 defects | E-4 §6.1 (acked audio lost on resume), §6.2 (cache client never reconnects) and §6.3 (resume throttled) are W2 defects that block AC-3. They are fixed in `hope-v2` with unit tests and E-4 is re-run unchanged (kill9 + force, naive client); §6.4 (STT boot knobs) is a separate small fix. Accepting AC-3 only for clients that send nothing before `resumed` was rejected. Owner: "Merge and build" for W2d (all four plus the `local` default), 2026-11-21. Readiness does not reflect the cache client (W2d kept it process-local); the reconnect fix self-heals instead | owner, 2026-11-21 |
| OD-W7-15 | Redis AOF in local dev, test and CI | Owner, 2026-11-21: turn **AOF on (`everysec`)** in local dev, the test stack and the CI test services, so the WAITAOF-gated acks (default `local`) are met everywhere. RDB stays off; the AOF stays in the container filesystem (dev) or tmpfs (test). Commit `02b511c15`; rule 09 updated | owner, 2026-11-21 |
| OD-W7-16 | vLLM ASR weights for E-1 | Owner, 2026-11-21 (supersedes the same day's "copy from dev's disk"): **no download and no copy.** Every model is already downloaded and cached on the external medisk disk. Lab pods mount it the same way dev does, through the silo/MinIO s3fs sidecar, and `HF_HOME` points at the mount. `hope-vllm-asr` loads `taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16` from that cache (offline, no `HF_TOKEN`). VM 200 stays **stopped** until every experiment is done. It was booted at 07:0x for the cancelled copy and shut down at once, with nothing read or written, workloads still at 0 and Argo still paused | owner, 2026-11-21 |
| OD-W7-16a | E-1 model and medisk mount | The lab found that medisk holds only a `refs/main` entry for the private fp16 Whisper and the other 3 private taphuynh models: no snapshots, no blobs. Dev serves them from its own MinIO bucket through s3fs and does not mount medisk. Owner, 2026-11-21: **(1)** E-1 runs on the cached public base `openai/whisper-large-v3-turbo` (snapshot 41f01f3fe87f, 1.62 GB; same architecture, size and vLLM path as the fine-tune), as a lab-only model row, offline and with no token. Capacity numbers transfer; accuracy is not measured, because the audio is synthetic. **(2)** Approved: a read-only Proxmox virtiofs mapping of `/mnt/medish/huggingface` (only that subtree) on lab VMs 624 and 625, plus a hostPath in `hope-vllm-asr` with `HF_HOME=/mnt/medish/huggingface`. It is removed at lab teardown. Never downloaded | owner, 2026-11-21 |
| OD-W7-17 | Resource usage per experiment | Owner, 2026-11-21: every experiment captures CPU, memory, GPU and disk activity for measurement and stats. Per run, over its exact window (start/end UTC): **(1) in-guest, from Prometheus:** node CPU % and load, memory used/available and PSI, disk read/write bytes/s, IOPS and util % (node-exporter); per-pod CPU and memory for the services under test (kubelet/cAdvisor); GPU util %, memory used, power and temperature per GPU (DCGM exporter, where GPUs are present). **(2) Hypervisor, from Proxmox:** per-VM CPU, memory, disk and net (`rrddata`), plus host CPU/memory, because the lab VMs share one host and in-guest numbers miss host contention. Raw series saved next to each run's results, with a summary table of avg / p95 / max per node and per key pod in each E-n report. Completed runs (E-0..E-4, E-2) are back-filled from Prometheus retention where the data still exists; otherwise the report marks them NOT CAPTURED | owner, 2026-11-21 |
| OD-W7-18 | CI Python test dependencies | Owner, 2026-11-21: "Yes, install from lock". `test-stt`, `-text`, `-tts`, `-guardrail` and `-harness` install with `uv sync --frozen --package <svc>` from `uv.lock` (uv 0.11.33, the `python-base` pin), the same resolution the images ship, instead of an unpinned `pip install`. `test-nlp` keeps its CPU-only torch pip path, because it passes and the lock's Linux torch is the CUDA build. Proven in `python:3.11-slim` with the CI env; a live pipeline without `SKIP_TESTS` runs in a window with no experiment, since it also rebuilds every image | owner, 2026-11-21 |
| OD-W7-19 | W2e: resume survives a Redis restart | E-4 A/B/C on fresh Redis pods: the old SDK resumed 0/50 after one `kill -9`, with 92 × 4401 "invalid stream ticket" after Redis was back and every session's 15 s grace window expired; a second identical old-SDK run resumed 50/50 at about kill+16 s (that run was first reported as the W2d SDK; withdrawn, caveat #62: every "W2d SDK" run used the old probe), so the ticket race decides. The hold cap is not implicated (one 1013 per session). Owner, 2026-11-21: "Fix all three". (1) Stream-ticket refresh checks its Redis write and answers 503 with Retry-After instead of returning a ticket it never stored; a ticket that cannot be read because the cache is down is a retryable outage, not 4401. (2) The gateway cache client's connect timeout goes from ioredis's 10 s to about 2 s. (3) The `sttStreaming.resumeGraceMs` default goes from 15 s to 60 s (still governed). Lane `task-1184-w2e-resume-window`; merge needs the owner's word | owner, 2026-11-21 |
| OD-W7-19a | Grace vs capture-lease defaults | The capture-lease descriptor requires the lease to be at least 2× `sttStreaming.resumeGraceMs` (today 45 s = 3 × 15 s). Owner, 2026-11-21: "Grace 60 s, lease 180 s". This keeps the 3× ratio, so a reconnecting recorder survives a Redis restart or Sentinel failover; a crashed tab now blocks its consultation for up to 3 min (was 45 s). W2e lanes, owner "align tasks to subsessions": **Lane A** (own session and worktree, `apps/api`) does the checked ticket write → 503 and handshake 1013 on ticket-store outage. **Lane B** (orchestrator, `task-1184-w2e-resume-window`, `packages/applications`) does the cache connect timeout of 2 s and the grace and lease defaults | owner, 2026-11-21 |
| OD-W7-20 | W2f: audio streams expire | The E-2 >150 rerun found caveat #60: the gateway's Redis audio streams `stt:{sid}:audio` have no TTL (only `MAXLEN` 10,000, `streamingAudioBridge.service.ts:477`). Every session STT loses keeps about 1 MB until deleted: 310 streams (~288 MB) filled the lab's 512 MB Redis and shed 166–292 sessions at N=300. Owner, 2026-11-21: "Fix in W2f". The gateway refreshes `PEXPIRE` on each held session's audio stream on its existing keepalive tick (`renewSessionState`, W3), with TTL = resume grace + max replay age + margin, so a live or resuming session never loses audio and an abandoned stream expires on its own. Ships with W2e in one lab image; merge needs the owner's word | owner, 2026-11-21 |
| OD-W7-21 | Multi-replica STT latency (caveat #61) | With STT ×3, finals came 48–90 s late in 3 of 4 runs (one replica: 0.6 s at N=100); pods ran unevenly at 0.45–1.0 cores. Owner, 2026-11-21: "Parallel investigation". A read-only session traces session ownership and stream consumption across STT replicas while the lab reproduces at N=100 with STT ×3 and debug logs. Root cause first; any fix goes back to the owner. E-2 >150 and E-18 wait for it | owner, 2026-11-21 |
| OD-W7-22 | W8: STT multi-replica safety | #61 confirmed (lab `5a90e9e94`). With STT ×3 at N=100: uneven placement (68/60/31); the hot pod's worker-key TTL lapsed with no restart; peers took over 59 sessions (exactly the late ones, median p50 16.8 s vs 0.59 s with ×1); in 10/30 samples two `stt-ingest` consumers were active on one stream, because the creator is not fenced. Owner, 2026-11-21: "Fix now as W8". Major change: plan first (lanes, contract, tests), owner approval, then parallel lanes. Direction: the creating pod takes a fenced lease and stops when it loses it; the heartbeat renews before any sweep; per-session gateway calls go to the owning pod; placement is load-aware. Until merged, the lab runs STT ×1 | owner, 2026-11-21 |
| OD-W7-23 | Every inference tier scales correctly | Owner, 2026-11-21: "ensure we have STT replicas and vLLM whisper replicas work well following scaling best practices solution/strategies. and the same for lmstudio, vllm for text generation if it's ready now (ignore if not yet)". Scope: STT realtime workers (W8); the vLLM Whisper ASR pool (`hope-vllm-asr`, reached by STT via one `base_url`); LM Studio (reached by apps/text through a pooled keep-alive client, `providers/pool.py`). **vLLM text generation is out:** `base/vllm.yaml` ships `replicas: 0` on the retired upstream image, not ready. Each in-scope tier must show: requests spread per request, not per keep-alive connection; readiness gated on the model being loaded; failover when one replica dies (errors, time to recover); capacity per replica and a documented scaling rule. Proven in the lab (E-1/E-7 GPU/E-18) and written into the guide | owner, 2026-11-21 |
| OD-W7-24 | W8 plan | Owner, 2026-11-21: "Approve as planned" for `results/W8-plan.md`. Lanes A (`apps/stt`: fenced creator lease, heartbeat first, no periodic XAUTOCLAIM), B (gateway: owner routing via Redis and pod IP, P2C placement, kill switches) and D (vLLM ASR client: transport retry, cap per live worker, readiness on warmed pins), plus the duplicate-finals fix; C (deployment) only after lab acceptance. Open questions §7: owner chose "Discuss first", so lanes are held until each question is answered (OD-W7-24a..g) | owner, 2026-11-21 |
| OD-W7-24a | W8 lease TTL | Owner: "15 s". Governed defaults `stt.streaming.workerHeartbeatTtlS` 15 and `workerHeartbeatS` 5; validation requires TTL ≥ 3 × interval. A crashed pod's sessions are taken over after ≥ 15 s | owner, 2026-11-21 |
| OD-W7-24b | Gateway epoch check | Owner: "Add it in W8". STT sends its lease epoch on every segment or transcript write to the gateway (header `X-Hope-Session-Epoch`). The gateway compares it with `stt:wo:{sid}:lease` and refuses an older epoch with 409 `STT_EPOCH_STALE`. Lanes A (send) and B (check), contract C-W8-6 | owner, 2026-11-21 |
| OD-W7-24c | Teardown stash | Owner: "Redis in W8". The teardown summary stash moves from pod memory to Redis (`stt:{sid}:teardown`, same TTL as today), so any pod can answer the GET and a dead finalizer loses nothing. Lane A | owner, 2026-11-21 |
| OD-W7-24d | Pod-IP calls | Owner: "Check, then decide". Lane C inspects every overlay for NetworkPolicy on `hope-api` → `hope-stt:8861`, adds an explicit allow rule where one exists, and the gateway falls back to the Service when a direct call fails | owner, 2026-11-21 |
| OD-W7-24e | Legacy key layout | Owner: "Force new layout". W8 never takes over a pre-W5b-layout session. It finishes on its creator or ends; a resume of one fails during the upgrade window. No unfenced takeover anywhere | owner, 2026-11-21 |
| OD-W7-24f | Per-pod STT cap | Owner: "Per pool, from E-1/E-2". The code default stays. Each pool's `stt.streaming.maxConcurrent` is set from measurements (synthetic ~120; GPU pools from the E-1 sweep) as governed values in the deployment before replicas go above 1 | owner, 2026-11-21 |
| OD-W7-24g | LM Studio multi-replica | Owner: "Separate follow-up ticket". The guide documents LM Studio as single-replica with the prerequisites: per-pod residency, preload-marker readiness, short keep-alive, transport retry. TASK-1184 measures its single-replica capacity and failover by restart only | owner, 2026-11-21 |
| OD-W7-25 | vLLM ASR client after a lost GPU node (E-7, F-ak) | Owner: "Retry connect once". W8 D2 splits a 2 s connect timeout from the read timeout, and a connect failure (ConnectError/ConnectTimeout: the request never reached vLLM) gets one retry on a fresh connection even when the agent has no retry budget. Read timeouts, 5xx and 429 still follow the agent's budget, then its fallback chain | owner, 2026-11-21 |
| OD-W7-26 | W8 to lab acceptance | Owner: "lets merge, push and build". W8 (with the #71 boot-recovery fix) merges into local `dev-2.3`; only the `cicd` branch is pushed, build-only with `SKIP_TESTS`, and the build runs in a lab gap (CI disk writes land on the host that runs the lab etcd, F-ae); `dev-2.3` is pushed only after lab acceptance, so `promote-dev` does not pin unaccepted images into the dev overlay. Lane C goes onto the deployment lab branch only | owner, 2026-11-22 |
| OD-W7-27 | E-11 lab Temporal rebuild | Owner: "Approve the rebuild". The lab Temporal goes from 4 to 512 history shards, deleting its temporal and temporal_visibility DBs (~18 MB), namespaces temporal-system and default, and 4 system-scanner executions (no application workflows), after a fresh backup | owner, 2026-11-22 |
| OD-W7-28 | E-11 off-cluster backups | Owner: "Relay via guest agent". The ~100 MB DB/Vault/RDB backup is relayed to lab-load through the Proxmox guest agent; the bucket mirrors (1.1 GiB) stay on lab-srv-1's root disk; no new SSH key | owner, 2026-11-22 |
| OD-W7-29 | W9 merge | Owner: "Merge W9 locally". W9 merges into local `dev-2.3` and rides the next lab image; it is pushed with the rest after lab acceptance | owner, 2026-11-22 |
| OD-W7-30 | Recording memory while capture is on | Owner: "Separate follow-up". With recording on, a session still holds its whole recording until finalize (~4.1 MiB per recorded minute per side), because `complete.wav` and the Opus file are built from the full buffer. Flat memory (S3 multipart assembly or streaming Opus) is a separate ticket; the guide sizes STT memory as 4.1 MiB × recorded minutes × streams per pod until then | owner, 2026-11-22 |
| OD-W7-31 | local-lvm at 88.33 % stopped the W8 acceptance runs | Owner: "fstrim on VMs 410/411/402" (approval for a change outside the lab VM table, rule 09). `fstrim -av` inside VM 410 (GitLab, 52.1 GiB trimmed), VM 411 (runner, 51.3 GiB) and VM 402 (MinIO, 86.8 GiB); local-lvm 88.7 % → 81.6 %; nothing deleted, no downtime; the 88 % stop rule is unchanged | owner, 2026-11-22 |
| OD-W7-32 | Experiment documentation standard | Owner: "when doing experiments, you need to capture all findings, details, information, collect and gather all metrics, measurements, carefully document them for further insights. The goal is to have report for best practices scaling and deployment strategies, fix the message/stream queue bottleneck (redis), and related deployment things." Every results file therefore carries: setup (digests, topology, every non-default setting, script hashes), method and UTC timeline, raw-data paths, metrics (per-hop p50/p95/p99, loss, errors; Redis/Valkey memory, ops, clients, latency, OOM/rejected, AOF, keyspace and stream lengths sampled every 10 s; per-pod CPU/memory/GPU/disk/network, sessions, consumers, spread; host disk), results against acceptance, findings with production lessons, caveats, and the guide implication | owner, 2026-11-22 |
| OD-W7-33 | vLLM connect retries after a GPU-node loss (lab E-7 repeat on 1756: 53 finals lost with one retry) | Owner, 2026-11-22: "Up to 4 connect retries (Recommended)"; supersedes OD-W7-25. W8 D3: up to 4 free connect retries plus one free in-flight retry on a final (D3b adds WriteTimeout to that retry, same class). The 8 s live budget still bounds the whole call (F-bf) |
| OD-W7-34 | Sessions behind a gateway on a lost node freeze silently (lab E-18) | Owner, 2026-11-22: "SDK ack-stall timeout (Recommended)". New tenant-settable `sttStreaming.clientAckStallTimeoutMs` (default 10 s, bounds 2–60 s), served on `reconnectPolicy`; both SDKs close and resume when audio stays unacked with no inbound frame for that long (W8 E1). Rejected: a server heartbeat message (new WS message type) and document-only |
| OD-W7-35 | Lab SILO full again (XMinioStorageFull) | Owner, 2026-11-22: "Lab lists, I decide per item (Recommended)". The lab lists lab-run recording buckets/prefixes with sizes; nothing is deleted without the owner's word per item. **Answered 2026-11-22:** all four lab-run prefixes approved (hope-recordings-arcaai 11/21 + 11/22, hope-audio 11/21 + 11/22; 33.3 GB of a real 59 GB /data, though the PVC says 300Gi), plus a standing rule: "you must cleanup disk after finished each experiments. do not touch the mounted external disk/directory" — each run's lab recordings are removed after its evidence is committed; `/mnt/medish` and `hope-models` are never touched |
| OD-W7-36 | pve-node1 local-lvm at 87.4 % (lab stop at 88 %) blocks S→M / Profile M / Longhorn; the space is held by non-lab VMs (VM 200 500 G, CI runner VM 411 246/250 G, VM 402 230 G) | Owner, 2026-11-22: "Prune CI runner + fstrim (Recommended)" — after pipeline 1759 and its image sync only: in VM 411 `docker builder prune -af --filter until=24h` + `docker image prune -af --filter until=24h` (no volumes), then `fstrim -av` in VMs 410/411/402 as OD-W7-31; nothing in VM 200 or 402 deleted, `/mnt/medish` untouched. Also, as orchestrator inside the lab: KEDA operator fix + realtime-autoscaling ScaledObjects for E-9; Valkey 1 GB / 1.5 Gi for the E-2 > 150 run only |
| OD-W7-37 | E-18 node repeat: resumes took ~64 s (SDK has no connect timeout; Traefik dialled the dead pod 30 s per attempt), past the 30 s replay ring — 11,636 acked frames lost | Owner, 2026-11-23: "SDK + Traefik (Recommended)". Tenant-settable `sttStreaming.clientConnectTimeoutMs` (default 5 s, bounds 1–30 s) served on `reconnectPolicy`; both SDKs abandon an attempt without `ready` in time and continue the existing backoff (W8 E2). Traefik ServersTransport `hope-api-dial` with `dialTimeout: 3s` on the hope-api Service (deployment `task-1184-w8c` `e625657`) |
| OD-W7-38 | Every resume replays the whole ring (≤ 960 KB) into the 160 KiB in-flight cap, so the gateway sheds 1013 AUDIO_BACKPRESSURE 6–7 times | Owner, 2026-11-23: "SDK ack-paced replay (Recommended)". Both SDKs replay in windows of ≤ 128 KiB (`REPLAY_WINDOW_BYTES`), each after `audio_ack` covers the previous; live audio is queued behind; the gateway shed stays as flood protection (W8 E2) |
| OD-W7-39 | E-18 node repeat on 1763: 15 of 31 frozen sessions lost 2,509 acked frames, because Traefik routed their reconnects to the dead pod until its endpoint went not-ready (~45 s), past the SDK's 30 s ring | Owner, 2026-11-23: "Traefik retry + 60 s ring (Recommended)". Traefik Middleware `hope-api-retry` (retry, 3 attempts, 100 ms) on the hope-api Ingress (deployment `task-1184-w8c` `6690b56`), plus the SDK default replay ring 30 s → 60 s (W8 E4). Rejected: ring only; lowering k3s node-monitor-grace-period |
| OD-W7-40 | E-18 node repeat on build 1766: 0 frames lost, but 5 of 31 frozen sessions resumed after 25 s (27–45 s; p95 35 s). The SDK abandoned connect attempts at 5 s, while Traefik's `hope-api-retry` (3 × 3 s dial) needs up to ~9 s to reach a live pod while the dead endpoint is still listed | Owner, 2026-11-23: "Connect timeout 10 s (Recommended)". `DEFAULT_STT_CONNECT_TIMEOUT_MS` (and so the `sttStreaming.clientConnectTimeoutMs` code default) 5 000 → 10 000; still tenant-settable 1–30 s. Re-run the node test for p95 ≤ 25 s |
| OD-W7-41 | E-18 node repeat on build 1767: 0 loss, 0 × 4408, but resume p95 31.5 s. Every reconnect makes two proxied requests (ticket REST, then the WS upgrade), and Traefik kept picking the dead pod (a 3.1 s step grid) until the endpoint left the Service at ~+48–60 s | Owner, 2026-11-23: "Traefik active health check". The hope-api route becomes a Traefik IngressRoute with an active health check (~2 s interval), keeping `hope-api-retry` and `hope-api-dial`; prototyped in the lab first, with Traefik access logs on to measure the server picked per attempt, then codified in the deployment base and overlays. Rejected: an SDK ticket pre-fetch; accepting ~30 s. **Amended 2026-11-23 (owner):** "Yes, passive (Recommended)" — Traefik 3.6.9 allows an active `healthCheck` only for ExternalName services (`pkg/provider/kubernetes/crd/kubernetes_http.go` loadServers; reproduced in the lab: `ERR healthCheck allowed only for ExternalName services`), so the route uses `passiveHealthCheck` (failureWindow 10s, maxFailedAttempts 1); in a simulated dead node (iptables DROP) the pod left the pool ~3 s after its first failed dial, re-probed every 10 s, 220/220 requests 200 (lab `10793dd79`). Owner also: "No, leave it" — no `responseHeaderTimeout`; a request on an already-open keep-alive to a dead pod stays unbounded (caveat), covered by the client timeout and the SDK ack-stall. Traefik JSON access log on in the lab (RequestPath dropped: the WS URL carries the ticket) |
| OD-W7-42 | Do the experiments prove the CLIENT receives every transcript and every generated text, with nothing lost or missed when a connection drops and is restored? So far only audio integrity and duplicate finals were checked | Owner, 2026-11-23: "yes, add those checks as new dedicated experiments. no need to check the quality of generated transcript or text (since it depends on model quality)". New experiments: E-19 (transcript completeness: no gaps or duplicates, one final per utterance, the count matches a no-failure baseline) and E-20 (text generation: complete or explicit error, never silently truncated; no duplicated side effects; stream resume behaviour). No content/WER comparison. **Model for E-20 (owner, 2026-11-23):** "for text generation experiment, please use LM Studio with Qwen3.5-2B-Q4_0, you can let LM studio download from huggingface `hf.co/unsloth/Qwen3.5-2B-GGUF:UD-Q4_K_XL` … refer to the way we download and cache models in `/mnt/medish`, especially for LM studio". Download authorised; it is fetched by LM Studio into the existing /mnt/medish-backed model store. The HF ref (UD-Q4_K_XL) is used as given; the exact file, quant and sha256 are recorded in the run setup |
| OD-W7-43 | Traefik's passive health check ejects a HEALTHY gateway for the whole failureWindow after any single 5xx (Traefik 3.6.9 `pkg/healthcheck/healthcheck.go` WrapHandler: `statusCode < 500` resets, anything else counts; no status filter). In the lab, three 503 POOL_UNHEALTHY from text blacked out the API (44 of 46 requests failed, `503 no available server`; caveat #94) | Owner, 2026-11-23: "Scope it to STT reconnect paths (Recommended)". One IngressRoute, two routes: `stt-reconnect` (WS `/ws/stt/stream` plus `POST …/stream/session/{id}/refresh-ticket`, higher priority) with the passive health check, and `api` (everything else) with dial + retry and no health check; separate health state per route (or a second Service, if Traefik shares it). Prototyped and tested in the lab (REST 5xx storm, refresh-ticket 5xx, dead pod, node repeat with text load) before codifying in w8c (`2f62ccd4b`, unpushed, to be reworked). Rejected: raising maxFailedAttempts; dropping the health check. **Narrowed by the orchestrator (2026-11-23), within the owner's choice:** the passive health check covers the WS upgrade route `/ws/stt/stream` ONLY. That path never answers 5xx in normal operation; the gateway accepts the upgrade and refuses with WS close codes (1013, 4xxx). The refresh-ticket POST stays on the `api` route without a health check, because it returns 503 + Retry-After by design when the stream-ticket store (Redis) is down (`stream-ticket.service.ts:104`), and a health check there would eject gateways during a Redis incident. If the refresh leg's remaining dial step keeps resume p95 above 25 s, (a′) (a refresh route with maxFailedAttempts 3) or (a″) (the ticket in the WS handshake) goes to the owner |
| OD-W7-44 | E-20 node2b FAIL (lab `bb00a0b08`): when a node holding text producers dies, (1) readers relayed by that node's text pod get keepalives only until TCP breaks (stop+69–71 s; with the node gone for good, up to the gateway's 300 s `STREAM_READ_TIMEOUT_MS`), and (2) tasks with no reader on a surviving pod stay RUNNING with 0 attempt rows, because `fail_if_producer_lost` runs only in a stream reader's tail (`apps/text/src/text/api/endpoints/stream.py:209`) | Owner, 2026-11-23: "Fix both now (Recommended)". **W8 F5 (text):** each text pod runs a periodic sweep that fails RUNNING tasks whose producer lease is gone, through the same Lua CAS (`TaskManager.fail_if_producer_lost`), and the winner writes the one `ProducerLost` attempt row; a pre-lease producer is never failed (unchanged rule). **W8 F6 (gateway):** the text SSE relay ends a stream with `UPSTREAM_STREAM_ERROR` after a governed idle period with no upstream bytes (default 45 s = 3 × text's 15 s ping), so the client resumes on a live pod, where the lease check fires. Acceptance: node2b rerun gives every reader `GENERATION_PRODUCER_LOST` or `UPSTREAM_STREAM_ERROR` → resume → `GENERATION_PRODUCER_LOST` within the idle period + 11 s, and every task FAILED producer_lost with 1 attempt row within sweep interval + 11 s. Rejected: F5 only (the reader stall remains); document only |
| OD-W7-45 | E-8 FAIL on recovery (2026-11-24): a gateway partitioned from Valkey stays Ready (`/api/v1/health/ready` checks only the shutdown flag, `apps/api/src/modules/health/health.controller.ts:101`), and its Redis commands hang because the command connection has no per-command timeout (`packages/applications/src/services/baseServices/redis/connection/redis-client.factory.ts:84`; a partition drops packets silently). Resumes and creates routed to it time out (refresh-ticket 30 s, WS upgrade 10 s → 4408), and 5 of 10 shed sessions were lost at 2 and 5 min | Owner, 2026-11-24: "Fail fast + Redis readiness (Recommended)". **W8 F7:** (1) a short per-command timeout on the gateway's command Redis connection, so a dead link surfaces as the existing store-unavailable path (503 + Retry-After, WS 1013) in seconds; (2) readiness turns NOT ready after a few seconds of failed Redis PINGs and Ready again on the first success (hysteresis), so Traefik routes resumes to a healthy gateway. Accepted cost: in a full Valkey outage every gateway is unready, but almost every route already needs Redis (sessions, tickets, rate limiter). Acceptance: E-8 rerun at 2 and 5 min resumes all shed sessions, mid-window creates get 503 or land on the healthy gateway (no client timeout), and the victim leaves the Ready set within the hysteresis window. Rejected: fail fast only; document only |
| OD-W7-46 | Stream-ticket redemption outside the STT socket still reads a Valkey outage as an auth failure: the TTS socket (`tts-ws.gateway.ts`) and the workflow-run socket (`workflow-ws.gateway.ts`) close 4401, ticket auth on SSE/HTTP (`jwtauth.guard.ts` `handleTicketAuth`) answers 401, so clients give up instead of retrying (found in the W8 F7 review, 2026-11-24) | Owner, 2026-11-24: "Fix in TASK-1184 (Recommended)". **W8 F8:** all three sites check the ticket store before consuming (the ticket survives) and again after a null consume; an outage is WS 1013 with a retry hint, or HTTP 503 + Retry-After; store up + unknown ticket stays the generic 4401/401. The TTS and workflow SDK clients retry on 1013 / 503 with the hint, like the STT client. Rejected: gateway only; leave as follow-up |
| OD-W7-47 | E-9 r2 FAULT (2026-11-24): above the ASR knee unconsumed audio is not trimmed; with `stt.capacity.maxStreams` 0 (unlimited, the shipped default) the backlog grew Valkey to `maxmemory` (noeviction), every write was refused for ~343 s, and 35 of 100 sessions lost audio (175 867 frames, ~3.9 h) because the outage outlasted the SDK's 60 s resume window | Owner, 2026-11-24: "Memory-based admission (Recommended)". **W8 F9:** the gateway refuses NEW STT sessions (429 + `Retry-After`, `STT_CAPACITY_EXCEEDED`, scope `store_memory`) while Valkey used memory is at or above a governed fraction of `maxmemory` (default 80 %), read from a cached sample; admitted sessions and resumes are never refused. Plus an alert before the store fills. Works whether the fleet cap is unset or set too high. Rejected: require the fleet cap; document only |
| OD-W7-48 | E-9 STT half: the STT ScaledObject is opt-in and scaling STT moves GPU-backed inference, so the lab ran gateway autoscaling only (`PENDING: E-9 STT`) | Owner, 2026-11-24: "yes" to running STT autoscaling on the GPU in the lab. Runs after E-16, as its own E-9 STT run |
| OD-W7-49 | E-17 T half (batch STT on Temporal) needs an ASR engine; the batch activity can use the lab's already-loaded vLLM pools over REST with no GPU in the worker pod (no model load, no GPU change) | Owner, 2026-11-25: "Yes, use them" — E-17 batch may use the loaded vLLM pools in the lab |
| OD-W7-50 | E-17 T: the batch worker's Temporal payload encryption fails closed without a hope-stt Vault AppRole (Transit key `hope-temporal`), which no deployment defines; options (a) lab AppRole limited to that key, (b) encryption off, (c) defer T | Owner, 2026-11-25: "Yes, option (a)" — lab-only `hope-stt` AppRole, policy transit encrypt/decrypt on `hope-temporal` only, k8s Secret `hope-stt-vault-approle`; secret never in git; lifted into deployment with the worker after E-17 |
| OD-W7-51 | E-6 failed AC-4 with five defects (F-E6-1 to F-E6-5); fix them now, or finish the remaining experiments first | **Fix now, in parallel with the lab running E-14** (owner, 2026-11-26). Lanes W10a (gateway ack and durability path: F-E6-1, F-E6-4, F-E6-5), W10b (Redis client reconnect and readiness: F-E6-3), W10c (deployment: Sentinel preStop, F-E6-2). After merge: one lab build (SKIP_TESTS, smoke boot first) and an E-6 re-run of all three cases | R |
| OD-W7-52 | E-14 left 82 STREAMING TranscriptionJob rows PROCESSING (its own probe sessions, no live work) | **Mark them CANCELLED** by id, errorCode `E14_ABANDONED_STREAM`, nothing deleted (owner, 2026-11-26) | R |
| OD-W7-53 | E-6 r4 setup and the CI runner after the fix build | **Approve** Valkey 1.5 GB / 3Gi for r4 and per-case deletion of r4's own test keys and recordings; **trim the runner** (fstrim + image prune) after pipeline 1786 (owner, 2026-11-26) | R |
| OD-W7-54 | E-14 defects F-E14-1/2/3: fix now or after the experiments; DB pool fix by keepalive/timeouts or by the PgBouncer pooler | **Fix all three now**, while E-6 r4 runs; F-E14-1 by TCP keepalive + bounded pool/query timeouts + DB-aware readiness, not the PgBouncer switch (owner, 2026-11-26). Lanes W11a (F-E14-1) and W11b (F-E14-2, F-E14-3) | R |
| OD-W7-55 | E-14 r3 defects F-E14-8 (10 STREAMING rows left PROCESSING: STT teardown took ~61 s, gateway DELETE timeout 30 s, STT returned the summary to the abandoned request and the retry got 204) and F-E14-9 (one create 500 `INTERNAL.UNEXPECTED` in a DB outage): fix now or after E-12/13/15 | **Fix both now** (owner, 2026-11-27: "Yes, fix both now"). F-E14-8: the teardown DELETE timeout becomes a global-kv setting with a default above the measured teardown, and a removal retry that ends without a summary after a timed-out attempt closes the row instead of leaving it to the 60-min reaper. F-E14-9: map the fault to 503 + Retry-After. Lane W12 | R |
| OD-W7-56 | Lab disk at 85.58 % after E-12 (gate 86.5 %), with E-13, E-15 and the W12 build still to come: trim the CI runner VM 411 now (`ci-prune.sh` and `fstrim` of `/` and `/data`) or hold | **Trim VM 411** (owner, 2026-11-27: "Yes, trim VM 411"). It covers this one trim only, run by the lab as under OD-W7-53. No other VM or host change, and nothing on medisk | R |
| OD-W7-57 | E-13 blocked by F-E13-1 (hope-stt cannot start with `REDIS_MODE=cluster`: the web app always builds the Dramatiq sync broker, which refuses cluster mode); and F-E13-4, whether the vLLM pods move to the Cluster (restarting them reloads GPU models) | **Fix now and build** (owner, 2026-11-27: "Fix and build now"): in cluster mode the STT web app installs a Dramatiq `StubBroker` instead of the Redis broker (it never enqueues; the gateway does), the Dramatiq worker still refuses cluster mode, startup test added. One SKIP_TESTS lab build with api + stt images after the lab's disk go-ahead. **vLLM stays on Sentinel** (owner: "Keep vLLM on Sentinel"); rejected: moving vLLM too (GPU reloads, no CROSSSLOT risk there). | R |
| OD-W7-58 | E-13 F-E13-5: after a Cluster primary pod restarts on a new IP without a failover, the gateway's audio durability wait answers `topology` forever and no session on that api pod is acked again until hope-api restarts | **Fix and build now** (owner, 2026-11-27: "Fix and build now"): on a `topology` miss the wait refreshes the slot map of the durability client and every writer (`refreshSlotsCache`) and retries next interval. api-only lab build after the lab's disk go-ahead, then a podkill re-test. Deferred: F-E13-7 per-primary waits (one shard still stalls acks pod-wide until the refresh lands). | R |
| OD-W7-59 | E-13 re-test F-E13-8: an api pod that starts during Valkey Cluster bring-up never reaches the store (1013 on every session, 503 on owner reads) until it is restarted | **Fix now** (owner, 2026-11-27: "Fix F-E13-8 now"): `RedisCacheService` no longer treats an `error` event as a disconnect (a Cluster client reports recoverable trouble as `error` while it stays `ready` and emits no second `ready`), and `ServiceHealthMonitoringService` keeps its client after a failed first connect. api-only lab build, then a bring-up race re-test ×3 plus a podkill regression check. Re-test passed 3/3 (E-13 §15); forcing the cache-`error` half by fault injection: **not now** (owner, 2026-11-28). Deferred: the same latch in `RedisSubscriberService` (not observed; pinned by existing tests) and gating `/health/ready` on the store. | R |
| OD-W7-60 | E-6 r7 F-E6-11: idle sessions on a gateway pod lost with its node lose their whole stream. Cause (orchestrator, from r7 raw data + code): an idle client sends nothing and expects nothing, so through the ingress it learns of the dead pod only at the ingress idle timeout (~180 s, Traefik default) — after its stored state (160 s = grace 60 + 2 × ping 20 + 60) and audio stream (170 s) expired, because only the dead pod renewed them. Every lost session closed 168.6–169.5 s after its last ack; ~1/3 of the ~17 idle sessions (the share on the lab-cpu-1 pod) = 6 per run; idle sessions on surviving pods kept everything. The lab's hypothesis (errored renew taken as a refusal) is contradicted by `storeWrite` | **Option B, client-side liveness** (owner, 2026-11-28: "go straight to B"; option A — longer server TTL — not taken). Frozen contract: (1) client → gateway text frame `{"type":"ping"}`; the gateway answers `{"type":"pong"}` at once, with no Redis call and no session-state change; an older gateway answers `UNKNOWN_TYPE`, which is still an inbound frame, so it stays compatible. (2) New governed client setting `sttStreaming.clientIdlePingIntervalMs` (tenant → SYSTEM → code default 15 000, bounds 5 000–60 000), served as `reconnectPolicy.idlePingIntervalMs`. (3) Browser SDK and vox-node: whenever the socket is ready and no inbound frame arrived for `idlePingIntervalMs`, send a ping and arm the existing ack-stall timer (`ackStallTimeoutMs`, default 10 000); any inbound frame clears it; expiry takes the ack-stall path (local close + resume). Applies with or without unacked audio and while capture is paused. Worst-case detection 25 s < stored-state TTL 160 s. Then an api + SDK lab build and an E-6 r7 re-run (the lab probe must use the updated client). | R |
| OD-W7-61 | E-6 r8 F-E6-12 / F-E6-13 | **Fix now** (owner, 2026-11-28: "Fix both now"). F-E6-12 is not a defect: all 19 unanswered idle pings ended in a client 4504 exactly 10.0 s later (probe `sdkCloses`; the lab analyser read only raw `closes`), and 18 of 19 were sessions of the dead pod, so the F-E6-11 fix WAS exercised (detection T+19.0–25.8 s, 0 lost); live pods answered every ping in ≤ 112 ms. F-E6-13: the new pod's store claim timed out (54 / 22 / 0 claim failures in runs a/b/c, 0 in r7), the gateway built a fresh pod-local session and answered `resume_failed`, the client cleared its replay ring and kept streaming, and a later same-pod rebind accepted `audioFromSeq` past the hole ("Resume skips" 50 / 20 / 0) so a cumulative ack covered it. Fix: (gateway) a resume on a session whose claim failed is closed 1013 `SESSION_STORE_UNAVAILABLE` and the pod-local copy dropped, so the retry claims from the store; (vox-node + browser SDK) a resume that would skip frames already dropped without an ack is refused — no resume sent, socket closed, `AUDIO_REPLAY_LOST` error, no auto-resume — unless `ready.audioAckSeq` covers them. | R |
| OD-W7-62 | E-6 r10 confirmed F-E6-9: `audioDurabilityLevel=replica` (`WAITAOF 1 1`) is met by ANY one replica, so a promoted replica that lagged the confirming one loses audio acked in the lag (6 621 / 53 893 / 21 601 frames in 3 forced runs) | **Wait for all connected replicas** (owner, 2026-11-28: "Wait for all replicas"; rejected: `WAITAOF 1 2` / `min-replicas-to-write 2` fixed at two (no ack with one replica down), a promotion guard (Sentinel's offset view can be stale), document only). Contract: level `replica` keeps its name and becomes `WAITAOF 1 N` with N = the replicas `online` on that primary at wait time (from `INFO replication`, `slaveN … state=online`), never below 1; a replica not online at the wait is not counted (residual: it can only be promoted after Sentinel's own lag rules). Per primary in Cluster mode. Then an api lab build and an r10 re-run (case B must now lose 0; acks are expected to stall to `short` while a connected replica lags). | R |
| OD-W7-63 | E-6 r12 F-E6-18: with a replica lagging (300 ms link, ~24 s) before a primary VM loss, the no-ack span (~25 s of slowed acks + ~30 s around the failover) reaches the clients' 60 s replay ring; 0–2 sessions per run got `AUDIO_REPLAY_LOST` | **Raise the replay ring to 120 s** (owner, 2026-11-29: "Raise ring to 120 s"; rejected: a lag-bounded durability wait (reopens part of F-E6-9), accept as is). 3.84 MB per stream in `@arcaai/vox` `SttWebSocketClient`, `@arcaai/vox-node` `RealtimeSttSocket` and `@arcaai/stt` `StreamingBackendSTTProvider`; `replayRingMaxBytes` still overrides. Gateway unchanged. Then r13 = r12 chain with the probe on the new vox-node. **r13 (2026-11-29): PASS 4/4, 0 acked lost, 0 `AUDIO_REPLAY_LOST`, peak unacked ≤ 788 frames (≤ 53 % of 1 500); F-E6-18 closed.** | R |
| OD-W7-64 | E-13 r6 F-E13-11 (was F-E13-7): in Cluster mode one durability wait covered every primary and needed all of them, so a VM stop that also took the only replica of ANOTHER shard (F-E13-12) stopped every ack on the pod, on all 3 shards, for the rest of the run | **Per-primary acks** (owner standing approval for fixes, 2026-11-28; E-13 r6 "Yes, go" 2026-11-29). The wait is settled per primary (`Promise.allSettled`); an unmet wait in which some primaries confirmed returns `metSessionIds` (sessions whose touched keys are all on confirming primaries) and the gateway acks those; only the failing primaries' keys are kept and re-probed. A writer reconnect during the wait still acks nothing. Sentinel / standalone unchanged (one target). Then E-13 r7 = r6 VM stop + partition on the new image. | R |
| OD-W7-65 | E-13 r8: with ONE replica per shard and `min-replicas-to-write 1`, any node loss leaves the shard(s) it touched unwritable for the whole outage; that alone caused the F-E13-14 admission failures (shared keys on those shards) and the F-E13-13 TTL expiry (refused PEXPIRE); the old primary then crash-looped on a bad AOF tail (F-E13-12) | Owner 2026-11-29: "Fix Cluster now". **Cluster = 3 primaries × 2 replicas (9 pods)**, each shard's 3 pods on 3 different nodes (placement checked before every run), so a single node loss leaves every shard a primary + ≥ 1 replica and writes continue; `min-replicas-to-write 1` kept. **AOF repair at start:** before `valkey-server`, a pod with existing data checks its AOF and, on a bad tail, truncates it to the last valid command (`valkey-check-aof --fix`; the pod then rejoins as a replica and resyncs) instead of crash-looping, logging what it cut. Not done (residual under a DOUBLE node loss, documented): rate-limiter fail-open (security trade-off), hash-tagging stream tickets, a TTL path that survives refused writes. Then E-13 r9 = r8 VM stop + partition on the new topology. | R |
| OD-W7-66 | E-13 r10 VM stop: the shard that lost one of its two replicas had no acks for 65 s p50 (max 66.3 s), vs the 60 s F-E13-15 allowance (only its Ta+30–60 window was empty); every other bar passed, and the partition passed every bar | Owner 2026-11-29: "Accept, E-13 done". The 60 s bound is read as `repl-timeout` plus failure detection and the ack interval; r10 passes and **E-13 is closed**. Still open and documented, not E-13 blockers: F-E13-6 (pod kill does not fail over), the ~1 min stall on a shard that loses a replica (F-E13-15), D-16 (lab detector). Cluster stays lab-only; Sentinel remains the supported topology. | R |

### 8.2 Still open: research needed before the Phase 3 plan is approved
| Q | Question raised by OD-6 / OD-18 / OD-20 | What to research |
|---|---|---|
| Q-1 | Which topology does each profile deploy now that Cluster-readiness is in? Candidates:<ul><li>S = standalone</li><li>M = Sentinel, Cluster opt-in</li><li>or M = Cluster</li></ul> | <ul><li>Valkey Cluster minimums (3 primaries + 3 replicas) against a 3-node lab</li><li>failover behaviour of Cluster vs Sentinel for streams and consumer groups</li><li>client support for Cluster: ioredis `Cluster`, redis-py `RedisCluster` (asyncio pipeline limits UNVERIFIED), BullMQ on Cluster</li></ul> |
| Q-2 | How is Valkey Cluster packaged? valkey-helm covers standalone, replication and Sentinel; the official `valkey-operator` 0.9 is alpha and cluster-only | <ul><li>valkey-operator maturity</li><li>OT redis-operator `RedisCluster` with Valkey images</li><li>other charts</li><li>hand-rolled StatefulSet + `--cluster-create` Job</li></ul> |
| Q-3 | Key migration for Cluster: the hash-tag scheme and its rollout | <ul><li>`stt:{sid}:audio|result|control` plus `stt:{sid}:session` (TS↔Python wire contract)</li><li>hot-slot risk per session</li><li>BullMQ `prefix: '{hope}'`, which puts all queues on one slot: is that acceptable?</li><li>an inventory of the ~29 Lua/MULTI files</li><li>a dual-read migration window for live sessions</li></ul> |
| Q-4 | Postgres HA in Profile M | <ul><li>operator choice: CloudNativePG vs Patroni-based (Zalando, Crunchy)</li><li>sync vs async replication and RPO</li><li>PgBouncer pooler</li><li>Prisma `DIRECT_URL` for migrations</li><li>backup to MinIO/S3</li><li>`max_connections` budget at the target replica counts</li><li>Profile S (single instance) → M migration</li></ul> |
| Q-5 | MinIO (the `pgsty/silo` fork, TASK-1029) HA | <ul><li>distributed erasure-coding minimums (drives and nodes)</li><li>does the fork support distributed mode?</li><li>Longhorn underneath vs erasure coding</li><li>S → M data migration (MinIO cannot expand a single-drive deployment in place: UNVERIFIED)</li></ul> |
| Q-6 | Vault HA | <ul><li>integrated storage (Raft) with 3 replicas</li><li>auto-unseal / seal migration (the existing `vault-seal-migration.md`)</li><li>the agent-injector contract (`deployment/vault-agent/`)</li><li>S → M migration</li></ul> |
| Q-7 | Longhorn with the data tier | <ul><li>Longhorn + application replication (double replication cost) vs `strict-local`</li><li>Longhorn on k3s requirements (open-iscsi, NFS for RWX)</li><li>performance overhead on Proxmox virtual disks</li><li>node-down pod deletion policy</li></ul> |
| Q-8 | Temporal HA in Profile M | <ul><li>Temporal server replicas on HA Postgres</li><li>frontend/history/matching scaling</li><li>impact of the Dramatiq → Temporal move (OD-19)</li></ul> |

- **Status 2026-11-20:** research round 3 is done. The answers are in §8.3, cited notes in `sources/issue-89-r3-*.md`, and the code inventory in `sources/issue-89-r3-code-inventory.md`.
- I re-checked these claims myself on GitHub:
  - `valkey-operator` README: "not ready for production use".
  - OT `redis-operator` issue #1395 "Valkey support?" is open.
  - CloudNativePG v1.30.2, released 2026-11-17, Apache-2.0.
  - `pgsty/silo` is AGPL-3.0, not archived, last pushed 2026-11-19.
  - The latest **stable Longhorn is v1.12.2** (2026-11-09). The gatherer's "v1.13.0" was not among the non-prerelease releases, so plan on 1.12.x.
  - dev runs k3s v1.34.5.

### 8.3 Research round 3: answers to Q-1 to Q-8

**Q-1 / Q-2: Cluster topology and packaging**
- **No production-grade Valkey Cluster packaging exists today:**
  - `valkey-operator` v0.9.0 (v1alpha1) says it is not ready for production. Its upgrades have changed CRDs and rolled every pod.
  - `valkey-helm` 1.0 covers standalone, replication and Sentinel only. Cluster goes through the operator.
  - OT redis-operator has no Valkey support, and open bug #1978 has `RedisCluster` looping on create.
  - The Bitnami `valkey-cluster` chart is stuck at Valkey 8.1.3, with images paywalled or in the unmaintained `bitnamilegacy` org.
- **Failover is asynchronous in both Cluster and Sentinel.** The consumer-group PEL is replicated, but asynchronously. XADD, XACK and delivery state can be lost either way. This confirms OD-10/OD-14: the client must replay, and consumers must be idempotent.
- **Cluster adds:**
  - MOVED/ASK redirects;
  - resharding;
  - sharded pub/sub (`SPUBLISH`);
  - per-node SCAN;
  - pipelines limited to one node.
- **UNVERIFIED:** whether single-node Cluster is a supported topology; XREADGROUP BLOCK behaviour on MOVED in ioredis and redis-py; whether consumer groups survive a slot migration. E-13 must measure all three.

**Q-3: key design and migration**
- Code inventory (`sources/issue-89-r3-code-inventory.md`):
  - Redis client sites: 9 `new Redis` in TS (8 files) plus BullMQ in 2 places, and 11 Python sites. TS config always comes from `getRedisConfig()` (`config.service.ts:298`), Python from `REDIS_URL`. There is no Sentinel or Cluster option anywhere.
  - About 30 Lua `eval` sites in TS and 1 in Python (`apps/harness/.../run_protocol.py:912`).
  - SCAN/KEYS in 14 TS and 3 Python files.
  - 17 `@Cron` jobs, 6 of them with a Redis leader lock.
- **Sites that would cross slots** (multi-key operations without a shared tag):

  | Site | Keys involved |
  |---|---|
  | `PROVIDER_STREAM_ACQUIRE_LUA` | streams key + stream-owner key |
  | lifecycle `PUBLISH` / `ACTIVITY` / `LIVE_REPLAY` scripts (`lifecycle-event.publisher.ts:99-132`) | consultation-id keys mixed with tenant-id keys. **Needs a redesign, not just a tag** |
  | `RUN_APPEND_LUA` (`run-protocol.ts:1246`) | seq, events, dedupe keys |
  | `REFRESH_TOKEN_CONSUME_LUA` (`refresh-token.service.ts:236-246`) | builds the family key **inside** the script from an ARGV prefix, so the key is undeclared. Verified |
  | multi-stream blocking `XREAD` (`run-event-stream-hub.ts:391`) | several run streams in one call |
  | `rate_limit:` pipeline | 2 window keys |
  | `KEYS` + multi-key `DEL` (`rate-limiting.service.ts:210`) | **`KEYS` is a latency hazard even on standalone today** |

- **Wire contracts shared by TS and Python**, which must change in step:
  - `stt:*`
  - `dramatiq:*` (removed by W5)
  - `text:stream`
  - run-stream keys
  - `arca:config:invalidate` (pub/sub)
  - the vLLM heartbeat
- **Key design:**
  - **Per-session tags** `stt:{<sid>}:audio|result|control|session` spread across slots, so there is no hot-slot risk.
  - **BullMQ:** one shared `{prefix}` puts every queue on one slot. The docs recommend a **distinct braced prefix per queue**.
  - Hash tags are harmless on standalone and Sentinel, so one code path serves every topology.
  - Migration of live sessions: dual-read (new key first, old key fallback) for one release, then remove the old keys.

**Q-4: Postgres HA**
- **Operator: CloudNativePG**:
  - Apache-2.0, CNCF Incubating, v1.30.2, Postgres 15–18, no Patroni.
  - Zalando's operator defaults to Postgres 17.
  - Crunchy's images carry Developer Portal terms.
  - Percona's licence shows as NOASSERTION on GitHub.
- **RPO 0:**
  - Settings: `synchronous.method: any`, `number: 1`, `dataDurability: required`, `failoverQuorum: true` on 3 instances.
  - With `required`, writes **pause** if every standby is lost. With `preferred`, writes continue but may lose data.
- **Storage:** CNPG recommends local, shared-nothing storage. On Longhorn: 1 replica + strict-local + anti-affinity. **This conflicts with OD-18's 2 replicas**, so Postgres needs its own StorageClass (D-23).
- **Pooler:** CNPG `Pooler` (PgBouncer) defaults to session mode, so set it to **transaction**.
  - Prisma 7 needs `max_prepared_statements > 0` and no `pgbouncer=true` on PgBouncer ≥ 1.21.
  - Migrations and Temporal go straight to the `-rw` service.
  - Today: Postgres has replicas 1, 60Gi, no pooler, `max_connections=200`.
  - Direct Postgres users besides Prisma: guardrail (SQLAlchemy + asyncpg) and harness (asyncpg). Other Python services are unconfirmed.
- **Migration** from today's StatefulSet:
  - a `pg_basebackup` replica cluster, then promote (near-zero downtime, needs a binary-compatible image, so check collation first); or
  - `initdb.import` (offline dump/restore); or
  - a logical `Subscription`.
- **Profile S:** CNPG `instances: 1`, so S→M is `instances: 3`. RPO > 0 in S.

**Q-5: MinIO / silo HA**
- **`pgsty/silo` supports distributed mode**, pool expansion, decommission and site replication. AGPL-3.0, active (releases 2026-09-03 … 2026-11-12). Upstream compatibility is "best effort".
- Production minimum per silo's checklist: **4 hosts × 4 drives**. 3 nodes × 1 drive is below it and tolerates 1 failure.
- **A single-node single-drive deployment cannot be expanded.** S→M is a new distributed deployment plus an `mc mirror` cutover.
- Drives must be JBOD on XFS, with no RAID, pooling or NFS underneath. Longhorn under MinIO doubles redundancy. If used at all: 1 replica, strict-local, XFS.
- Site replication is async (RPO > 0) and has open issues #217 and #241.
- Packaging: the `helm/silo` chart v7.0.5. Whether it takes distributed values is **UNVERIFIED**. The upstream Operator repo is archived.
- Today: silo replicas 1, one `/data` drive.

**Q-6: Vault HA**
- **Today: `storage "file"`, replicas 1, Shamir seal.** Verified at `hope-v2-deployment/deployment/k8s/base/vault.yaml:38,271`.
- The move to HA is **offline** `vault operator migrate` file → raft, then `raft join` for the other voters.
- Voters: 3 tolerate 1 failure, 5 recommended. Performance standbys are Enterprise-only. OSS autopilot gives dead-server cleanup.
- The Helm chart v0.34.1 has `server.ha.raft.enabled`, with anti-affinity by default.
- **Unseal:**
  - Shamir needs a manual unseal on every pod restart, which breaks unattended HA.
  - Transit auto-unseal works in OSS but needs another Vault.
  - Cloud KMS on EKS works.
  - On-prem guidance without a KMS, and PKCS#11 licensing: **UNVERIFIED**.
- Vault 2.2.2 is BUSL. OpenBao is the open-source fork (licensing note only).
- No agent-injector annotations are in use: secrets come from a bootstrap sidecar plus `VAULT_ADDR`. Injector behaviour on failover is UNVERIFIED.

**Q-7: Longhorn**
- Use **v1.12.x, v1 engine**. The v2 (SPDK) engine needs kernel ≥ 6.7 and hugepages, and has no live upgrade.
- k3s needs `open-iscsi`, `nfs-common` for RWX, and a multipath `sd*` blacklist.
- The docs recommend 2 replicas by default and strict-local for workloads that replicate themselves.
- Node power-off: pods are evicted after 5–6 min, and reattach takes 1–7 min unless "Pod Deletion Policy When Node is Down" is set.
- Backups go to S3/MinIO or NFS, **but never to a MinIO that itself runs on Longhorn**.
- Performance overhead, and double replication on Proxmox shared storage: **UNVERIFIED**, so E-15 measures them.

**Q-8: Temporal HA**
- Each service (frontend, history, matching, worker) needs **≥ 2 replicas** in M.
- **`numHistoryShards` is immutable**: "can't adjust it later". Today it is **unset**, on an `auto-setup` single replica. So the value (commonly 512) must be fixed **before** the first install of any new environment. The existing dev Temporal keeps its count unless it is rebuilt.
- SQL visibility has been supported since v1.20, so Elasticsearch is not needed.
- `temporalio/helm-charts` 1.8.0 has no official production/HA statement. Argo CD ignores Helm hooks when native hooks exist, so the schema job ordering needs care.
- KEDA has a Temporal scaler (since 2.17, community-maintained). Scale-to-zero is flagged as unreliable.
- Temporal's behaviour across a Postgres failover is UNVERIFIED, so E-14 tests it.

### 8.4 Decisions raised by round 3. **Decided 2026-11-20 as OD-22 to OD-29 (§8.1)**; table kept for the reasoning
| D | Question | Recommendation | Alternatives |
|---|---|---|---|
| D-22 | What does Profile M deploy for Redis, given that Cluster packaging is not production-grade? | **Sentinel via valkey-helm 1.0 in M.** The code is Cluster-ready (OD-6). Cluster runs only in the lab (E-13, through valkey-operator or a hand-rolled StatefulSet) until valkey-operator reaches 1.0. | Cluster in M now on the alpha operator (risky upgrades); or hand-rolled Cluster that we maintain |
| D-23 | Storage classes, refining OD-18 | **Two classes:**<ul><li>`longhorn-replicated` (2 replicas) for volumes with no application replication</li><li>`local-strict` (local-path, or Longhorn 1 replica strict-local) for Postgres, Valkey, MinIO and etcd</li></ul>MinIO on XFS | Longhorn 2 replicas everywhere (double replication; against CNPG and silo guidance) |
| D-24 | Profile M minimum size | **3 servers + ≥ 4 workers.** MinIO distributed needs 4 hosts to meet its production minimum. The lab already has 4 workers (2 CPU + 2 GPU), each with MinIO drives. The GPU VMs run only in an owner-scheduled window (VM 200 stopped), so E-14's 4-host MinIO test needs such a window. | 3 nodes in total, with MinIO below its production minimum (tolerates 1 failure) |
| D-25 | Vault unseal and licence in M | **Auto-unseal:** cloud KMS on EKS. On-prem: Transit from a small dedicated seal Vault (or an HSM where the hospital has one). **Keep Vault** (BUSL), and evaluate OpenBao separately | Shamir with manual unseal on each restart; or switch to OpenBao now |
| D-26 | Temporal history shards | **512, fixed for every new environment** (lab, hospitals, EKS). Dev keeps its current Temporal until a planned rebuild | Rebuild dev Temporal now (running workflow history must be drained first) |
| D-27 | Postgres behaviour when every standby is lost | **`dataDurability: required`**: writes pause rather than risk clinical data loss. Alert loudly | `preferred`: keep writing, accept a data-loss window |
| D-28 | MinIO S→M path | **New distributed deployment plus an `mc mirror` cutover** (SNSD cannot expand). Profile S stays single-drive | Ship Profile S as single-node multi-drive (expansion behaviour UNVERIFIED) |
| D-29 | Fix `KEYS` in `rate-limiting.service.ts:210` now, apart from the Cluster work? | **Yes**, as an early W1 item: replace it with SCAN, or a tracked key set. It is a latency hazard on standalone today | Leave it to W5b |

- D-22 to D-29 are decided and folded into §5 to §7. The test-impact map is complete (§7.2).

---

## 9. Notes

### 9.1 Principles applied
- Config tiers: a transport address is bootstrap; topology is a deployment fact; thresholds come from measurement through governed settings.
- Tenant → SYSTEM cascade for caps.
- 404-over-403 kept in resume.

### 9.1a Dev database backups (owner request, 2026-11-20)
Databases only. **MinIO not touched**: no MinIO backup, and MinIO not used as a target. The nightly pgBackRest CronJob writes to S3, which is MinIO, so it was not relied on.

**Backup taken 2026-11-20T05:17Z, before the W0b Temporal rebuild.** Read-only `kubectl exec` against `hope-postgres-0` and `hope-redis-0`.

| Item | Content | Verification |
|---|---|---|
| `hope.dump`, `mlflow.dump`, `postgres.dump`, `temporal.dump`, `temporal_visibility.dump` | `pg_dump -Fc -Z 6` per database (PG 18, TimescaleDB) | `pg_restore -l` offline in a `--network none` container. Table-data entries: hope 145, mlflow 59, postgres 20, temporal 36, temporal_visibility 3 |
| `globals.sql` | `pg_dumpall --globals-only` | 4 roles |
| `valkey.rdb` | `valkey-cli --rdb` snapshot (Valkey 8.1.10, 7195 keys) | header `REDIS0011` |
| `SHA256SUMS`, `pg-version.txt` | | |

- **Primary copy:** VM 200 at `/home/dell/backups/task-1184-predb-20261120T0517Z/`, mode 700/600, 306 MB, on the root fs. `/mnt/data` needs sudo.
- **Off-host copy:** Proxmox `pve-node1:/mnt/medish/hope-backups/task-1184-predb-20261120T0517Z/` (`medisk` pool, `/dev/sda2`, a separate physical disk; L-LAB found it is a USB disk). **Complete. `sha256sum -c` passes 8/8 on the host.**
  - `medisk` is **exFAT**, so file permissions cannot be restricted there. Only the host's root can reach it.
  - The copy went through the tunnel in resumable 8 MB chunks.
- **Restore test (2026-11-20), passed.** Run on VM 200 in a throwaway `--network none` `timescaledb-ha:pg18-all` container, then deleted.

  | Database | Restore | Tables | Rows restored | Rows live now |
  |---|---|---|---|---|
  | `hope` | `pg_restore` exit 0, 0 errors, with `timescaledb_pre_restore` / `post_restore` | 125 / 125 | 716,152 | 717,066 |
  | `temporal` | `pg_restore` exit 0, 0 errors | 36 / 36 | 43,745 | 44,094 in `temporal_pre512` |

  The differences are only in append-only tables (usage events, audit, trajectory). `hope` kept writing after 05:17Z, and Temporal ran until the 05:25Z rebuild.
- **Restore:** `pg_restore` into a fresh database, wrapped in `timescaledb_pre_restore()` / `timescaledb_post_restore()` for `hope`. The circular-FK warnings on `continuous_agg` are expected.
- **Contains PHI.** Never copy it to a workstation or a repository.
  - **Exception (owner, 2026-11-21, scaling experiments):** the devstop backup (§9.1b) was copied to the owner's workstation at `~/hope-backups/task-1184-devstop-20261121T0143Z/` (700/600, outside any repo; `shasum -c` 10/10 OK) over the LXC 101 LAN relay of `docs/operations/image-download/README.md` §4, never Cloudflare; relay removed afterwards. `hope` restored into the local dev-stack Postgres (previous local DB kept as `hope_local_bak_20261121`). Delete the workstation copy when the experiments end.

**Additional rollback state left by L-TMP (W0b), created out of band (outside Git):**
- PVC `hope-temporal-pre512-dump` (local-path, VM 200) with a 05:26Z dump of `hope`, `mlflow`, `temporal`, `temporal_visibility` and globals.
- Postgres databases `temporal_pre512` and `temporal_visibility_pre512` (the old 4-shard Temporal).
- Completed Jobs `hope-temporal-dump-2`, `hope-temporal-rebuild` and `hope-temporal-search-attributes-512`, plus the failed Job `hope-temporal-dump`. The Jobs are TTL-cleaned.
- **Cleanup of the PVC and the `_pre512` databases is an owner decision**, once dev Temporal has proven stable.

**W0b verified by the orchestrator (05:4x Z):**
- `historyShardCount: 512`.
- `hope-temporal`, `hope-harness` and `hope-harness-worker` Running.
- Deployment `main` at `509fd33` (runbook) / `1013a64`.

### 9.1b Dev stopped for the W7 experiments (owner instruction, 2026-11-21)
**Announcement (rule 09 §"Dev and lab experiments", condition 3):** from 2026-11-21 ~01:40 UTC, every app and service in dev (`hope-v2-dev` on VM 200) is stopped until the TASK-1184 lab experiments finish. Afterwards it is restarted, the databases are restored where needed, and dev is checked healthy. VM 200 stays up (the GPU day stops it separately). No data is deleted.

Steps, in order:
1. A fresh backup with the §9.1a method (5 PG databases + globals + Valkey RDB + checksums) at `/home/dell/backups/task-1184-devstop-<ts>/`, plus an off-host copy on `medisk`.
2. Pause Argo CD auto-sync of the `hope-v2-dev` Application, so Argo does not scale the workloads back.
3. Save every Deployment/StatefulSet replica count and the CronJob suspend state to `replicas-before.json` in the backup folder. Scale all to 0 and suspend the CronJobs. The DaemonSets get an unmatchable `nodeSelector` (recorded the same way).
4. Restore runbook (below) to bring dev back.

**Done 2026-11-21 01:43–01:55 UTC:**
- **Backup** `/home/dell/backups/task-1184-devstop-20261121T0143Z/` (305 MB, owner `dell`, 700/600): `pg_dump -Fc` of all 7 databases (`hope` 276 MB, `mlflow`, `postgres`, `temporal`, `temporal_visibility`, and the W0b `temporal_pre512` / `temporal_visibility_pre512`), `globals.sql`, `valkey.rdb` (29.4 MB, `REDIS0011`), `pg-version.txt`, `SHA256SUMS`. **Verified readable:** `pg_restore -l` table-data entries hope 145, mlflow 59, postgres 20, temporal 36, temporal_visibility 3, the same counts as the restore-tested §9.1a backup.
- **Off-host copy** to `pve-node1:/mnt/medish/hope-backups/task-1184-devstop-20261121T0143Z/` through the same chunked tunnel as §9.1a, checked with `sha256sum -c` on the host: **10/10 OK** (all 7 dumps, globals, valkey.rdb, pg-version).
- **Argo:** `hope-v2-dev` auto-sync off. The policy was `automated: {prune: true}` + retry; now retry only.
- **Stopped:** 28 Deployments and 5 StatefulSets to 0, 3 CronJobs suspended, 3 DaemonSets off the node (unmatchable nodeSelector). Full objects and counts are in `state-before/` (`replicas-before.txt`, `*.json`). Result: 0 live pods, VM 200 RAM used 7 GB, both GPUs idle. All 12 PVCs kept. Dev's public hostnames are down (`cloudflared` at 0).

**Restore runbook (after the experiments):**
1. On VM 200, as root: `bash /home/dell/backups/task-1184-devstop-20261121T0143Z/devstop-restore.sh` (copy in this ticket: `results/devstop-restore-2026-11-21.sh`). It brings the data stores up first and waits, then the DaemonSet selectors, the Deployments at their recorded replicas, and the CronJob suspend state.
2. Re-enable Argo auto-sync for `hope-v2-dev` with `automated` + `prune: true`.
3. Check: all pods Running/Ready, API `/api/v1/health` 200, a console login, a harness ping workflow, `historyShardCount` 512.
4. **Restore a database only if a volume was damaged:** `pg_restore` from the dumps above into a fresh database, wrapped in `timescaledb_pre_restore()` / `timescaledb_post_restore()` for `hope` (§9.1a). Valkey: stop `hope-redis-0`, put `valkey.rdb` in place of the AOF base, start.
5. Then run the W0b cleanup (C-13) and the dev rollout (C-10).

### 9.2 Model loads
None are planned. Any load or unload for E-1 needs owner approval, naming the model.

### 9.3 PHI
- Audio is PHI.
- The replay buffer lives in client memory only.
- The Temporal codec encrypts payloads with claim-check.
- No audio goes into logs or metrics.

### 9.4 Security
- Sentinel and Valkey use passwords from the secret store, with TLS optional per profile.
- A tenant endpoint never receives platform headers (unchanged).

### 9.5 Draft answer to #89
`~/agent-hub/work/hope-v2/research/issue-89-comment-draft.md`. Not posted.

### 9.6 Follow-ups (not this ticket)
- Sizing for a specific production environment, done by the per-environment calibration of OD-32 once its hardware is known.
- (Postgres, MinIO and Vault HA moved into scope by OD-20.)

---

## 10. Results
- E-0 lab baseline: `results/E-0-lab-baseline.md` on branch `agent/task-1184-lab-61aac7` (L-LAB, not merged).
- W0b Temporal rebuild: `results/W0b-temporal-rebuild.md` on branch `agent/task-1184-w0b-temporal-86310e` (not merged).

### 10.1 Merged into `dev-2.3` (2026-11-20, owner: "Merge both, run gate ③")
| Lane | Branch | Merge commit | Content |
|---|---|---|---|
| L-W1 | `task-1184-w1-redis-spec` (`4c6854ed9`..`33e8343a6`) | `edae9f8a8` | Redis connection spec (standalone / sentinel / cluster) and role factories in TS and in `py-env` (`hope_env.redis_connection`). All TS and Python client sites migrated. `redis-py#3874` workaround. OD-29 `KEYS` → SCAN + `UNLINK`. New `redis-topology` settings descriptors and env vars in `turbo.json`. 95 files |
| L-SYN | `task-1184-w0-synthetic` (`e041cb49a`, `11c6a94a5`) | `d711d0004` | Test-only synthetic ASR engine (`apps/stt/src/stt/streaming/synthetic_asr.py`), refused in production. Gauge `hope_gateway_sessions_active`. 16 files |

**Not merged yet:**
- ~~`task-1184-w5-temporal-batch`~~: gaps closed and merged 2026-11-20 (§10.4).
- The L-LAB and L-TMP results branches.
- Deployment branches `task-1184-w1-render-check` and `task-1184-lab`.

Nothing is pushed.

**Gate ③ evidence.** Base `65bee7241`, after both merges, on a primary checkout at `d711d0004`.

`pnpm turbo run build lint typecheck test --filter='...[65bee7241]' --filter='!@arcaai/ui' --continue`:
```
Tasks:    73 successful, 73 total
@arcaai/applications: Test Files 1971 passed | 1 skipped (1972); Tests 25873 passed | 4 skipped
@arcaai/api:          Test Files 547 passed | 2 skipped (549);   Tests 6172 passed | 5 skipped
@arcaai/admin-console: Test Files 818 passed (818);              Tests 7354 passed
@arcaai/domains:      Test Files 227 passed | 2 skipped (229);   Tests 2344 passed | 2 skipped | 9 todo
@arcaai/database 2834, @arcaai/vox 3637, @arcaai/vox-node 995, @arcaai/workflow-contract 1478,
@arcaai/stt 329, @arcaai/room 519, @arcaai/types 353, @arcaai/async-contract 254 … all passed
```

Python (`pnpm <svc>:test`; `uv.lock` changed only for the `py-env` `redis` extra):
```
py-env    146 passed
stt       5101 passed, 56 skipped
text      3061 passed, 4 skipped, 16 deselected
nlp       1319 passed, 6 skipped, 3 deselected
guardrail 1460 passed
harness   5747 passed
tts       682 passed, 4 skipped, 2 deselected
vllm      514 passed
```

Integration (an integration test file changed): `pnpm setup:test` then `pnpm test:integration`:
```
Test Files  17 passed | 5 skipped (22)
Tests       163 passed | 51 skipped (214)
```
- A first run after a bare `infra:test:up` failed 1 file, `notification-inbox.integration.test.ts`. The cause was test-Vault AppRole IDs that were not synced into `.env.test`; only `setup:test` writes them. That was environment, not code, and it passed after `setup:test`.
- NOT RUN: API e2e. No route or authz surface changed in W1 or SYN; the W1 descriptors are settings only. CI is the backstop.


### 10.4 Merged into `dev-2.3` (2026-11-20, owner: "Merge both"): W5 and the pre-existing e2e fixes
| Branch | Commits | Merge commit | Content |
|---|---|---|---|
| `task-1184-w5-temporal-batch` (L-W5) | `5e236f2f0`, `f8736d98a`, `0ef8f7d72` (merge of `dev-2.3`), `cb2265d67` (gap closure) | `a639d4765` | <ul><li>Batch STT on Temporal behind `stt.batch.engine` (Dramatiq stays the default until the flag flips)</li><li>Codec: Vault Transit client moved from harness to `packages/py-env/src/hope_env/vault_transit.py`, shared by harness and STT. STT has its own AppRole `hope-stt`. Transit mount and key are settings descriptors. Fails closed: no Vault means no encode, never plaintext. Claim-check keeps PHI out of the payload</li><li>Chunk-level resume: `decode_memo.py` saves each finished chunk, and a retry resumes from the heartbeat's `chunk_offset`. The real-worker kill test asserts every chunk is decoded exactly once. Checkpoints are deleted after `/complete`</li><li>Env: three `STT_BATCH_TEMPORAL_*` names removed (two duplicated `TEMPORAL_*`; the shutdown budget became a setting). The five bootstrap vars are in the env manifest and `turbo.json#globalEnv`</li><li>`stt.batch.perTenantMaxInFlight` is platform-admin only (OD-31)</li><li>New dependency `@temporalio/client ~1.25.0` in `@arcaai/applications`</li></ul> |
| `fix/dev-2.3-preexisting-e2e` (follow-up session) | `fbe10d727`, `d905fcdc4`, `b471dce43`, `0d0f0b1b1`, `e90814c3a` | `0ce4b7402` | The 5 baseline-proven e2e failures in §10.3:<ul><li>TASK-1138 AC-4: a service account is refused bulk assign-role with 403 (regression since `8d287620c`)</li><li>TASK-1047: prompt approve checks `If-Match` before guardrail screening, so a stale version gets 412, not 503</li><li>TASK-933, TASK-965, TASK-1166: outdated or environment-bound expectations updated, and the harness-dependent case skips with a stated reason</li></ul> |

Both merged with no conflicts. Nothing is pushed.

**Follow-up merge `19d6eaa0a`** (owner: "Yes, make it 412" in the fix session, then "Merge it"): `e5f114cca` makes `approveTemplate` check `If-Match` before the TASK-983 already-approved shortcut, so a stale version on an APPROVED, pinned template gets 412. A current version still gets the idempotent 200. Gate over the changed packages (`--filter='...[926b8c355]'`): turbo 17/17; applications 25,950 passed (4 skipped); api 6,212 passed (5 skipped). The `agentic-policy.spec` e2e: 7 passed, 2 skipped (screening unavailable on the API-only stack), 0 failed.

**Gate ③ evidence** (base `50d07e424`; tree at `0ce4b7402`):
```
turbo build lint typecheck test --filter='...[50d07e424]' (no ui):  Tasks 73 successful, 73 total
  @arcaai/applications 1981 files / 25948 tests passed (4 skipped); @arcaai/api 555 / 6212 (5 skipped)
  @arcaai/admin-console 818 / 7359; @arcaai/vox 258 / 3651; @arcaai/vox-node 82 / 1006; @arcaai/database 157 / 2834
  @arcaai/domains 227 / 2344 (2 skipped); @arcaai/workflow-contract 85 / 1478; @arcaai/room 22 / 519; @arcaai/stt 20 / 329
Python: py-env 146 · stt 5265 (21 skipped) · text 3061 · nlp 1319 · guardrail 1460 · harness 5747 · tts 682 · vllm 514, 0 failed
Integration (pnpm setup:test; pnpm test:integration): 19 files passed | 5 skipped; 173 tests passed | 51 skipped
API artifacts: api:openapi:check OK · api:portal:check OK · vox-node gen:admin:check OK · env:sync --check OK
API e2e, full suite (test DB reset): 1964 tests: 1850 passed, 0 failed, 114 skipped
```

**Environment steps taken during the gate:**
- Re-created the test Vault init sidecar (`docker compose -f tests/docker-compose.test.yml up -d --force-recreate --no-deps vault-init-test`): `hope-stt` policy and role created. `pnpm setup:test` then wrote 3 `STT_VAULT_*` keys into `.env.test`.
- The first gate run failed (turbo 68/73, `setup:test`, 4 integration files, `env:sync --check`) on one cause: `@temporalio/client` was not installed in the primary checkout. Fixed with `pnpm install --frozen-lockfile`, then the TS half of the gate was re-run (results above). The Python suites were unaffected and not re-run.

**Not done:** the dev Vault (`hope-vault` + `hope-vault-init`) was not running. The next `infra:dev:up` creates `hope-stt`, then `scripts/refresh-vault-creds.sh` writes `STT_VAULT_*` into `.env.dev`. The cluster side (`configure-app-auth.sh`, wrapped secret ID to the worker pod) belongs to W6. Tenants with their own storage provider keep resume checkpoints until a bucket lifecycle rule removes them (the provider interface has no delete).

### 10.3 Merged into `dev-2.3` (2026-11-20, owner: "Merge both"): W4 and W2+W3
| Lane | Branch | Merge commit | Content |
|---|---|---|---|
| L-W4 | `task-1184-w4-admission` (6 commits, to `d113866fe`) | `54b2d260f` | <ul><li>Fleet admission in Redis: Lua under the `{stt:admission}` hash tag, leases reclaimed from heartbeats</li><li>`stt.capacity.maxStreams` (SYSTEM) and `stt.capacity.perTenantMaxStreams` (tenant → SYSTEM, platform-admin only, confirmed OD-31)</li><li>Typed 429 `STT_CAPACITY_EXCEEDED` with `Retry-After`</li><li>Bounded vLLM client</li><li>RTX 6000 Ada profile: the unmeasured floor applies until `stt.streaming.maxConcurrent` is set</li><li>Lua 7/7 on the test Redis (Redis 8.10.1, not Valkey)</li></ul> |
| L-W23 | `task-1184-w23-ack-resume` (10 commits, to `d9d3dc40f`) | `50997d5f2` | <ul><li>W2: `audio_ack`, 30 s SDK replay ring, bounded in-flight + 1013 shed, 64 KiB `maxPayload`, STT seq dedup</li><li>W3: fenced Redis session store, resume on any pod, SIGTERM drain with 1012, STT worker identity / orphan sweep / atomic claim, G-4 hand-off at the utterance boundary</li><li>1012 / 1013 reason `{code, scope?, retryAfterSeconds}`, with the SDK waiting the hint plus jitter</li></ul> |

Both merged with no conflicts; git auto-merged `session_manager.py`, the descriptors and this README. Gate ③ verified the auto-merges. Nothing is pushed.

**Gate ③ evidence** (base `dd8e05c35`; tree at `50997d5f2`):
```
turbo build lint typecheck test --filter='...[dd8e05c35]' (no ui):  Tasks 33 successful, 33 total
  @arcaai/applications 1976 files / 25907 tests passed (4 skipped); @arcaai/api 554 / 6206 (5 skipped)
  @arcaai/admin-console 818 / 7359; @arcaai/vox 258 / 3651; @arcaai/vox-node 82 / 1006
Python: py-env 146 · stt 5208 (21 skipped) · text 3061 · nlp 1319 · guardrail 1460 · harness 5747 · tts 682 · vllm 514, 0 failed
Integration (pnpm setup:test; pnpm test:integration): 19 files passed | 5 skipped; 173 tests passed | 51 skipped
API artifacts: api:openapi:check OK · api:portal:check OK · vox-node gen:admin:check OK
API e2e, full suite (test DB reset): 1962 tests: 1830 passed, 7 failed, 107 skipped, 18 did not run
```

**The 7 e2e failures are pre-existing, not from these merges:**
- 2 capture-lock specs failed only in the full parallel run, on a department plan limit (8/8). Run alone they pass.
- The other 5 fail identically on the **pre-merge base `65bee7241`**, built in a temporary worktree: 5 failed, 61 passed. They are:
  - `agentic-policy.spec.ts:170`: prompt approve 503;
  - `task-1138-service-account-role-guard.spec.ts:133`: bulk assign-role returns 200 instead of 403;
  - `task-933-service-account-consultation.spec.ts:188`: the recording run is not recorded;
  - `task-965-lineage-activate.spec.ts:342`: "Serves" summary;
  - `task-1166-providers.spec.ts:392`: an engine row is registrable.

  Out of scope for TASK-1184. Listed as a follow-up.

**Environment incidents during the gate:**
- The workstation disk reached 99%, and the test Postgres crashed with "No space left on device".
- Recovery:
  - removed the 4 merged lane worktrees (`git worktree remove`, branches kept);
  - pruned the Docker build cache (12.4 GB; images, volumes and containers untouched);
  - restarted `hope-postgres-test`;
  - re-ran e2e with the standard reset.
- `pnpm test:integration` truncates the test DB, so e2e must run with a reset (or after `test:db:seed`).

### 10.2 L-W23 — W2 zero-loss audio + W3 resume on any pod (branch `task-1184-w23-ack-resume`, not merged)
Lane report for the orchestrator; gate ② only. Commits on top of `dev-2.3` @ `c3fe33d33`.

**Wire contract (approved by OD-12 to OD-16; additive for old clients):**
| Direction | Frame / code | Meaning |
|---|---|---|
| server → client | `{type:'audio_ack', seq}` | every audio frame ≤ `seq` has a resolved XADD; sent every `sttStreaming.audioAckIntervalMs` (200, band 100–250) only when it advanced |
| server → client | `ready.audioAckSeq` | durable audio seq (0 = new session); also tells the SDK the gateway acks at all |
| client → server | `resume.audioFromSeq` | seq of the first audio frame sent after the handshake; the gateway re-aligns its binary-frame count to it |
| close | **1012** `{"code":"DRAINING","retryAfterSeconds":0}` | pod draining: reconnect now (jitter) and resume on any pod. Never 1001 |
| close | **1013** `{"code":"AUDIO_BACKPRESSURE"\|"AUDIO_WRITE_FAILED"\|"STT_CAPACITY_EXCEEDED","scope"?,"retryAfterSeconds"}` | shed (AC-6) or over capacity — one shape, L-W4's HTTP 429 body (orchestrator, 2026-11-20); resumable; SDKs still read the lane's earlier `retryAfterMs` |
| close | 1009 | inbound frame > 64 KiB (`BoundedWsAdapter`, F-7) |
| close | 4409 | unchanged; now also sent by a pod that lost the session to another pod (fenced) |
- SDK reconnect after 1012 / 1013: `retryAfterSeconds` (else the older `retryAfterMs`) REPLACES the client backoff and is a floor, with random jitter above it — `hint + random × max(hint/2, base delay)` — so a full fleet or a draining pod does not get every client back at once (orchestrator follow-up, 2026-11-20).
- Binary frames are numbered 1, 2, … by BOTH ends; frames sent while capture is paused are neither sent nor counted by the SDKs (the gateway already dropped them uncounted).
- SDK options: `WsReconnectOptions.enabled` now optional, **default on when `refreshTicket` is wired** (OD-15); `WsBackpressureOptions.replayRingMaxBytes` (960 000 = 30 s); vox-node `replayRingMaxBytes`, `MAX_AUDIO_FRAME_BYTES` (32 KiB split), `RESUME_READY_GRACE_MS`; jittered resume delay in vox-node.

**Server pieces:** `AudioAckTracker` (contiguous durable seq, generations on failure, `whenIdle` for the drain); per-session in-flight cap `sttStreaming.audioInFlightMaxBytes` (160 KiB ≈ 5 s) + the W1 writer backlog (`isAudioBacklogSaturated`) → shed 1013; `SttSessionStateStore` (`stt:gw:{sid}:state` hash + `stt:gw:{sid}:ring` list, hash-tagged, TTL = grace + 2 pings + 60 s): claim bumps the epoch (different user → `not-owner` → generic 4401), every other write is an epoch compare-and-set in Lua; the bridge XACKs a result only after its ring write (`beforeAck`) and re-reads its own PEL each second (`pelRecheckMs`) during a hand-over; drain = refuse handshakes 1012 → flush writes → final acks → 1012 → release (no finalize, no binding clear); pod-local fallback without Redis keeps abort-all. STT: `record_frame` returns accepted and a duplicate seq never reaches VAD/ASR (OD-14).

**STT worker ownership (§5.5) — gaps reproduced RED first:** G-1 random worker id per start → now `stt-<pod name>` (`HOSTNAME`, as `hope_env.instance_id`); G-2 recovery ran only at start → now every heartbeat tick (10 s), skipping sessions the worker already serves; G-3 claim was read-then-write → now a Lua claim on `stt:wo:{sid}:lease` with an epoch (`stt:wo:{sid}:epoch`), renewed on heartbeat, released on removal; **G-4 a draining worker held its sessions until they ended (SIGKILL orphaned them) → `begin_drain` now hands each over at its next utterance boundary**: the ingestion consumer stops where VAD is not inside an utterance and acks only what it processed (the rest stays pending for the peer's `XAUTOCLAIM`), cut utterances are transcribed, audio is snapshotted, the session is persisted unassigned with `handoff_raw/processed_chunk_index`, and it is removed with no finalize and no terminal outcome (`remove_session(outcome=None)`); a peer's sweep takes it on the next tick and continues the chunk numbering. After a hand-off (as after a crash recovery) the session's complete WAV covers the last worker's part; the raw chunks cover all of it.

**Not done / deviations (for the orchestrator):**
- Sessions in their grace window when a gateway pod drains are released, not finalized: if the client never returns, STT's inactivity reaper ends them (as for a crashed pod).
- A takeover while the old pod still holds a live half-open socket can reorder one batch of results (the PEL re-read delivers it up to 1 s late); no result is lost or duplicated by seq.
- Written after their code, so never seen RED: the store's Lua integration suite (a mutation check stands in: with the epoch fence removed, its FENCING case fails `expected true to be false`) and the `retryAfterSeconds` cases in both SDKs. Every other case was RED first (evidence in the lane report).
- Integration suites `stt-session-state.store.redis.test.ts` and `stt-ws.resume-any-pod.redis.test.ts` (AC-1, two gateways, real Redis): **run 2026-11-20 on the test Redis :6380 with the orchestrator's OK — Test Files 2 passed, Tests 10 passed; 0 keys left under `stt:gw:{w23-test-*`, `stt:audio:w23-test-*`, `stt:result:w23-test-*`**. Run with a config that has no DB setup: `pnpm test:integration` resets the shared test DB before every test, and these suites need only Redis.
- `stt-gateway.descriptors.ts` gains four `sttStreaming.*` keys (L-W4 edits `stt-runtime.descriptors.ts` and the same test folder): expect a trivial merge.

### 10.6a Merged 2026-11-20 (owner: "Merge all three"): W5b into `dev-2.3`; W6, W6b and the W1 render check into the deployment lab branch
| Repo / branch | Merged | Merge commit | Notes |
|---|---|---|---|
| hope-v2 `dev-2.3` | `task-1184-w5b-cluster-ready` (14 commits, to `8bec80cb7`) | `974feb47f` | No conflicts (git auto-merged this README) |
| deployment `task-1184-lab` | `task-1184-w1-render-check` (AC-10) | `835f973` | |
| deployment `task-1184-lab` | `agent/task-1184-w6-profiles-e9aef4` (to `c4a5302`) | `994fda0` | Profile S/M, `redis-ha` (valkey-helm Sentinel), KEDA, alerts, drain, GPU-agnostic preflight and `gpu-sharing` (OD-32). `aws-prod` render changes on purpose (Sentinel) |
| deployment `task-1184-lab` | `agent/task-1184-w6b-data-tier-ha-2c55f5` (`30ee6a4`) | `b7ac748` | CNPG, distributed silo, Vault Raft + auto-unseal, Temporal HA, storage classes, S→M runbooks. One add/add conflict, `components/data-tier-ha/kustomization.yaml`: W6's placeholder replaced by W6b's file, as planned |

Deployment `main` (Argo, dev) is untouched. The three merged deployment worktrees were removed (branches kept).

**Gate ③, hope-v2** (base `15820ceb9`; tree at `974feb47f`, plus the test fix below):
```
turbo build lint typecheck test --filter='...[15820ceb9]' (no ui): 35/36 first run; @arcaai/api re-run after the fix: 14/14, 6218 passed (5 skipped)
Python: py-env 151 · stt 5272 (21 skipped) · text 3061 · nlp 1319 · guardrail 1463 · harness 5752 · tts 682 · vllm 514, 0 failed
Integration: first run 1 failed; after the fix 19 files passed | 5 skipped, 173 tests passed | 51 skipped
API artifacts: api:openapi:check OK · api:portal:check OK · vox-node gen:admin:check OK · env:sync --check OK
API e2e, full suite (test DB reset): 1964 tests: 1850 passed, 0 failed, 114 skipped
```
**The one failure** was `apps/api/.../integration/stt-ws.resume-any-pod.redis.test.ts` (W23's AC-1 test, run in both the api unit and integration configs). The test plays STT and hard-coded the pre-W5b keys `stt:result:<sid>` / `stt:audio:<sid>`. With no legacy session hash present, the gateway resolves the tagged layout, so results never arrived and the test timed out. That is an outdated expectation, not a regression: W5b's lane did not run the Redis integration suites (reported NOT RUN). The test now uses `stt:{<sid>}:result|audio` (commit below).

**Gate, deployment `task-1184-lab` @ `b7ac748`:** every `.gitlab-ci.yml` job run locally: 19/19 pass (render, schemas via kubeconform for 8 overlays + gpu-sharing with 0 invalid, config-refs, image-hygiene, pull-secrets, envfrom-coverage, secret-keys, capacity, probes, s3fs-argv, models-mount, autoscaling, redis-topology, patch-hygiene, logging-env, preflight, dashboards, prometheus-config, gitleaks). Dev render byte-identical to deployment `main` (sha256 `d2720581aa3a633e…` on both).

### 10.6b Merged 2026-11-20 (owner: "Merge please"): W2b into `dev-2.3`
`agent/task-1184-w2b-waitaof-32b850` (`85b39ae9c`, `43fac541a`, `3cccf60d6`) merged as `ff42e8399`, with no conflicts. The owner accepted `WAITAOF` on a separate probe connection rather than on the writer (lane report §10.6: `WAITAOF` blocks its own connection, measured 309 ms behind a 300 ms wait). New SYSTEM settings: `sttStreaming.audioDurabilityLevel` (`none` default until E-3 / `local` / `replica` for Profile M) and `sttStreaming.audioDurabilityTimeoutMs` (2000). The throttler now uses the W1 connection spec.

**Gate ③** (base `fd2d14551`; tree at `ff42e8399`; no Python changed, so the Python suites were not re-run):
```
turbo build lint typecheck test --filter='...[fd2d14551]' (no ui): Tasks 17 successful, 17 total
  @arcaai/applications 26049 passed (4 skipped); @arcaai/api 6242 passed (5 skipped)
Integration: 20 files passed | 5 skipped; 179 tests passed | 51 skipped
API artifacts: api:openapi:check OK · api:portal:check OK · vox-node gen:admin:check OK · env:sync --check OK
API e2e, full suite (test DB reset): 1843 passed, 1 failed, 112 skipped, 8 did not run
```
The one e2e failure, `task-959-usage-surface.spec.ts:195` ("the day bucket moves by exactly what was billed"), passes on its own (5 passed, 1 skipped). In the full parallel run other specs bill into the same tenant's day bucket at the same time, so the exact-delta assertion is order-sensitive. W2b touches no billing code. Listed as a flaky-test follow-up, not fixed here.

### 10.5 L-W5b — Cluster readiness (branch `task-1184-w5b-cluster-ready`, merged `974feb47f`)
- **Guard (§5.2).** `redis-slot.ts` (CRC16 slots); every `cluster`-mode client from the factory refuses a cross-slot multi-key command or Lua call client-side (`installSameSlotGuard`, duplicates included). Python: `hope_env.redis_keys` (same vectors); redis-py `RedisCluster` refuses natively. Repo-wide test `tests/contracts/redis-same-slot.guard.contract.test.ts`: (A) every Lua `redis.call` on a key uses a declared `KEYS[]` key, TS and Python; (B) every Lua/pipeline call-site file is registered, and each multi-key site's real keys share one slot.
- **Lua/MULTI fixes.** Refresh-token consume declares the family key (`{<sha256>}` tag). Lifecycle: one script per slot (consultation `{cid}`, tenant `{tenant}`), activity = throttle then tenant frame. `PROVIDER_STREAM_ACQUIRE_LUA` holds one key; the owner index is a separate write. Run stream `wf:run:{<runId>}:…`. Rate limit `rate_limit:{<key>}:<n>`. **Not in the R3 inventory:** BUG-412 pending note requests (`{pending-request}`). Capture-lock and the other ~20 scripts are single-key.
- **SCAN.** `RedisCacheService.keys/scan` walk every master (`keys` no longer sends `KEYS`); `delMany` deletes per slot. Covers the 12 TS sites behind the cache. Hub orphan scan, guardrail `list_jobs`/`get_job_stats` (were `KEYS`) and STT recovery use the Cluster-aware walk.
- **BullMQ.** One prefix per queue, `bull:{<queue>}` (`bullmqQueuePrefix`), on every `registerQueue`, `@Processor`, `QueueEvents`, the e2e producers and the ingest seed. A source sweep test fails a site without it.
- **Hub reads in cluster mode** are one non-blocking `XREAD` per slot group plus a 100 ms poll (one connection cannot hold several blocking reads). E-13 measures it.

**Old → new key map**
| Old | New | Legacy window (W5B-LEGACY-KEYS) |
|---|---|---|
| `stt:audio\|result\|control\|session:<sid>` | `stt:{<sid>}:audio\|result\|control\|session` | per session: legacy hash present → legacy names until the session ends |
| `wf:run:<id>:seq\|events\|dedupe` | `wf:run:{<id>}:…` | per run: legacy `seq` present → legacy until it expires |
| `refresh-token[-consumed]:<h>`, `refresh-token-family:<f>:<h>` | `…:{<h>}` | consume/revoke read both until the longest refresh TTL passes |
| `consultation:lifecycle:<cid>:replay\|seq` | `consultation:lifecycle:{<cid>}:…` | seq carried over, old buffer replayed (single-key reads) |
| `consultation:live:<tenant>:replay\|seq` | `consultation:live:{<tenant>}:…` | none: a lower head is already a `resync` (F4) |
| `consultation:note-refinalize:pending-request[:jobs]:<cid>`, `…:due` | `consultation:note-refinalize:{pending-request}:…` | sweep/take read both |
| `rate_limit:<k>:<n>` | `rate_limit:{<k>}:<n>` | counters restart once; reset clears both |
| `bull:<queue>:…` | `bull:{<queue>}:<queue>:…` | none in code: drain first (below) |
| `text:stream:<id>`, `arca:config:invalidate`, `vllm:residency:<pool>:<pod>` | unchanged | single-key / pub-sub; pinned by `tests/contracts/redis-wire-keys.fixture.json` |

**Removing the window:** grep `W5B-LEGACY-KEYS` (TS + Python) and delete those branches one release after W5b has been live longer than the longest of: refresh-token TTL, `workflowRuns.eventRetentionHours`, `stt.streaming.sessionMetadataExpireS`, `LIFECYCLE_BUFFER_TTL_SECONDS` (30 d).

**Deploy order for the window:** `apps/api` before `apps/stt` and `apps/harness` (an old gateway only knows the legacy names).

**BullMQ prefix migration (runbook):** before rolling W5b, pause producers or let each queue empty (`/queues` admin screen: waiting/active/delayed = 0). Any jobs left under `bull:<queue>:` can be re-run with a one-off script that reads them with `new Queue(name)` (default prefix) and re-adds them to `new Queue(name, { prefix: bullmqQueuePrefix(name) })`, then obliterates the old queue.

### 10.6 L-W2b — `audio_ack` after `WAITAOF` + throttler on the spec (branch `task-1184-w2b-waitaof`, not merged)
Lane report; gate ② only. On top of `dev-2.3` @ `974feb47f`.

**Ack rule.**
- The tracker separates `writtenSeq` (contiguous resolved XADDs) from `ackedSeq` (what the client may trim to).
- At level `none` they move together, which is W2 unchanged.
- At `local` or `replica`:
  - the ack ticker issues ONE `bridge.waitForAudioDurability` per interval for the whole pod;
  - it snapshots each session's `writtenSeq` before issuing, and acks to that snapshot only when the wait comes back met;
  - while a wait is in flight, no second wait is issued.
- Unmet → no ack; the next interval tries again, and the client keeps the audio in its 30 s ring.
- `ready.audioAckSeq` and the store cursor carry the confirmed seq.
- The drain runs one last wait (bounded by the drain timeout) before the final acks.

**Wait mechanics (deviation from the brief, see §5.3 "As built").**
- A lazy `command`-role connection `hope-audio-durability` sends `SET hope:aof-probe:{<tag>} PX 60000`, then `WAITAOF <l> <r> <timeoutMs>` (`redis-waitaof.ts`).
- Unmet reasons:
  - `short`: fewer fsyncs than asked, or the timeout passed;
  - `error`: an error reply such as `appendonly no`;
  - `reconnected`: the writer closed since the last wait, or during it;
  - `endpoint-mismatch`: the probe and the writer reached different servers;
  - `topology`;
  - `not-connected`.
- On `reconnected`, the gateway calls `forgetUnconfirmed` (a new generation) and sheds those sessions with 1013 `AUDIO_WRITE_FAILED`. The client replays from its last ack, and the replay is written again rather than skipped.
- **Cluster:** the bridge keeps the keys whose XADD resolved since the last met wait. It maps each to its primary through the writer's slot map, and probes that primary on the durability cluster's own node connection, with a key in the same slot. Unmet keys carry over to the next wait.

**Settings** (`stt-gateway.descriptors.ts`; `global-kv`, SYSTEM, `globalOnly`, `open-to-default`):

| Key | Default | Values |
|---|---|---|
| `sttStreaming.audioDurabilityLevel` | `none` | `none`, `local` (`WAITAOF 1 0`), `replica` (`WAITAOF 1 1`, Profile M) |
| `sttStreaming.audioDurabilityTimeoutMs` | 2000 | 100–10 000 |

**Metrics:**
- `stt_gateway_audio_ack_durability_wait_seconds{outcome}`;
- `stt_gateway_audio_ack_durability_unmet_total{reason}`.

**Alert (for `hope-v2-deployment` `base/alert-rules.yaml`; hope-v2 holds only local-dev rules):** `AudioAckDurabilityUnmet`:
- expression: `sum(rate(stt_gateway_audio_ack_durability_unmet_total[5m])) > 0.5`;
- duration: `for: 5m`;
- meaning: acks have stopped for ~2+ s at a time; check `appendonly`, replica link and `WAITAOF` latency.

**Throttler.** `createThrottlerBackend` builds the `command`-role client from the W1 spec and hands it to `@nest-lab/throttler-storage-redis` as a client. The library's keys are already `{<key>:<throttler>}`-tagged. `REDIS_URL` is no longer read there.

## Change History
- 2026-11-20: Ticket created.
  - Investigation of #89 on `dev-2.3`.
  - Two research rounds: 5 Sonnet gatherers, cited notes in `sources/`; synthesis on Opus; key claims re-verified (valkey-helm 1.0.0 release, redis-py#3874 open, Spotahome archived).
  - Owner input D-1 to D-12 recorded (§8). Content from TASK-1098 restated here per the owner's scope rule.
  - Plan drafted. **Awaiting owner review of §8 and Phase 3 approval.**
- 2026-11-20: Owner review of D-1 to D-20, recorded as OD-1 to OD-20 (§8.1). Three decisions differ from the recommendation:
  - OD-6: Cluster-ready now.
  - OD-18: Longhorn now.
  - OD-20: data-tier HA in scope.

  They are folded into §5.1, §5.2, §5.10, §6 (E-13 to E-15) and §7 (W5b, W6b). Open research Q-1 to Q-8 is listed in §8.2. Phase 3 approval is still pending.
- 2026-11-20: OD-21 recorded: lab permissions to stop dev, Argo, Rancher and VM 200, and to release the GPUs.
  - §6.1 rewritten from live Proxmox facts: 96 cores, 251.5 GB, VM 200 GPUs at PCI 4f:00 and d5:00, 3 storage pools; one GPU per lab GPU VM; window procedure.
  - Research round 3 (Q-1 to Q-8; 3 Sonnet gatherers + 1 code scout) summarised in §8.3, with key claims re-verified on GitHub. Eight new decisions D-22 to D-29 in §8.4.
- 2026-11-20: Owner review of D-22 to D-29, recorded as OD-22 to OD-29. One differs from the recommendation: **OD-26 rebuilds dev Temporal now with 512 shards** (new wave W0b).

  Profile M is now defined as:
  - Sentinel;
  - two storage classes;
  - 3 servers + ≥ 4 workers;
  - CNPG with RPO 0;
  - distributed silo;
  - Vault Raft with auto-unseal;
  - Temporal with 512 shards.

  The code fixes found by the inventory are listed in §5.10.
- 2026-11-20: Test-impact map completed (§7.2) by grepping the changed symbols on `dev-2.3` @ `7eb72f20c`, with per-wave U/K/D/N, regression keeps and two coverage gaps. Status moved to Review: awaiting Phase 3 approval.
- 2026-11-20: **Phase 3 approved by the owner.** OD-30 recorded. Execution lanes L-LAB, L-SYN, L-W1, L-W5 and L-TMP defined (§7.3) and started.
- 2026-11-20: L-W1 and L-SYN merged into `dev-2.3` (`edae9f8a8`, `d711d0004`). Gate ③ is green (turbo 73/73, 8 Python suites, integration 17/17 files). Dev DB backup restore-tested, and its off-host copy verified (§9.1a).
- 2026-11-20: L-W23 (W2 + W3) done to gate ② on `task-1184-w23-ack-resume` (§10.2): audio acks + replay rings + seq dedup, bounded queues with 1013 shed, 64 KiB frames, Redis session store with fenced owner, resume on any pod, 1012 drain, STT worker ownership G-1..G-3. the two Redis integration suites passed (10/10).
- 2026-11-20: L-W23 G-4 (STT drain hand-off at the utterance boundary) done; every 1012/1013 reason aligned to L-W4's `{code, scope?, retryAfterSeconds}` on the orchestrator's request (§10.2).
- 2026-11-20: L-W23 SDK follow-up — a 1012's `retryAfterSeconds` is now honoured as well as a 1013's, and the jitter goes above the server hint instead of being swallowed by it (§10.2).
- 2026-11-20: L-W4 and L-W23 merged into `dev-2.3` (`54b2d260f`, `50997d5f2`). Gate ③ green: turbo 33/33, 8 Python suites, integration 19 files, API artifacts. Full e2e: 1830 passed / 7 failed, all pre-existing (baseline-proven on `65bee7241`). The 4 merged worktrees were removed.
- 2026-11-20: OD-31 recorded: the per-tenant session cap is platform-admin only. It matches the merged code (`stt-runtime.descriptors.ts`, `globalOnly: true`), so no code change.
- 2026-11-20: W5 gaps closed (codec on Vault Transit, chunk-level resume, env manifest). W5 and the 5 pre-existing e2e fixes merged into `dev-2.3` (`a639d4765`, `0ce4b7402`). Gate ③ green, with full e2e 1850 passed / 0 failed (§10.4).
- 2026-11-21: **Dev outage found and repaired (owner: "Yes, repair it").** Disk-pressure evictions on VM 200 (about 45 pods/h from 2026-11-20 13:00 UTC) killed `hope-redis-0` mid-write at 13:08, leaving `appendonly.aof.507.incr.aof` truncated, so Valkey refused to start and `hope-api` crash-looped for ~11 h. Repair: backup `aof-backup-20261121` in the PVC (checksums verified), a trial `valkey-check-aof --fix` on a scratch copy, then the same fix in place. It cut 1,217,398 of 32,322,292 bytes (3.8 %, the writes around 13:08) and kept 1,796,794 lines plus the 7,194-key base. Valkey loaded and is ready; `hope-api` rolled out; 37/37 live pods Running/Ready; no node pressure. A dev-direct repair outside Git, because Redis data is not a manifest. Left for the owner: about 1,000 dead pod objects in `hope-v2-dev` and the scratch `/tmp/t1184-aof-trial` on VM 200.
- 2026-11-21: **Owner requirement added to W7:** apps and services must scale and be monitored properly, and scaled instances must serve requests through failover with fault tolerance, focusing on inference serving, streams and queues. Added E-16 (monitoring under scale), E-17 (queue fault tolerance: BullMQ + Temporal batch) and E-18 (inference serving scale-out and failover) to §6.2. E-5..E-10 and E-13 already cover the stream paths.
- 2026-11-21: Dev VM 200: Rancher's agent had been evicted in a loop (runner Docker builds left `/mnt/data` under the kubelet's ephemeral-storage threshold). The 10 GitHub runners were stopped and disabled with the owner's permission, and Rancher reaches dev again. Disk cleanup: the owner approved items 1–3 and 5–8 and ran `results/vm200-cleanup-2026-11-21.sh` themself (the Proxmox tool's command policy blocks destructive commands). `/mnt/data` went 85 % → 52 % (395 → 242 GB used, 153 GB freed), root 46 % → 40 %; 11,351 failed and 61 completed `cattle-system` pod objects deleted. Items kept: runners' binaries, duplicate model copies, the host Docker Temporal, both CUDA toolkits. Not caused by the lab (host RAM 70 %). C-4 token created; C-12 draft v2; C-14 filed.
- 2026-11-21: **E-4 FAILS AC-3** (acked audio lost on resume after a Redis `kill -9`; 2,640/37,765 frames) and found 3 more production defects (cache client never reconnects, resume throttled, STT ignores SYSTEM SessionManager knobs at boot). Report F-s..F-v. **Fix lane L-W2d** (`task-1184-w2d-e4-fixes`) started; it also moves the `audioDurabilityLevel` default to `local` (E-3). Merge needs the owner's word; then E-4 is re-run.
- 2026-11-21: **W2f merged into local `dev-2.3`** as `750c70981` (lane `3781c5719`; owner: "just merge, build later"). The gateway PEXPIREs each held session's audio stream on its keepalive tick, and once after the first XADD. TTL = stored-state TTL + `resumeMaxReplayAgeMs`, about 170 s with defaults, with no new key. Gate ③ (base `1f0cb1287`): applications 26,093 and api 6,275 passed; integration 182 passed after the test containers were brought back. Failures outside W2f: the test infra containers vanished mid-run (restarted), the worktree had no `.env.dev` for `db:generate`, a rate-limit window flake passes 3/3 alone, and 5 prettier errors sit in `apps/api/tests/e2e/task-1187-mcp-server.spec.ts`. That last file came in with `4a72a02a4` (TASK-1186/1187), outside TASK-1184, and is left to its owner. Post-merge on `dev-2.3`: streaming tests 114 files / 1,234 passed; api typecheck OK. The lab image (W2e+W2f) is built when the lab has a gap; it is needed only for the final E-4. **C-10 note:** streams leaked before this change have no TTL; the dev rollout includes a one-off SCAN of `stt:{*}:audio` with `PTTL -1`, then PEXPIRE.
- 2026-11-21: **Lab correction (caveat #62):** the E-4 "W2d SDK" runs B and C actually ran the old SDK probe; the new probe script was committed but never deployed to the lab host. "W2d SDK resumed 50/50" is withdrawn. Two identical old-SDK single-kill runs went 0/50 and 50/50, so the ticket race decides, which W2e addresses. AC-3 (0 acked lost) is unaffected. The W2d SDK is untested and is required in the final E-4 on W2e+W2f. The lab now hash-checks its scripts before every chain.
- 2026-11-21: **W2e merged into local `dev-2.3`** (owner: "Merge and build") as `78054076b`. Post-merge W2e tests: 11 files / 190 passed; api typecheck OK. Its cicd build (pipeline 1748, `9747f1299`) was cancelled and replaced by GitLab pipeline 1749, which builds GitLab's `dev-2.3` at `4eb48c34` (the task-1185 MR !180 merge, outside TASK-1184) and therefore contains none of TASK-1184. Local `dev-2.3` merged `origin/dev-2.3` cleanly (`2100ddbba`) and is 164 commits ahead, not pushed. Owner: rebuild the W2e lab image on `cicd` once 1749 finishes. Pipeline 1749's `promote-dev` (job 33945) succeeded at 12:05 UTC, so the deployment repo's `overlays/dev` now pins task-1185 images that lack TASK-1184. Dev is stopped and Argo is paused, so nothing deployed. Its `verify-dev` (job 33946) cannot pass while VM 200 is stopped; that is expected. For C-10, the dev rollout must promote the TASK-1184 build over these pins, and the freshness stamp allows it because local `dev-2.3` descends from `4eb48c34`.
- 2026-11-21: **W2e built in two parallel lanes** (owner: "align tasks to subsessions"), branch `task-1184-w2e-resume-window` at `44a152224`, not merged.
  - **Lane A** (session t1184-w2e-a, `b3751064c`): `issueTicket` reads its write back and answers 503 + `Retry-After` instead of returning a phantom ticket. The STT handshake closes 1013 `TICKET_STORE_UNAVAILABLE` (hint `sttStreaming.audioShedRetryAfterMs`) before consuming the ticket when the store is down. With the store up, every failure is still the generic 4401. openapi and portal regenerated for the new 503. Both SDKs already resume on any 1013 with its hint (`SttWebSocketClient.ts:640`, `realtime-stt-socket.ts:780`), old SDKs included.
  - **Lane B** (`9957eabcc`): the cache client `connectTimeout` is 2 s; `resumeGraceMs` default 60 s; capture-lease default 180 s.
  - **Gate ③** (base `b0e8d6ae5`): applications 26,090 passed. api 6,267 passed with 2 failed: (a) the resume-any-pod AC-1 test slept the old default grace in real time, so it now owns a 3 s grace (`44a152224`); (b) `harness-tts-internal.controller.test.ts`, which W2e does not touch, is a parallel-run mock-count flake that passes alone 3/3. Integration: only (a) failed, and it passes after the fix. setup:test, openapi, portal, vox-node and env checks: OK.
  - **e2e:** the first run is void. An integration file run alongside it reset the shared test DB (hub memory `integration-setup-resets-shared-test-db`). The re-run alone gave 1,839 passed, 2 failed, 110 skipped, 13 did not run. The 2 failures (capture-lock specs) were fixture tenants hitting their `maxDepartments` 8/8 plan limit in the parallel run; both pass alone. NOT RUN: Python suites (unchanged).
- 2026-11-21: **CI Python test jobs install from `uv.lock`** (OD-W7-18, `360f77bbe`). Reproduced in `python:3.11-slim` with the CI env (`LOG_LEVEL=error`, `CI=true`): text 3,065, tts 681, guardrail 1,463, stt 5,033 + geometry 5, harness 5,747 passed, 0 failed. That closes the Anthropic `httpx2` drift. Still to do: one live pipeline without `SKIP_TESTS`, outside an experiment window.
- 2026-11-21: Python suites now pass with CI's environment (`4aff483d5`). TASK-1184 had broken one thing: stt's W4 admission tests import `fakeredis`, which stt's `[test]` extra did not declare (now `fakeredis[lua]`, re-locked). Pre-existing: the access-log tests in tts, guardrail and harness, and text's `test_defaults`, failed under CI's `LOG_LEVEL=error`; they now pin the level they assert, as stt already did. Green with and without `LOG_LEVEL=error`: tts 682, guardrail 1,463, harness 5,752, text 3,061. Still open, hub `task-1184-fu-ci-python-access-log-tests`: CI installs Python deps unpinned, and the newest `anthropic` SDK breaks 13 Anthropic tests in text (`httpx2`). Images are unaffected (`uv sync --frozen`).
- 2026-11-21: W2d lab images. Pipeline 1744 was pushed without `SKIP_TESTS` and cancelled after CI-only Python test failures, filed as hub `task-1184-fu-ci-python-access-log-tests`. Pipeline 1745 (`cicd` `de1e7bf90`, tree = `dev-2.3` @ `bdc8e55d7`, `SKIP_TESTS=true`) built the images. `lab-image-sync` (job 33783) copied `api:sha-de1e7bf9` = `sha256:e3bc3289…`, `stt-ml-runtime` = `sha256:cd48b06d…` and `stt-worker` = `sha256:df0373b8…`, digests verified. `build-gpu-process-exporter` hit a transient push error (`blob unknown`) and was retried; the lab does not need it. E-4 re-run unblocked.
- 2026-11-21: **W2d merged into `dev-2.3` (owner: "Merge and build")** as `c48803159`, with Redis AOF on (everysec) in local dev, test and CI (OD-W7-15, `02b511c15`). Gate ③ (base `428020db4`): turbo 33/33 (applications 26,089, api 6,259), `setup:test` OK, openapi/portal/vox-node/env checks OK, `stt` 5,273 passed, full e2e **1,850 passed / 0 failed** (114 skipped). Integration first showed 2 failures in `streamingAudioBridge.durability.redis.test.ts`. They were outdated expectations: the suite assumed an AOF-off test Redis, and OD-W7-15 turned AOF on. The suite now sets its own AOF state with `CONFIG SET` and restores it afterwards, and it adds an AOF-on block that proves a `local` wait is met (`c5be9fc24`). Re-run: 21 files / 185 tests, 0 failed.
- 2026-11-21: W2c lab image: pipeline 1743 (`cicd` `d695cf1d1`, tree = `dev-2.3` @ `27e44cace`) built; `lab-image-sync` (job 33663, `LAB_IMAGES=api`) copied `api:sha-d695cf1d` = `sha256:5ad5616d…` into the lab registry. E-2 unblocked.
- 2026-11-21: **W2c merged into `dev-2.3` (owner: "Merge and build")** as `fd9a163c6` (`573a71153`, `56b399f0b`): `sttStreaming.audioWriter.mode` = single / autopipeline / pool + `poolSize`. Gate ③ (base `fe5cce2df`): turbo 17/17 (applications 26,086, api 6,242), `setup:test` OK, integration 21 files / 182 tests, openapi/portal/vox-node/env checks OK. Not re-run: Python (unchanged) and e2e (no route change). The W2c integration test needed a handshake wait; the pool itself was correct.
- 2026-11-21: W2c started: E-2 needs a switchable audio writer (`sttStreaming.audioWriter.mode`); the lab runs E-3/E-4 first.
- 2026-11-21: Owner goal: finish TASK-1184 completely. Close-out checklist C-1..C-15 added (§7.3). Lab images building in GitLab pipeline 1741 (`cicd`, `1a6d4fe40`, tree = `dev-2.3` @ `82b92d4e3`, fast-forward over the old `cicd`, no promote).
- 2026-11-21: Owner accepted the W7 plan's 10 recommendations, recorded as OD-W7-1..10 (§8.1). Still needed from the owner: the deploy token (OD-W7-2), and the GPU window date and E-1 model (OD-W7-9).
- 2026-11-20: W2b merged into `dev-2.3` (`ff42e8399`); gate ③ green apart from one parallel-run e2e flake that passes alone (§10.6b). W7 lab plan written by L-LAB (`results/W7-lab-plan.md` on `agent/task-1184-lab-61aac7`, `f15afda12`), with owner decisions OD-W7-1..10 open.
- 2026-11-20: W5b merged into `dev-2.3` (`974feb47f`); W6, W6b and the W1 render check merged into deployment `task-1184-lab` (`b7ac748`). Gate ③ green after updating the W23 resume test to the W5b keys; deployment CI 19/19, dev render unchanged (§10.6a).
- 2026-11-20: OD-32 recorded: the target GPU is unknown (any model, one or many). README wording that named an "A6000" target corrected; strategy made GPU-agnostic.
- 2026-11-20: Strategy v1 written (`results/multi-node-scaling-strategy.md`). Its review found the §5.3 `WAITAOF` gap (W2b added) and stale README lines, now fixed: Summary, 1013 code, lab disks, wave order, Vault on `local-strict`, the GPU window for E-14.
- 2026-11-20: Owner goal recorded (§7.3): finish TASK-1184 and deliver the multi-node scaling best practices and strategy. L-W5b started.
- 2026-11-20: Stale `If-Match` on an approved prompt template now returns 412 (owner decision). Merged as `19d6eaa0a`; affected gate green (§10.4).
- 2026-11-20: L-W5b (W5b Cluster readiness) on branch `task-1184-w5b-cluster-ready`: slot guard + repo-wide guard test, the Lua/MULTI fixes, Cluster-aware SCAN, per-queue BullMQ prefix, hash-tagged STT/run/lifecycle/auth keys with a per-entity legacy window, TS↔Python key-parity fixture (§10.5). Not merged.
- 2026-11-21: Owner-approved exception to §9.1a: devstop backup copied to the workstation over the LAN relay and `hope` restored into local dev-stack Postgres (local image upgraded to TimescaleDB 2.29.2 to match dev). 125 tables, ~717k rows, `pg_restore` 0 errors.
- 2026-11-21: **W8 built and reviewed on branch `task-1184-w8`** (not merged into `dev-2.3`; plan `results/W8-plan.md`, approved as OD-W7-24/24a..g). Lanes merged in order A → B → D:
  - A: STT fenced creator lease, split heartbeat, owner routing on STT, and #53 (a takeover now resumes the session's audio clock).
  - B: gateway P2C placement, owner routing and the epoch check.
  - D: vLLM transport retry, a per-pod in-flight cap, pinned readiness.
  - Lane C (deployment repo, `POD_IP` and the NetworkPolicy audit) is on `task-1184-w8c` and lands only after lab acceptance.

  Three read-only correctness reviews of the merged wave drove three fix rounds; every fix has a test seen RED first:
  - **Round 1:** orphans never recovered (fair-share arithmetic); a recovered session lost its lease during its 5–16 s rebuild; a same-pod duplicate create killed the session; acked finals were dropped on takeover; `resume_at` reused utterance indices; the 409 was sent on unmarked calls; the gateway did not map a 409 on create; the per-pod cap lapsed on a worker-count change. Plus OD-W7-25: 2 s connect timeout and one free connect retry.
  - **Round 2:** a create retried through the Service fallback could open a second session (now every create is marked and a 409 gets one hop to the owner); a final buffered in the outbox was lost if the pod died (now `seg_posted_through` is kept and unsettled finals are re-posted on takeover); a released lease could be revived; the publisher was unfenced after a rebuild; long silences kept minutes of audio; recording chunk numbering restarted after a crash.
  - **Round 3:** the routing kill switch left P2C creates unmarked; a lease lost during the re-post could leak a consumer; `seg_posted_through` was unfenced and not monotonic. The third review found no blocker for lab acceptance.

  Known and accepted: after a hand-off, a recording can repeat up to one snapshot interval of audio, and a crash between a chunk upload and its persist can overwrite one chunk; duplex sessions get no silence advance. With `placementMode=service` and `ownerRouting` off, STT behaves as before W8, which is safe only at one replica.
- 2026-11-22: **W8 merged into local `dev-2.3`** as `86df7fb90` (OD-W7-26; owner: "lets merge, push and build"). The merge includes the last fix, A5 (#71): a recovered vLLM session rebuilds with the connection's non-secret fields (`base_url`, `max_concurrent`, `timeout_s`, `reserved_for_finals`) persisted with the session, because STT never had a control-plane copy of it. Sessions on keyed tenant connections still need a gateway re-fetch (follow-up). Gate on the final W8 branch: STT 5,387 passed; live lease tests 6 passed; STT mypy and ruff clean; earlier runs on the same code: api 6,282, applications 26,148 (1 failure: the known rate-limit window flake, which passes 3/3 alone), vLLM 516. The first lab build (pipeline 1751) failed in validate on two problems that came in with TASK-1186/1187 (`4a72a02a4`): 5 prettier errors in `apps/api/tests/e2e/task-1187-mcp-server.spec.ts`, and env-drift on 15 MCP env names that `apps/mcp` reads through an `env` parameter. The owner approved fixing both here: `c8a252341` declares the `apps/mcp` env surface in `scripts/env-sync.mts` (`MCP_ENV_SETTINGS`; new `apps/mcp/.env.sample`, placeholders only) and runs prettier on that spec. Lab image: `cicd` @ `c2f6c5797` (build-only, `SKIP_TESTS`, no promote), pipeline 1752 green, `lab-image-sync` 34073 into the lab registry as `sha-c2f6c579`. `dev-2.3` is still not pushed; it is pushed after lab acceptance so `promote-dev` never pins unaccepted images.
- 2026-11-22: **W9 merged into local `dev-2.3`** as `76d1929e4` (lane `f3ec849aa`; OD-W7-29). STT no longer buffers an uncaptured side (capture off: 4.1 → 0.3 MiB per minute live); finalize builds each payload once and drops it before the next (finalize peak, both sides, 5-minute session: 58.2 → 31.2 MiB, 2.83× → 1.51× live); the raw chunk offset advances on every upload, so finalize uploads only the remainder; snapshot offsets advance by the bytes actually uploaded (audio that arrived during an upload is no longer skipped); `apps/stt/docker/Dockerfile` sets `MALLOC_ARENA_MAX=2`. Recordings are byte-identical in content and chunk numbering (characterisation goldens recorded on the pre-W9 code). Gates: STT 5,398 passed; ruff and mypy clean; live tests 13 passed. Not done: memory stays O(session) while recording is on (OD-W7-30, follow-up).
- 2026-11-22: **W8 A6 merged into local `dev-2.3`** as `6dc992ffe` (lab caveat #74, F-at). A session whose rebuild fails (config, missing or invalid spec) is counted through the fence with a doubling back-off from `orphanSweepIntervalS` up to the governed `stt.streaming.recoveryBackoffCapS` (default 300 s, 10–3600). At `stt.streaming.recoveryMaxAttempts` failures (default 5, 1–50), or once an orphan has been silent past the 24 h metadata lifetime, it is marked `closed`/`unrecoverable`, its stream gets `STT_SESSION_UNRECOVERABLE`, and its keys get TTLs; nothing is finalized. Sweeps skip a session in back-off without claiming it, so the epoch moves once per attempt. Session hashes get a TTL at create and recovery, refreshed by the owner at most once a minute. Gates: STT 5,410 passed, ruff and mypy clean, live 6 passed; after merge: descriptor tests 37 passed, `@arcaai/applications` typecheck clean, `env:sync --check` OK. W9 and A6 ride the next lab image.
- 2026-11-22: **W2g merged into local `dev-2.3`** as `13bea5d8d` (lane `f73ba3f64`; lab caveat #76, F-av). `StreamSession.close()` and the unrecoverable-end path EXPIREd the audio stream to the result-stream TTL (1 h), overriding the gateway's ~170 s W2f TTL; close now sets the audio TTL only when the key has none (`EXPIRE ... NX`). RED `assert 3599999 <= 170000`; STT unit 5,123 passed, ruff and mypy clean. Pipeline 1753 (W9 + A6) was cancelled and replaced by `cicd` @ `3e4ed6f20` (W9 + A6 + W2g), so the lab gets one image.
- 2026-11-22: **W8 A7 merged into local `dev-2.3`** as `f3439c1dd` (lane `9f8f04367`; lab caveat #77, F-aw). The recovery sweep is driven by a new open-session index `{stt:admission}:open` (SET in the admission slot; added at create and recovery, removed at close, cancel and unrecoverable; registered in the wire-keys fixture). `:owners` could not serve, because the admission sweep drops a dead worker's entries. One sweep over 1,000 closed + 3 open sessions: before 22 SCAN + 1,004 HGETALL; after 0 SCAN, 2 HGETALL, 1 SMEMBERS, 3 HMGET. A safety-net full pass runs at boot and every governed `stt.streaming.recoveryFullScanIntervalS` (default 600 s, 60 s–24 h); it reads closed hashes with one HMGET and re-indexes missed open ones. Gates: STT 5,424 passed, ruff and mypy clean, live 6 passed; after merge: wire-keys contract, descriptor and streaming suites 38 files / 482 passed, applications typecheck clean, `env:sync --check` OK. It ships in the next lab image (after the W8 acceptance runs on `sha-3e4ed6f2`).
- 2026-11-22: **W8 A8 merged into local `dev-2.3`** (lab caveat #78, F-ax): every admission beat prunes `{stt:admission}:addrs` entries whose worker heartbeat in `:workers` has lapsed, because a force-killed pod never withdrew its own address. The gateway was already safe (it places and routes only on live workers). RED: `assert 'w-dead' not in {...}`; STT unit 5,135 passed, ruff and mypy clean.
- 2026-11-22: **W8 acceptance passes on build 1754 `sha-3e4ed6f2`** (lab `ea18b4b0c`; report §3 "W8 acc"). A1 (STT ×1) and A3 (×3, spread 34/34/32, 0 dual consumers, 0 duplicate finals, 0 close-1013) pass; K3 (force-kill at +47 s) and R3 (graceful restart) each lose 0 of ~125k acked frames with 0 duplicates. W2g holds (finished audio PTTL ≤ 124 s); W9 is partial (about half the STT working set released at +120 s). Caveats: no rebalance after a kill; the dead pod's consumer stays registered. New F-ay (lab #79): ~4–26 `ERR` replies/s under load that belong to no command (unknown command or subcommand); a wire capture on the A7 image follows. The A7+A8 image is pipeline 1755 (`cicd` `b2c7af212`, build-only).
- 2026-11-22: **W8 A9 merged into local `dev-2.3`** (`f2ea23606`; lab caveat #79, report F-ay). The lab's wire capture on the A7 image showed every unattributed Valkey `ERR` was redis-py 8.1's `CLIENT MAINT_NOTIFICATIONS` handshake, one per NEW connection, and STT opened a new connection per live session every ~4 s. Cause: redis-py 8 defaults an asyncio connection's `socket_timeout` to 5 s, equal to the 5 s BLOCK, so every quiet blocking read dropped its connection. Fix: `packages/py-env` `blocking-reader` and `pubsub` roles set `socket_timeout=None` explicitly. RED: `assert 5 is None` on the pool's connection; py-env 36 passed, related STT 1,114 / harness 14 / tts 14 / vllm 33 passed, ruff and mypy clean.
- 2026-11-22: **W8 A8b merged into local `dev-2.3`** (`26b68d6d0`). The lab found on build 1755 that A8's address prune deleted every live STT address on every beat (`:addrs` always empty, so W8 P2C placement and owner routing fell back to the Service). Cause: field names decoded, `:workers` members left as bytes on STT's `decode_responses=False` client. Fix decodes both; RED `KeyError: b'w-peer'` with a bytes fakeredis; related STT 93 passed, ruff and mypy clean. Multi-STT runs on 1755 are invalid for W8 routing; single-pod runs and the A7 sweep index are unaffected. Next lab image carries A9 + A8b.
- 2026-11-22: **A7 verified on the lab (build 1755), and two more fixes merged into local `dev-2.3`** (`c3303f324`). A7 idle: HGETALL 631/s → 0.3/s with STT ×1, net out 5.2 MB/s → 7.5 KB/s. The remaining ~21 SCAN/s was the gateway's guard-model test-lease sweeper walking the keyspace every 5 s (F-ba); it now reads an index SET (`e6b9377d9`, 3 new tests, guardrail-policy 337 passed). A related-test run also caught the `redis-same-slot` contract failing on `worker_lease.py` since W8 A2 (F-bb, runtime-correct; fixed `1b0191f7f`, contract 50/50, STT lease + live tests 93 passed). Lab build 1756 (`cicd` `19ddcb0e0`) carries A9 + A8b + both fixes.
- 2026-11-22: **OD-W7-33 (owner, 2026-11-22, AskUserQuestion: "Up to 4 connect retries (Recommended)") — supersedes OD-W7-25's single retry.** Lab E-7 repeat on build 1756 (stop GPU VM 624 at +90 s, 48 real streams × 300 s): 53 utterances still failed (64 before W8 D2) — 400 ConnectTimeout, 228 single connect retries, 30 ReadTimeout — because the retry goes back through the same Service, which lists the dead pod for ~45 s (endpoint not-ready > 45 s, recovery 163 s). **W8 D3 merged into local `dev-2.3`** (`1e828d156`): up to `MAX_CONNECT_RETRIES` = 4 free connect retries on fresh connections (vLLM and the OpenAI-compatible client), plus one free ReadTimeout retry on a FINAL (a partial is superseded). RED: `AttributeError … MAX_CONNECT_RETRIES`, `assert 1 == 2`; two tests that pinned one retry updated (OD-W7-33); related STT tests 240 passed, ruff and mypy clean. E-7 repeats on the next lab image.
- 2026-11-22: Lab build 1756 note: `stt-worker` (`sha-19ddcb0e`) was NOT synced to the lab registry (its build finished after `lab-image-sync` 34294 ran); the lab keeps it at 0 replicas on its 1755 pin and no remaining experiment uses batch transcription, so it was left unsynced.
- 2026-11-22: **E-4 final PASSES AC-3 on lab build 1756** (lab rerun 09:22–10:15 UTC, trim verified off): 0 of 450,129 acked frames missing, 0 gaps, across old and W2d SDK × kill -9 ×1 and forced restart ×5; 30/30 resumed after every kill. The first final chain (08:21–09:07) is void for AC-3 because the trim-off setting had not reached STT (F-bc, lab #83). Also: Cadence-Fast placed at the owner's request (`/mnt/medish/huggingface`, lab `hope-models`) and `HF_MODULES_CACHE` fixed on deployment `task-1184-w8c` `a83f8f5` (F-bd); `verify-lmstudio-runtime` pipefail flake fixed (`b874c2aa2`).
- 2026-11-22: **Stage-③ gate on local `dev-2.3` `21bebb0db`** (range `origin/dev-2.3..dev-2.3`). TS: `turbo run build lint typecheck test --filter=...[origin/dev-2.3]` (excl. `@arcaai/ui`), 73/77 tasks green; the 4 failed test tasks re-run in isolation: `@arcaai/mcp` http.test 5/5 and `@arcaai/applications` (download processor, audit correlation) 9/9 pass (load timeouts under 77 parallel tasks); `@arcaai/domains` updateWithVersion.postgres 2/2 after `test:db:reset` (the test DB was empty after the OrbStack restart); `@arcaai/admin-console`: re-run CI-style (`env -i … CI=true`, no env file) the logging tests pass 20/20 and the 2 client tests 41/41 — the local failures came from this machine's `.env.test` (`LOG_FORMAT=pretty`) and load timeouts, not code. Contracts 715/716: `note-plan-parity` fails CI-style too: TASK-1177 `433b8c4b4` (already on `origin/dev-2.3`) added the `ledger_disabled` convention without updating `tests/contracts/note-plan.fixture.json` (pre-existing, not TASK-1184; hub follow-up). `env:sync --check` OK. Python: py-env 155, STT 5,425 (23 skipped), harness 5,752, tts 682, vllm 516 passed.
- 2026-11-22: **E-7 repeat on build 1757 (W8 D3) + W8 D3b.** GPU VM stopped at +90 s, 48 real streams: 14 of 465 finals failed in the stale-endpoint window (53 on 1756), 0 sessions lost, all inside +12.2…+51.0 s (endpoint not-ready +55 s). 11 ConnectTimeout = 5 connects (`cr1..cr4`) at p = 1/32: the governed live budget (`inference.retry.live` 1 retry / 8000 ms) is spent by the 2 s connects, so no budget retry follows; this is by design, and overrunning the budget (lab candidate b) is rejected — the budget is configuration (F-bf). 3 WriteTimeout finals (in-flight uploads on pooled connections) were never retried: **W8 D3b merged into local `dev-2.3`** (`d189876b2`, merge `7bb782f1d`) — WriteTimeout shares the one free in-flight retry of a final (same class as ReadTimeout, idempotent; within OD-W7-33). RED: `CloudASRTranscriptionError: vllm transport error: WriteTimeout`; STT unit suite 5,142 passed, ruff clean. Endpoint-aware skip stays hub follow-up `vllm-endpoint-aware-client`. Build after E-18 (F-ae); E-7 repeats once on it.
- 2026-11-22: **E-18 on build 1757 (lab `624eb68e5`) + OD-W7-34/35.** Gateway pod force-kill: 28/28 sessions resumed (1012), 0 acked lost, 0 duplicate finals, back in 13 s. STT pod force-kill: 24/24 recovered on the survivor, 0 lost, 0 inference failures. CPU node stop: the surviving gateway's 25 sessions completed, but **all 23 sessions behind the dead node's gateway froze silently** (ingress alive, upstream hangs, no SDK liveness; 12,399 acked frames expired) — F-bg, production-blocking; fixed by **W8 E1** (OD-W7-34, SDK ack-stall timeout, lane in progress). vLLM → API hop: 7 finals 503 `serving_spec_unavailable` in the 46 s stale window (F-bh). Valkey peak 346 MB, caps held. SILO full again: cleanup per item (OD-W7-35). D3b build pipeline 1758 pushed in the lab gap.
- 2026-11-22: **W8 E1 merged into local `dev-2.3`** (`334d49619`, merge `d704563de`, artifacts `435e11026`), OD-W7-34. New tenant-settable `sttStreaming.clientAckStallTimeoutMs` (default 10 000, bounds 2 000–60 000, validated at write, clamped by the resolver and both clients), served additively as `reconnectPolicy.ackStallTimeoutMs`. Both SDKs (`@arcaai/vox` `SttWebSocketClient`, `@arcaai/vox-node` `RealtimeSttSocket`): while the gateway acks audio and a sent frame is unacked, a socket with NO inbound frame for that long is closed locally with **4504 `ACK_STALL`** (new constants in `@arcaai/types`) and resumed through the existing abnormal-close path, replaying the unacked frames; a send never restarts the window, any inbound frame does; finalize/drain and a requested close disarm it. vox-node takes the served value, then the `ackStallTimeoutMs` option, then 10 s (`SttResource.socket()` now forwards `reconnectPolicy`). Changeset: patch for vox, vox-node, types. RED: types bounds pin + `1999` refused; applications `unknown setting`; api "five fields"; vox 5 failed; vox-node 7 failed (`expected undefined to be 4504`). Gates: `vitest related` 1,755 files / 21,739 tests passed; vox 3,665 and vox-node 1,023 passed; typecheck clean (types, applications, vox, vox-node, api); lint 0 errors; all five API artifacts regenerated (openapi + portal changed; route manifest and vox-node admin no drift), `api:openapi:check`, `api:portal:check`, `gen:admin:check` green. Expectations updated: the exact-field-set pins (bounds, resolver ×2, api ×2, "four fields" → five). Not carried: the admin console's own `StreamReconnectPolicy` type (it has no ack-stall client). Lab build: combined D3b + E1 on cicd `c1a0c3b07` (pipeline 1758 cancelled to save a build at local-lvm 87.4 %).
- 2026-11-22/23: **Lab build c1a0c3b07 (D3b + W8 E1) is green as pipeline 1760.**
  - 1758 and 1759 were cancelled because they were pushed without `SKIP_TESTS` (hub memory `lab-cicd-push-needs-skip-tests`). 1760 was re-created build-only.
  - Its first build-stt timed out at 90 min. CI runner VM 411's thin LV was 98.6 % used, BuildKit GC evicted its cache, and the job re-downloaded every wheel at about 200 KB/s, while the host got 2.6–15 MB/s from the same CDNs (lab read-only diagnosis).
  - OD-W7-36 was carried out by the owner directly with the lab, instead of the prune script: a 58 GB trim on the runner (local-lvm −3.2 points) and the live BuildKit GC free-space floor lowered from 49 GB to 20 GB. The CI template stays at 49 GB, by the owner's "Leave it".
  - The retried build-stt then took 14.5 min.
  - Finding for the guide: keep the CI runner disk below the BuildKit GC floor, or builds fall back to cold downloads.
- 2026-11-22: **E-7 repeat on build 1760 (D3b + W8 E1): acceptance met** — 12 finals lost (all ConnectTimeout at the 1/32 depth, 2.5 % of the stale window), 0 Read/WriteTimeout unrecovered, 0 sessions lost, recovery 179 s (lab `6ce9a5b4c`, E-7 §11). WriteTimeout did not occur, so D3b rests on its unit tests (caveat #67).
- 2026-11-22: **E-18 node repeat on build 1760 (W8 E1): partial — the 4504 close works, resume after node loss does NOT** (lab `97d072d39`, E-18 §11). All 30 sessions behind the dead node's gateway closed 4504 `ACK_STALL` at +10.6 s with resuming:true (SDK-side detection confirmed). 8 resumed on the surviving gateway at +11.2…+11.7 s, but 22 were refused with 1013 (150 refusals, 137 of them at +70…+84 s) until their first accepted resume at +74–75 s, and lost ~11 s of acked audio each: acked_missing 11,636 (FAIL; 0 required). 0 duplicate finals, 0 vLLM→API 503s, STT survivor recovered 24/24. A second wave of 16 sessions on the SURVIVING gateway got 4504 at +95…+103 s, when lab-cpu-4 came back (+89 s), and each resumed within 1 s. The 1013 reason was not captured; the ≈ +75 s fits a ~60 s dead-owner lease/grace. Queue held; root-cause log pull in progress (F-bi, open).
- 2026-11-23: **E-18 node-run diagnosis (lab `b94d65c62`, E-18 §11.7, read-only).** All 150 × 1013 were the AUDIO_BACKPRESSURE shed (inFlightBytes = the 160 KiB cap) from full-ring replays on resume. No capacity refusals, and no gating by the dead owner's state (the survivor accepted resumes from +11 s). The 22 slow sessions never reached the survivor until +70–76 s: connects clustered at +11/+40/+70 s, which fits Traefik's 30 s dial timeout to the dead pod (inferred; access logs off). acked_missing is SDK ring overflow (30 s ring, ~64 s offline, 547–556 frames per session), stepped over by `resumeFrom` by design. STT side clean (24/24 claimed at +13.7–15.7 s). The second wave (16 survivor sessions, 4504 at +98–103 s) is unexplained; no ack-lag or writer metrics existed. Fixes: OD-W7-37/38 (W8 E2) and gateway ack/writer metrics (W8 E3), in lanes.
- 2026-11-23: **W8 E3 merged** (`32c23357d`): gateway metrics `stt_gateway_audio_ack_lag_seconds`, `stt_gateway_audio_unacked_frames` (histograms), `stt_gateway_audio_writes_in_flight` / `stt_gateway_audio_in_flight_bytes` (gauges), `stt_gateway_audio_ack_tick_duration_seconds`, `stt_gateway_audio_ack_sent_total{kind}`, and a WARN when one session's ack lag exceeds 5 s (at most once per session per 30 s), all without session or tenant labels; no behaviour change. RED: tracker 4 failed, gateway 6 failed. GREEN: api streaming related 358 passed (`stt-ws.resume-any-pod.redis` integration NOT RUN: needs live Redis), applications streaming + model-residency 88 files / 1,080 tests, api typecheck clean, lint 0 errors. For E-18's unexplained second wave.
- 2026-11-23: **W8 E2 merged** (`3fdbb1716`, `04ea623e6`, merge `eab4759a0`), OD-W7-37 and OD-W7-38.
  - **Connect timeout:** new tenant-settable `sttStreaming.clientConnectTimeoutMs` (default 5 000, bounds 1 000–30 000), served as `reconnectPolicy.connectTimeoutMs`. Both SDKs abandon an attempt with no `ready` within it (local close 4408 `CONNECT_TIMEOUT`; superseded-socket events ignored) and continue the existing backoff. In vox it replaces the old 10 s open-only default, and vox-node's resume budget now resets on `ready`.
  - **Ack-paced replay:** resume replays in windows of ≤ `REPLAY_WINDOW_BYTES` (128 KiB), each after `audio_ack` covers the previous. Live audio queues behind it; control frames flush the rest first; the ring never evicts an unsent frame.
  - **RED:** types `expected 999 to be 1000`, applications `unknown setting`, api "six fields", vox-node 15 failed, vox 13 failed.
  - **Gates:** vox 3,685 and vox-node 1,044 passed; related applications 15,263, types 73, api 276 passed; typecheck clean; artifacts regenerated, with openapi and portal checks green.
  - **After the E2+E3 merge:** typecheck of the 5 packages 18/18 tasks; api streaming 859 tests passed, including `stt-ws.resume-any-pod.redis` against the test Redis (`infra:test:up`).
  - **Expectations changed:** the vox default connect timeout moved from 10 s to 5 s, and the timeout tests now send `ready`.
  - **Behaviour change:** a gateway that never sends `ready` is abandoned at the deadline. The HOPE gateway always sends it.
- 2026-11-23: **E-18 node repeat on build 1763 (W8 E2/E3 + Traefik 3 s dial): FAIL, acked_missing 2,509 of 108,051** (1760: 12,399; lab `40d557784`, E-18 §12, caveat #89).
  - **Fixed by E2:** 0 × 1013 sheds (150 before), 0 duplicate finals, STT recovered 24/24.
  - **Cause 1, the loss:** all 31 frozen sessions closed 4504 at +10.6–10.8 s; 16 resumed by +25.7 s and lost nothing. The other 15 needed 3–7 attempts: each was an upgrade that failed about 3 s in (Traefik's new 3 s dial to the dead pod, then 502), 61 in all. They reached the survivor only once the endpoint went not-ready (~+45 s) and overflowed the 30 s ring (18–216 frames each). Fix: OD-W7-39.
  - **Cause 2, the second wave:** a false 4504 on idle sockets, also reproduced with nothing killed. The client never receives the audio_ack for the last frame, although the gateway's acked seq covers it. Fix: lane W8 E4.
  - **Captured:** per-pod gateway metrics every 2 s (lab Prometheus scrapes hope-api through the Service, one random pod per scrape: caveat #88, a monitoring finding for E-16).
- 2026-11-23: **W8 E4 merged** (`918c4b413`, merge `3b35a9546`).
  - **Root cause of the false 4504 on idle sockets:** both SDKs started sending audio on `open`, but the gateway attaches its message handler only after its async handshake (`stt-ws.gateway.ts:1602`, ready at :1613). So the first 1–3 frames of every fresh session were dropped uncounted: Redis held 2,250 of 2,251 sent in 40/48 sessions. The gateway's seq then ran behind the client's, the client's last frames were never acked, and the ack stall fired on the first idle pause. A seq-based verify cannot see this.
  - **Fix:** both SDKs hold audio from `open` until `ready` (or the 1 s grace), then send it in seq order. Plus OD-W7-39's 60 s default replay ring (1,920,000 B).
  - **RED:** `expected 250 to be 251`, `expected 30 to be 60`, in both SDKs.
  - **GREEN:** vox-node 1,049, vox 3,688, related 615, api streaming 859, Redis integration 1; typecheck clean after the merge with TASK-1188 Phase 1 (16/16 tasks).
  - `resumeMaxReplayAgeMs` ages out PARTIAL transcript replay only, not audio; unchanged.
  - **Follow-ups:** W8 E5, gateway buffering of frames that arrive before the handler (protects older clients); stale "30 s" text in the admin-console protocol doc and the descriptors; `packages/stt`'s own 960,000 ring.
- 2026-11-23: **W8 E5 merged** (`e07ce804a`, merge `52b680d18`).
  - **Gateway hardening for older clients:** `handleConnection` attaches a buffering listener before any `await`. Frames that arrive during the handshake are replayed through `handleMessage` right after `sendReady`, on both the fresh and the rebind paths, so seq and `resume` handling match a client that waited. The buffer is capped at `audioInFlightMaxBytes`; over the cap the socket gets 1013 `AUDIO_BACKPRESSURE`.
  - **New metrics:** `stt_gateway_prehandshake_frames_total` and `stt_gateway_prehandshake_bytes`.
  - **60 s ring:** the `packages/stt` ring is 1,920,000 (changeset), and the protocol doc and descriptor text say 60 s.
  - **RED:** `expected [[1,4],[2,5]] to deeply equal [[1,1],[2,2],[3,3],…]`.
  - **GREEN:** api streaming 863 tests, including Redis integration; related 21,193 passed with 1 failure. That failure, `tests/contracts/built-in-provider-defaults.contract.test.ts` llm:vllm, also fails on the primary checkout without E5, so it is not caused by TASK-1184; it is probably TASK-1188's retired generic vLLM seed row (flagged).
  - typecheck clean for applications, stt, api and admin-console.
- 2026-11-23: **Lab build 1765 (E4+E5) gateway crash-loop, fixed.** TASK-1188's `/internal/alerts/alertmanager` guard was missing from the boot audit's allow-list. The SKIP_TESTS lab build skipped the unit test that pins that list, and the 'every real /internal controller' test did not include the new controller. Fixed in `apps/api/src/bootstrap/api-key-scope-audit.ts` (see TASK-1188 Change History). New rule for lab builds: smoke-boot the API on the test infra (`pnpm test:up:api`, health 200) before pushing a SKIP_TESTS build.
- 2026-11-23: **E-18 on build 1766 (W8 E4 + E5 + boot fix; lab `b94eefe91`, E-18 §13).**
  - **Hold tests pass.** New SDK, 8 sessions: 2,009/2,009 frames from seq 1, maxAck = sent, 0 × 4504. Old client, 4 sessions: 1,004/1,004 from seq 1, 0 × 4504, and `stt_gateway_prehandshake_frames_total` +2 (the frames E5 now buffers instead of dropping).
  - **Node repeat: 0 loss.** acked_missing 0 of 108,050 (2,509 on 1763); sent_missing 0; 0 duplicate finals; 0 × 1013; the second wave is gone (0 closes on the survivor); Traefik retry visible (43 connect attempts, was 109; 24 failed upgrades, was 61). STT recovered 24/24; Valkey peak 341 MB.
  - **Missed: resume time.** 26/31 resumed within 25 s, p50 17.5 s, p95 35.3 s; the 5 slow ones needed repeated 4408 attempts while the dead endpoint was listed (until +45–51 s). The 60 s ring absorbed it.
  - **Fix:** OD-W7-40, connect timeout default 10 s. Updated pins: types default, resolver ×3, api served defaults, vox-node and vox connect-timeout suites (5 s → 10 s). Green: types 367, applications streaming+registry 1,316, api 6, vox-node 1,049, vox 3,688; openapi/portal no drift.
- 2026-11-23: **E-18 node repeat on build 1767 (OD-W7-40, 10 s connect timeout; lab `c8b878f49`, E-18 §14 in the full OD-W7-32 format).** 0 loss (108,052 sent = present, all from seq 1), 0 duplicate finals, 0 × 1013, 24/24 frozen sessions resumed, 0 closes on the survivor; **0 × 4408** (was 12) and 4 failed pre-open upgrades (was 24). Resume p50/p95/max 17.8/31.5/39.2 s: FAIL against 25 s. Measured: one-attempt resumes on a 3.1 s step grid (each step a 3 s dial to the dead pod before the retry), with two proxied requests per reconnect. Inferred, not captured (no access log): Traefik's retry does not avoid the server that just failed. Next: OD-W7-41.
- 2026-11-23: **E-18 node loss PASSES on build 1767 + Traefik passive health check** (lab `2d100bd89`, E-18 §15, plus the cross-build summary in §16). Resume p50/p95/max 14.5/14.6/14.6 s, 11/11 frozen sessions resumed on the first attempt, acked_missing 0 of 108,052, 0 duplicate finals, 0 × 1013, 0 × 4408; per Traefik's access log, 0 requests were finally served by the dead pod. The series went 11,636 → 2,509 → 0 → 0 → 0 lost frames (§11's 11,636 corrects the earlier 12,399). New, non-blocking: 21 × vLLM 503 `serving_spec_unavailable` at +38.7 s (F-bh class). SILO cleanup for the series (276 sessions, 2.8 GiB) is waiting for the owner's approval in the lab session, where the lab's permission check refused it. Report finding F-bi.
- 2026-11-23: **Caveat #94: the passive health check ejected a healthy gateway on a downstream 503** (lab `8d95df6ed`). The E-18 §15 result stands, but the single-route config is unsafe; OD-W7-43 scopes it. The w8c codification is paused, and E-18b runs on the restored plain Ingress (dial + retry).
- 2026-11-23: **OD-W7-43 verified (lab `98f01852e`, E-18 §17).**
  - **Two routes, two Traefik services, so separate health state.**
    - (i) A REST 5xx storm caused 0 ejections.
    - (ii) Ticket store down: refresh blocked 9.9–12.3 s, then returned 200; but after a Valkey force-delete it returned **404 twice** first (F-17.3, which could make an SDK abandon a live session; tested in E-19).
    - (iii) Silent DROP to one pod: 122 WS upgrades, all to the live pod.
    - (iv) WS, login, create = 1 row, SSE 60 s.
  - **Node repeat b1767s with a REST 503 storm** (345 × 503, LM Studio held at 0): resume p50/p95/max 14.6/22.1/28.1 s, 24/24 sessions resumed on the first attempt, 0 lost, 0 duplicates, 0 `no available server`; the remaining 3.1 s steps come from the refresh-ticket POST on the plain route.
  - **Deployment:** `task-1184-w8c` `9a17340` codifies the two-route IngressRoute (dev, staging and prod patch both matches; orbstack and EKS delete it; all overlays render).
  - **E-18b done** (F-bj): text tier engine-bound, ×2/×1 = 1.03–1.06, 0 errors, 0 truncated streams.
- 2026-11-23: **W8 E6 merged** (`e34d74881`, merge `a3591621a`), the fix for F-17.3. `RedisCacheService.get()` is fail-soft (`redis-cache.service.ts:395-409`: null when disconnected or on any error), so a session-store outage looked like 'no binding'; the interceptor answered 404 and the WS handshake closed 4401. vox treats a refresh 404 as fatal (`SttWebSocketClient.ts:1493-1503`) and would abandon a LIVE session.
  - **Fix:** new strict read `IRedisCacheService.getStrict` (a miss returns null; not connected, error, LOADING or exhausted retries throw `CacheStoreUnavailableError`), used by `lookupBinding`/`lookupFinalized`. The interceptor maps an outage to **503 + Retry-After**; a real miss, another tenant or another user stays 404, and DELETE reads both records in parallel, so there is no existence oracle. The WS handshake closes **1013 `SESSION_STORE_UNAVAILABLE`**. The stream-ticket mint, consultation start {sessionIds} and grouped stream create also answer 503, and `listGroupMembers` no longer prunes unreadable members.
  - **RED:** interceptor + binding 9 failed; gateway 4401 instead of 1013; `getStrict is not a function`; the integration test against base gave NotFoundException.
  - **GREEN:** api related 1,582; streaming + common 988; applications related 15,450; Redis 6380 integration (`CLIENT KILL`) 2 passed; typecheck and eslint clean.
  - **SDKs:** vox already treats 503 as transient; vox-node has no fatal 404, but its default resume budget is ~4.5 s (3 × linear 500 ms) and ignores the served reconnectPolicy, so it is fixed in W8 E7 together with the missing OpenAPI 503 declarations.
- 2026-11-23: **W8 E7 merged** (`bd1d182a8`, `3b7ec290e`, merge `ba1344d02`), plus `f93c91eaa`.
  - **OpenAPI:** 503 + Retry-After documented on stream-session close, switch-to-fallback, switch-to-primary, grouped stream create and consultation start {sessionIds}, and broadened on refresh-ticket / auth stream-ticket; openapi and portal regenerated, all three checks green.
  - **vox-node resume** follows the served `reconnectPolicy` (maxAttempts, exponential base→max with jitter, nothing after resumeGraceMs); explicit options still win. The defaults come from the new shared `DEFAULT_STT_RECONNECT_POLICY` {5, 1 000, 15 000} in `@arcaai/types`, which the gateway descriptors use too. A default client goes from ~4.5 s of resume attempts (3 × linear 500 ms) to ~31 s.
  - **vox** fallbacks now use the same constant (cap 30 s → 15 s).
  - **RED:** `expected [500,1500,3000] to deeply equal [1000,3000,6000,9000]`.
  - **GREEN:** vox-node 1,056, types 367, vox 3,688; typecheck and lint clean. Four test harnesses pin `resumeDelayMs: 500` because their sleep double keys on 1 000 ms; that is a test-double clash, not a behaviour change.
- 2026-11-23: **E-19 FAIL** (lab `32f42d822`): finals lost under node loss (17 utterances / 14 sessions), Redis kill -9 (24 / 9) and at session start (drop2: 6 first utterances, 2 of 16 sessions never created), with the audio intact and 0 duplicates. Fix lanes W8 F1 (STT claim and re-decode), F2 (result durability under store loss) and F3 (session-start race, partial replay, finalize wait) are running in parallel. E-20 runs meanwhile; the owner approved the Qwen3.5-2B download in the lab session (UD-Q4_K_XL, 1.34 GB, sha256 0af96165…).
- 2026-11-23: **W8 F2 merged** (`de21237d4`, merge `478d1a805`), the fix for E-19's redis losses.
  - **Root cause:** the STT log has exactly 24 `Failed to publish result` lines between the Valkey kill and reload (+173.3…+185.2 s), matching each session's holes. `inference.py:1048-1056` swallowed the failed final XADD; the session loop counted the utterance done, and the next final's watermark (`AudioWatermark.advance`) moved past it, so neither the owner nor a takeover re-decoded it. Ruled out: AOF-tail loss of result entries, and the gateway cursor or seq.
  - **Fix (`ResultPublisher`, `redis_streams.py`):** a final is published at least once, in order; transient errors (connection, timeout, LOADING, READONLY) are held and retried with backoff 0.1→2 s, and partials are dropped while a final is held. A lost lease raises `SessionFencedError`, and the new owner replays from a watermark this final never advanced. Before each final and status, the publisher checks that its last 16 finals are still on the stream and re-sends any lost with an un-fsynced AOF tail.
  - **Tests:** RED `[0, 1, 4] == [0, 1, 2, 3, 4]`. GREEN: new file 7, STT related 1,983, mypy and ruff clean. One fencing test (`test_12`) flaked once and passed 5×.
  - **Cost:** one single-entry XRANGE per final. WAITAOF on results stays a follow-up (it needs the durability level exposed to STT).
- 2026-11-23: **W8 F1 merged** (`7bfaf93ed` STT, `22fdc6ca7` vLLM; merge `1dfbda371`), the fix for E-19's node and drop2 losses.
  - **Root cause:** the failure branch of `_start_inference_loop` (`session_manager.py`) and the tail path `_recover_inline_after_switch` logged `Background inference failed` and dropped the utterance's final. The failure was vLLM's 503 `serving_spec_unavailable`: `serving_spec_client._fetch` made one 5 s attempt to the gateway, with no retry and no fallback (F-bh).
  - **STT fix:** a transiently failed FINAL is re-decoded in the loop, in order with the watermark held, with backoff 0.5 s doubling to 5 s and a budget of min(30 s, the finalize drain). Each failed re-attempt still reports to the session's governed engine-switch policy (`record_failure`, auto-switch threshold), so a failing engine fails over under the tenant's own rules. A final that still fails publishes `status: degraded, reason: utterance_failed` with its `utterance_index`: an explicit error, never a silent hole.
  - **vLLM fix:** the serving-spec lookup retries a connect failure twice on a fresh connection (1 s connect timeout). On a fault it serves the same tenant's and slug's last good spec, up to 300 s past expiry, held 5 s; never another tenant's, never after a settled 404/409.
  - **Tests:** RED STT `[0, 2] == [0, 1, 2]`, vLLM `ServingSpecUnavailable … ConnectTimeout`. GREEN: STT 5,148 (one flaky `test_rnnoise_used_by_default`, untouched, passes 3/3 in isolation); vLLM 526; ruff and mypy clean. After merging with F2: STT streaming 1,321 and serving-spec 32 passed.
  - **Follow-ups:** `utterance_failed` is not yet in `ASR_RUNTIME_DEGRADED_REASONS` (`packages/types/src/asr-degradation.ts`). `ResultPublisher.publish` skips empty-text finals (`redis_streams.py:952`), a possible source of the 5 holes with no failure line; to be classified in the lab re-run.
- 2026-11-23: **W8 F3 merged** (`a6f8d4433`, merge `2af762f1f`).
  - **(a) drop2's 2 uncreated sessions:** gateway pod 5fbdj (lab-cpu-4) lost its network from 08:16:16 to about 08:16:58 (Redis ETIMEDOUT, a Prisma connect timeout) yet stayed Ready, so Traefik kept routing creates to it. That is a readiness gap, not a code bug in this lane; it goes to E-8 (partition) as a finding.
  - **(b) Partial-seq gap after a resume:** by design. `selectReplay` skips partials that a final superseded or that are older than `resumeMaxReplayAgeMs`. This is now documented in code and in `stt-socket-protocol.ts` (only `gap`/`resume_failed` mean lost text), and tests pin it in both SDKs.
  - **(c) finalize:**
    - Gateway bug fixed: on result-stream end, `closed` was sent while back-pressured finals were still queued, and `finalizeSession` then discarded them; queued finals now go first.
    - The gateway serves `ready.finalizeTimeoutMs` = `stt.streaming.inferenceDrainTimeoutS` × 1000 + 10 s (70 s default), derived from that setting rather than a new knob.
    - vox-node `finalize()` waits for it, survives a resume during finalize, and re-sends `stop`; vox `stopAndDrain()` uses it as its default ceiling.
  - **Tests:** RED gateway `expected -1 >= 0`; vox-node 3/6, vox 2/6. GREEN after the merge (with F1, F2, E6 and E7): vox-node 1,062, vox 3,694, api streaming + common 991, typecheck 17/17; the API smoke-boots (health 200).
- 2026-11-23: **E-20 partial (lab, Qwen3.5-2B on LM Studio, C=4, half streaming): stopped on a defect.**
  - **Clean runs:** base 40/40 complete; clientkill 45 complete + 4 resumed_complete (Last-Event-ID) + 4 explicit_error; netdrop10 48 complete; netdrop30 51 complete; gw 36 complete + 1 explicit_error. 0 silent truncation.
  - **DEFECT, a stream hangs when its PRODUCER text pod dies** (reproduced twice with raw SSE captures): killing the relaying pod gives `error UPSTREAM_STREAM_ERROR` + EOF, which is correct. Killing the OTHER pod (the producer) gives only keepalive pings forever, with the task stuck RUNNING.
  - **Fix: W8 F4 merged** (`2bd788805`, merge `5c70c0f50`). A producer lease `text:gen:producer:{id}` (TTL 8 s, refreshed every 2 s on its own timer, so independent of token cadence). An idle tail with the lease gone runs one Lua CAS that sets FAILED `producer_lost` and XADDs a terminal `error` frame `GENERATION_PRODUCER_LOST` (retryable), and the winner writes one `ProducerLost` attempt row. Pre-change pods write no record and are never failed (rolling-deploy safe).
  - **F4 tests:** RED 4 failed (the tail hung); GREEN 8 passed ×3; text unit + integration 3,071 passed; ruff clean.
  - **Caveats:** the error frame carries no usage; a producer that dies before its first refresh writes no attempt row; a lease lapsing during an ≥ 8 s Redis outage can let a live producer overwrite FAILED with COMPLETED; the gateway's behaviour for a client attached LIVE to a dead pod is to be verified in E-20 'node'.
  - **Also found:** the model-residency preview ignores a co-tenant vLLM on the same GPU (it said 'fits' at 81.6 % real use). Resume re-sends a `meta` preamble carrying the cursor id, which is harmless. Clients should take Last-Event-ID only from a completed event.
  - **Lab fix build:** cicd `41164fa2c` (E-19 F1–F3, E6, E7, F4).
- **2026-11-23 (lab build for the E-19 rerun and E-20, cicd `b8eb99e5d`, pipeline 1771).** Four builds were needed. Each failure is recorded here because it will recur.
  - **1768:** `python-dead-settings` failed on TASK-1188's unread `harness:Settings.atomic_fact_model_cache_dir` (fixed in `b24a04424`; env sample regenerated in `e94b4930d`).
  - **1769 (cicd `637c53afb`):** `generate-factory-check` and `generate-data-entity-check` failed with "Prisma model ProviderSpendCap has no factory/entity". The snapshot was cut while TASK-1188 lane 3a (schema) had merged and lane 3c (the domain trio) had not. Fix: re-cut `cicd` from the current dev-2.3 tree after running the generator checks locally.
  - **1770 (cicd `2bda23911`):** `build-python-base` failed twice on the same layer with `blob unknown to registry - sha256:29ae97…`. The registry layer cache `hope-python-base/cache` referenced a blob whose data was gone after the runner/registry cleanup, and a retry cannot fix it. The python service builds were skipped.
  - **Fix without a host change:** opt-in pipeline variable `BUILD_CACHE_SUFFIX` (`a5edfba28`; `.gitlab/ci/templates.yml`, `.gitlab/ci/build.yml`, documented in `docs/operations/ci-cd-variables/README.md`). It is empty by default, so behaviour is unchanged. Pushing with `-o ci.variable=BUILD_CACHE_SUFFIX=-r2` moves every build to a fresh `<svc>/cache-r2` repo. Pipeline 1771 then built green: the fresh cache cost about 15 min once (stt, nlp-gpu), and all 13 images synced (job 35137).
  - **Side effect:** the old `<svc>/cache` repos are now unused but still hold their space. Proxmox `local-lvm` grew about 39 GB to 87.70 %, close to the lab's 87.95 % watchdog. Deleting them needs the owner's word.
  - **Gates before the push:** API smoke-boot 200, and openapi-coverage, api-portal, vox-node and the three generate checks all reported no drift locally.
- **2026-11-23 (lab upgrade step: TASK-1188 engine backfill).** After `sha-b8eb99e5` was deployed, every self-hosted model was refused with `ENGINE_NOT_REGISTERED`, and E-19 r2 base started 0 of 16 sessions.
  - **Cause:** migration `20261123180000_task_1188_inference_engine` creates an empty `core.InferenceEngine` table. Seed 17a fills it only on a never-seeded database, and `hope-db-migrate` runs with `RUN_SEED=none`.
  - **Lab fix:** the lab ran TASK-1188's idempotent `docs/implementation/TASK-1188-Model-Platform-Scope/sql/3g-built-in-engines-backfill.sql`. It inserted 2 connections and 6 engines and linked 24 models; both lab models resolved (one STT session, 189/189 frames acked; one Qwen stream completed). Recorded in lab commit `8a722db80`, and E-19 r2 restarted at 12:55.
  - **Deployment consequence (C-10):** dev will break the same way unless the backfill runs right after the migrate. Also found: the operator path is closed, because `POST /admin/inference-engines` rejects the seeded `87000000-…` connection ids with "connectionId must be a UUID". Both are filed in the hub as item `task-1188-engine-upgrade-backfill-and-uuid`.
  - **Other follow-ups filed (hub):** `task-1184-fu-waitaof-on-results`, `task-1184-fu-empty-text-finals`, `task-1184-fu-residency-preview-co-tenant`.
  - **Deployment docs (w8c `177dfb6`):** they now describe five Ingresses plus two IngressRoutes, and the EKS guide says the four Traefik objects must be deleted.
- **2026-11-23 (E-19 rerun on the fix build: PASS).** E-19 r2 on `sha-b8eb99e5` (lab `2ea11986e`): base, node, redis, drop2 and drop10, 16 sessions each, had 0 `utteranceIndex` holes (before the fixes: 17 for node, 24 for redis, 6 for drop2).
  - No `utterance_failed` fallback was needed, 0 messages arrived after `finalize()`, finalize took 5.0–5.8 s, and audio was intact.
  - **Residuals, filed in the hub:** ticket refresh returns 500 `INTERNAL.UNEXPECTED` during a Redis kill, where it should be 503 (`task-1184-fu-refresh-500-on-store-outage`); 2 partials were not replayed after a resume in drop10 (`task-1184-fu-partial-replay-after-resume`).
  - **Reporting:** the report's E-19 row is PASS, the guide's `PENDING: E-19` is resolved into §4 ("Client transcript integrity"), and the lab recorded the upgrade step it needed first.
  - **Lab stopped after the chain:** `local-lvm` reached 88.53 %. The unpin rescheduled an STT pod onto lab-cpu-1, which pulled `stt-ml-runtime` (+17 GB). E-20 waits for the owner's decision on reclaiming that space and on deleting the r2 SILO recordings (755 MiB).
- **2026-11-23 (stage-③ gate, local, dev-2.3 at `c97cc5d7e`/`f3fcdd1a3`).**
  - **TS:** ran `pnpm exec dotenv -e .env.test -- pnpm turbo run build lint typecheck test --filter='...[60ca66e82]' --continue`, with this result:
    ```
    Tasks:    79 successful, 80 total
    Failed:   @arcaai/admin-console#test
    ```
    The 8 failures are TASK-1180 logging tests (`instrumentation.test.ts`, `logger.test.ts`, `hope-proxy.logging.task1180.test.ts`, `route.logging.task1180.test.ts`). They fail only because the local `.env.test` sets `LOG_LEVEL=error`; the same 4 files run without it give `Test Files 4 passed (4) / Tests 20 passed (20)`, and CI loads no env file. This is not a TASK-1184 change. It is filed in the hub as `task-1180-logging-tests-pin-level`.
  - **Python:**
    - `pnpm stt:test`: `5461 passed, 23 skipped, 10 warnings in 91.22s`.
    - `pnpm text:test`: `3071 passed, 4 skipped, 16 deselected, 28 warnings in 71.47s`.
  - **Generated-artifact checks (on `b8eb99e5d`):** openapi-coverage OK; api-portal, vox-node codegen, generate-factory, generate-data-entity and generate-data-model all show no drift.
  - **API e2e, affected specs.** The test DB was reset first (`pnpm test:db:reset`), then the specs ran with `RESET_DB=false npx dotenv -e .env.test -- npx playwright test --no-deps <specs>`. The specs were stream-ticket-scopes, streaming-backpressure-recovery, streaming-resume-after-drop, streaming-ticket-refresh, stt-session-cross-tenant, stt-fallback-cross-tenant and stt-capture-group-cross-tenant. Result: `14 passed (3.5s)`, `22 skipped`. The skipped tests need a live STT streaming stack, which this machine does not run; CI's `test-api-e2e` and the lab cover them.
    Trap: without `--no-deps`, a spec in `api-exclusive-tests` pulls in the whole `api-tests` project, because of that project's `dependencies`. The full suite then runs against an un-reset DB (on 2026-11-23 that gave 74 failures, which were state pollution, not regressions).
- **2026-11-23 (W8 F5 + F6 merged, OD-W7-44).** Both fixes address E-20 node2b.
  - **F5 (merge `1eaf36286`, commit `57066b261`):** each text pod sweeps the producer index every lease TTL (8 s) and drives each generation whose lease is gone through the same `fail_if_producer_lost` CAS. A generation enters the index (ZSET `text:gen:producers`, single-key commands only) with `ZADD NX` on each lease refresh, and its producer removes it on exit. The winner's attempt row and metrics moved into `close_lost_producer`, which the reader tail and the sweep share. An older pod never writes the index, so its tasks are never swept. A sweep failure is logged and the loop continues.
    - **Bound:** a task with no reader is failed within about 16 s (sweep interval 8 s + lease TTL 8 s).
    - **Tests:** RED 1 failed, then GREEN 18 passed; full text suite 3,081 passed; ruff clean.
  - **F6 (merge `068dd5e1f`, commit `0e291c06c`):** the gateway's text SSE relay re-arms an idle timer on every upstream byte (never on its own heartbeat). After `textStreaming.upstreamIdleTimeoutMs` of silence it writes the terminal `UPSTREAM_STREAM_ERROR` frame, ends the response and destroys its own upstream subscription; it never calls the cancel route. The setting is global-kv, SYSTEM, open-to-default, default 45000, bounds 20000–300000.
    - **Tests:** RED 5 failed, then GREEN 9 passed; descriptor tests 4 passed.
  - **Gates after the merge:**
    - `@arcaai/applications` build: exit 0.
    - api typecheck: exit 0.
    - `vitest related` in api: 233 passed. In applications: 15,261 passed.
    - text: 3,081 passed; ruff clean.
    - API smoke-boot: 200 in 21 s.
    - openapi, portal and vox-node checks: no drift.
  - **Lab build:** cicd `3ff006ea3`, pushed with SKIP_TESTS and `BUILD_CACHE_SUFFIX=-r2`. Next, the node2b rerun against the OD-W7-44 acceptance.
- **2026-11-23 (E-20 PASS on the fix build; E-5 v2 partial).**
  - **E-20 node2b rerun** on `sha-3ff006ea` (partial pin: api+text with W8 F5/F6; lab `266761ed0`) passed every OD-W7-44 check:
    - readers: 8/8 ended with `GENERATION_PRODUCER_LOST` by stop+45.9 s (bound 56 s);
    - tasks: 4/4 failed/producer_lost by stop+11.4 s (bound 19 s);
    - attempt rows: exactly 1 each;
    - no stall.
    The report's E-20 row is PASS, and the guide's `PENDING: E-20` is resolved into §4 "Client text-generation integrity".
  - **E-5 v2** (lab `93e2d460d`):
    - **n20 PASS:** 0 of 165,025 frames lost, 0 lost finals, every close resumed.
    - **n50 invalid:** a test-caused Valkey OOM. It showed POST 500 on a full store (follow-up `task-1184-fu-store-oom-500`).
    - **#90 not exercised:** the throttle answered every POST with 429.
    - **Redo:** n50 with trimming on, and a POST driver paced under the throttle.
  - **New follow-up:** `task-1184-fu-text-ondemand-load-cuda1` (text's on-demand LM Studio load asked for cuda:1 on a 1-GPU host).
- **2026-11-23 (E-5 PASS, v3; lab `0b39a9091`).**
  - **n50:** with production trim, 5 gateway rollouts: 412,555/412,555 frames acked, 7,862 finals with 0 holes, 331 closes all resumed, Valkey peak 87 MB.
  - **#90:** SIGKILL mid-POST gave 502, no row and no Traefik retry; 0 duplicates in 476 rows. A forced pod delete drains instead, so it is not a valid #90 test.
  - **Recorded:** the report row is PASS and the guide's `PENDING: E-5` is resolved (§2(b) verify line and §4 drain row).
  - **Cleanup on the owner's word in the lab session:** the E-5 v2 SILO sessions are deleted (2.26 GiB); soft-deleting the e5_* test rows through the API is in progress.
- **2026-11-24 (E-10 PASS; lab `14af047e4`).**
  - **Fleet cap 10, N=12:** 10 admitted, 2 refused with 429 + Retry-After 5 + `STT_CAPACITY_EXCEEDED`; admitted latency unchanged.
  - **Tenant cap 6, N=8:** 6 admitted, 2 refused, same response with scope tenant.
  - **Recorded:** the report row is PASS and the guide's `PENDING: E-10` is resolved (§4 "Over capacity").
  - **Open, recorded in the guide:** vox-node never retries a refused create.
  - **Found in passing:** the gateway readiness probe `/api/v1/health/ready` checks only the shutdown flag (`health.controller.ts:101`), so a gateway with no Redis stays Ready (the E-19 `5fbdj` case); E-8 measures it.
  - **Dev-2.3 pushed on the owner's word** (GitLab `f03660270`, pipeline 1773, no test stage per the 2026-10-30 dev-2.3 rule): all images built. promote-dev commits the pins; Argo dev auto-sync is off until devstop-restore.
- **2026-11-24 (C-10 staged).** Pipeline 1773 (dev-2.3 `f03660270`) built every image and passed every scan. promote-dev committed the dev pins (deployment `6c30517`, "promote(dev): dev-f0366027"). `verify-dev` failed after 900 s as expected: `api.taphuynh.dev` never answered, because dev is in devstop (VM 200's GPUs are with the lab, and Argo dev auto-sync is off).
  - **Rollout:** happens at devstop-restore. GPUs go back to VM 200, then Argo auto-sync is re-enabled; it syncs `6c30517`, and the hope-db-migrate PreSync applies the TASK-1184/1188 migrations, including the engine backfill.
  - **Then:** re-run verify-dev, and smoke one STT session and one text call on dev.
- **2026-11-24 (W8 F7 merged, OD-W7-45).** Merge `b3b46e68d` on dev-2.3 (lane commit `7b215fc21`, orchestrator follow-up `9cd213ba4`).
  - **Command timeout:** the `command` Redis role gets `commandTimeout` 2.5 s (`redis-client.factory.ts` `COMMAND_TIMEOUT_MS`); blocking-reader, pubsub, bullmq and audio-writer do not. `WAITAOF`, which runs on a `command` connection, arms its own deadline (`timeoutMs + 2.5 s`, `redis-waitaof.ts`).
  - **Dead link:** a timed-out command on the cache (strict OR fail-soft read, or the PING) marks the cache disconnected and drops the socket so ioredis reconnects (`redis-cache.service.ts` `recycleDeadLink`). Strict reads raise `CacheStoreUnavailableError('command_timeout')`, mapped to the existing 503 + Retry-After and WS 1013.
  - **Readiness:** `RedisReadinessMonitor` (`apps/api/src/modules/health/`) PINGs every 1 s with a 1 s deadline; 3 failures in a row → `/health/ready` 503 "Redis is unreachable"; the first success → ready. Liveness, startup and `/health` unchanged; no Redis configured → no probing.
  - **Orchestrator follow-up (review):** the lane left one gap: the FIRST handshake of a partition could still close 4401, because the fail-soft ticket GET timed out, answered `null` and nothing recycled the link. Fixed: every fail-soft cache method recycles on a timeout, and the STT handshake re-checks `isStoreAvailable()` after a null consume → 1013 `TICKET_STORE_UNAVAILABLE` (the GET never ran server-side, so the ticket survives). RED → GREEN for both (`stt-ws.gateway.ticket-store.task1184.test.ts` 1 failed → 5 passed; `redis-cache.command-timeout.task1184.test.ts` 1 failed → 10 passed).
  - **Open (not E-8 scope):** the TTS and workflow WS gateways and the ticket guard have no store pre-check at all (4401 on a store outage), as before F7.
  - **Next:** api-only lab build, then the E-8 rerun at 2 and 5 min against the OD-W7-45 acceptance.
- **2026-11-24 (E-9 finding, deployment fix).** E-9 phase 0 on the lab: the shipped gateway ScaledObject scaled hope-api to its max of 4 with zero load. Its memory trigger is Utilization 80 % of the REQUEST (512Mi in base) and an idle gateway uses ~555Mi (108 %). Fixed in the deployment repo (worktree `hope-v2-deployment-task-1184-w8c`, `f6a20fb`): the realtime-autoscaling gateway component sets the hope-api memory request to 1Gi (limit 2Gi unchanged), so idle is ~54 % and the trigger fires at ~820Mi. Profile M renders 1Gi, `check-autoscaling.py` passes, deployment tests 28 passed. The lab validates it at idle after the E-9 ramp. Also found: the lab cluster lacked `keda/platform-rbac` (OD-W7-36b), so keda-operator had restarted 582 times; lab-only (Profile S install), applied.
- **2026-11-24 (W8 F8 merged, OD-W7-46).** Merge `5eb5500a8` on dev-2.3 (lane commits `4650726da` api, `038217e93` browser SDK, `bcb0fb334` vox-node) + changeset `0da9ddbaf` (`@arcaai/vox`, `@arcaai/vox-node` minor).
  - **Gateway:** `redeemStreamTicket()` (`apps/api/src/modules/auth/stream-ticket.service.ts`) checks the ticket store before the consume (the ticket survives) and after a null consume; the retry hint is the governed `sttStreaming.audioShedRetryAfterMs` (floor 1 s). TTS and workflow-run sockets close 1013 `{code:'TICKET_STORE_UNAVAILABLE',retryAfterSeconds}`; `JwtAuthGuard.handleTicketAuth` answers 503 and writes `Retry-After` itself (guards run before `ExceptionInterceptor`; tested on the wire through a real Nest app). Store up + unknown ticket stays 4401 / 401.
  - **SDKs:** browser `useTtsStream` and `WorkflowRunSocketClient`, and vox-node's workflow socket lane, retry on that 1013 / a 503 mint with a fresh ticket: hint as floor plus jitter, else exponential from 1 s capped at 15 s, 5 retries reset by a frame; the workflow socket resumes from its cursor. 4401 / 401 stay terminal. EventSource-based SSE clients cannot read the 503 and already re-mint on any error (unchanged).
  - **Gate ② after merge:** api `Test Files 79 passed | 2 skipped`, `Tests 763 passed | 4 skipped`; agentic-sdk-v2 `15 / 134 passed`; vox-node `39 / 495 passed`; typecheck clean ×3; eslint 0 errors.
  - **Follow-up filed:** a 4401 close ends the workflow socket clients silently (pre-existing), hub `task-1184-fu-workflow-socket-silent-4401`.
- **2026-11-24 (E-9 r2 FAULT + fixes).** r2 (lab `e90e87c4f`): Valkey OOM at the 100-session peak on real ASR above its ~64-stream knee with the fleet cap unset; 35/100 sessions lost audio (175 867 frames); 0 duplicate finals in 47 309; all 18 drain closes (1012) on 4→3 and 3→2 with live sessions resumed on a peer in 0.04–0.47 s. Two defects:
  - **`/metrics` throttled:** the gateway answered its own Prometheus scrapes 429 (`default` tier, 150/60 s) for 16 min; KEDA lost both Prometheus triggers and its fallback held the count. Fixed `d3ca3db34`: `PrometheusController.index` gets `@SkipThrottle()` in `bootstrap/third-party-public-routes.ts` (the kubelet probes' rule). RED `Tests 1 failed | 1 passed` → `2 passed`; `vitest related` 15 files / 241 passed; typecheck clean; eslint 0 errors.
  - **No store-memory guard:** owner OD-W7-47, W8 F9 (memory-based admission + alert).
  - Guide: the fleet cap row now says it is required, never 0, with the r2 numbers (`577e7943f`). Next: F7/F8/F9 api build, E-8 reruns, then E-9 r3 on the synthetic STT engine.
- **2026-11-24 (E-8 rerun d120 on `sha-36b3fd0f` FAIL → fix).** Lab, probe 5 s × 2: the victim reported not-ready at +5.9 s and left the EndpointSlice at +10.2–13.0 s (before F7 it never left); all 10 shed sessions closed 1013 and resumed (+8.0–16.7 s); 6/6 mid-window creates completed, 0 timeouts (r1: 3/6). **But 5 of the 10 resumed sessions lost ~2.8 min of audio each (10 416 frames):** at grace expiry the partitioned victim's ownership check (`store.remove`) failed fast — F7's 2.5 s command timeout, where before F7 it hung until the heal and then fenced out — and `expireGrace` treated "cannot tell" as "finalize", ending upstream sessions the clients had already resumed on the healthy pod. F7 turned a hang into a destructive default.
  - **Fix `e5ae92cfa`:** `expireGrace` (`stt-ws.gateway.ts`) never finalizes on an unanswerable check: it keeps the session and re-checks every `GRACE_EXPIRY_RECHECK_MS` (5 s, protocol constant); finalize only on a positive "still ours", hand over on "not ours"; a drain meanwhile releases it. RED `Tests 2 failed | 9 passed` → `11 passed`; `vitest related` 35 files / 363 passed; typecheck clean; eslint 0 errors. Audit of every other finalize path: all are positive signals (explicit close, supersede, capture `lost`, pod-local shutdown); capture-lease renew errors already read as `unavailable`.
  - **Readiness timing:** probe 5 s × 2 added up to ~10 s on top of the app's debounce. Deployment `4f53c76`: hope-api readinessProbe 2 s × 1 (the app debounces). Lab d300 runs on 2 × 1; then a fix build and a clean d120 + d300 pair.
- **2026-11-24 (E-8 PASS, r3).** Lab `38536e8e2` on `sha-54856e4a` (F7 + F8 + F9 + `/metrics` + `e5ae92cfa`), probe 2 s × 1: 2-min and 5-min partitions of one gateway, 20 live + 6 mid-window sessions each — **0 frames unacked**, 10/10 shed sessions resumed, 6/6 mid-window creates, 0 × 4401, 0 × 429 `store_memory`; the victim left the EndpointSlice by +6.6 / +5.5 s (≈ 4.2 s after Chaos Mesh injection) and returned on heal; at grace expiry it logged "not finalizing, re-checking" and handed over on heal. Report row and guide §4 updated, `PENDING: E-8` resolved (`82f91a485`). OD-W7-45 met.
  - **Residual fixed `9732873c8`:** after the 2-min heal the hand-over came 96 s after readiness recovered: the session-state store's own `command` connection waited out TCP retransmit backoff on a socket nothing recycled (only the cache recycled itself). `installDeadLinkRecycle` in `redis-client.factory.ts` now drops the socket on a command timeout for EVERY `command`-role client (once, while `ready`; the caller still gets the rejection). RED `TypeError: installDeadLinkRecycle is not a function` → `23 passed`; applications `vitest related` 1 231 files / 16 178 passed; api streaming + health 92 files / 937 passed; typecheck clean. Goes into the next lab build.
  - **E-16 input:** in r3 no log of the victim on lab-cpu-1 reached Loki (alloy-logs pod Running, no warnings); victims on lab-cpu-2/4 shipped fine in r2.
- **2026-11-24 (E-9 r3 defects → fixes).** r3 (synthetic STT, 1Gi request): 100/100 sessions, 0 gaps, 0 duplicate finals; 2→3→4 and 4→3 (34 × 1012, all resumed in 0.04–0.54 s); **3→2 never happened**. Write-up and r3b validation pending from the lab.
  - **Scale-down blocked by idle memory:** idle gateways hold ~575Mi = 56 % of 1Gi; the HPA removes a pod only below 80 % × (n−1)/n = 53 % for 3→2, so 3 pods never reach `minReplicaCount` 2. Deployment `f811949`: hope-api memory request 1536Mi in the gateway KEDA component (idle ~37 %; 3→2 allowed to ~820Mi a pod; the trigger still adds a pod at ~1.2Gi under the 2Gi limit). Lab r3b validates it.
  - **Recordings lost silently:** the lab's object store filled (`XMinioStorageFull`) and ~450 chunk uploads failed with only a "non-fatal" log line. New counter `stt_streaming_recording_upload_failures_total{artifact}` (`apps/stt/src/stt/core/metrics.py`, all six labels exported at 0) at every streaming upload failure site in `session_manager.py`; RED 4 failed → GREEN 6 passed (`tests/unit/streaming/test_task1184_recording_upload_failures.py`); related STT streaming suites 1472 passed; ruff, black, mypy clean. Deployment `cff39bd`: `SttRecordingsLost` (page, finalize-time artefacts, not retried) and `SttRecordingChunkUploadsFailing` (ticket, snapshot chunks failing 10 min); `promtool test rules alert-rules.test.yml` SUCCESS; on-call and alerting docs updated.
- 2026-11-24: E-9 STT on real ASR (lab `13a57b65d`, OD-W7-48). Scale-up PASS (2→4); 48/48 sessions, 0 gaps, 0 duplicate finals. Drain under live sessions NOT TESTED: the `max` p95 `Value` latency trigger pinned the pool at 4 for the whole load, so both scale-downs ran at 0 sessions.
  - Fix (orchestrator decision, the lab's proposal): latency steps the pool up only (N+1 over the bar, else 0) and slots decide scale-down; `check-autoscaling.py` accepts that form with 7 new fixtures (deployment `4794699`, RED 4 failed → GREEN; promtool check of the query).
  - Guide §(c) 6 and §(d) 6, failover table (kube-vip also moves the ingress VIP), follow-ups (vLLM pool balancing, kube-vip lease-loss alert). Marker narrowed to `PENDING: E-9 STT drain`.
- 2026-11-25: E-9 STT drain re-test PASS (lab `6b8754237`): on the step-up trigger slots drove 4→3 with 16 sessions live; 5 hand-offs, no client close, 0 gaps, 0 duplicate finals. Only one drain under load (the 88 % local-lvm stop rule fired during CI pipeline 1782); orchestrator decision: no re-run, r3 covered repeated drains on the synthetic engine. The rate() p95 added a pod at 0 sessions after the stop: gate on live sessions (deployment `3329635`, checker requires it, 2 new fixtures, promtool-checked). `PENDING: E-9 STT drain` removed.
- 2026-11-25: E-17 BullMQ half PASS 4/4 (lab `5d8e5fcbb`, `d0e6b1c34`): 15,296 writes, one audit row each, across a gateway kill, gateway 2→3→2, a checkpoint-worker kill and a Valkey kill.
  - Defect fixed: the Valkey kill sent 12 creates per run to the client as 500 `INTERNAL.UNEXPECTED` (ioredis "Command timed out" ×8, `MaxRetriesPerRequestError` ×4, no errno). `downstream-error.ts` now classifies ioredis timeouts, retry exhaustion, a closed connection and OOM / LOADING / MASTERDOWN / CLUSTERDOWN / TRYAGAIN replies as a store outage (503 + Retry-After); `AllExceptionsFilter` applies the same mapping to errors thrown before the interceptor (rate-limiter guard). RED 5 → GREEN (`downstream-error.test.ts`), guard path RED 1 → GREEN (`request-failure-pipeline.test.ts`); `vitest related` 169 files / 2,209 tests passed; api typecheck and lint clean. Covers hub follow-ups `task-1184-fu-store-oom-500` and `task-1184-fu-refresh-500-on-store-outage`; lab re-check on the next Valkey-kill run.
- 2026-11-25: E-17 T blocked at T0 (lab `13f70a703`): two defects, both fixed on dev-2.3.
  - Every gateway-created batch job failed ResolvedAsrSpec validation in apps/stt: the base `Repository.create` null-scrub (`removeNullValues`) recursed into the JSONB `resolvedSpec` and dropped required-but-nullable keys (`models.*.localPath`/`checksum`, `instruction.initialPrompt`). Fix: opt-in `verbatimJsonColumns`, `TranscriptionJobRepository` keeps `resolvedSpec` verbatim (merge `8e8bc03bf`, `0c711932f`); contract test stores every fixture spec and reads it back identical (RED 9 → GREEN 19; related 229 files / 2,130 tests; STT parity 28 passed). Rows stored before the fix keep the stripped spec.
  - A failed Temporal batch workflow left its job QUEUED: the job body failed before its claim and the workflow had no failure handling. Fix: the workflow reports any terminal failure via `report_batch_job_failed` → `/internal/stt/jobs/{id}/fail` behind `workflow.patched("stt-batch-report-job-failed-v1")`, with v1/v2 failed-history replay fixtures; `fail_job` treats a state-machine refusal as terminal, so the report is once-only (merge `8a0f7a790`, `7dff731d4`; RED 12 → GREEN; 91 passed after merge; ruff, mypy clean). Open: the same pre-claim hole on the Dramatiq path (hub `task-1184-fu-dramatiq-preclaim-fail`); server-side terminate/run-timeout still rely on the reaper.
  - Lab re-run of E-17 T needs a new image build.
- 2026-11-25: E-17 re-run on lab build `sha-6dee185f` (pipeline 1784; lab `04508d59e`, merged `e80d2fc66`). T0, T1, T3 PASS (40 jobs, 39 COMPLETED exactly once, 0 duplicates); T2 not exercised; Valkey store-outage re-check of `51402c40e` PASS (0 × 500, 503 + `Retry-After: 5`). Owner chose option (a) for T2: lab-only `stt.workers.concurrency` 4 → 1, restored.
  - Defect: a batch result past ~25 min of dense speech got 413 on `PATCH /internal/stt/jobs/:id/complete` (Express's 100 kB default) and the job FAILED. Fix `8cd22f200`: `applyInternalBodyLimits` gives that route alone 2 MB; tests in `internal-body-limit.test.ts` (RED 413 → GREEN). Lab check pending.
  - Defect: batch punctuation skipped. The batch worker manifest lacked `HF_MODULES_CACHE=/tmp/hf-modules` (Cadence-Fast `trust_remote_code` cannot write to the read-only bucket mount). Fix in deployment `task-1184-w8c` `e85e194`, ships with C-10. Lab check pending.
  - T2 gap: KEDA needs a per-target Role on `deployments/scale` and a NetworkPolicy to `hope-temporal:7233`; with both (lab-only, removed) the KEDA Temporal scaler still read 0 under a backlog of 1–3. Follow-up: a Prometheus trigger on Temporal's backlog, then re-run T2. Also filed: delete the decode checkpoint of a FAILED job.
- 2026-11-25: E-7 CPU half PASS on `sha-6dee185f` (lab `210f813e7`, merged `33603f36e`): lab-cpu-4 power-off under 48 live sessions, 24/24 resumed on 1 attempt (p95 22.0 s), 0 of 108,053 acked lost, 0 duplicate finals. Finding: single-replica qdrant (~105 s) and mlflow (~134 s) are down until the node returns; filed. Realtime punctuation again stood down under load (0.4 s timeout, 24 sessions per pod), already tracked.
- 2026-11-25: Correction (lab `f69034783`): the E-7 CPU run used the synthetic ASR engine (`STT_SYNTHETIC_ASR` left on `hope-stt` by the E-9 chains; vLLM served 0 requests). Session failover results stand; the STT→vLLM path during a node loss is not covered. Real-ASR repeat queued after W9; the lab now checks the engine before each run.
- 2026-11-25: W9 STT retained memory on real ASR (lab `5930182a3`, merged `e645ed32b`): a stable plateau, not a leak (2.47 GB peak, 2.23 GB for the full 60 min idle, no growth across 3 loads); the guide now sizes STT for the plateau. New finding: an STT pod on a CPU-contended node restarted 3 times under load with graceful exits, likely liveness (not proven); clients saw nothing. Filed.
- 2026-11-25: Fix check `9732873c8` (post-heal hand-over) PASS in lab E-8 r4 on real ASR (lab `1e2a90b72`, merged): hand-over 6.8 s after the heal (r3: 101 s); all r3 guarantees unchanged.
- 2026-11-25: Fix check `3329635` (STT latency trigger live-session gate), lab e9g2 on real ASR (lab `d66f92a83`, merged): INCONCLUSIVE, no regression. Normal session ends are staggered, so p95 fell under the bar while sessions were still live and the gate was never exercised (0 of 188 samples with live = 0 and the ungated query above 0); after the stop, replicas went 4 → 3 → 2 and never up. The first attempt (e9g) ran on synthetic ASR and is void. A repeat that kills the load client at full load is queued after the E-7 CPU repeat.
- 2026-11-25: Fix `3329635` (STT latency trigger live-session gate) lab-checked at the metric level in e9g3 (abrupt stop at full load; lab `27d224ae6`, merged): ungated 5 vs gated 0 for 90 s at 0 live, spec never rose. New finding filed: after an STT lease loss the fenced sessions keep working but drop out of `hope:inference_replica_active` (48→42), so the slots trigger under-counts.
- 2026-11-25: E-7 CPU half on REAL ASR PASS (e7r2, lab `a31382a71`, merged): 0 of 108,050 acked lost, 0 duplicate finals, STT→vLLM clean through the node loss (0 serving_spec_unavailable). Lab finding: lab-cpu-4 has recurring guest soft lockups (78 in one boot, CPU stuck 22–54 s) that line up with W9's STT restarts, the e7r abort and likely e9g3's lease loss; host-side investigation needs the owner.
- 2026-11-25: lab-cpu-4 soft lockups diagnosed, read-only (owner approved the investigation; lab `781c82677`, `results/LAB-lab-cpu-4-soft-lockups.md`): host memory, not HOPE. THP `defrag=madvise` makes QEMU compact synchronously on first touch, on an overcommitted host (≈264 GiB VM RAM on 251 GiB, swap full, node 1 with 0 order ≥ 9 blocks; compact_stall 601,875, 77 % failed). lab-cpu-4 is the VM we power-cycle, so it keeps re-faulting its RAM (55 of 78 lockups in `clear_page_erms`). Proposed host fix (owner's word needed): THP defrag `defer`. Close-out note: VM 200 needs 64 GiB pinned; free host RAM first (stop lab VMs and check buddyinfo) before devstop-restore.
- 2026-11-25: E-2 above 150 streams (E-2b, lab `2f194059e`, merged): per-gateway-pod knee between 150 and 200 streams; 0 sessions or frames lost at 200 and 300; the event loop (1.03–1.16 cores) is the bound and session create is the first user-visible failure (p95 8.8–15 s at 300, 17 timeouts + 2 × HTTP 500 of 300). Guide: ≤ 120 per pod, never above 150; plan a Redis split before ~300 streams per estate (estimate). D-9 stands. Follow-ups: the 500s on create under overload; measure the Valkey ceiling with several gateways.
- 2026-11-25: E-2b's 2 create 500s were pg-pool connect timeouts (`timeout exceeded when trying to connect`, lab `15e5e9704`), not Redis. Fix `353568132`: `downstream-error.ts` classifies the Postgres pool outage messages (whole-message match) as transport → 503 + Retry-After; tests RED (500) → GREEN; `vitest related` 169 files / 2,217 tests, lint and typecheck green. Lab check pending. Root load: two per-session periodic `transcriptionJobs.findAll` pollers in the gateway (transcript mirror every 5 s; capture-lease renew for unbound sessions); filed to bound.
- 2026-11-25: E-2c Valkey ceiling with 2–3 gateways (lab `b642db472`, merged): with gateways ≤ 150 streams each, Valkey's `limits.cpu: 1` is the bound from ~300 streams (main thread 0.77–0.80 core, CFS-throttled 26–34 %; XADD p99 1.6–2.4 s on every pod; 0 lost at 300). The 400 run ended when all 3 synthetic STT pods were OOM-killed at 4 GiB (~133 sessions each) and Valkey filled 316 → 506 MB in ~15 s (298 XADDs rejected). Guide: Valkey ≥ 2 CPU or io-threads before ~300 streams, throttling alert, `maxmemory` sizing per stream plus consumer-outage budget, higher AOF rewrite min-size, STT memory per session. E-2d (CPU 2 / io-threads) proposed, needs the owner's word. 12,165 test recordings (~23.2 GiB) deleted under the standing rule.
- 2026-11-26: E-11 (S → M migration) Vault window and commit A (lab `58b442578`, merged; deployment `236eb09`, `3bb1b44`, `7432b11`, `06d6eb7`). Fresh backup verified (11,474 files) with an identical off-cluster copy. Vault window 1 failed and was rolled back by the runbook (170 s down; fingerprint identical): `vault operator migrate` writes a lock into its read-only source → the Job now migrates a copy. Window 2: 267 s down, Shamir → transit seal, 3 Raft voters, fingerprint identical, a restarted voter auto-unseals in 37 s. `unseal -migrate` needs a JSON body (runbook §4.3). Commit A applied as a 29-object delta: CNPG replica streaming (lag 0), silo-ha 4/4, Temporal 4 roles × 2 at 512 shards (worker probes moved off gRPC). Commit A defects fixed before applying: CNPG image needs a tag, and the lab overlay would have flipped every client to an empty Sentinel set and deleted the live Redis. Next: Postgres cutover (commit B).
- 2026-11-26: E-11 Postgres cutover DONE (lab `9b0d2f113`, merged; deployment `10205b8`, `cce4278`): CNPG hope-pg 3/3 with ANY 1 quorum; 225 tables / 216,520 rows, combined order-independent md5 identical between S (writers stopped) and the M primary; replay diff 0; first Barman backup 61 s, archiving on. **Write outage 16 min 10 s against the < 5 min target**: ~9 min of CNPG's post-promotion restart blocked by missing pg_rewind grants, plus 5 min 22 s first read as a writer drain and later withdrawn (the lab's wait loop counted an old Completed mlflow pod; the writers were gone in seconds). ~7 min with the fixes. Owner approved the `streaming_replica` role on S and its 4 pg_rewind grants. Runbook defects 4–9 fixed (streaming_replica + grants on the OLD server, wait-and-re-resolve the primary after promotion, `backups.postgresql.cnpg.io` not Longhorn's `backup`, no `create job --from=job/`). S PVC kept. Next: MinIO.
- 2026-11-26: E-11 MinIO cutover DONE (lab `0b4ed0c84`, merged; deployment `a9bb0d4`): `hope-minio` now serves the 4-drive EC:2 hope-silo-ha. Online pass 6 min for 25 GiB / 15 buckets; strict pass in the freeze 29 s, 15/15 buckets 0 differ; TLS-verified roundtrip over 15 buckets / 13,709 objects; CNPG WAL archiving to the new store, no failures. **Freeze 12 min 9 s against the < 10 min target**, of which ~2.5 min was real work and 8 min 54 s the same Completed-pod wait-loop artefact. The lab's first strict start still had STRICT false and was stopped before pass 2 or any switch; the gate now requires pass OK + 15 buckets + 0 differ. Runbook defects 10–12 fixed (no grep in the silo image; stt-batch-temporal missing from the freeze list; skip Completed pods in the writer wait). Old silo at 0 with its volume kept. Not run: full app smoke (upload, playback, MLflow artefact). Next: Valkey.
- 2026-11-26: **E-11 DONE: all four stores on Profile M** (lab `12908603d`, `cf6ac4b82`, `eaa77b73a`, `3f95a6010`, merged). Valkey window 1 rolled back: the chart's Sentinels disable `default` and the W1 spec sent no username → fix `da0f6ec30` (`REDIS_SENTINEL_USERNAME`, TS + Python, RED → GREEN; `vitest related` 1,902 files / 23,528 tests; py-env 158) + deployment `a62c235`; lab build `sha-e8ca4e26` (pipeline 1785). Window 2 aborted at the key gate (leftovers from window 1). Window 3: 13,476 long-lived keys identical, 14 clients Ready in 71 s, 2 min 6 s outage, durability `replica`. Defect 13: the vLLM pools render outside the redis-ha component and lacked `REDIS_SENTINEL_PASS` / egress 26379 (deployment `04a5163`). Live real-ASR session on all M stores played back through the API at identical size. hope-redis at 0, PVC kept. Lab build disk cost re-measured: +82 GB on the runner (owner-approved runner prune + fstrim returned 112 GB). Open: close-out reverts, E11-D4 after the soak, three owner keep/drop decisions.
- 2026-11-26: E-2d Valkey CPU on Profile M (lab `809a7534f`, merged): 1 core on M = S (throttled 26–29 %, XADD p99 1.9–2.4 s); 2 cores: throttling 1–2 %, XADD p99 at 300 streams −72 % (0.53 s), EOU→final p95 2.0 → 1.5 s; the main thread (~0.9 core) is next. `replica` durability: all waits met, replica lag ≤ 1 s. B-400 stopped at the 80 % memory rule, mostly closed-session keys (TTL ~15 h) carried from earlier runs; io-threads not run. Guide: primary ≥ 2 CPU, carry-over in `maxmemory`. 0 frames lost; recordings deleted per run.
- 2026-11-26: E-2d part 2 (lab `b126ce8d1`, merged; test keys flushed first): clean B-400 at 2 cores holds (0 lost, XADD p99 0.93 s, main thread 0.88 core, throttled 1.6 %, 271 MB peak); io-threads 4 at 2 cores is worse (throttled 72–74 %, XADD p99 0.97 s at 300, ≥ 2.5 s at 400). Guide: 2 CPU + io-threads 1, ~400 streams per primary. STT one pod 5,121 MiB in C-400. Lab trim deviation (guest trim reached the `medisk`-backed VM disks, free space only) logged in LAB-DRIFT. Keys and recordings deleted per run.
- 2026-11-26: E-6 Sentinel failover on Profile M (lab `a88f8386f`, merged): **AC-4 FAILS**. Sentinel is fit (switch 7.5–7.9 s on VM stop / partition, no split-brain writes), but five defects: F-E6-1 acked audio lost across a switch (partition 2,658 frames / 35 sessions, VM stop 356 / 3; durability waits reported met); F-E6-2 pod kill takes 122–125 s (preStop `SENTINEL FAILOVER` stalls Sentinel, 3/3 runs); F-E6-3 a gateway ticket-store client stays dead after a failover while Ready (92–98 of 300 creates refused); F-E6-4 pre-`ready` frames acked but never stored (343–797 per case); F-E6-5 14 audio streams expired after the VM stop. Proposed T_fo: switch ≤ 10 s, writes back ≤ 15 s, resume p95 ≤ 60 s. Guide §4 row and follow-ups updated; hub items filed. Keys and recordings deleted per case; lab restored.
- 2026-11-26: W10 E-6 fixes (OD-W7-51), merged on dev-2.3, not yet lab-checked. W10a (`c52491cfb`): F-E6-1 on a writer reconnect every held session (not only attached ones) forgets unproven writes, so a resumed replay is written to the new primary (`stt-ws.gateway.ts` `runDurabilityWait`, `AudioAckTracker.hasUnproven`); F-E6-4 SDK fix — vox and vox-node keep pre-`ready` frames in the resume ring (changeset `23f872aad`, patch), gateway metric `stt_gateway_audio_resume_unwritten_seqs_total`; F-E6-5 audio-stream PEXPIRE has a deadline, a retry, a failure metric and re-arms on takeover. W10b (`90e030b79`): F-E6-3 root cause in ioredis 6.0.0 — a client whose Sentinel resolve is cut by the FailoverDetector ends with no retry; `redis-client.factory.ts` revives ended clients and makes retry strategies never give up; `/health/ready` returns 503 when the ticket store is down beyond `gatewayReadiness.ticketStoreGraceMs` (global-kv, 15 s). W10c (deployment w8c `7cbe9a8`): F-E6-2 Sentinel `failover-timeout` 60 → 20 s (worst case ~40 s for a primary killed during the preStop's coordinated failover). Gate ③ (`turbo build lint typecheck test --filter=...[e0c96d5bc]`, excl. ui): 32/33 tasks; test files api 593, applications 2,043, vox 267, vox-node 92, admin-console 828/829 (the one failure, settings-registry-screen, passes alone 44/44: flaky under load). `stt-ws.resume-any-pod.redis.test.ts` integration: NOT RUN green (NOAUTH against the test Redis, infra). Smoke boot: health 200, ready 200. Open: BullMQ connections not revived; NOREPLICAS from an isolated old primary does not trigger a reconnect. Next: lab build and E-6 r4.
- 2026-11-26: E-14 data-tier HA on Profile M (lab `2e68f5c35`, merged): Postgres RPO 0 everywhere (16,949 probe commits, 0 lost; audit rows 1:1), CNPG failover 24.5 s pod kill / 102 s node loss; Vault leader 3–13 s, no seal; SILO 0 failed puts. Defects F-E14-1 (DB pool stuck ~17 min on dead TCP after a node loss, readiness stayed 200), F-E14-2 (API-key lookup fault → 401), F-E14-3 (batch cap counts STREAMING rows; 82 stuck rows from E-14, untouched pending the owner), F-E14-6 (no data-tier leadership alerts; `raw_wav` lost after the SILO VM stop). Guide placeholders for E-14 replaced; follow-ups and hub items filed. Lab restored.
- 2026-11-26: W11 E-14 fixes (OD-W7-54), merged on dev-2.3 (`7e386afcd`, `6ef78d982`), not yet lab-checked. W11a F-E14-1: every API Prisma pool (extended, platform-admin, Vault) gets TCP keepalive (10 s), connect timeout 5 s, idle 30 s (was 300 s) and a client-side `query_timeout` (new bootstrap env `PRISMA_PG_QUERY_TIMEOUT_MS`, default 30 000) via `packages/database/src/pool-resilience.ts`; `DeadPeerAwareClient` destroys the socket of a timed-out query, because `@prisma/adapter-pg` releases a failed transaction's client back to the pool; the checkpoint COPY pool gets keepalive + connect timeout only; `/health/ready` returns 503 `Database is unreachable` after 15 s of failed `SELECT 1` probes (liveness unchanged). W11b F-E14-2: the unified auth guard maps an infrastructure fault in the API-key lookup to 503 `GATEWAY.DOWNSTREAM_UNAVAILABLE` + `Retry-After: 5` (absent/revoked/expired keys stay 401); F-E14-3: the batch cap counts BATCH rows only, and the STT job reaper closes STREAMING rows whose session STT reports closed/rejected (FAILED `STT_SESSION_GONE`, paged, one replica via a Redis lock). Gate ③ (`--filter=...[8105a2fb3]`, excl. ui): 75/77 tasks; database 162, domains 235, api 595, applications 2,046 of 2,047, vox 267, vox-node 92, admin-console 826 of 829 test files; the 4 failing files (TASK-1023 download cancel timing, 3 admin-console UI tests at 20–27 s) pass alone (7/7, 47/47): flaky under load, not touched by W11. Smoke boot: health 200, ready 200. Open: service-account auth has the same 401 wrapping; a 30 s query timeout now bounds every API query (raise the env for long reports); suggested deployment changes (readiness failureThreshold × period ≤ 10 s, data-tier nodes `tcp_retries2` ≈ 8, role-level `statement_timeout`) not applied; `client.ts` `PRISMA_PG_MAX` default 5 vs descriptor 15 (pre-existing).
- 2026-11-25: Host THP fix applied with the owner's word and verified (lab `92e88d746`, deployment `0f8b6a1`/`97696ae`): `transparent_hugepage/defrag` madvise → defer, persisted by tmpfiles.d, revert recorded. Same cold-start test on lab-cpu-4: before 62 soft lockups in 16 min and a 7 GiB touch that never finished; after 0 lockups, 7 GiB in 7.3 s, compact_stall 2,294 → 7. The host is still overcommitted with full swap, so the VM 200 restore order still applies.
- 2026-11-27: E-6 r4–r6 on the W10 fix build `sha-603010dd` (lab `8e0fef0c9`, `f26c10147`, `a39b48533`, merged `1337e3835`; details `results/E-6-sentinel-failover-profile-m.md` §9–11). **All four failover cases pass on a healthy cluster; AC-4 met except F-E6-9 (open).**
  - r4 (2026-11-26 14:18Z – 11-27 00:29Z): pod kill PASS (switch 42.3 s, was 122–125 s; 0 of 360,540 acked lost; 0 head loss). VM stop FAIL: 10,973 interior acked frames lost in 120 of 268 sessions (F-E6-9, any-replica `WAITAOF 1 1` hypothesis, not established). Partition and rolling confounded: the hard stop left hope-valkey-1's AOF with a zero-filled tail, crash loop 9.6 h, no alert (F-E6-7); partition ran with zero replicas (55,302 head frames lost), the rolling restart replaced no pod (its 393,533 "missing" is an artifact). Restore OOM-killed a pod whose AOF base was not rewritten (F-E6-8).
  - r5 (00:35–01:12Z, 240 sessions, cluster health as a gate): partition PASS (switch 7.97 s, 0 of 330,261 lost); rolling restart PASS (preStop failover 1.24 s, 0 of 330,272 lost, 0 readiness 503s).
  - r6 (01:30–02:32Z, 240 sessions): VM stop PASS (switch 7.26 s, 0 of 330,295 lost, 0 ticket errors), but both replicas were at the same offset, so F-E6-9 was not tested (offset watcher not deployed). F-E6-10: the node's medisk data disk stayed unmounted after the hard stop (boot fsck killed, `nofail`); SILO ran 3 of 4 drives ~51 min until a manual mount with the owner's word.
  - Owner approvals given in the lab session: "Yes, re-run VM stop", "Yes, auto move-aside" (replica AOF), "Yes, mount it" (`/data-medisk` on VM 623).
  - Cleanup: test keys and recordings deleted after each case (recordings r4 8.4 GiB, r5 4.6 GiB, r6 1.3 GiB; r5/r6 deleted by hand after the clean-up script's fixed date prefix missed them). Kept: hope-valkey-1's corrupt `appendonlydir.bad-20261127T0014Z` (~1.5 GB) for inspection, delete at teardown. local-lvm 82.00 %.
  - Report row, deployment guide (T_fo, Sentinel row, operating rules, follow-ups) updated. Open: F-E6-9 re-run at r4's load with offsets; F-E6-2 root cause; F-E6-7/8/10 alerts, self-heal and runbook steps; lab scripts (gate, recordings date).
- 2026-11-27: E-14 r2/r3 Postgres primary VM stop on the W11 fix build `sha-8e08086a` (cicd `8e08086a7` = dev-2.3 `3b421fc49`, pipeline 1787 api-only; lab `ad8d94440`, merged `d75fd609a`; details `results/E-14-data-tier-ha-profile-m.md` §9). **F-E14-1/2/3 fixed; 3 of 4 bar items pass, stuck STREAMING rows fail (F-E14-8).**
  - r3 (03:44Z, hope-api pinned off the stopped node): CNPG +74.7 s; API recovered ≈ 7.7 s after the switch (r1 ~15–17 min); 0 × 401 (r1 160); `/health/ready` 503 only +22…+64 s; RPO 0 (17,588 commits, 0 lost); 2 batch jobs accepted during 80 live sessions; 1 create got 500 `INTERNAL.UNEXPECTED` (F-E14-9).
  - FAIL F-E14-8: 10 STREAMING rows left PROCESSING. STT's teardown waited ~61 s on a claimed tail flush, the gateway's 30 s finalize timed out, and the retry closed the session without a usage summary, so the job row was never updated. The reaper reaches such rows only after `stt.streaming.staleMinutes` (60); at 04:50:00Z it closed all 10 (eligible 10, reaped 10), but as FAILED `STT_SESSION_GONE` after 63 min although the sessions finished and their recordings uploaded (lab `6edbea19f`). Fixed in W12 (OD-W7-55, merged `8e5a01938`): the teardown DELETE timeout is the setting `stt.streaming.teardownTimeoutMs` (default 120 s), and a gateway removal retry that gets no summary closes the row COMPLETED and counts `stt_stream_job_closed_without_summary_total`; F-E14-9 `Query read timeout` now maps to 503. Not yet lab-checked.
  - r2 (03:31Z) invalid for the api fix: the only hope-api pod was on the stopped VM (outage +1…+137 s = pod loss). RPO 0, CNPG +89.9 s, no 401s. Lesson: run ≥ 2 api replicas on different nodes.
  - F-E14-7: lab-cpu-1 booted without `/data` after the hard stop (boot fsck killed, `nofail`); Vault-2 rejoined on an empty raft store, Prometheus started empty, pg-2/valkey-1/Grafana/Alertmanager could not start. Owner approved "Yes, mount and restart"; green at 04:18:43Z. Same cause as F-E6-10. Stray root-disk dirs under `/data` kept, delete at teardown.
  - Owner approvals in the lab session: "Yes, create and drop" (probe role/db/Secret/pod, test data), "Yes, mount and restart". Cleanup per run done; local-lvm 83.80 %. Pipeline 1787 grew runner VM 411 by ~39 GB (validate + api build), room for about one more build before the 86.5 % gate.
- 2026-11-27: W12 (OD-W7-55) merged on dev-2.3 `8e5a01938` (lane commits `236187d89` F-E14-9, `9bd8e8f99` F-E14-8, tidy `a77c964ac` metric block below imports). Gate ③ `pnpm turbo run build lint typecheck test --filter='...[8e30b8983]' --filter='!@arcaai/ui' --continue`: Tasks 17 successful, 17 total; api Test Files 595 passed | 2 skipped, Tests 6498 passed | 5 skipped; applications Test Files 2049 passed | 1 skipped, Tests 26717 passed | 4 skipped. Not yet lab-checked (next api-only build; runner VM 411 has room for about one).
- 2026-11-27: E-12 datastore disk latency on Profile M (lab `6ca356af1`, merged `bd1e6fd5f`; lab repo `4fd4096`, `8945a2c`; details `results/E-12-disk-latency-datastores.md`). **Done: 0 acked frames lost in all 11 cases; preflight bars set (AC-9).**
  - Method: IOChaos cannot inject into read-only-root pods (F-E12-1); used cgroup v2 `io.max` write-IOPS limits inside the lab VMs, no host change, calibrated to fio fdatasync p99 (7–9 ms → 608 ms).
  - Valkey: no effect ≤ ~100 ms; ~200 ms degraded (durability-wait p99 4.9 s, XADD p99 413 ms) with no failover; ~600 ms failover at 34.5 s, all sessions reconnect. Slow replicas stall durability waits the same way (F-E12-3/4).
  - Postgres primary: no session impact at ~100/400 ms; session-create latency not captured (F-E12-5).
  - etcd: one election at ~2 s WAL fsync, API writes to 26 s; with 2 of 3 members slow, kube-vip lost its lease on all servers and the VIP move reset all 100 WebSockets (F-E12-2, resumed, 0 lost).
  - Bars: etcd < 10 ms; every Valkey node ≤ 10 ms (fail ≥ ~600 ms); Postgres ≤ 10 ms. Guide preflight row and follow-ups updated. Cleanup done after each case; restored 06:47Z; local-lvm 85.58 %.
- 2026-11-27: E-14 r4 Postgres primary VM stop on the W12 fix build `sha-da09747b` (cicd `da09747b7` = dev-2.3 `ad8e272ca`, pipeline 1788 api-only, digest `c9190fcf`; lab `665977fbe`, merged `28e4df280`; details `results/E-14-data-tier-ha-profile-m.md` §10). **PASS on every bar item; F-E14-8 and F-E14-9 fixed.**
  - CNPG new primary +89.3 s; API recovered ≈ 1 s after the switch; 0 × 401; creates 47 × 503, 0 × 500; `/health/ready` 503 only +23…+47 s; RPO 0 (2,896 commits); audit 252/252; sessions 80/80; batch 2/2; SILO 586/586.
  - 0 of 80 STREAMING rows left PROCESSING. The 120 s teardown timeout was used (13 finalizes + 20 retries timed out, 9 + 22 ECONNREFUSED); 22 sessions parked, all retries succeeded by 07:46:27Z; the no-summary fallback was not exercised (0 log lines, no metric series).
  - New F-E14-10: both STT pods failed liveness during the DB outage and were restarted (07:44:40), the cause of the slow teardowns; cause not established. New F-E14-11 (minor): readiness 200 ~42 s before Postgres accepted writes. Both are follow-ups; disks mounted cleanly after this hard stop.
  - Cleanup: probe dropped, 622 Valkey keys, ~934 MiB SILO test data; local-lvm 84.08 %. E-11 D4 done in the same lab session on the owner's word: role `streaming_source` and Secret `hope-pg-migration-source` removed after a reference check.
- 2026-11-27: E-13 Valkey Cluster pre-flight (lab `f4eedc9e9`, merged `7ae925bd8`; `results/E-13-valkey-cluster-readiness.md`): **BLOCKED by code, no lab change.** F-E13-1 hope-stt always configures the Dramatiq broker at startup and the sync `broker` role refuses `REDIS_MODE=cluster`, so STT cannot start on the Cluster regardless of `stt.batch.engine` (verified: `apps/stt/src/stt/main.py:246`, `core/messaging/broker.py:177`, `packages/py-env/src/hope_env/redis_connection.py:462`). Lab prep F-E13-2 (targeted overlay apply), F-E13-3 (cluster-aware verifier), F-E13-4 (vLLM on Cluster or Sentinel: owner choice). Awaiting the owner's word on the fix and build.
- 2026-11-27: F-E13-1 fix (OD-W7-57): `apps/stt/src/stt/core/messaging/broker.py` `initialize_redis()` installs a `StubBroker` and skips the Redis broker when `REDIS_MODE=cluster`; `configure_broker()` (the Dramatiq worker) still refuses cluster mode. Test `apps/stt/tests/unit/test_broker_cluster_mode_task1184.py` seen RED (`RedisSpecError ... does not support REDIS_MODE=cluster`), now GREEN; gate ② related STT tests 37 passed, ruff clean.
- 2026-11-27: E-13 run (lab `99ec36fc2`, merged `8c12f9f3a`): **NOT Cluster-ready.** Control 0 of 250 115 acked lost, 0 CROSSSLOT/MOVED; reshard of 1 000 slots clean; primary podkill ×2: no failover (pod back as master in 8.4–10.4 s, F-E13-6), 0 acked lost, but `durability_unmet{topology}` 3 226 / 3 199 and 155 519 / 155 723 frames unacked until an api restart (F-E13-5); F-E13-7 one wait covers every primary. F-E13-1 fix confirmed. Lab restored to Sentinel, Cluster + PVCs + test data deleted.
- 2026-11-27: F-E13-5 fix (OD-W7-58), dev-2.3 `98e9c01d0`: `streamingAudioBridge.service.ts` `refreshClusterTopology()` re-reads the slot map of the durability client and every writer on a `topology` miss (cause: ioredis 6.0.0 has no default `slotsRefreshInterval` and refreshes only on MOVED/ASK/node error; the durability client sends nothing while its view is stale). Test in `streamingAudioBridge.durability.task1184.test.ts` (primary returns on a new IP) seen RED (`expected "vi.fn()" to be called at least once`), now GREEN; gate ② `vitest related` 14 120/14 120 in 1 078 files; typecheck clean; lint 0 errors (pre-existing warnings only); API smoke-boot health 200 in 21 s. Lab build: pipeline 1792 build-api 150 s, image `api:sha-af34805e` (`sha256:6cad567dce31…`), synced by job 36137 (pipeline 1791 built nothing: cancelled validate jobs skipped `buildx-housekeeping`). Lab re-test passed (next entry).
- 2026-11-27: E-13 re-test of the F-E13-5 fix (lab `382c27e96` + `b9c5ec828`, merged `40b606fdd`; E-13 §14): **F-E13-5 PASSES.** Two primary pod kills on one api process, no api restart: 250 115 / 250 112 acked, 0 lost, 0 unacked at the end, `topology` ≈2 per kill then 0, 0 × 4504 closes (first run 2 154 / 2 181), no refresh storm; shard back in 10.4 / 10.7 s, no failover (F-E13-6); MOVED 320 / 289, NOREPLICAS 207 / 330 (api), 0 CROSSSLOT/CLUSTERDOWN/TRYAGAIN. First run r3 INVALID: **F-E13-8** an api pod started 11 s after Cluster Ready never reached the store (1013 on 100/100 sessions, 1 288 × 503, setex timeouts, 0 acked, `/health/ready` 200) until one api restart; after it a control n20 was clean (15 024 acked, 0 lost). **F-E13-9** a restarted node advertised its old IP for `myself`. Remaining Cluster blocker: F-E13-8. Lab restored to Sentinel 14:02Z; Cluster, 6 PVCs and all test data deleted; local-lvm 84.60 %.
- 2026-11-27: F-E13-8 fix (OD-W7-59), dev-2.3 `37242d1f5`. Cause, read from the r3 api logs (`Heartbeat storage skipped reason=redis_unavailable`, `getStrict` throwing `not_connected` with no log and no reconnect line for 30 min) and the code: `redis-cache.service.ts` set `connected=false` on every `error` event and only `ready` set it back; a Cluster client emits `error` for trouble it recovers from while staying `ready`, so one bring-up error latched the cache unavailable; `serviceHealthMonitoring.service.ts` nulled its client when the first connect failed. Fix: `error` is logged only (a real drop still emits `close`); the health client is kept. Tests `redis-cache.cluster-start.task1184.test.ts` (3) and one in `serviceHealthMonitoring.service.test.ts`, seen RED (`expected false to be true`; `expected "vi.fn()" to be called at least once`), now GREEN; gate ② `vitest related` 15 694/15 694 in 1 191 files; typecheck clean; lint clean; API smoke-boot health 200 in 21 s. Lab build: pipeline 1793 build-api 173 s, image `api:sha-afd5c5b0` (`sha256:a84ba31efc8a…`), sync job 36193. Lab re-test (bring-up race ×3 + podkill regression) pending.
- 2026-11-27: E-13 re-test of the F-E13-8 fix (lab `50da53898`, merged `3fe6fb7fb`; E-13 §15; image `api:sha-afd5c5b0`, pipeline 1793): **PASSES the bar on 3/3 bring-ups.** Each fresh Cluster, all 10 clients restarted, api started right after the switch: 20/20 handshakes, 0 × binding-store 1013, 0 × 503, 0 acked lost (7 523 / 7 520 / 7 520), 0 CROSSSLOT/MOVED, `/health/ready` 200 throughout; full api logs from container start (new follower; r3 logs had started 4 min late). Health-monitor half exercised 3/3 (first connect fails ~10 s after start, `Redis is already connecting/connected`, client kept, 0 "Heartbeat storage skipped" vs 48–240 per pre-fix Cluster pod). Cache-`error` half NOT exercised (0 `Redis error` lines in 7 api logs), so fixed in code and unit tests only; forcing it needs a fault-injection approval. Control n20 × 60 s: 15 023 acked, 0 lost, 0 closes. F-E13-5 regression podkill n100: 250 108 acked, 0 lost, 0 unacked, `topology` 2.0 then 0, still no failover (F-E13-6; back in 10.26 s), 503 × 24 and binding-store × 1 inside the 13 s outage. New F-E13-10 (pre-existing, also on pre-fix images): first 1–2 sessions on a fresh api shed with 1013 `AUDIO_WRITE_FAILED` ~0.23 s after open, resumed with 0 lost. Disk: local-lvm peaked 87.51 %, each Cluster up/down adds 2–3 %, pruned back each time, never at the 88 % stop; 85.19 % at the end. VM 411 trim #4 on the user's word. All test keys and recordings deleted (1 555 recordings / 2.1 GiB), Cluster + PVCs deleted, Sentinel restored, health green. Open on Cluster: F-E13-6, F-E13-7, F-E13-9, F-E13-10; `RedisSubscriberService` latch and store-gated `/health/ready` deferred.
- 2026-11-28: E-15 Longhorn overhead and reattach (lab `42b0c5aa1` plan + `c81354d16` results, merged `e0f18ef06`; `results/E-15-longhorn-overhead-reattach.md`): **0 acked writes lost in 4 power-offs; C3 PASS, C1 and C4 FAIL, C2 informational.** No install (Longhorn 1.12.2 present). C1: random 4 KiB write IOPS 6–22 % of `local-strict` (bar ≥ 33 %), 1 MiB 26–32 %, fdatasync p99 passes but a Longhorn flush beats the disk beneath (F-E15-2: ack not proven on stable media). C2: XADD `everysec` −6/−13 %. C3 replica-node power-off ×2: stall 8.27/8.28 s, healthy 83/84 s after restart. C4 attached-node power-off ×2: reattach 426.8/423.3 s vs 420 s (F-E15-1: 300 s default toleration + ~62 s Multi-Attach sync; 30 s `tolerationSeconds` proposed, untested). F-E15-3: lab-cpu-1 `/data-medisk` not mounted after the 2nd power-off (fsck killed), SILO 3/4 for 8 min, one `mount` on the user's word. F-E15-4 confirms OD-23. Bars proposed by the lab and applied before owner acceptance. Disk peak 86.66 %, end 84.60 %; test data deleted. Not run (need the user's word): C4 with 30 s toleration; both-replica-node power-off.
- 2026-11-28: E-6 r7, F-E6-9 re-run VM stop ×3 at r4's load (300 × 110 s, lab-cpu-1 holding the primary, 100 ms offset watcher) — AC-4 FAILS ×3.** F-E6-9 NOT tested again: all 3 stops `level` (both replicas ended the old stream at the same byte, psync accepted at exactly X; Sentinel's offset view ~12 MB stale at selection, irrelevant when level); testing it needs one replica made to lag (Chaos Mesh, user's word). New F-E6-11: in every run the 6 idle sessions (fully acked, connected, not sending) lost their whole audio stream, 8 257 / 8 256 / 8 256 acked frames, closed 1006 at ~T+166–169 s and their resume rejected as freshly created; 0 interior loss; active sessions kept everything. Hypothesis (not proven): an errored keepalive renew during the ~7 s outage is treated like a refusal, so the gateway stops holding the session and both keys expire one TTL later. Switch +7.2–7.3 s; one ticket refusal 28.5 s after the switch (run a). F-E6-7 recurred once (run b, zero AOF tail, moved aside on the user's earlier word). F-E6-10 / F-E15-3 mount problem did not recur. First attempt stopped at its own disk gate before any session; VM 411 trim (user's word) 86.58 → 84.38 %. ~1 925 keys and 1 600–1 760 recordings deleted per run, plus 44 late ones; local-lvm 84.15 % at the end. 
- 2026-11-28: F-E6-11 diagnosed (OD-W7-60): not a Valkey defect — idle clients of a pod lost with its node detect it only at the ingress idle timeout (~180 s), after their stored state (160 s) and audio (170 s) expire. Owner chose option B (client idle ping/pong + the existing ack-stall timer); implementation in a worktree lane.
- 2026-11-28: F-E6-11 fix (OD-W7-60) implemented in lane `agent/f-e6-11` (fa7ac9f65 fix + tests, 11ee91389 regenerated openapi + portal; route manifest and `gen:admin` unchanged), merged `70c97922d`. Gateway answers `{"type":"ping"}` with `{"type":"pong"}` (no Redis, no state, no log); new governed `sttStreaming.clientIdlePingIntervalMs` (default 15 000, bounds 5 000–60 000) served as `reconnectPolicy.idlePingIntervalMs`; browser SDK `SttWebSocketClient` and vox-node `realtime-stt-socket` ping after that much inbound silence and take the ack-stall path if nothing answers within `ackStallTimeoutMs`. RED seen for each new test (types clamp, settings descriptor, DTO keys, gateway pong, vox-node and browser idle ping). Stage ②: `vitest related` 22 305 passed, 1 failed (`scripts/__tests__/env-sync.test.ts`, failing on the base, untouched); vox 3 715 and vox-node 1 081 passed; typecheck 0 errors in 5 packages; lint 0 errors (`@arcaai/types` has no lint script: NOT RUN); `api:openapi:check`, `api:portal:check`, `gen:admin:check` clean. Tests updated because behaviour changed: the ack-stall `(c)`/no-ack, connect-timeout and ready-gate tests modelled a silent gateway that stays connected forever; their fakes now answer the ping. Orchestrator follow-up: a ping on a socket whose session the gateway already finalized now also gets a pong instead of `NO_SESSION` (RED `expected [ { type: 'error', …(2) } ] to deeply equal [ { type: 'pong' } ]`, then 35 files / 367 tests green over `vitest related stt-ws.gateway.ts`, api typecheck clean). Lab: the E-6 probe bundles vox-node 5.2.0, so it must be rebuilt with this vox-node before the r7 re-run.
- 2026-11-28: E-6 r8, the F-E6-11 fix in the lab VM stop ×3 at 300 sessions on lab-cpu-1 — fails the pass line in 2 of 3 runs; the F-E6-11 fix was NOT exercised.** Acked lost 5 991 (28 sessions) / 2 893 (18) / 0, all mid-stream, 0 head; replicas level in all 3; switch +7.3 / +7.6 / +7.0 s; 0 of 18 / 18 / 19 idle sessions were on the dead api pod (all 55 idle sessions on the surviving pods kept everything), so no idle time-to-resume was measured. One-session pre-check: idle pings every 15 s, each answered. New F-E6-12: 19 idle pings sent during the outage got no pong and none failed its socket within 25 s; the next ping ~26 s later was answered — the fix relies on an unanswered ping failing the socket in ≤ 10 s. New F-E6-13: every lossy session hit a second ack-stall (4504) 20–120 s after the stop, after its first resume; sessions with a second stall 34 / 23 / 5 track the loss 28 / 18 / 0; each gap 130–261 consecutive frames (10–21 s); also 4409 closes and 761 / 73 frames unacked at the end. Not seen in r7. Lab reading (not checked): frames leave the client's resend ring (vox-node `DEFAULT_REPLAY_RING_MAX_BYTES` 1 920 000 = 60 s of PCM16) before the second resume and a later cumulative ack covers the gap. First mid-stream loss with level replicas, so relevant to F-E6-9 too. No AOF repair or mount needed; test data and 54 late recordings deleted; local-lvm 86.60 % after restore → 84.87 % after prune + trim; VM 411 62.82 % (not trimmed). 
- 2026-11-28: F-E6-12 / F-E6-13 (OD-W7-61), lane `agent/f-e6-12-13` commit 881e1e3f9, merged `274762fab`. Orchestrator checked the raw data: r8 unanswered pings 6 / 6 / 7, every one closed 4504 at +10 s; claim failures 54 / 22 / 0 and "Resume skips" 50 / 20 / 0 (r7: 0 / 0). RED: vox-node and vox `expected [ { type: 'resume', …(3) } ] to deeply equal []` (2 each), gateway `expected [ { type: 'resume_failed', …(2) } ] to deeply equal []`. Gates: `vitest related` over the 3 changed sources 95 files / 1 022 tests passed (re-run on the merged tree); vox-node 1 086, vox 3 718, api streaming 900 passed; typecheck 0 errors (vox-node, vox, api); lint 0 errors; `stt-ws.resume-any-pod.redis.test.ts` (integration, real Redis) passed on the merged tree after the orchestrator brought test infra up. No API contract change; changeset `task-1184-replay-loss-refused.md` (patch, vox + vox-node). Open: the lab's `e6r8-idle.py` must read `sdkCloses` and re-score F-E6-11; whether vox-node should stop streaming after `resume_failed` like the browser SDK.
- 2026-11-28: E-6 r9 VM stop ×3 at r4's load — PASSES 3/3.** Acked lost **0 / 0 / 0** of 364 668 / 378 440 / 377 063 (265 / 275 / 274 sessions); `AUDIO_REPLAY_LOST` 0; unacked at end 0; replicas level, hope-valkey-0 promoted, `+switch-master` +7.67 / +8.72 / +7.45 s. F-E6-13 fixed in the lab: no sending session needed a second ack-stall; 1013 `SESSION_STORE_UNAVAILABLE` 0 / 0 / 21 with claim failures 0 / 0 / 22 (every failed claim refused the resume instead of building a pod-local copy); 1 "Resume skips" in run c was harmless (its next resume replayed the 28 seqs, 1377/1377 present). F-E6-11 fixed in the lab: 6 / 6 / 7 idle sessions on the dead api pod, 0 lost, detected 25.0–25.5 s after their last inbound frame (19/19 ≤ 26 s); resumed ≤ 35 s in 17 of 19 — two at 38.0 s and 42.7 s with no open error or gateway line before the socket opened (new F-E6-14: client-side delay before reconnect, likely a ticket request routed to the dead pod hanging until timeout; not captured; no loss). Ticket 503s at or after +15 s: 0. No AOF move-aside; /data-medisk mounted after every reboot. Not exercised: the SDK's `AUDIO_REPLAY_LOST` refusal. VM 411 trim #7 on the user's word (57.5 GiB, local-lvm 84.89 → 82.67 %); end 84.32 %; test data deleted.  Orchestrator: the 35 s resume figure was a proposed target, not an AC-4 bar (AC-4 = 0 acked lost); F-E6-14 is recorded as a follow-up.
- 2026-11-28: E-6 r10 F-E6-9 slowed-replica test — the §9.4.2 hypothesis is SUPPORTED in 3 of 3 promoted-behind runs.** Chaos Mesh NetworkChaos delay 300 ms on the primary → hope-valkey-2 link only, ~23 s before each VM stop; case B also set hope-valkey-2 `replica-priority 10` (reset to 100 after each stop). a1 (lag the loser, equal priority): promoted-ahead, Y−X −69.8 MB, **0 lost**. b1 / b2 / b3 (lagging replica promoted): Y−X 33.0 / 203.2 / 84.0 MB, **6 621 / 53 893 / 21 601 acked frames lost** (head 69 / 4 466 / 687, interior 6 552 / 49 427 / 20 914) = 69 / 91 / 89 % of the gap by XADD count; bytes per XADD 3 427–3 464 (≈ 3 100 XADD/s, 10.7 MB/s replicated), so lost × B/XADD ≤ Y−X in every B run; 100 % of sampled lost seqs were sent in [T−gap−1 s, T+1 s]; hope-valkey-0 (which satisfied `WAITAOF 1 1`) failed its psync (replication ID mismatch) and full-resynced in every B run. AOF clean, 0 `AUDIO_REPLAY_LOST`, 0 1013 `SESSION_STORE_UNAVAILABLE`; "Resume skips" 188 / 102 / 195 (the gateway seeing the hole afterwards). Promotion +7.0–7.2 s; `+switch-master` +7.48 / +16.56 / +7.68 / +16.91 s. F-E6-11 still holds (10 idle sessions on the dead pod, detect ≤ 25.6 s, resume ≤ 25 s). Caveats: lag size not controlled (33–203 MB, not the planned ~0.5 MB; replication rate estimate ~6× low); case B forced the promotion, so r10 shows the consequence, not the production probability. F-E6-15: a NetworkChaos on a stopped node will not delete (its daemon died with the VM; `cleanFinalizer=forced` did not finish it) — finalizers cleared by script. Lab restored, every chaos object removed, test data deleted, local-lvm 84.64 %. Fix is an owner durability-contract decision. 
- 2026-11-28: F-E6-9 fix decided (OD-W7-62): level `replica` waits for every online replica of the primary (min 1). Implementation in a worktree lane.
- 2026-11-28: F-E6-9 fix (OD-W7-62), lane `agent/f-e6-9` commit 3d655f29e, merged `591b78437`. `STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS = 'all-online'` in the level table (`replica` row); `waitForAudioDurability` reads `INFO replication` on each target's own connection before its probe, N = `slaveN:` lines with `state=online`, at least 1, met = `WAITAOF 1 N`; an INFO error or non-string reply is unmet `error` (never a fallback to 1); new gauge `stt_gateway_audio_durability_replicas_required` (smallest N across primaries). RED 14 (e.g. two online replicas + one-replica reply expected `short`, got `{ met: true }`). Gates: target files 42/42; durability integration on test Redis 9/9 (real INFO path); `vitest related` on the merged tree 21 558 passed, 1 failed (`scripts/__tests__/env-sync.test.ts`, failing on the base, untouched); `@arcaai/applications` and `@arcaai/api` typecheck 0 errors; lint 0 errors. No API contract change.
- 2026-11-28: E-6 r11 (lab `92b67ae04`, merged): r10 re-run on the F-E6-9 fix `sha-01d393aa`. Durability fixed — 0 acked frames lost in 4/4 runs (3 with the lagging replica promoted; r10 lost 6 621–53 893). Pass line FAILS 4/4: `AUDIO_REPLAY_LOST` in 137–165 sessions (52–62 %). New F-E6-16: after the primary VM stop every durability wait is unmet `error` (~3–5 s each) until the OLD primary rejoins (+100–149 s), although the surviving replica was online to the new primary from +15 s; tick acks stop and the 60 s client ring overflows. Cause under investigation (error text missing from the captured trail; lab asked for it). F-E6-17 (minor): one late `+switch-master` (+90 s). Deployment guide: OD-W7-62 not deployable until F-E6-16 is fixed.
- 2026-11-28: F-E6-16 cause found and fixed (`a584fed62`). Lab (§21.9, Loki): all 170 failed waits were `Command timed out`, T+3.5 s until 3–5 s before the old primary rejoined. Cause: `installDeadLinkRecycle` (`redis-client.factory.ts`) recycled the socket on ANY command timeout while `ready` — including a command written on the old (dead) socket, and an already timed-out command that ioredis replays from its offline queue on `ready` (`event_handler.js:441`, same Command object). Each new socket to the new primary was killed ~1 ms after `ready`; with one durability round a second the client flapped connect/ready/close. Fix: judge a command by its FIRST send, and recycle only if that send was on the socket that is still current. RED 3 (stale-socket timeout, queued-while-not-ready timeout, replayed command) → GREEN 39/39. Local repro (redis 8 primary + 2 replicas + 3 sentinels, `docker pause` of the primary, the gateway's exact durability path from `dist`): unfixed 2 of 8 trials looped (~260 readies, no met wait in 40 s); stale-socket half of the fix alone 3 of 8; full fix 0 of 8 — first met wait 9.6–12.1 s after the freeze, one `ready` each. Gates: `vitest related` 22 271 passed, 1 failed (`scripts/__tests__/env-sync.test.ts`, failing on the base, untouched); `@arcaai/applications` + `@arcaai/api` typecheck 0; lint 0 errors. Same pattern, not changed: `RedisCacheService.recycleDeadLink` (it recovered in r11) — follow-up. Next: api lab build, r12 = r11 chain.
- 2026-11-28: E-6 r12 (lab `66564de4f`, merged `e223ad856`) on `sha-6b534db1` (F-E6-16 fix): F-E6-16 FIXED — tick acks resume within 30 s of the stop (r11: 105–165 s), 0 acked lost 4/4 (3 promoted-behind). Pass line fails 3/4 on `AUDIO_REPLAY_LOST` 1/2/0/1 sessions (r11 137–165), each 64–68 s after the replica lag started: new F-E6-18 (no-ack span ~50–55 s vs the 60 s ring; owner decision). New F-E6-19: lab-cpu-2 api logs missing from Loki (lab observability).
- 2026-11-29: OD-W7-63 (F-E6-18): replay ring 60 → 120 s in vox, vox-node and stt (commit below the r12 entry; changeset `task-1184-replay-ring-120s`, patch). RED 3 (two default checks + the stt ring-ceiling test), the W8 E4 vox-node test updated from 60 to 120 s (outdated expectation, same commit). Gates: `vitest related` 68 files / 724 passed; typecheck vox, vox-node, stt 0; lint 0. Next: r13 with the probe rebuilt on this vox-node (no api image change).
- 2026-11-29: E-6 r13 (lab `5113cad`, hope-v2 `b3c1f91ca`, merged `fdf6f26fa`, §24–25) on the 120 s ring: PASS 4/4 — acked lost 0, `AUDIO_REPLAY_LOST` 0 in a1/b1/b2/b3; peak unacked per session max 748 / 788 / 668 / 771 frames (b1 and b3 above the old 750, so 60 s would have failed). Durability timeouts T+3.3 to +11.2 s. F-E6-18 closed; E-6 closed. F-E6-7 recurred in a1/b1 (AOF moved aside, ~20 min wait each; new follow-up: detect the zero-filled tail at once). Open E-6 follow-ups: F-E6-14, F-E6-17, F-E6-19, cache recycle stale-timeout.
- 2026-11-29: E-15 r2 (lab `9bbc537`, hope-v2 `a8fe17a87`, merged `b35ed4f67`, §10–11): C4 with `tolerationSeconds: 30` PASSES — reattach 112.6 s (r1 426.8 s, bar 420), 0 acked lost; Multi-Attach sync 29.8 s. C4t b and C5 (both replica nodes powered off) not run: lab-cpu-1 booted with `/data` and `/data-medisk` unmounted (F-E15-3, 2 of 3 power-offs), stateful pods ran ~22 min on empty dirs, Longhorn rebuild blocked (F-E15-5); fixed on the user's word, no data lost. Next: owner decision on the boot fix (drop `nofail` or kubelet `RequiresMountsFor=`), then C4t b and C5.
- 2026-11-29: E-15 r3 (hope-v2 `ae7f11230`, merged `9f929f4d7`, §12–13) after the owner chose "k3s waits for disks" (k3s-agent `RequiresMountsFor=/data /data-medisk` drop-in on lab-cpu-1..4, `nofail` kept): boot gate held 3/3. C4t b PASS 132.7 s, 0 lost (F-E15-1 fixed 2/2). C5 FAIL: powering off both replica nodes lost 24 acked fsync'd writes (last ~2.5 s, block zero-filled after auto-salvage) — F-E15-2 confirmed; guide now says place the 2 Longhorn replicas in separate failure domains and keep double-loss-critical data on self-replicating stores. E-15 done.
- 2026-11-29: E-13 r6 (§16–17, lab results `539128c3f`, merged `360403787`): real Cluster failover by VM stop FAILS "acks resume": failover 12.65 s, but acks stopped on all 3 shards for the rest of the run, because one durability wait covers every primary (F-E13-11) and the third shard's only replica, on the same VM, crash-looped on a bad AOF tail (F-E13-12, Cluster form of F-E6-7). 87 105 / 93 511 acked frames missing at the stream heads on all shards, the untouched one included (F-E13-13, cause open). F-E13-9 needs no code change: CLUSTER SLOTS lists hostnames only, the stale `myself` IP did not matter. Partition not run. Fix OD-W7-64 (per-primary acks) below.
- 2026-11-29: OD-W7-64 (F-E13-11): Cluster durability wait settled per primary; a partly met wait acks the sessions on confirming primaries (`metSessionIds`), keeps only the failing primaries' keys. RED 5 (3 bridge Cluster tests + the new F-E13-11 bridge test + the gateway partial-ack test); one bridge expectation updated (a confirming primary is no longer re-probed after a partial wait — the intended change).
- 2026-11-29: E-13 r6c partition (merged `89b1c2e40`): PASS — failover 18.4 s, 0 / 214 171 acked lost, 0 split-brain; F-E13-11 seen as a 45 s whole-pod ack stall. E-13 r7 (§19–20, merged `8bd2f8d8a`) on `sha-be0f4f6b` (OD-W7-64): partition PASS with the shards that kept a replica acked in every window (938–1 272 tick acks per 30 s, r6c 0), isolated shard resumed T+72 s p50, 0 split-brain, 0 AUDIO_REPLAY_LOST. F-E13-13 = verifier timing (abandoned sessions' audio keys deleted whole before it ran). VM stop skipped (no fitting placement): the fix under a replica-less shard is still untested. Open: F-E13-12 (bad AOF tail + placement), F-E13-6 (pod kill no failover), abandoned-session audio retention (product).
- 2026-11-29: E-13 r8 (§21–22, merged `580fec682`) on `sha-be0f4f6b`: VM stop of a node holding a primary + another shard's only replica — the F-E13-11 fix holds (the healthy shard acked in every window, 0 acked lost while sessions were held), but the bar fails: both replica-less shards were unwritable for the whole outage (`min-replicas-to-write 1`; P crash-looped on a bad AOF incr, F-E13-12), cross-shard keys blocked admission on the healthy shard too (new F-E13-14: stream tickets, rate limit, WS registry, BullMQ; 17/27 gave up), and the refused TTL refresh expires a replica-less shard's acked audio after ~2.5–3 min (F-E13-13 mechanism). Owner decision needed on how to close E-13.
- 2026-11-29: E-13 r9 (§23–24, merged `7cb7c8d9d`) on the OD-W7-65 Cluster (3×2 replicas, spread, AOF repair): 0 NOREPLICAS, F-E13-14 counters 0, AOF repair cut 904 bytes and the replica rejoined (F-E13-12 fixed), 0 acked missing while held; FAILS on new F-E13-16 — the api's Cluster `command` clients timed out for good after the VM stop (no dead-link recycle on Cluster node connections, no slot refresh from a silent node), so the partition case had no sessions. Fix: `installClusterDeadLinkRecycle` (every `+node` gets the recycle; a dead link re-reads the slot map at most once per command deadline). F-E13-15 (the shard that lost a replica had no acks T+30–60 s): Valkey keeps a dead replica `online` in INFO replication until `repl-timeout` (60 s), so the all-online wait stalls that long; not changed, because excluding it would make the wait lag-bounded, which the owner rejected in OD-W7-63 (reopens F-E6-9). Gates for the F-E13-16 fix: RED 2 → GREEN 42/42 in the factory test; `vitest related` 22 276 passed, 1 pre-existing env-sync fail; typecheck 0; lint 0.
- 2026-11-29: E-13 r10 (§26, merged `e34073028`; api `sha-23032849`): F-E13-16 fixed in the lab (api timeouts stop 13.8 s / 12.9 s after failover, readiness 320/320, 0 restarts). Partition PASS (failover 10.57 s, 0 / 250 107 acked lost, every shard acked every window, 0 split-brain XADDs). VM stop passes every bar except shard A (lost one of two replicas): 65 s p50 with no acks vs the 60 s F-E13-15 allowance; the owner accepted it (OD-W7-66, "Accept, E-13 done"): **E-13 closed**. F-E13-14 transient only, 0 give-ups. D-16 lab detector read the isolated node's view (detection only).
- 2026-11-29: E-17 T2-R (§T2-R.7, merged `b64caa10b`; lab `0149f81`, deployment main `558c679`): KEDA `prometheus` backlog trigger + per-target Role PASS (1→3→1, 25/25 once); 413 fix `8cd22f200` and batch punctuation (`HF_MODULES_CACHE`) PASS on the lab; partial chunk resume not catchable with the one-chunk lab agent (F-T2R-5). New: F-T2R-1 (high, post-decode stage runs without heartbeat, jobs > ~35 min cancelled), F-T2R-2 (high, api OOMKilled by 5 concurrent 100 MB uploads), F-T2R-3 (orphan QUEUED row after a cut upload), F-T2R-4 (the backlog cannot see gateway-held jobs), F-T2R-6 gauge lag, F-T2R-7 vLLM-bound gain.
- 2026-11-29: F-T2R-1 fixed (`apps/stt` `batch_service.py`): `transcribe()` ran `_postprocess` (punctuation, CPU-bound, 76–103 s for a 52-min transcript) synchronously on the worker's event loop, the same loop the Temporal activity heartbeats from every 5 s, so the 60 s heartbeat timeout cancelled the job after decode. It now runs under `asyncio.to_thread`. Test `tests/unit/transcription/test_batch_postprocess_off_loop_t2r1.py`: RED (post-processing ran on MainThread) → GREEN; `pnpm stt:test:unit` 5 198 passed; ruff and black clean. Lab re-check of a 52-min job pending (needs a build). F-T2R-2 (owner 2026-11-29: "Stream uploads"): fixed in `832be4822`, see below.
- 2026-11-29: F-T2R-2 fixed (merge `832be4822`, lane commit `dec189185`): the batch transcribe route spools uploads to a private `/tmp/hope-batch-uploads` (0700 dir, 0600 random-named files, `BatchUploadSpoolStorage`) instead of multer memory storage; the Idempotency-Key hash is streamed, the duration probe reads bounded windows (`probeAudioFileDurationSeconds`, parity-tested against the Buffer probe), `PutObjectParams.body` may be a `Readable` with `contentLength` (S3 PutObject with ContentLength, Azure `uploadStream` 4 MiB × 2), and the file is removed in a `finally` on every exit. Gates: probe RED 31 → GREEN 45; storage RED 3 → GREEN 242; controller/spool RED 54 → GREEN 307; `vitest related` 19 792 passed (only the known env-sync fail after building fresh-worktree deps); typecheck and lint 0. Deployment main `d2449d2`: hope-api gets a 4Gi `/tmp` emptyDir (all overlays render it; every CI check green).
- 2026-11-30: E-17 T2-R2 (§T2-R2.7, merged `561556bb3`; lab `c181c70`, deployment main `ab228c4`; api + stt `sha-38e6b81a`): F-T2R-1 PASS (6 × 52.2-min jobs in 1 attempt, heartbeats every 10.0 s through ≤ 276 s of post-processing) and F-T2R-2 PASS (5 × 100 MB concurrent: 5 × 201, sha-identical in SILO, api anon +58 MiB, 0 restarts, spool empty after every exit); 413-size job and the size/duration/undecidable 400s unchanged. New F-T2R2-1 (pre-existing): random bytes passed the MPEG fallback 47 % of the time; fixed in `ef3262435` (a sync needs two following frames at the declared offsets; RED 211/400 → GREEN 0/400; `vitest related` 28 files / 318 passed; tsc 0; eslint 0). **E-17 done.**
- 2026-11-30: lab close-out and dev restore (owner: "Yes, destroy all 10", "Push both to GitLab", "Keep it" for `task-892/deploy`, "Yes, add Middleware").
  - **Lab scripts documented:**
    - deployment `ccb8fa3`: one folder per experiment under `lab-multinode/w7/`, each with a README; index in `lab-multinode/README.md`; `w7/PATH-MAP.md` maps the old paths.
    - hope-v2 `6210375d4`: `results/lab-experiments-index.md`, plus a "Scripts and how to reproduce" section on every lab result doc.
    - Gitleaks found no leaks in either branch diff.
  - **Lab destroyed:**
    - VMs 610–612, 620–625 and 630 with every disk; no snapshots or backups existed.
    - local-lvm 83.9 % → 64.7 %, medisk 81.0 % → 31.5 %.
    - `lab-hf` mapping removed and `/mnt/lab-hf-ro` unmounted; `/mnt/medish` untouched.
    - The lab registry on 630 went with it.
    - The labdocs worktrees and branches are removed.
  - **VM 200 restored:**
    - Both GPUs are back (`hostpci0 0000:4f:00`, `hostpci1 0000:d5:00`); the config matches `/root/vm200.conf.before-task1184-gpu-2026-11-21`; `nvidia-smi` shows 2 cards.
    - `results/devstop-restore-2026-11-21.sh` ran clean: every Deployment and StatefulSet is back to its recorded replicas, health 200.
    - 436 dead pod records from the hard stop were deleted.
    - Argo auto-sync is back on (automated, prune=true).
  - **Pushed to GitLab** (not GitHub): deployment main `f096dbe..ccb8fa3`, `dev-2.3` `ddb319a76..6210375d4`.
  - **Built and promoted:**
    - The API was smoke-booted locally first (health 200 after 30 s).
    - Pipeline #1802 built every image, and `promote-dev` pinned them in deployment `9b69db0` (`dev-6210375d`).
  - **New defect, fixed (D-17):** the first dev sync failed whole with "resource traefik.io:Middleware is not permitted in project hope-v2-dev".
    - Cause: the OD-W7-39/41 IngressRoute references the `hope-api-retry` Middleware, but `deployment/argocd/appproject-dev.yaml` never allowed that kind. The lab ran under its own project.
    - Fix: one kind added in deployment `81e42e3` and applied out of band on VM 400. `kubectl diff` showed only that entry, and the old project is saved at `/root/appproject-dev-before-2026-11-30.yaml`.
    - The staging and prod AppProjects allow no traefik.io kinds at all; they need the same entries before either environment takes this manifest set.
  - **Dev now:**
    - Argo Synced and Healthy on `81e42e3`.
    - Every pod runs the digests promote `9b69db0` pinned; `hope-vllm` is pruned as TASK-1188 intended.
    - `https://api-dev.taphuynh.dev/api/v1/health` and `/health/ready` return 200.
    - `verify-dev` timed out while the sync was blocked; the retry, job 36703, passed in 22 s (dev reports build `.6210375d`).
    - `guardrail-hf-cache` (1 Gi, dropped by TASK-1188) stays OutOfSync because it is annotated `Prune=false,Delete=false`. Deleting it is the owner's call.
- 2026-11-30: cache volume removed, Traefik hardened on dev, GitHub sync PR opened.
  - **Cache volume:** `guardrail-hf-cache` deleted (owner: "Remove old cache volume"). The PV was reclaimed and the node directory is gone. 15 Completed pods of the old guardrail ReplicaSet that referenced it were deleted first.
  - **Traefik review:** `results/traefik-dev-best-practices.md` (T-1 to T-15). The live facts behind T-3, T-4 and T-8 were checked on VM 200.
  - **Traefik fixes applied** (owner: "apply the Traefik 'do now' fixes to dev"), deployment `fdbc150`:
    - T-4: Traefik's Service is now `ClusterIP`, so the svclb pod is gone and `10.10.1.10:80` refuses. Before the switch, a 40 s capture saw no LAN client on :80/:443.
    - T-1: `readTimeout` is 600 s on `web` and `websecure`.
    - Both go through the out-of-band `traefik-helmchartconfig-dev.yaml`, applied by hand. The old Service is saved at `/root/traefik-svc-before-2026-11-30.yaml`.
    - T-3: `RATE_LIMIT_TRUSTED_PROXIES=10.42.0.0/16` through Argo. It is live in the API pod, and the Traefik pod `10.42.0.234` is inside the range.
    - All deployment CI checks and the 34 script tests passed.
    - api-dev, admin and grafana still answer through the tunnel.
  - **GitHub:** [ArcaAI/project-hope#119](https://github.com/ArcaAI/project-hope/pull/119) syncs GitLab `60ca66e8..a833a8bc`.
    - Committed through the GitHub API, not a push (owner: "do not push, create a PR using a patch"). It needed the `workflow` scope for `.github/workflows/build.yml`, which the owner granted.
    - The tree SHA equals the local patch build.
    - Agent files and the raw lab data dirs are excluded.
- 2026-11-30: T-4 follow-up, Argo held at Progressing (owner: "Yes, fix it"), deployment `7f29344`.
  - **Cause:** with a `ClusterIP` Service, Traefik's `publishedService` wrote an empty `status.loadBalancer` on the five standard Ingresses (grafana, admin-console, minio, mlflow, temporal-ui). Argo's Ingress health check needs that field, so `hope-v2-dev` never turned Healthy. Traffic was unaffected, but `verify-dev` could time out.
  - **Fix:** in `traefik-helmchartconfig-dev.yaml`, `providers.kubernetesIngress.publishedService.enabled: false` plus `--providers.kubernetesingress.ingressendpoint.hostname=traefik.kube-system.svc.cluster.local`, the address cloudflared dials. Applied with a resourceVersion-guarded patch through Rancher, because the Proxmox guest agent refused connections.
  - **Verified:** the new Traefik pod has the hostname argument and no `publishedservice` argument, and keeps both 600 s readTimeouts. Its IP is `10.42.0.242`, still inside the trusted-proxy range. All five Ingresses show the hostname, and Argo is Synced and Healthy on `fdbc150`. `api-dev` `/api/v1/health` and `/health/ready` return 200, grafana 200, temporal 200, admin 307.
  - **Node cleanup** (owner: "Yes, clean up"):
    - 518 finished ReplicaSet pods in `hope-v2-dev`, left by ephemeral-storage evictions from 2026-10-22 to 2026-11-20, were deleted. Job pods and live pods were kept, so 8 Completed and 37 Running remain.
    - `crictl rmi --prune` took the node from 83 images to 53: one copy each of vllm, stt-worker, stt-ml-runtime, nlp-gpu, lmstudio and api is left.
    - Images live on `/mnt/data` (`/dev/vdb`, 492 GB, 70% used after), not on `/` (92 GB, 40%). The space freed was not measured, because the script read `/`.
    - Afterwards Argo was Synced and Healthy, and the external hosts answered (api ready 200, grafana 200, temporal 200, admin 307).
    - Not touched: 46 Completed pods in `cattle-fleet-system`.
- 2026-11-30: Traefik T-2 checked, and the experiment material collected into this folder (owner: "run the Traefik T-2 check for SSE/WS past 60s. ensure all experiments documents, findings, results are collected").
  - **T-2: PASS** (`results/T-2-traefik-stream-timeouts.md`):
    - A throwaway probe on a random path under `api-dev` (deleted afterwards) held a WebSocket and an SSE stream with a 15 s heartbeat through Cloudflare, cloudflared and Traefik for 720 s and 736 s. Nothing closed near 60 s or 600 s.
    - Idle streams were cut at about 125 s. That cut is at the edge: an idle stream through Traefik inside the cluster stayed open for 400 s.
    - HOPE's heartbeats (SSE 15 s, STT ping 20 s) fit. A cap below 100 s on `sttStreaming.wsPingIntervalMs` is a follow-up.
  - **Collected:**
    - `sources/` now also holds the hub research and sizing notes (`issue-89-redis-scaling`, `issue-89-scaling-discussion`, `issue-89-comment-draft`, `task-1184-25-user-ha-deployment-sizing`).
    - `sources/lab-session-notes/` holds the 10 lab and wave hand-overs, which existed only outside git.
    - `sources/deployment-lab-snapshot/` holds every `lab-multinode/` script and README plus the deployment-side lab, data-tier and inference docs, taken at deployment `7f29344`. That repo stays the source of truth.
    - The index now lists the Traefik review, T-2 and these sources.
    - The secret scan found no credential values.
- 2026-11-30: STT keepalive ping capped (owner: "Yes, add the cap"; T-2 F-T2-3).
  - `sttStreaming.wsPingIntervalMs` now has a write-time `validate` (`wsPingIntervalProblem` in `packages/applications/src/services/settings-registry/descriptors/stt-gateway.descriptors.ts`): a whole number from 1 to 90 000 ms, 10 s under the documented 100 s edge idle limit. A write outside that range gets 400 (`settings-registry-write.service.ts` step 6b). The default stays 20 000. The read path is unchanged: no stored value could predate the cap.
  - Test: `__tests__/stt-ws-ping-interval-cap.descriptors.task1184.test.ts`, RED (no validator) then GREEN, 3/3.
  - Stage ②: `vitest related` over the descriptor file gave 21 576 passed and 1 failed, `scripts/__tests__/env-sync.test.ts` (the `.env.sample` floor is 62 lines against 60). That failure was already there and is unrelated. There were also 11 and 20 unhandled `ENOENT` upload-spool cleanup errors on two runs in the `transcription-job.*` controller tests, a flaky race that is also unrelated. `@arcaai/applications` typecheck is clean. ESLint shows no new warnings; the line 317 prettier warning was already there.
  - **Deployed** (owner: "Push and deploy"). Smoke boot first: test API on :8968, `health` and `health/ready` 200.
    - Pipeline #1814 (`a1e68cf02`) failed `scan-gitleaks`. The copied `sources/deployment-lab-snapshot/.../lab-secrets.sh` matched `hope-db-url-password` on its `$PG_HOPE` template, a false positive: values are made by `openssl rand` on the lab host. #1814 was cancelled.
    - `31fed5050` drops that script from the snapshot, and also `LAB-DRIFT.log`, which `*.log` ignores and whose image digest matches `generic-api-key`. Both are read in the deployment repo. `.gitleaks.toml` is unchanged. The T-2 run log moved to `T-2-raw/run.txt`, because `*.log` had kept it out of git.
    - Pipeline #1815 passed through verify-dev (251 s). Promote is deployment `96ba0be` (`dev-31fed505`).
    - Argo `hope-v2-dev` is Synced and Healthy. api-dev reports `0.0.0-dev-2-3.31fed505`, ready 200.

