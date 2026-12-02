# HOPE multi-node scaling: strategy and best practices, v2

| Field | Value |
|---|---|
| Version | v2, 2026-11-25. Lab-measured; remaining gaps say **pending E-n**. v1 (2026-11-20) was research-based |
| Ticket | TASK-1184 (GitHub #89). Binding decisions: OD-1 to OD-32 and OD-W7-1 to OD-W7-50 (README §8.1) |
| Code base | `dev-2.3` @ `51402c40e` (local; `origin/dev-2.3` @ `ddb319a76`). Merged: W1 `edae9f8a8`, SYN `d711d0004`, W4 `54b2d260f`, W2+W3 `50997d5f2`, W5 `a639d4765`, W5b `974feb47f`, W2b `ff42e8399`, W2d `c48803159`, W8 `86df7fb90` (+ lanes D–F), W9 `76d1929e4`. Deployment branch `task-1184-lab`: W6 `994fda0`, W6b `b7ac748` (not yet on deployment `main`, C-9) |
| Sources | Ticket README (cited as §n; Change History); `results/scaling-experiments-report.md` (cited as report §n, findings F-x); `results/deployment-guide.md` (cited as guide §n); per-experiment write-ups `results/E-*.md`, `W8-acceptance.md`, `OD-W7-24g-lmstudio-x1.md`; research `sources/issue-89-*.md` |
| Companion | `deployment-guide.md` holds the operator steps; this document holds the strategy and the rules, with the measurement behind each |

## 1. Summary (≤ 5 lines)
- The lab proved the design: 0 acked audio lost across Redis kill (E-4), gateway rollout (E-5), partition (E-8), autoscale drain (E-9), over-capacity refusal (E-10), gateway/STT/node loss (E-18) and queue faults (E-17 BullMQ); the Redis writer is not the bottleneck (E-1: XADD p95 ≤ 7 ms up to 130 streams).
- The real limits are decode-side and memory: one STT replica saturates at 1.0 core (~30 streams per replica), a GPU of the lab class at ~10.6 ASR req/s (~30 streams), Valkey at ≈ 3.4 MB per stream; a gateway pod holds ≤ ~120 streams.
- Every code wave is merged (W5b, W2b, W8, W9 on `dev-2.3`; W6, W6b on deployment `task-1184-lab`). The lab changed several rules (§4): durability per profile, gateway memory request, STT latency trigger, per-pod scrape, Traefik health check scope, SDK liveness, GPU N+1.
- Not yet proven: Profile M stores (E-6, E-11 to E-15), E-2 above 150 streams, E-7 CPU half, E-17 Temporal half, W9 memory tail (§7).
- Next: E-17 Temporal half, then Profile M in the lab (E-6, E-11, E-13 to E-15); deployment `main` (C-9), dev rollout (C-10).

---

## 2. What scales and what limits it

The #89 report blamed the shared Redis writer. The lab confirms it is not the limit: XADD p95 stayed ≤ 7 ms at 16 to 130 real streams while EOU→final p95 went from 0.67 s to 93 s (report §1, E-1). Single writer, autopipelining and a pool of 4 all lost 0 frames at 100 streams, and the XADD tail followed gateway CPU, not the writer (E-2). Redis runs commands on one thread, so a writer pool adds no server parallelism and breaks per-session order unless pinned (`issue-89-research-ws-gateway` §1). The real limits are below.

| Tier | Scales by | Real limit (#89 and the lab) | Fix | State |
|---|---|---|---|---|
| WS gateway (`hope-api`) | More pods behind the ingress | **Per-pod session state** (F-5), **rollout abort** (F-6), **no audio ack** (F-4), unbounded writer queue (F-1), 100 MiB `maxPayload` (F-7), CPU-only HPA (F-8). Lab: ~120 streams per pod (gateway CPU 0.94 core p95 at ~150, E-2); a dead node's pod freezes sessions silently behind the ingress (F-bg) | Redis session store + fencing, 1012 drain, `audio_ack`, bounded in-flight + 1013 shed, 64 KiB frames, sessions gauge; SDK ack-stall reconnect (W8 E1) | Merged `50997d5f2`, `d711d0004`, `d704563de` (W8 E1); KEDA merged `994fda0` (deployment), E-9 PASS (report §3) |
| STT realtime workers | More STT replicas, then GPUs | **Decode on one event loop**: one replica pins 1.0 core of 4; knee ~64 streams at STT ×1, EOU→final p95 2.7 s (E-1, F-af). Per-pod admission (F-13). Unsafe multi-replica before W8: 59/100 sessions late, two consumers per stream (F-ad) | Fleet admission in Redis; stable worker id, sweep, fenced claim, drain hand-off; W8 placement (P2C) and owner routing | Merged `54b2d260f`, `50997d5f2`, `86df7fb90` (W8). W8 acceptance PASS at ×3: spread 34/34/32, 0 duplicate finals in 4,704 (`W8-acceptance.md`) |
| vLLM ASR pool | Replicas of the pool, one per GPU | Unbounded client semaphore (F-15). Lab: the GPUs are the limit at ~10.6 req/s per RTX 2000 Ada (E-1c); STT divides the connection cap over live STT workers, so STT replicas add no GPU concurrency (F-be) | Bounded `max_concurrent`, raised with the GPU count | Merged `54b2d260f`; measured E-1, E-1b, E-1c (report §3) |
| Redis / Valkey | Vertically, then Sentinel (HA) or Cluster (shards) | **No HA** (§2.3). Scaling the StatefulSet made N independent databases (§3). Lab: **memory** is the limit: 438 MB of 512 MB at 130 streams with trim on (E-1b); above the ASR knee with the fleet cap unset, Valkey went 92 → 512 MB in ~13 min and every write was refused (E-9 r2, OD-W7-47) | Sentinel in M (OD-22), Cluster-ready keys (OD-6), MAXLEN + TTL, required fleet cap, store-memory admission | Merged `edae9f8a8`, `974feb47f` (W5b); Sentinel merged `994fda0` (deployment), failover pending E-6; Cluster pending E-13 |
| Postgres | Vertical; replicas for HA, not write scale | Single StatefulSet, 60Gi, no pooler, `max_connections=200` (§8.3 Q-4) | CNPG 3 instances, sync `any 1`, Pooler in transaction mode | Merged `b7ac748` (deployment `task-1184-lab`); failover pending E-14 |
| MinIO (`pgsty/silo`) | Distributed erasure coding | Single node, single drive, cannot be expanded in place (§8.3 Q-5). Lab: a full store fails every recording upload with a warning only (F-ah) | New distributed deployment + `mc mirror` (OD-28); recording-loss alerts | Merged `b7ac748` (deployment); alerts `cff39bd`; failover pending E-14 |
| Vault | Raft voters (HA only; OSS standbys forward) | `storage "file"`, 1 replica, Shamir (§8.3 Q-6) | Raft 3 voters + auto-unseal (OD-25) | Merged `b7ac748` (deployment); failover pending E-14 |
| Temporal | Service replicas; shards fixed at install | Shard count immutable; dev had 4 (W0b). Lab: no manifest for the batch STT worker, no Temporal ScaledObject, `hope-api` lacks `TEMPORAL_ADDRESS`/`TEMPORAL_NAMESPACE`, no hope-stt Vault AppRole (E-17 setup) | 512 shards everywhere (OD-26); ≥ 2 replicas per service in M | Merged `b7ac748` (deployment); dev rebuilt to 512 (deployment `1013a64`). Batch half pending E-17; failover pending E-14 |
| Text / guardrail / NLP / harness | Stateless pods; engine pools per the inference-scaling standard | Redis client construction (fixed by W1). Text is engine-bound: a second `hope-text` added 3–6 % behind one LM Studio, `hope-text` < 0.1 core (E-18b, F-bj). Scheduled jobs: 33 run on every gateway pod, 11 locked, 10 idempotent, 12 repeat their work N× harmlessly (cron audit 2026-11-22, guide §2(b); corrects v1's "11 of 17 unlocked") | Role factories; leader lock or proof of idempotence per job | Done: W1 merged, cron audit 2026-11-22; locking the 12 is a follow-up, not a gate |
| k3s control plane | 3 servers, embedded etcd | etcd is disk-latency sensitive (fsync p99 16–29 ms on the lab host); hard-stop VIP failover 7–15 s (F-m) | `--cluster-init` from day 1, kube-vip VIP, lease 5/3/1 | Lab: built (E-0); VIP RTO 7–15 s hard / 4–5 s graceful accepted by the owner (OD-W7-8) |

---

## 3. Deployment profiles

### 3.1 S and M (§5.1, OD-4)
| | **Profile S: one node** | **Profile M: multi-node** |
|---|---|---|
| Kubernetes | k3s single server started with `--cluster-init` (etcd), so S→M needs no datastore change | 3 k3s servers (embedded etcd, tainted) + CPU agents + GPU agents (tainted `nvidia.com/gpu`); kube-vip VIP (lease 5/3/1), `--disable=servicelb` |
| Redis | Valkey standalone, `appendfsync everysec` + `audioDurabilityLevel=local` (E-3) | Sentinel via valkey-helm 1.0: primary + 2 replicas + 3 Sentinels, one per node; `min-replicas-to-write 1`; persistent replicas (OD-22); `audioDurabilityLevel=replica` (latency pending E-6) |
| Gateway | 1 replica allowed; resume from Redis | ≥ 2 replicas, PDB, KEDA on live sessions per pod, memory request 1536Mi (deployment `f811949`), ≤ ~120 streams per pod |
| STT | Per-node GPU workers; fleet admission in Redis | W8 images; replicas set statically on time-sliced GPUs; KEDA opt-in (step-up latency, slots for scale-down) |
| Postgres | CNPG `instances: 1` (RPO > 0, bounded by the WAL archive) | CNPG 3 instances, `synchronous: any 1`, `dataDurability: required`, `failoverQuorum: true`, Pooler in transaction mode (OD-27) |
| MinIO / silo | Single drive | Distributed across ≥ 4 workers, XFS JBOD (OD-24, OD-28) |
| Vault | Raft, 1 voter | Raft, 3 voters (5 recommended), auto-unseal (OD-25) |
| Temporal | 512 shards | 512 shards, ≥ 2 replicas per service, SQL visibility on CNPG |
| Storage | `local-path` | Two classes (OD-23), §3.3 |
| Rollout | Drain + 1012 + resume; single replica rolls with maxSurge 1 | Same; E-5: 50 sessions × 5 rollouts, 0 frames lost, 0 finals lost or duplicated |

The lab ran Profile S plus multi-replica tiers on 3 servers + 4 CPU workers + 2 GPU workers. The Profile M stores (Sentinel, CNPG, distributed silo, Vault Raft) are merged but not yet run in the lab (E-6, E-11, E-14).

### 3.2 Minimum node counts (OD-24)
- **Profile M: 3 servers + ≥ 4 workers.** Three servers give etcd quorum (tolerates 1 loss). Four workers are the silo production minimum for distributed erasure coding (`issue-89-r3-minio-vault-longhorn` §5.1).
- **GPUs: N+1.** A lost GPU node drops speech for ~50 s (F-ak, F-bf); the survivor must carry the load. Plan ~30 streams per GPU of the lab class (RTX 2000 Ada, 70 W): one GPU alone carried ~30 streams at degraded latency and 10.8 req/s (F-ak, F-al). One node of anything gives no HA: Sentinel or Cluster on one node only protects against process failure (§4.1).
- Server sizing floor: 2 cores / 2 GB per server, 1 core / 512 MB per agent (§4.7). The lab uses 4 vCPU / 8 GB servers (E-0 §1). Node roots ≥ 60 GB (F-j).

### 3.3 Storage classes (OD-18 refined by OD-23)
| Class | What it is | Use for | Why |
|---|---|---|---|
| `local-strict` | `local-path`, or Longhorn with 1 replica and `strict-local` | Postgres, Valkey, MinIO (XFS), etcd | These stores replicate themselves. Longhorn's 2 replicas under them cause write amplification (CNPG `storage.md`, Longhorn best practices; `issue-89-r3-postgres-temporal` §4.3) |
| `longhorn-replicated` | Longhorn 1.12.x, v1 engine, 2 replicas, "Pod Deletion Policy When Node is Down" on | Stateful volumes with no application replication | Without the deletion policy an RWO pod hangs 5–7 min after node loss (§8.3 Q-7) |

- Longhorn backups never target a MinIO that itself runs on Longhorn (§5.1).
- Not classified by OD-23: Vault Raft and Temporal. The source recommends 1 replica / `strict-local` for Vault Raft too, else 3 voters × 2 replicas = 6 copies (`issue-89-r3-minio-vault-longhorn` §7.2). Temporal holds no volume (its data is in Postgres).
- Longhorn overhead on Proxmox virtual disks: pending E-15.

### 3.4 In-place S→M (§5.1, §5.10)
1. Join 2 servers and the agents to the existing `--cluster-init` server.
2. Install Longhorn and the two classes.
3. Enable the `ha-data-tier` component: Valkey replicas (`replicaof`) then Sentinels; CNPG `instances: 1 → 3`; the other stores per §5.
4. Switch clients to Sentinel by configuration only (§4.2).
5. Raise replicas, turn on KEDA.
Downtime and data kept: pending E-11. Step order, windows and rollback: §5. If E-11 fails part-way, the fallback is a fresh M install (guide §2(g)).

### 3.5 EKS at no extra cost (D-5, OD-5)
- Profile M on EC2 + gp3 in-cluster across 3 AZs. No ElastiCache, no managed Postgres.
- EBS volumes are AZ-bound: one data pod per AZ, `topologySpreadConstraints` (`maxSkew 1`, zone key, `DoNotSchedule`), PDB `minAvailable 2`, `WaitForFirstConsumer` StorageClass (`issue-89-r2-durability-ha` §3).
- Hidden cost: cross-AZ transfer at about $0.01/GB each way. Estimate ≈ $330/month for 100 sessions 24/7 replicated to 2 replicas (our arithmetic, unconfirmed inputs; OD-5 accepts it).
- Vault auto-unseal through cloud KMS (OD-25). Optional Karpenter GPU NodePool (§4.6).
- Not decided: the EKS storage class. The source recommends the EBS CSI driver for self-replicating stores rather than Longhorn on EBS (`issue-89-r3-minio-vault-longhorn` §7.7).

### 3.6 Preflight for unknown hospital clusters (AC-9)
Node count and roles; GPU model, memory, compute capability, driver and count; storage class present; AVX (CPU type `host` or `x86-64-v3`); disk fdatasync p99 with the etcd fio test against the 10 ms line (etcd v3.6 FAQ, verified in E-0 §1); Redis mode vs replica count. Disk-latency limits: pending E-12. State: merged `994fda0` (deployment `scripts/preflight-ac9.py`, `--gpu-inventory`, `--rendered`); a first full lab run is not recorded (report §5).

---

## 4. Best practices by area

Each row: the rule, why, how HOPE implements it, and its state (**Merged** with commit, **Decided** or **Rule** with the measurement behind it, **Pending** a measurement, or **Open** for a known gap).

### 4.1 Redis topology and HA
| Rule | Why | HOPE | State |
|---|---|---|---|
| Never raise `hope-redis` replicas without the HA component | N standalone pods = N independent databases; this caused the #89 "state disappeared" (§3) | CI render check (AC-10) | Merged: deployment `redis-topology` CI job, 19/19 green on `task-1184-lab`; AC-10 closed (report §3) |
| Profile M runs Sentinel via valkey-helm 1.0; Cluster only in the lab | No production-grade Valkey Cluster packaging exists (valkey-operator 0.9 alpha; OT operator lacks Valkey; Bitnami paywalled) (§8.3 Q-1/Q-2) | `ha-data-tier` component | Merged `994fda0` (deployment `task-1184-lab`, OD-22); not yet run in the lab, pending E-6 |
| ≥ 3 Sentinels on independent failure domains; replicas persist | Sentinel identifies nodes by address; a replica restarted empty can wipe the data set (`issue-89-r2-durability-ha` §2) | One Sentinel and one data pod per node, anti-affinity, `local-strict` PVCs | Merged `994fda0` (deployment); pending E-6 |
| `min-replicas-to-write 1` with a small `min-replicas-max-lag` | Stops a partitioned old primary from accepting writes that will be discarded (§4.1) | valkey-helm values | Merged `994fda0` (deployment). Failover time T_fo pending E-6 |
| Make the code Cluster-ready now | Keeps the topology a deployment choice (OD-6) | Per-session tags `stt:{<sid>}:…`, per-queue braced BullMQ prefix `bull:{<Queue>}:…`, same-slot guard (contract 50/50, F-bb), cluster-aware SCAN, dual-read window `W5B-LEGACY-KEYS` (§10.6a) | Merged `974feb47f` (W5b). Proof on a Cluster pending E-13. Remove the dual-read one release after W5b is live (guide §7) |
| Use Cluster only for data or write rate beyond one primary | 5k–12.5k XADD/s and < 1 GB do not justify sharding (§4.1); lab Valkey peaked at 438 MB at 130 streams (E-1b) | Sentinel in M | Decided (OD-22) |
| Keep AOF on a disk that cannot fill | An eviction mid-write truncated dev's AOF and the API crash-looped ~11 h (F-h); in Profile S the AOF is a single point of failure | Disk guards in tooling (F-aj); repair with `valkey-check-aof --fix` on a copy | Rule (F-h, F-aj) |

### 4.2 One connection spec and client behaviour
| Rule | Why | HOPE | State |
|---|---|---|---|
| One structured spec (`mode`, `endpoints[]`, `sentinelName`, `tls`, secret refs), declared once for TS and Python | redis-py has no Sentinel URL scheme; ~20 sites each built their own client (§4.2, §8.3 Q-3) | `redis-connection-spec.ts:27` (modes standalone/sentinel/cluster); `hope_env.redis_connection` in `packages/py-env` | Merged `edae9f8a8` |
| One factory per role: `command`, `audio-writer`, `blocking-reader`, `bullmq`, `broker` | Each role needs different retry, queue and BLOCK settings (§5.2) | `redis-client.factory.ts` | Merged `edae9f8a8` |
| `reconnectOnError` returns 2 on `READONLY`; blocking readers use `blockingTimeout`, finite BLOCK, NOGROUP recovery | Failover demotes the old primary; a hung master can stall ioredis Sentinel for minutes (`issue-89-research-redis-topology` §3) | `redis-client.factory.ts:136`; `redis-blocking.ts` | Merged `edae9f8a8` |
| Work around `redis-py#3874` | asyncio `SentinelConnectionPool` does not re-resolve the master on retries (open bug) | `packages/py-env/src/hope_env/redis_connection.py:317` | Merged `edae9f8a8`. Real failover pending E-6 |
| No `KEYS`, and no periodic SCAN, on a live path | `KEYS` blocks the server (OD-29). A guard-lease sweeper SCANned the keyspace every 5 s per gateway pod (~23 SCAN/s idle, F-ba); the STT sweep read every retained hash (6.4k ops/s idle at ×3, F-aw) | SCAN + `UNLINK` in rate limiting; index sets for sweepers (`guardrail:model-test-leases`, `{stt:admission}:open`) | Merged `edae9f8a8`, `e6b9377d9`, W8 A7. Lab: SCAN 21.4/s → 0.0/s; HGETALL 1,169/s → 0.7/s at ×3 (F-aw, F-ba) |
| Pin client timeouts explicitly; never rely on a library default | redis-py 8's default `socket_timeout` (5 s) equals the 5 s XREADGROUP BLOCK, so STT opened a new connection per session every ~4 s (F-ay) | `blocking-reader` and `pubsub` roles set `socket_timeout=None` | Merged `9cf22b6dc` (W8 A9). Lab: HELLO 4.6/s → 0.30/s, ERR 4.5/s → 0.21/s (F-ay) |
| `command` connections time out and recycle the socket; readiness reflects Redis | A partition drops packets silently: creates hung and the victim stayed Ready (E-8 r1); after heal the hand-over waited 96 s on TCP backoff (E-8 r3) | `commandTimeout` 2.5 s on the `command` role; `RedisReadinessMonitor` PING 1 s, 3 failures → `/health/ready` 503; probe 2 s × 1 (deployment `4f53c76`); `installDeadLinkRecycle` for every `command` client (OD-W7-45) | Merged `b3b46e68d`, `9732873c8`. E-8 r3 PASS: 0 frames unacked, victim out of the EndpointSlice in ≈ 4–5 s. The 96 s fix is not yet lab-checked (§7) |
| A store outage is 503 + Retry-After, never 500 | E-17 Q3: 12 creates per Valkey kill got 500 `INTERNAL.UNEXPECTED` (ioredis `Command timed out` ×8, `MaxRetriesPerRequestError` ×4) (E-17 §3.1); E-19 refresh-ticket 500 ×16 | `downstream-error.ts` maps ioredis timeouts, retry exhaustion, closed connection and OOM/LOADING/MASTERDOWN/CLUSTERDOWN/TRYAGAIN to 503; `AllExceptionsFilter` does the same for guard errors | Fixed `51402c40e`; lab re-check on the next Valkey-kill run (§7) |
| A ticket refreshed during an outage must be stored, or refused | `setex` was fail-soft, so `refresh-ticket` returned a ticket that did not exist (4401, F-ab) | `issueTicket` reads back, 503 + Retry-After; handshakes close 1013 `TICKET_STORE_UNAVAILABLE` (STT, TTS, workflow; OD-W7-46) | Merged `b3751064c` (W2e), `5eb5500a8` (W8 F8) |

### 4.3 Write path
| Rule | Why | HOPE | State |
|---|---|---|---|
| One writer connection per pod, bounded | One socket keeps per-key order; a pool moves HOL blocking rather than removing it (§3, OD-9) | Shared writer with a bounded backlog (`isAudioBacklogSaturated`); `sttStreaming.audioWriter.mode=single` | Merged `edae9f8a8`, `50997d5f2`. Decided by E-2 (D-9): at N=100 single / autopipeline / pool×4 lost 0 each, XADD p99 48 / 48 / 44 ms |
| Per-session in-flight cap, explicit shed | `maxRetriesPerRequest: null` + offline queue turned a Redis stall into unbounded memory (F-1) | `sttStreaming.audioInFlightMaxBytes` 160 KiB ≈ 5 s, shed with 1013 `AUDIO_BACKPRESSURE` (§10.2) | Merged `50997d5f2`. E-8: memory flat at 488–501 MB for a 5 min partition; shed sessions resumed, 0 frames unacked (r3). Open: a resumed client's replay trips the cap after a Redis outage (E-4 churn, §7) |
| `maxPayload` ≈ 64 KiB | 100 MiB default on a public endpoint (F-7) | `BoundedWsAdapter` (`apps/api/src/ws-adapter.ts:22`), close 1009 | Merged `50997d5f2` |
| No autopipelining; a pinned pool only for `appendfsync always` | E-2: autopipelining gave no gain and, under `always`, shed 100/100 like the single writer; pool×4 carried 100/100 with 0 lost, XADD p99 238 ms (F-r, F-aa) | `audioWriter.mode=pool` (`poolSize` 4 in the lab) opt-in | Decided by E-2 (D-9). Above 150 streams pending E-2 |
| ≤ ~120 streams per gateway pod | At ~150 streams gateway CPU reached 0.94 core p95 and XADD p99 rose to 97–227 ms in every writer mode (E-2) | KEDA per-pod threshold (§4.7) | Rule (E-2). Above 150 streams pending E-2 |
| Cap each audio stream's length and lifetime; size `maxmemory` for live streams | Untrimmed audio costs ~32 KB/s per stream (F-au); lost sessions' streams never expired (F-ac); close raised the TTL to 1 h (F-av) | `AUDIO_STREAM_MAXLEN = 10000`; W2f keepalive `PEXPIRE` ≈ 170 s; W2g `EXPIRE NX` on close | Merged (MAXLEN pre-existing), W2f, W2g `f73ba3f64`. Measured: 438 MB of 512 MB at 130 streams (E-1b). Rule: `maxmemory` ≈ 3.4 MB × peak streams + 20 %, container limit ≥ `maxmemory` + COW + ~15 % (guide §1.4) |

### 4.4 Zero-loss audio (OD-10, OD-14)
| Rule | Why | HOPE | State |
|---|---|---|---|
| Producer ack + idempotent replay; Redis alone cannot give zero loss across failover | Replication is asynchronous in Sentinel and Cluster; `WAIT`/`WAITAOF` reduce but do not remove loss (§4.1, §4.4, §8.3 Q-1) | — | Decided |
| The gateway acks the highest contiguous durable seq every 100–250 ms, never past a hole | Per-frame waits add an RTT per frame (`issue-89-r2-durability-ha` §1b); audio sent before the resume handshake was acked past a hole (F-s) | `{type:'audio_ack', seq}` every `sttStreaming.audioAckIntervalMs` = 200 (`audio-ack-tracker.ts:23`); W2d contiguity check | Merged `50997d5f2`, `c48803159` (W2d) |
| The client keeps 60 s of unacked audio and replays it paced by acks | E-18: reconnects reached the dead pod for ~45 s, past a 30 s ring (2,509 acked frames lost, OD-W7-39); a whole-ring replay into the 160 KiB cap shed 1013 (OD-W7-38) | SDK ring 1,920,000 B (W8 E4); ack-paced replay (W8 E2) | Merged `3b35a9546` (W8 E4), `eab4759a0` (W8 E2). E-18 node series: acked_missing 11,636 → 0 |
| The consumer drops duplicates by seq; the client drops a re-sent result seq | Reconnect may resend an XADD (§4.3); a resume replay re-sent finals with their original seq (E-4 final, 7 duplicate finals) | `record_frame` returns accepted (`apps/stt/src/stt/streaming/session.py:272`); both SDKs drop a re-sent `transcript` seq | Merged `50997d5f2`, `edc119391`. E-4 final: 0 gaps, duplicates dropped by seq |
| Acks wait for `WAITAOF` at the profile's level | An ack must mean "survives what the profile promises" (§5.3); before W2b the ack fired on XADD resolve (F-b) | `audio_ack` gated by `WAITAOF` at the governed `sttStreaming.audioDurabilityLevel` (`none`/`local`/`replica`) on a separate probe connection, since `WAITAOF` blocks its own connection (F-c) | Merged `ff42e8399` (W2b). `replica` (Profile M) latency and failover pending E-6 |
| Profile S durability: `appendfsync everysec` + `WAITAOF 1 0` (`audioDurabilityLevel=local`) | `everysec` alone can lose about 1 s on a node crash; `always` is capped by the disk's fdatasync rate (258/s on the lab disk) and shed all 100 sessions with the single writer (F-r) | E-3: `local` matches `none` (XADD p99 42 vs 48 ms), 950/950 waits met, 0 lost | Decided by E-3. AC-3 PASS: E-4 final, 0 of ~450k acked frames lost across kill -9 ×1 and forced restart ×5, old and W2d SDK (report §3) |
| Clients detect a dead path by ack stall, not by socket events | A node loss under a gateway froze 23/23 sessions with no close or error: the socket ends at the ingress, which stays up (F-bg) | `sttStreaming.clientAckStallTimeoutMs` 10 s (W8 E1, OD-W7-34); SDK connect timeout 10 s (OD-W7-40); audio held until `ready` (W8 E4); gateway pre-handshake buffer (W8 E5) | Merged `d704563de` (W8 E1), `3b35a9546` (W8 E4), `52b680d18` (W8 E5). E-18 PASS: 0 acked lost, resume p95 14.6–22.1 s (F-bi) |
| Verify transcripts on the client, not only the audio stream | Audio intact did not mean finals intact: 17 utterances lost on node loss, 24 on Redis kill -9 (E-19 before the fixes, F-bk) | STT claim + re-decode (F1), result durability (F2), session start and finalize (F3) | Merged `1dfbda371` (W8 F1), `478d1a805` (W8 F2), `2af762f1f` (W8 F3). E-19 r2 PASS: 0 `utteranceIndex` holes in 5 runs × 16 sessions |

SLA wording (§5.3): acked audio is never lost; unacked audio is lost only if client and server fail together. Since W2b "acked" means "the `WAITAOF` at the profile's level returned": in S (`local`) the frame is fsynced to the node's AOF; in M (`replica`) it is also on a replica's AOF (pending E-6). The client's 60 s replay ring covers unacked audio.

### 4.5 Resume on any pod and drain (OD-12, OD-15, OD-16)
| Rule | Why | HOPE | State |
|---|---|---|---|
| Keep session record, result ring, grace deadline, last ack seq and an epoch-fenced owner lease outside the pod | A bare TTL lease allows two owners after a pause (§4.5) | `SttSessionStateStore` (`stt-session-state.store.ts:193`), keys `stt:gw:{sid}:state` and `stt:gw:{sid}:ring`, epoch compare-and-set in Lua; 404-over-403 kept | Merged `50997d5f2`; AC-1 integration suite 10/10 on real Redis (§10.2). E-18: gateway pod force-kill, 28/28 sessions resumed, 0 acked lost |
| SIGTERM drains, never aborts: readiness false → refuse handshakes 1012 → flush writes → final acks → close 1012 → release leases | F-6 aborted every session on each rollout | `stt-ws.gateway.ts:3043` | Merged `50997d5f2`. E-5 PASS: 50 sessions × 5 rollouts, 412,555/412,555 frames acked, 7,862 finals with 0 holes, 331 closes all 1012 and resumed |
| Close 1012 on drain, never 1001; 1013 + `{code, scope?, retryAfterSeconds}` when over capacity or shedding | 1000/1001 invalidate a session in Discord-style protocols (§4.5) | Wire contract §10.2 | Merged `50997d5f2` |
| Clients reconnect with jitter above the server hint; reconnect on by default | Avoids a reconnect herd (§4.5) | `retryAfterSeconds` is a floor + jitter; `autoReconnect` default on when `refreshTicket` is wired | Merged `50997d5f2`. Open: after a Redis outage only about one resume in two succeeds (E-4 churn, §7) |
| Size the grace period for the drain and a store restart, not for consultation length | 15 s grace was shorter than a Redis restart plus reconnect, so resumes stalled (F-z) | `resumeGraceMs` 60 s; capture lease 180 s (≥ 2 × grace); cache connect timeout 2 s (OD-W7-19, OD-W7-19a) | Merged `78054076b` (W2e). E-5 drained 50 sessions with it |
| Grace expiry never finalizes on an unanswerable ownership check | E-8 r2: a fast-failing check finalized 5/10 sessions already resumed on the healthy pod | `expireGrace` re-checks every 5 s; finalize only on a positive "still ours" | Merged `e5ae92cfa`. E-8 r3 PASS |
| STT workers: stable id, periodic orphan sweep, atomic claim, hand-off at the utterance boundary | Random ids and start-only recovery orphaned sessions (F-14) | `stt-<pod name>`; open-session index sweep (W8 A7); Lua lease `stt:wo:{sid}:lease` (`worker_lease.py:13`); `begin_drain`; lease TTL 15 s (OD-W7-24a) | Merged `50997d5f2`, `86df7fb90` (W8). W8 K3: force-kill lost 0 of 125,011 acked, 0 duplicate finals; E-9 STT: drain handed off 5 live sessions, next final 0.5–1.3 s. Open: no rebalance after a force-kill (50/34/16, F-az). CPU node loss pending E-7 |
| Ingress: retry + short dial everywhere; passive health check on the STT reconnect route only | Without it reconnects hit the dead pod until its endpoint leaves the Service (~45–60 s, F-bi). Traefik's passive check ejects on any 5xx, and the API answers 503 by design, so on all routes three text 503s blacked out the API (44 of 46 requests failed, OD-W7-43) | Traefik retry (3 attempts) + 3 s dial on all routes; one IngressRoute with `stt-reconnect` (WS `/ws/stt/stream` + `refresh-ticket`) carrying `passiveHealthCheck` (failureWindow 10 s). Active checks are unsupported for Service backends on Traefik 3.6.9 (OD-W7-41) | Rule (OD-W7-41, OD-W7-43). E-18 §17: 24/24 frozen sessions resumed on the first attempt, p50/p95/max 14.6/22.1/28.1 s, 0 `no available server` while REST took 345 × 503 |
| Idempotency keys on creating POSTs | A kill after insert and before the response (lost ack) can make a client retry duplicate; E-5 could not aim it; non-stream text returns 504 after the server completed (E-20) | — | Open (E-5, E-20; §7) |

### 4.6 Admission and per-tenant caps (OD-19, OD-31)
| Rule | Why | HOPE | State |
|---|---|---|---|
| Admit fleet-wide, not per pod | Per-pod `CapacityGuard` cannot see the fleet (F-13) | Lua counters under `{stt:admission}`, leases reclaimed from heartbeats (`apps/stt/src/stt/streaming/fleet_admission.py:52`); dead pods' addresses pruned each beat (W8 A8b) | Merged `54b2d260f`, `b079a64a7`. E-10 PASS on the lab's Valkey |
| Refuse explicitly over capacity; protect admitted sessions | Silent degradation breaks the latency SLO (AC-5) | HTTP 429 `STT_CAPACITY_EXCEEDED` + `Retry-After`; WS 1013 with the same body | Merged `54b2d260f`. E-10 PASS: fleet cap 10 of 12 admitted, tenant cap 6 of 8; admitted lag p50/p90 157/766 ms vs 160/1006 ms uncapped. Open: vox-node never retries a refused create |
| The fleet cap is required, never 0 (unlimited) | Above the ASR knee unconsumed audio is not trimmed: E-9 r2 grew Valkey 92 → 512 MB in ~13 min, ~343 s of refused writes, 35/100 sessions lost audio (OD-W7-47) | `stt.capacity.maxStreams` at 70–80 % of the measured knee; store-memory admission (429 `store_memory`) + `RedisMemoryFillingFast` (W8 F9) | Rule (E-9 r2, OD-W7-47). E-8 r3: 0 × 429 `store_memory` in normal load |
| Per-tenant share is platform-admin only | The STT fleet is shared GPU capacity; a tenant raise takes from every other tenant (OD-31) | `stt.capacity.perTenantMaxStreams`, tenant → SYSTEM, `globalOnly: true` (`stt-runtime.descriptors.ts:684`); batch `stt.batch.perTenantMaxInFlight` same rule | Merged `54b2d260f`, `a639d4765` |
| Set entitlement overrides for large tenants | `maxConcurrentSessions` (ENTERPRISE 150, PRO 25, STARTER 5) is a concurrency cap: session 151 gets 429 `DOMAIN.QUOTA_EXCEEDED` (F-w) | `PUT /admin/entitlements/tenants/:tenantId` | Rule (F-w) |
| Defaults from the measured knee at 70–80 %; never auto-detect | Auto-detect chose 5 streams on a CPU pod and refused 95/100 (F-q) | `stt.capacity.maxStreams` (SYSTEM), `stt.streaming.maxConcurrent` per pool; any GPU without a measured profile uses the conservative floor until calibrated (OD-32) | Rule. Lab values: E-1 (§4.13) |

### 4.7 Autoscaling (OD-11)
| Tier | Primary signal | Secondary | Scale-down | State |
|---|---|---|---|---|
| `hope-api` | `hope_gateway_sessions_active{state="live"}` per pod (`stt-gateway.metrics.ts:125`), threshold 20 | Worst pod's XADD p95, CPU, memory (memory request 1536Mi) | 30 min window, one pod per 10 min, drain 1012, PDB | Merged `994fda0`, `f811949` (deployment). E-9 PASS: 2→3 at 48 sessions, 3→4 at 67; 4→3 under load resumed 34/34 drained sessions in 0.04–0.54 s; idle 3→2 at +329 s at 1536Mi (r3b) |
| Live STT | Slot occupancy (fleet sessions / free slots) | EOU→final p95, **step-up only and only while sessions are live** | Slots, through hand-off | Merged `4794699`, `3329635` (deployment). E-9 STT: scale-up 2→3→4 PASS; drain 4→3 with 16 live sessions PASS (2026-11-25, lab `6b8754237`). The live-session gate `3329635` is unit- and promtool-checked only, not lab-verified |
| vLLM ASR pool | `hope:inference_replica_waiting:sum` + latency p95 (inference-scaling standard) | RTF | Existing standard | Existing standard. Open: the ASR client sent almost every request to one of two pools in E-9 STT (guide §2(d)) |
| Batch STT | Temporal backlog per pool (KEDA Temporal scaler, community-maintained) | Job wait | — | Open: no Temporal ScaledObject and no batch-worker manifest exist (E-17 setup); pending E-17 |
| GPU nodes | Fixed on-prem; optional Karpenter GPU NodePool on EKS | — | — | Optional |

Rules:
- Never scale on GPU utilisation (a duty-cycle metric that cannot be attributed per container under time-slicing, `issue-89-r2-autoscale-rollout` §1). Install KEDA through Argo from Git only; set `ignoreNullValues: "false"` plus `fallback` on Prometheus triggers.
- **Never use a plain `max` p95 `Value` latency trigger for STT.** It asks for ceil(N × p95 / bar) pods, and added pods take only new sessions, so it cannot lower placed sessions' p95: in E-9 STT it held 4 pods for the whole hour of load. Latency steps up only, gated on live sessions; slots decide scale-down (deployment `4794699`, `3329635`).
- **A memory trigger is a percentage of the request.** Keep the idle working set after hours of load under 80 % × (N−1)/N of the request (53 % for min 2): at 512Mi the gateway pinned itself at max with zero load, at 1Gi 3→2 never happened (idle 56 %); 1536Mi gives idle 29–32 % (E-9 r3b, guide §2(b)).
- **Sessions do not rebalance on scale-out** (gateway peak 41/39/14/2; STT 18/18/12/0). Set the per-pod threshold from the busiest pod: ≈ 0.75 × knee ÷ 2 (guide §2(b)).
- Pre-pull images on every node a scaler can use: a cold node added up to 9 min to a gateway scale-out, and STT pods were Ready 3–8 min after scale-up (E-9, E-9 STT).
- Never throttle `/metrics`: the gateway answered its own scrapes 429 for 16 min and KEDA lost both triggers (fixed `d3ca3db34`).
- An HPA period limit counts from the start of the period, so a scale-down can remove 2 pods after a recent scale-up (E-9 STT 4→2); add a Percent policy with `selectPolicy: Min` if hand-off bursts must stay single.
- Scale-down without drain cuts sessions (AC-7); with drain it cut none (E-9, E-9 STT).

### 4.8 GPU placement
- **GPU-agnostic (OD-32).** The target GPU is unknown: any model, one GPU or many. Preflight discovers model, memory, compute capability and count per node; capacity comes from a calibration sweep on the target; topology runs from one GPU (Profile S) to many GPU nodes (Profile M). State: rule decided; preflight merged `994fda0` (deployment); calibration method proven by E-1, E-1b, E-1c.
- **N+1 GPUs; ~30 streams per GPU of the lab class.** Two RTX 2000 Ada (70 W) top out at ~21 ASR req/s, ~10.6 per GPU, at 92–93 °C with KV ≤ 16 % (E-1c); one GPU alone carried ~30 streams at degraded latency (F-ak). Plan GPUs for requests/s, not streams; re-measure on every other card (OD-32).
- **Raise the vLLM connection's `max_concurrent` with the GPU count, not with STT replicas**: STT divides it over live STT workers (F-be). On the lab GPUs 32 already saturates; 64 added 2.6–7.6 % throughput but cut EOU→final p95 (n100 23.9 → 17.7 s). Use ~16 per GPU of this class (guide §2(d)).
- **A GPU-node loss fails ~2.5 % of finals in the ~50 s stale-endpoint window**, after W8 D2/D3/D3b (12 of the window's finals, 0 sessions lost, E-7 on build 1760). Retries cannot remove it at the 8 s live budget (p ≈ 1/32 per final, F-bf); an endpoint-aware client can (§7).
- Where GPUs are passed through to VMs (the lab, Proxmox sites), one physical GPU per GPU VM: passthrough VMs cannot live-migrate, and two GPUs give at most two GPU nodes (§6.1, §4.7). Sharing one card across VMs needs licensed vGPU, which is not available (§6.1).
- Taint GPU nodes `nvidia.com/gpu`; time-slicing per node by label (`components/gpu-sharing`: `whole`, `ts-2`, `ts-4`, `ts-8`, never in `base/`). State: merged `994fda0` (deployment).
- Time-slicing gives no memory or fault isolation and no proportional compute; capacity comes from measured slots (§5.7). Measured: LM Studio time-sliced with vLLM halves LM Studio (0.83 → 0.4 req/s) and doubles the co-located ASR p95 (1.6 → 2.6–3.7 s) (F-aq). Keep ASR and LLM on separate GPUs where latency matters; the E-9 STT ASR knee was ~16–20 sessions fleet-wide with one GPU shared with LM Studio, against ~64 in E-1 with both GPUs free.
- **Every GPU engine declares an ephemeral-storage request, and ASR has a higher PriorityClass than batch and LLM engines.** Without them DiskPressure evicted LM Studio and vLLM and garbage-collected the 9.7 GB vLLM image (~11 min of lost ASR on that GPU, F-am). Never put an ephemeral-storage limit on a pod with a FUSE mount under an emptyDir: it counted the 22 GB bucket and evicted LM Studio within ~60 s (F-ap).
- **LM Studio stays a singleton** (OD-W7-24g): ~0.4 req/s and ~60 output tok/s when sharing a GPU, cap concurrency at `LMS_PARALLEL` 8, cold start 99 s; a restart takes text down ~2 min, so configure an agent fallback model (F-aq, F-ar; `OD-W7-24g-lmstudio-x1.md`). The model-residency preview ignores a co-tenant vLLM on the same GPU (it said "fits" at 81.6 % real use; §7).
- Check every model a pipeline binds is in the bucket before rollout, and preload it: punctuation never loaded in the lab and stood down per session (F-bd, #82).
- GPU VMs: `balloon: 0`, CPU `host` or `x86-64-v3` (the default has no AVX) (§4.7).

### 4.9 Queues: BullMQ and batch transcription on Temporal (OD-19, OD-26)
| Rule | Why | HOPE | State |
|---|---|---|---|
| BullMQ jobs survive pod loss and a store restart with the shipped defaults | E-17 Q: 15,296 API writes each audited exactly once across a gateway force-kill, gateway 2→3→2, a checkpoint-worker kill and a Valkey SIGKILL (14–15 s of errors, no partial rows) | attempts 3, exponential backoff 1 s; BullMQ lock/stall defaults (30 s, 30 s, 1); Valkey AOF `everysec` | Lab: E-17 BullMQ PASS 4/4 (2026-11-25, `E-17-queue-fault-tolerance.md`). Stall reclaim not exercised (ms jobs) |
| Make side-effect jobs idempotent before relying on stall reclaim | AuditLog/SysEvent jobs have no jobId dedupe; a reclaim after the write would duplicate (E-17 §6) | — | Open (§7) |
| A worker loss fails a checkpoint export closed | E-17 Q2b: the export ended FAILED `WORKER_LOST` after 166 s, no partial archive, not retried (attempts 1) | Operator re-runs; consider `attempts: 2` | Open: document the manual re-run (E-17 §6) |
| Batch STT runs on Temporal, one activity queue per GPU pool, heartbeat checkpoints, bounded retry | Dramatiq is not Cluster-compatible and needs a custom Sentinel client (§5.8) | `apps/stt/src/stt/transcription/temporal/`; chunk-level resume (`decode_memo.py`) | Merged `a639d4765`, behind `stt.batch.engine`; Dramatiq stays default until the flag flips. Deployment gaps found by E-17: no batch-worker manifest, no Temporal ScaledObject, `hope-api` lacks `TEMPORAL_ADDRESS`/`TEMPORAL_NAMESPACE`, no hope-stt Vault AppRole (lab one approved, OD-W7-50). Pending E-17 |
| No PHI in Temporal payloads | Workflow history is persisted | Vault Transit codec + claim-check, fails closed (`packages/py-env/src/hope_env/vault_transit.py`) | Merged `a639d4765` |
| `numHistoryShards = 512` fixed before first install | Immutable after install (§8.3 Q-8) | Dev rebuilt 4 → 512 on 2026-11-20, verified `historyShardCount: 512` (W0b); lab rebuilt too (OD-W7-27) | Done in dev (deployment `1013a64`); new environments merged `b7ac748` (deployment) |
| Remove Dramatiq one stable release after the flip | Last Cluster blocker (§5.10) | — | Planned |

### 4.10 Data-tier HA (OD-20, OD-23 to OD-28)
| Store | Rule | Why | State |
|---|---|---|---|
| Postgres | CNPG 3 instances, `synchronous: {method: any, number: 1}`, `dataDurability: required`, `failoverQuorum: true` | RPO 0: writes pause rather than lose clinical data if every standby is lost (OD-27; `issue-89-r3-postgres-temporal` §4.2) | Merged `b7ac748` (deployment `task-1184-lab`); failover s and RPO pending E-14 |
| Postgres | Pooler in **transaction** mode, `max_prepared_statements > 0`, no `pgbouncer=true`; migrations and Temporal straight to `-rw` | Prisma needs transaction mode; advisory locks used by migrate do not work through it (§8.3 Q-4) | Merged `b7ac748` (deployment); not run in the lab, pending E-11 |
| Postgres | Out-of-band Jobs (Temporal shard rebuild, dumps) need an ingress allow | With network policies on, Postgres admits only listed apps, so the Job is refused and changes nothing (F-as) | Open: add the allow or run the steps from the database pod (guide §2(g)) |
| Postgres | Barman Cloud backups with WAL archive | In S the archive is the only RPO protection (§8.3 Q-4) | Partial: W6b merged `b7ac748`; not exercised in the lab, pending E-14 |
| MinIO / silo | Distributed, ≥ 4 hosts, XFS JBOD, no RAID or Longhorn replication underneath | Silo's production minimum; EC already gives redundancy (§8.3 Q-5) | Merged `b7ac748` (deployment); needs 4 hosts in the lab; pending E-14 |
| Vault | Raft, 3 voters (5 recommended), anti-affinity, auto-unseal (KMS on EKS, Transit or HSM on-prem) | Shamir needs a manual unseal on every pod restart, which breaks unattended HA (§8.3 Q-6) | Merged `b7ac748` (deployment); failover pending E-14 |
| Temporal | ≥ 2 replicas of frontend, history, matching, worker on HA Postgres; SQL visibility | Upgrade guide minimum; behaviour across a Postgres failover is UNVERIFIED (§8.3 Q-8) | Merged `b7ac748` (deployment); pending E-14 |
| k3s etcd | 3 servers on low-latency disks; `k3s etcd-snapshot` every 12 h, keep 5; no CI builds on the etcd host | etcd p99 WAL fsync should be < 10 ms (E-0 §1); a CI build pushed it to 111–400 ms (F-n), and a CPU-only quiet check misses the disk phase (F-ae) | Lab: 13–29 ms on this host, accepted as a control metric (D-E0-3); runs re-run above 50 ms (OD-W7-6) |

### 4.11 Backups and restore testing
| Rule | Why | HOPE | State |
|---|---|---|---|
| Before every destructive window: logical dump of every database + roles + a Valkey RDB, checksummed | A window can fail half way (W0b's first dump failed in 1 s) | 2026-11-20 05:17Z: 5 DB dumps, `globals.sql`, `valkey.rdb`, `SHA256SUMS` (§9.1a) | Done for W0b |
| Keep an off-host copy; never back up only to the disk or the MinIO you are protecting | The nightly pgBackRest job writes to MinIO in the same cluster; W0b's dump PVC shares the disk with live Postgres (§9.1a; W0b results) | Off-host copy on Proxmox `medisk`, `sha256sum -c` 8/8 | Done. Note `medisk` is a USB exFAT disk with no file permissions (§9.1a) |
| A backup counts only after a restore test | Unrestored dumps are guesses | `hope` 125/125 tables, `temporal` 36/36, 0 errors, in a `--network none` container (§9.1a) | Done 2026-11-20 |
| Profile M: CNPG Barman WAL archive + PITR, Longhorn recurring backups to an external target, etcd snapshots | Continuous RPO instead of point dumps (§8.3 Q-4, Q-7; §4.7) | — | Partial: W6b merged `b7ac748` (deployment); restore not tested in the lab, pending E-14. Vault Raft snapshots are not specified in the README yet |
| Backups contain PHI | §9.1a | Never copied to a workstation or a repository | Rule |

### 4.12 Observability and alerts (§5.9)
- Per-hop latency is the answer to #89: gateway→Redis ack (`stt_gateway_audio_xadd_seconds`), ingest lag (`stt_ingest_lag_seconds`), decode, relay (`stt_gateway_relay_lag_seconds`), EOU→final (F-8). Published by E-1 (AC-11 closed, report §1). Ack metrics added by W8 E3 (`32c23357d`).
- **Scrape every replica, not the Service.** A ClusterIP target sees one random pod per scrape, so a lost pod only flaps and counters read false resets (process_start_time changed 118–130×/h with 0 restarts). Headless `-metrics` Services per tier and node-exporter per node (deployment `89d44ac`); recording-loss rules prefer per-pod series (`d7cbc6c`). Verify: `count by (job) (up)` equals Ready pods. State: Fixed; E-16 PASS on the fixes (`E-16-monitoring.md` §6).
- **Alert on a log shipper that is up but silent** (`LogShipperSilent`, deployment `8ccf657`, gated in `4a0c985`): stale discovery hid two nodes' logs. NLP `/metrics` scraped since `4a0c985` (2/2 replicas). State: Fixed; E-16 §6.1 PASS 3/3.
- Alerts (merged `994fda0`, deployment): Redis memory at 70 % (`RedisMemoryHigh`) and fast fill (`RedisMemoryFillingFast`, W8 F9), writes rejected, AOF errors, failover events, replica lag, Sentinel quorum, XADD p99, ingest and relay lag, dropped frames, fleet admission unenforced; recordings lost and chunk uploads failing (`cff39bd`, counter `4e281f2ba`). E-16 PASS 4/4 induced failures in Profile S; failover, replica, Sentinel and CNPG alerts pending E-14.
- Add (follow-up, guide §7): kube-vip lease loss or restarts (each moved the Traefik VIP and closed every live socket, 3 waves in E-9 STT); Valkey `errorstat_*` and HELLO/s against session count (F-ay).
- Control metric for every lab run: etcd WAL fsync p99 over the run window, re-run above 50 ms (D-E0-3, OD-W7-6).
- Sessions gauge counts live sessions only, so the scaler does not fight a drain (`issue-89-r2-autoscale-rollout` §1). Merged `d711d0004`.

### 4.13 Capacity planning
- **Calibrate every environment (OD-32):** run the E-1 sweep (16/32/64/100/130 streams) on the installed GPUs, in their real co-tenancy, and set `stt.capacity.maxStreams`, `stt.streaming.maxConcurrent` and the vLLM `max_concurrent` from the knee at 70–80 %. Lab numbers never transfer to another card.
- Inputs (§1.5): 32 KB/s per session; 100 sessions ≈ 3.2 MB/s and 5k–12.5k XADD/s; consultations up to 30+ min.

| Quantity | Lab measurement | Planning rule |
|---|---|---|
| Streams per STT replica | knee ~64 at STT ×1 (EOU→final p95 2.7 s; 44 s at 100), one core (E-1, F-af) | ~30 per replica; STT ×2 halves the tail (n100 p95 43.7 → 23.9 s, E-1b) |
| Requests per GPU (whisper-large-v3-turbo, RTX 2000 Ada) | ~10.6 req/s per GPU, ~21 for two (E-1c) | GPUs for requests/s, then +1; ~30 streams per GPU of this class |
| Streams per gateway pod | CPU 0.94 core p95 at ~150 (E-2) | ≤ 120 per pod; min 2 pods in M |
| Valkey memory | 438 MB of 512 MB at 130 streams (E-1b); AOF rewrite ~1 per min under churn, COW ~34 MB | `maxmemory` ≈ 3.4 MB × peak streams + 20 %; container limit ≥ `maxmemory` + COW + ~15 % |
| Gateway memory | idle 29–32 % of 1536Mi; busiest pod 709 Mi at 54 sessions (E-9 r3/r3b) | request 1536Mi, limit 2Gi |
| STT memory | fresh 0.4–0.8 GiB; ~4.1 MiB per recorded minute per side; capture off 0.3 MiB/min; finalize peak 1.51× live (W9, F-an) | limit ≥ fixed + streams × 4.1 MiB × recorded minutes × sides + 1.51 × the live buffer of sessions finalizing together. Retained memory on Linux pending W9 |
| LM Studio | 0.4 req/s sharing a GPU, 0.83 alone (F-aq) | cap at its parallel slots |
| Text | engine-bound: ~0.55 req/s, ~85 tok/s on gemma-4-e2b; `hope-text` < 0.1 core (E-18b) | 2 text replicas for HA; scale engines for tokens/s |
| Tenant ceiling | ENTERPRISE 150 (F-w) | override ≥ the tenant's peak |

Worked arithmetic for 100 streams (formulas, not a measurement): STT ⌈100/30⌉ = 4 replicas; GPUs ⌈100/32⌉ + 1 = 5; gateway max(2, ⌈100/120⌉) = 2; Valkey `maxmemory` ≈ 3.4 MB × 100 × 1.2 ≈ 410 MB (formula above).

---

## 5. Scale-out runbook outline (S → M)

Order from the dependencies in §5.10 (Temporal needs HA Postgres; Barman backups need object storage; clients must already speak Sentinel). Per-store runbooks are merged (deployment `docs/data-tier-ha-s-to-m*.md`, `b7ac748`); durations and data kept are pending E-11. Every window follows §6.1: announce, pause Argo auto-sync, back up with an off-host copy and a restore test (§4.11), act, verify, resume Argo.

| # | Step | Window | Rollback | Proof |
|---|---|---|---|---|
| 0 | Preconditions: S installed with `--cluster-init`; W1, W2+W3, W5b in the running build (W5b order: API before STT and harness, BullMQ drained); preflight passes (AC-9); backups taken and restore-tested; after any upgrade, the release's data step ran and one STT session and one text call work (F-bl) | none | — | Preflight report; smoke |
| 1 | k3s: join 2 servers and the agents; kube-vip VIP, lease 5/3/1; `--disable=servicelb`; taint servers and GPU nodes | Online | Remove the joined nodes | E-0: VIP 3.8–4.8 s graceful, 7–15 s hard stop (F-m) |
| 2 | Storage: install Longhorn 1.12.x (`open-iscsi`, `nfs-common`, multipath blacklist); create `longhorn-replicated` and `local-strict` | Online | Uninstall; nothing uses it yet | Pending E-15 |
| 3 | **Valkey:** add `replicaof` replicas on `local-strict`, then 3 Sentinels (valkey-helm); flip clients to `REDIS_MODE=sentinel` by config; no key change thanks to hash tags | Rolling client restart; sessions resume (1012) | Flip back to standalone on the original primary, whose PVC is kept | Pending E-6, E-11 |
| 4 | **Postgres:** add the out-of-band Job ingress allow (F-as); CNPG replica cluster via `pg_basebackup` from the StatefulSet, then promote (check collation and image compatibility first; fallback `initdb.import` offline); then `instances: 1 → 3`, sync stanza, Pooler in transaction mode | Write freeze for the promotion (seconds, pending E-11) | Keep the old StatefulSet read-only; repoint `-rw` | Pending E-14 |
| 5 | **Temporal:** move `temporal` / `temporal_visibility` to the CNPG `-rw` service; ≥ 2 replicas per service; shards stay 512 | Drain like W0b: gate starts, let in-flight workflows finish or terminate with owner approval, stop workers | Rename-aside copy kept, as W0b did (`*_pre512`) | Harness ping workflow (W0b step 12); pending E-14 |
| 6 | **MinIO:** new distributed silo on ≥ 4 workers (XFS, `local-strict`); export bucket and IAM config; `mc mirror`; final mirror under a write freeze; switch the endpoint | Write freeze for the final mirror | Point back to the single-drive silo, kept read-only until verified | Pending E-14 |
| 7 | **Vault:** offline `vault operator migrate` file → raft; `raft join` voters 2 and 3; seal migration to auto-unseal (`vault-seal-migration.md`) | Vault down during migrate; running pods keep their cached secrets, new pods cannot start (source inference, UNVERIFIED) | Restart on the kept file storage | Pending E-14 |
| 8 | Workloads: gateway ≥ 2 replicas + PDB, 1536Mi; KEDA ScaledObjects; STT on W8 images with `p2c` + owner routing; pre-pull images on scaling nodes | Online | Remove ScaledObjects; HPA on CPU; STT back to 1 replica, then the W8 switches | E-5 PASS, E-9 PASS, W8 acceptance PASS |
| 9 | Verify the whole profile: failure experiments on each store, then AC-2/AC-4/AC-8 | — | — | AC-2 by E-5; AC-8 GPU half by E-7, gateway/STT by E-18; AC-4 pending E-6; stores pending E-11, E-14 |

Store-specific traps: a Valkey replica that restarts empty wipes the data set (step 3); a collation mismatch silently corrupts indexes (step 4); Argo ignores Helm hooks when native hooks exist, so Temporal's schema job ordering needs care (step 5); single-drive silo cannot be expanded in place (step 6, OD-28); a config written to a boot-read STT setting reaches STT only after the gateway serves it, so restart STT after that (F-bc).

---

## 6. Anti-patterns to avoid

| Anti-pattern | What #89, the research or the lab showed | Do instead |
|---|---|---|
| Scaling a standalone Valkey StatefulSet's replicas | N independent empty databases; session state "disappeared" (§3) | Sentinel via valkey-helm; AC-10 render check |
| A writer pool or autopipelining to fix #89 | E-2: no gain at 100 streams; the tail follows gateway CPU; autopipelining shed 100/100 under `always` | One bounded writer; pool only for `appendfsync always` (F-aa) |
| `appendfsync always` with the single writer | Capped by the disk's fdatasync rate (258/s); shed all 100 sessions (F-r) | `everysec` + `WAITAOF local` in S |
| Hash tags as a performance fix | They matter only on Cluster (§3) | Tag for Cluster-readiness, per session, never per tenant or constant |
| Sentinel or Cluster on one node, called HA | Protects only against process failure (§4.1) | Profile S is honest: standalone + backups |
| Replicas without persistence | A replica restarted empty can wipe the data set (§4.1) | Persistent replicas on `local-strict` |
| Fleet cap left at 0 (unlimited) | Above the ASR knee Valkey filled in ~13 min and 35/100 sessions lost audio (E-9 r2) | Cap at 70–80 % of the knee; store-memory admission |
| Autoscaling on GPU utilisation | Duty-cycle metric; no per-container attribution under time-slicing (§4.6) | Slots, queue, latency (OD-11) |
| A `max` p95 `Value` latency trigger for STT | Held 4 pods for the whole load; added pods cannot lower placed sessions' p95 (E-9 STT) | Step-up only, gated on live sessions; slots for scale-down |
| A memory trigger on a small request | 512Mi pinned the gateway at max with zero load; 1Gi blocked 3→2 (E-9) | Idle after load under 80 % × (N−1)/N of the request (1536Mi) |
| CPU-only HPA for a socket-bound gateway | CPU lags session load (§2.3, §4.6) | Sessions per pod primary |
| Abort-all on SIGTERM, or 1001 on drain | Every rollout killed sessions (F-6); 1001 is non-resumable in Discord-style protocols | Drain + 1012 + resume |
| Grace period sized for a 30-minute consultation, or shorter than a store restart | Rollouts become hours long (§4.5); 15 s stalled resumes after a Redis restart (F-z) | 60 s grace, 180 s capture lease |
| Finalizing when ownership cannot be checked | Finalized sessions already resumed elsewhere (E-8 r2) | Re-check; finalize only on a positive answer |
| Trusting socket events to detect a dead node | 23/23 sessions froze silently behind the ingress (F-bg) | SDK ack-stall reconnect + connect timeout + 60 s ring |
| A passive health check on every ingress route | Ejects a healthy gateway on any 5xx; three 503s blacked out the API (OD-W7-43) | Passive check on the STT reconnect route only |
| Library-default client timeouts | redis-py 8's 5 s default equalled BLOCK: a new connection per session every ~4 s (F-ay); no command timeout hung creates in a partition (E-8 r1) | Pin every timeout per role |
| Unbounded queues and payloads | `maxRetriesPerRequest: null` + offline queue; 100 MiB frames (F-1, F-7) | In-flight caps, 1013 shed, 64 KiB |
| A store outage reported as 500 | 12 × 500 `INTERNAL.UNEXPECTED` per Valkey kill (E-17) | 503 + Retry-After (`51402c40e`) |
| Per-pod admission | Refusals and overload invisible to the fleet (F-13) | Fleet admission in Redis |
| Tenant admins raising their own share | Takes GPU capacity from every other tenant (OD-31) | Platform-admin only |
| Treating time-slices as capacity | No memory isolation, no proportional compute (§5.7); LM Studio halved and ASR p95 doubled when sharing (F-aq) | Measured slots; ASR and LLM on separate GPUs |
| Adding STT replicas to get more GPU throughput | STT splits the vLLM cap over its workers (F-be) | Raise `max_concurrent` with the GPU count |
| GPU engines without ephemeral-storage requests | DiskPressure evicted vLLM and deleted its image (F-am) | Requests on every engine; ASR PriorityClass |
| Checking only audio in a failover drill | Finals were lost with every frame durable (F-bk) | Verify one final per `utteranceIndex` on the client |
| `/health` as proof after an upgrade | All pods ready while 0/16 STT sessions started (F-bl) | Smoke one session per inference path |
| Longhorn 2 replicas under Postgres, Valkey, MinIO, Vault | Write amplification, 6 copies (OD-23) | `local-strict` |
| Longhorn backups to a MinIO on Longhorn; backups on the protected disk | Circular failure (§5.1, §9.1a) | External target, off-host copy |
| Restoring one etcd member from a VM snapshot | Rewinds that member (§4.7) | `k3s etcd-snapshot` |
| etcd on a shared slow or busy disk | p99 13–29 ms in the lab; 111–400 ms during a CI build (F-n) | Dedicated low-latency disks; no CI on the etcd host; fio in preflight |
| Changing Temporal shards after install | Immutable (§8.3 Q-8) | 512 at install |
| Expanding a single-drive MinIO | Not supported (§8.3 Q-5) | New distributed deployment + mirror |
| Shamir unseal in an HA Vault | Manual unseal on every restart (§8.3 Q-6) | Auto-unseal |
| Bitnami images, Spotahome operator | Paywalled; archived (§4.1) | valkey-helm |
| `KEYS` or a periodic keyspace SCAN on a live path | Latency hazard; ~23 SCAN/s idle per pod (F-ba) | SCAN once; index what a sweeper reads |
| Assuming unlocked scheduled jobs are unsafe on N pods | Cron audit: 0 duplicate emails, webhooks or charges; 12 jobs only repeat work (guide §2(b)) | Lock or prove idempotence per job; replicas > 1 are safe |

---

## 7. What remains to prove

Proven in the lab (report §3): E-0 (partial, VIP RTO accepted), E-1/E-1b/E-1c, E-2 up to ~150 streams, E-3, E-4, E-5, E-7 GPU half, E-8, E-9 (gateway and STT), E-10, E-16, E-17 BullMQ half, E-18, E-18b, E-19, E-20, W8 acceptance. AC-1 and AC-10 are closed outside the lab (report §3). Every run reports etcd fsync p99 as a control metric (D-E0-3).

### 7.1 Experiments not run yet
| E | Experiment | Pass | Closes | State |
|---|---|---|---|---|
| E-2 > 150 | Writer and gateway beyond ~150 streams | XADD ack p99, loop lag, CPU, order | OD-9 above 150 | Pending E-2 (the W2d matrix was confounded; needs the entitlement override) |
| E-6 | Sentinel failover, pod kill and `qm stop` | 0 acked lost; failover ≤ T_fo; no split-brain writes | AC-4; T_fo; `replica` durability latency | Pending E-6 (needs Profile M Valkey in the lab) |
| E-7 CPU half | CPU node power-off | Sessions resume within T_node; acked audio kept | AC-8 CPU half | Pending E-7 (E-18 node series covered gateway and STT node loss) |
| E-11 | S→M migration by the runbooks | Runbook §5 works; downtime and data kept recorded | AC-9 path, OD-4 | Pending E-11 |
| E-12 | Disk latency on the Valkey / CNPG volumes (IOChaos, OD-W7-7) | Documented limits for preflight | AC-9 | Pending E-12 |
| E-13 | Full stack on a 3+3 Valkey Cluster; kill a primary | 0 CROSSSLOT; AC-4 holds on Cluster | OD-6 | Pending E-13 |
| E-14 | Kill primary / power off node of Postgres, Vault, MinIO; Profile M alerts | RPO 0 for Postgres; Q-4 to Q-6 targets | OD-20 | Pending E-14 (MinIO's 4 hosts need the GPU VMs up) |
| E-15 | Longhorn under load + node power-off | Overhead and reattach within Q-7 targets | OD-18, OD-23 | Pending E-15 |
| E-17 Temporal half | Batch STT on Temporal: worker loss, chunk resume, drain | 0 jobs lost; chunk resume; linear drain | OD-19 | Pending E-17 (running; setup per OD-W7-49, OD-W7-50) |
| W9 memory tail | STT retained memory on Linux with `MALLOC_ARENA_MAX=2` | Released after load | F-an sizing | Pending: W8 acceptance saw about half released within 120 s; the longer tail is unmeasured |
| Lab re-checks | `51402c40e` (store outage → 503), `9732873c8` (96 s hand-over), `3329635` (STT live-session gate) | Behaviour as unit-tested | E-17, E-8, E-9 STT residuals | Pending: next lab build |

### 7.2 Open findings
| Finding | Evidence | Direction | State |
|---|---|---|---|
| Reconnect churn after a Redis outage | 3.5–7.7 close-1013 per session per kill; about one resume in two succeeds: a resumed client's ring replay trips the 160 KiB in-flight cap while acks are slow (E-4 final, F-E4-F3) | Pace replay against acks or admit one replay window after resume | Open (hub `task-1184-fu-redis-outage-resume-churn`) |
| No rebalance after an STT force-kill | Spread 50/34/16 against ±20 % (W8 K3, F-az) | Hand surplus sessions to the new worker on the graceful path R3 proved | Open |
| Stale vLLM endpoint on GPU-node loss | ~2.5 % of finals in the ~50 s window (E-7 on build 1760, F-bf); same class on the vLLM → API hop (F-bh) | Endpoint-aware client (hub `vllm-endpoint-aware-client`) or faster node-failure detection | Open |
| ASR pools unbalanced | One of two vLLM pools took almost all requests in E-9 STT | Least-outstanding-requests balancing across pools | Open |
| refresh-ticket 404 after a Valkey force-delete | Seen twice in E-18 (F-17.3); not reproduced in E-19 | Re-test in the next store-kill run | Open |
| 96 s hand-over after partition heal | E-8 r3: the session store's `command` connection waited out TCP backoff | Fixed `9732873c8` (dead-link recycle for every `command` client) | Fixed; lab check pending (§7.1) |
| Partial not replayed on resume | 1-message seq gap on resume in 9 sessions; every final still arrived (E-19 §9) | Replay missed partials or document the gap | Open |
| Idempotency keys on creating POSTs | A lost ack can duplicate on client retry; E-5 could not aim it; non-stream text 504 after completion (E-20) | Idempotency key on creating POSTs | Open |
| BullMQ stall reclaim and jobId dedupe | Not exercised in E-17 (ms jobs); AuditLog/SysEvent would duplicate on reclaim after write | jobId dedupe or idempotent INSERT | Open |
| Model-residency preview blind to a co-tenant | Said "fits" at 81.6 % real GPU use with a co-tenant vLLM (README Change History) | Count co-tenant usage (hub `task-1184-fu-residency-preview-co-tenant`) | Open |
| Text pool health per process | A `hope-text` replica kept 503 `POOL_UNHEALTHY` until +226 s after LM Studio was back at +118 s (F-ar) | Refresh pool health on a schedule per replica | Open |
| Punctuation model never loaded | Weights missing, read-only `HF_MODULES_CACHE`; lazy load times out first finals (F-bd, #82) | Preload at boot + fallback metric | Open |
| kube-vip lease loss under CI I/O | Each restart moved the Traefik VIP and closed every live socket (3 waves, 76 resumes, E-9 STT) | Alert on lease loss; keep CI I/O off control-plane hosts | Open |
| STT S3 client pool of 1 | 275 × "Connection pool is full" in one 48-stream run (F-ai) | Size the pool for the session count | Open |

---

## 8. Decision record (strategy-shaping ODs, README §8.1)

| OD | Decision |
|---|---|
| OD-4 | Profiles S and M from one manifest set; in-place S→M; preflight |
| OD-5 | EKS: in-cluster on EC2 + gp3 across 3 AZs; accept cross-AZ cost; no ElastiCache |
| OD-6 | Make the platform Cluster-ready now (tags, BullMQ prefix, Lua audit, Dramatiq removed, `cluster` mode) |
| OD-7 | One connection spec (standalone/sentinel/cluster), role factories in TS and `py-env` |
| OD-8 | valkey-helm 1.0 for standalone/replication/Sentinel |
| OD-9 | One writer + bounded queue + per-session cap + shed + 64 KB `maxPayload`; autopipelining only after E-2. **E-2 (D-9): keep `single`; pool only for `always`; ≤ 120 streams per gateway pod** |
| OD-10 | Application ack + client replay; ack every 100–250 ms; `WAITAOF`/`appendfsync` per E-3. **E-3: S = `everysec` + `local`; M = `replica`** |
| OD-11 | Autoscale on sessions + latency, CPU/memory secondary, never GPU utilisation; KEDA through Git |
| OD-12 | Drain + 1012 + resume on any pod, fenced ownership |
| OD-14 | STT drops duplicate frames by seq; entry-ID format unchanged |
| OD-15 | `autoReconnect` on by default for realtime capture |
| OD-16 | 1012 on drain (never 1001); 1013 + JSON retry hint over capacity |
| OD-19 | Batch on Temporal; Redis-backed gateway state; per-tenant caps; refuse over capacity; KEDA through Git |
| OD-20 | Postgres, MinIO and Vault HA in scope |
| OD-22 | Profile M Redis = Sentinel; Cluster only in the lab until valkey-operator 1.0 |
| OD-23 | Two storage classes: `longhorn-replicated`, `local-strict` (refines OD-18) |
| OD-24 | Profile M minimum: 3 servers + ≥ 4 workers |
| OD-25 | Vault auto-unseal (KMS on EKS; Transit or HSM on-prem); keep Vault |
| OD-26 | Temporal 512 shards everywhere; dev rebuilt now (done, W0b) |
| OD-27 | CNPG `dataDurability: required`: writes pause, RPO 0, loud alert |
| OD-28 | MinIO S→M by new distributed deployment + `mc mirror`; S stays single-drive |
| OD-29 | Fix `KEYS` in rate limiting early (done in W1) |
| OD-31 | Per-tenant session cap written by platform admins only |
| OD-32 | Target GPU unknown (any model, one or many): GPU-agnostic design, preflight discovery, per-environment calibration |
| OD-W7-8 | Control-plane VIP RTO 7–15 s hard / 4–5 s graceful accepted (lease 5/3/1; K8s API only) |
| OD-W7-19, 19a | Resume grace 60 s, capture lease 180 s, cache connect timeout 2 s (W2e) |
| OD-W7-20 | Audio streams expire (~170 s keepalive TTL, W2f) |
| OD-W7-24g | LM Studio stays a singleton; multi-replica is a separate ticket |
| OD-W7-25, 33 | vLLM client: 2 s connect timeout, up to 4 free connect retries, one free in-flight retry on finals |
| OD-W7-34, 37 to 40 | SDK liveness: ack-stall reconnect 10 s, connect timeout 10 s, ack-paced replay, 60 s ring, Traefik retry + 3 s dial |
| OD-W7-41, 43 | Traefik passive health check, scoped to the STT reconnect route only |
| OD-W7-45 | `command` role timeout 2.5 s; Redis-aware readiness |
| OD-W7-47 | Fleet cap required; store-memory admission + alert (W8 F9) |
