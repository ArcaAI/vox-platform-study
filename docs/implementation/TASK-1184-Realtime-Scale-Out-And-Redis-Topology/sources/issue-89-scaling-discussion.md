
## Summary
> Superseded for decisions by hope-v2 `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/README.md` (2026-11-20).
This paper is for discussion. **Nothing is decided.**
- **Where we stand.** Redis throughput is not what limits HOPE's realtime scale-out. What limits it is gateway session state held in pod memory, rollouts that end live sessions, admission per pod, and no backpressure.
- **Redis HA.** It only pays off once there is a second failure domain: three or more nodes, or a managed service.
- **Proposal.** One new ticket, provisionally **TASK-1184**, with 12 open decisions (§6). Each carries a recommendation.
- **Next step.** The team discusses §6. The owner answers each D-n. Then the ticket README is written with those answers recorded as OD-n.
- Sources: [[issue-89-redis-scaling]] (code facts with `path:line`), and the cited research notes in `issue-89-sources/` (every claim has a URL; claims marked UNVERIFIED have no primary source).

## 1. Constraints specific to HOPE (verified in code and manifests, 2026-11-20)
| # | Constraint | Where |
|---|---|---|
| C1 | **Three deployment shapes.** The `dev` k3s cluster is the only real one: a single node `dell` with 2× RTX 2000 Ada. There is a hospital `standalone` overlay with no managed services. There is an AWS EKS target, for which ElastiCache is planned but has no overlay yet. A solution must work on all three | deployment `README.md:162-170`, `docs/aws-eks/11-capacity-and-scaling.md:313` |
| C2 | **Redis is widely used.** About 10 TS and 10 Python connection sites. 29 BullMQ queue registrations. About 29 TS files with Lua or MULTI. The Dramatiq broker in STT. Every Python service reads `REDIS_URL`, and every TS client reads `{host, port, password}` | `config.service.ts:298`; `apps/*/core/config.py` `redis_url` |
| C3 | **Config rules.** A transport address is the env bootstrap floor, which is allowed in env. Any topology knob must stay a deployment fact, not a code literal | rule 00 §Configuration Principles |
| C4 | **Session state is per pod.** The resume buffer and session state live in pod memory. **SIGTERM aborts every live session** (`onModuleDestroy` → `removeSession(…, true)`). The pod gets preStop `sleep 10` and a 60 s grace period. A consultation lasts minutes, so no drain window can wait one out | `stt-ws.gateway.ts:575-590,870-903`; deployment `base/api.yaml:46-56,75` |
| C5 | `WsAdapter` uses the `ws` default `maxPayload` of 100 MiB. No limit is set on inbound frame size | `apps/api/src/main.ts:166`, grep found no `maxPayload` |
| C6 | **Audio path.** One un-awaited XADD writer per pod. Unbounded ioredis queue (`maxRetriesPerRequest: null`, offline queue on). Writer latency histograms already exist | `streamingAudioBridge.service.ts:214-225`, `stt-ws.gateway.ts:2591`, commit `69379bf5e` |
| C7 | **TASK-1098 already owns** the gateway session store (W1 #1, G-5), fleet admission (W1 #2), Redis sizing (B6), and the decision that Redis HA is out of scope until a second node exists | `docs/implementation/TASK-1098-…/README.md:282,312-331,385,482` |

## 2. Best practice: the Redis layer (research note `issue-89-research-redis-topology.md`)
1. **Several replicas are not HA by themselves.** A replica only exists through `replicaof`, Sentinel or Cluster. Raising the replica count of a StatefulSet creates N independent databases, which is exactly the #89 incident.
2. **No topology protects against loss of the only node.** Sentinel needs at least 3 Sentinels on independent failure domains. Cluster needs at least 3 primaries, 6 recommended. On a single node, these add complexity and only protect against a process crash, which a StatefulSet restart plus AOF already covers.
3. **Replication is asynchronous everywhere.** On failover, acked stream entries and consumer-group state can be lost. AOF `everysec` loses at most about 1 s on restart. ElastiCache Multi-AZ cannot be combined with AOF. MemoryDB, and Valkey 9 durability, add a transaction log.
4. **Cluster is a code migration, not a deploy toggle.** Multi-key commands, MULTI and Lua need same-slot keys. BullMQ needs a `{hash-tag}` prefix. The Dramatiq `RedisBroker` has no Cluster awareness (it builds keys inside Lua), so it is treated as unsafe; this is an inference, with no official statement. Per-session streams with single-key commands are already fine.
5. **Throughput.** Command execution is single-threaded, and pipelining gives about 5–6× in the Valkey benchmark. 100 streams is 5k–12.5k XADD/s, well under one instance. Sharding is not justified by audio load.
6. **Kubernetes packaging (2026).** Bitnami versioned images went to `bitnamilegacy` or a paid tier after 2025-08-28. The Spotahome operator was archived on 2026-06-11. The official `valkey-io/valkey-helm` chart lists Sentinel, but its 1.0 GA (2026-11-12) is UNVERIFIED. The OT-Container-Kit operator is active, supports Sentinel and Cluster, and does not mention Valkey.
7. **Clients.** ioredis Sentinel needs `sentinels` + `name` instead of host/port, and blocking reads need a finite BLOCK plus `blockingTimeout`. redis-py uses `Sentinel.master_for`. Whether `from_url` accepts a sentinel scheme is UNVERIFIED. Dramatiq needs a custom `client=` or a third-party package.

## 3. Best practice: the realtime gateway (research note `issue-89-research-ws-gateway.md`)
1. **Writer.** Use one connection with pipelining. A pool gives no ordering across connections, so it would need session pinning. `enableAutoPipelining` is the documented way to avoid head-of-line blocking, but it states no ordering guarantee, so it must be measured and its ordering tested first. The HOL that @nitikdias saw is more likely queue depth than connection count (an inference).
2. **Backpressure is ours to build.** `maxRetriesPerRequest: null` plus the offline queue means memory grows without bound while Redis is stalled. The usual answer is a per-session in-flight cap, then shed or close with an explicit code. On the inbound side, `ws` offers `pause()`/`resume()` and `maxPayload`. `bufferedAmount` covers outbound only.
3. **Resume on any pod.** This is the established pattern: Discord's gateway uses `session_id` + `seq` + Resume + server-side replay. It requires the replay buffer outside pod memory. Sticky sessions (Traefik cookie, ALB) only reduce cross-pod resumes. They do not survive a pod's death or a rollout.
4. **Rollouts.** Endpoint removal races SIGTERM, so keep a short preStop, set the grace period above preStop plus drain, stop admitting new sessions, and tell clients to reconnect. The close-code convention for this (1012 / 1013) is UNVERIFIED.
5. **Autoscaling.** The KEDA Prometheus scaler accepts a single-value query, so a gauge of active sessions per pod works. CPU is a weak proxy for a socket-bound gateway.
6. **Admission.** Vendors refuse explicitly: Deepgram answers 429, and AssemblyAI closes with "Too many concurrent sessions" and caps new sessions per minute. Close codes vary between vendors. A fleet-wide Lua counter is common practice, but the research found no primary source for it.
7. **Message bus.** At this load, Redis Streams throughput is not the risk. The risks are operational: blocking connections, durability across failover, and pending-list hygiene. No primary-source reference architecture was found that favours NATS or Kafka.
8. **Cloudflare (dev).** Idle WebSockets are closed, and edge restarts drop them. Heartbeats and client auto-reconnect are mandatory; the gateway already pings (TASK-985 M-47).

## 4. Option sets fitted to HOPE
**Redis topology, per deployment shape**
| Option | dev (1 node) | hospital standalone | EKS | App change | Verdict for discussion |
|---|---|---|---|---|---|
| R-A Standalone + AOF (today) | fits | fits on 1 node | weak (no Multi-AZ) | none | baseline |
| R-B Primary/replica + Sentinel | no real HA | real HA only with ≥3 nodes | not needed (managed) | client contract: TS + Py + Dramatiq | candidate once ≥3 nodes |
| R-C Valkey/Redis Cluster | no | over-engineered | cluster-mode enabled | large: hash tags in BullMQ, 29 Lua/MULTI files, Dramatiq replacement, stream key wire change | reject for now |
| R-D Managed (ElastiCache Valkey, cluster-mode disabled, Multi-AZ) | n/a | n/a | fits | the primary endpoint works with today's clients | candidate for EKS |

**Gateway**
| Option | What | Owner |
|---|---|---|
| G-A | Keep one writer. Add a queue-depth gauge, a per-session in-flight cap with explicit shed/close, and a small `maxPayload`. Trial `enableAutoPipelining` behind measurement | new ticket |
| G-B | A pool of writers pinned by session hash | reject unless G-A data shows the writer saturating |
| G-C | Session store outside pod memory + resume on any pod + drain on SIGTERM (stop admitting, reconnect signal) | TASK-1098 W1 #1 |
| G-D | Fleet admission + KEDA scaling on sessions | TASK-1098 W1 #2 / W2 |

## 5. Proposed ticket (not created)
**TASK-1184 "Redis topology contract and realtime write-path hardening (#89)"**. The number is the next free one after TASK-1183, to be re-scanned before the first commit. Major: it touches the config contract and infra.
Scope, pending §6:
- (a) Measure on the reporter's vLLM setup (P0).
- (b) Runbook rule: no replica scaling of standalone Redis.
- (c) G-A write-path hardening.
- (d) A Redis connection spec covering standalone, Sentinel and managed, in TS + `py-env` + Dramatiq, so topology becomes a deployment choice.
- (e) Redis memory and failover alerts.
- (f) Topology per environment, recorded as decisions.

Gateway session store and fleet admission stay in TASK-1098.

## 6. Open decisions for the discussion (each with a recommendation)
| ID | Question | Recommendation |
|---|---|---|
| D-1 | Is this a new ticket, or a new wave of TASK-1098? | New ticket TASK-1184, linked from TASK-1098. Session store and admission stay there |
| D-2 | Do we decide anything before the vLLM measurement (P0)? | No code decision on the write path until P0. The doc and alert items can go ahead |
| D-3 | What topology on single-node dev and on Arca lab? | R-A, the status quo with AOF. Add memory and restart alerts |
| D-4 | What topology for hospital standalone? | R-A by default. R-B as an option when the site has ≥3 nodes |
| D-5 | What topology for EKS? | R-D, ElastiCache Valkey with cluster-mode disabled and Multi-AZ. Accept the async-replication loss window, or evaluate MemoryDB |
| D-6 | Redis Cluster at all? | Not now. Revisit only if one primary measurably saturates |
| D-7 | Build Sentinel support into the clients now (D-4/D-5 enablers)? | Yes, as a connection spec. No Sentinel is deployed until a site needs it |
| D-8 | If Sentinel is deployed, which packaging? | Official `valkey-helm`, once its Sentinel GA is verified. Otherwise OT-Container-Kit. Not Bitnami, not Spotahome |
| D-9 | Writer: pool or single connection? | Single connection + G-A. A pool only on evidence |
| D-10 | Is a stream-entry loss of ≤ 1 s acceptable on Redis restart or failover (clinical audio)? | Owner decision. Check whether raw audio is also persisted (MinIO) before deciding |
| D-11 | Autoscale the gateway on sessions instead of CPU? | Yes, through TASK-1098 (KEDA Prometheus on the session gauge) |
| D-12 | Fix rollouts ending live consultations before scale-out? | Yes. Make TASK-1098 G-C a prerequisite for running more than one api replica in production |
