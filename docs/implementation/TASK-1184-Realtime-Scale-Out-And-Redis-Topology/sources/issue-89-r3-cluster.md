# Issue 89 R3 - Valkey Cluster readiness research (gathered 2026-11-20)

Read-only gather. Every claim has a URL; UNVERIFIED = not confirmed from a primary source.

## Q-1 Topology per profile

### Cluster minimums and placement
- A working cluster needs at least 3 primaries; the docs recommend 6 nodes (3 primaries + 3 replicas).
  https://valkey.io/topics/cluster-tutorial/
- Replica migration: a replica of a primary with several replicas moves automatically to a primary that has
  lost all its replicas. `cluster-migration-barrier` = replicas a primary must keep before one can migrate away.
  https://valkey.io/topics/cluster-spec/ , https://valkey.io/topics/cluster-tutorial/
- "3 primaries + 3 replicas on 3 nodes" (primary of shard A and replica of shard B co-located, crossed layout):
  the cluster-tutorial page contains NO guidance on same-host primary/replica placement. UNVERIFIED from
  valkey.io. Logical consequence (our inference): a primary and its OWN replica must never share a node, or one
  node loss drops the shard. Crossed layout on 3 nodes is the standard minimum.
- Operator evidence: valkey-operator supports pod anti-affinity with `matchLabelKeys` on `valkey.io/shard-index`
  (members of one shard kept apart) and warns a *required* term needs >= 1+replicasPerShard racks/hosts, else
  pods stay Pending; use the preferred form on fewer racks. Also creates a PDB `maxUnavailable: 1`.
  https://github.com/valkey-io/valkey-operator/blob/main/docs/valkeycluster.md

### Failover: Cluster vs Sentinel
| Aspect | Valkey Cluster | Sentinel (valkey-helm 1.0 chart) |
|---|---|---|
| Detection | `cluster-node-timeout` (NODE_TIMEOUT); spec says failovers "usually 1 or 2 seconds" after detection; replica waits 500ms+rand(0-500ms)+rank*1000ms; vote wait up to 2x NODE_TIMEOUT (min 2 s) https://valkey.io/topics/cluster-spec/ | `down-after-milliseconds` (SDOWN), then quorum (ODOWN), `failover-timeout` bounds it; no default values quoted by docs beyond examples (60000 / 5000 ms tutorial) https://valkey.io/topics/sentinel/ |
| Write loss | Async replication, "last failover wins"; always a loss window; minority-side primary accepts writes until NODE_TIMEOUT https://valkey.io/topics/cluster-spec/ | Async; acknowledged writes can be lost; `min-replicas-to-write`/`min-replicas-max-lag` bound the isolated-primary window at cost of availability https://valkey.io/topics/sentinel/ |
| Mitigation | `WAIT` reduces but does not eliminate loss https://valkey.io/topics/cluster-tutorial/ | same; docs say Valkey supports neither sync consensus replication nor mergeable versions https://valkey.io/topics/sentinel/ |
| Client | Cluster-aware client mandatory (MOVED/ASK) | Sentinel-aware client; Valkey 9.0+ coordinated failover needs full Sentinel client protocol else `READONLY` errors; ACL needs `+failover +client` https://valkey.io/topics/sentinel/ |
| Quorum | majority of primaries; minority side stops serving; `cluster-require-full-coverage yes` (default) stops writes if any slot uncovered; `cluster-allow-reads-when-down no` default https://valkey.io/topics/cluster-tutorial/ | >= 3 Sentinels on independent failure domains; 2 discouraged https://valkey.io/topics/sentinel/ |

- Streams and consumer groups: "the consumer groups full state is propagated to AOF, RDB and replicas", so a
  message pending on the primary is also pending on the replica (i.e. the PEL IS replicated).
  BUT replication is async, so recent XADD and group-state changes (XACK, XREADGROUP delivery) can be lost on
  failover; failover is "best effort" to the most up-to-date replica. XREADGROUP is a write command (primary only).
  https://valkey.io/topics/streams-intro/
  Consequence (inference): after failover, entries may be re-delivered (lost XACK) or missing (lost XADD);
  consumers must be idempotent. Same under Sentinel and Cluster; behaviour DURING slot migration for consumer
  groups is not documented there (UNVERIFIED).
- Pub/Sub in Cluster: classic SUBSCRIBE/PUBLISH can go to any node (message is broadcast over the cluster bus).
  Sharded pub/sub: SPUBLISH/SSUBSCRIBE; channel maps to a slot like a key; publish must hit the slot owner;
  subscribers may use the primary or its replicas; since 7.0.0.
  https://valkey.io/topics/cluster-spec/ , https://valkey.io/commands/spublish/
  Pattern pub/sub is discouraged in cluster by redis-py docs. https://redis.readthedocs.io/en/stable/clustering.html
- Operationally harder with Cluster:
  - Resharding is online (`valkey-cli --cluster reshard`) but there is NO automatic rebalancing by key
    distribution; during migration, multi-key ops on split keys get `-TRYAGAIN`. https://valkey.io/topics/cluster-tutorial/ , cluster-spec
  - Redirections: MOVED (permanent, refresh slot map) and ASK (one-shot, send ASKING); every client must implement both. cluster-spec
  - Multi-key commands, MULTI/EXEC and Lua require all keys in one slot. cluster-tutorial
  - Cluster bus port (+10000, i.e. 16379) must be reachable between nodes; clients follow MOVED to announced node
    addresses, so pod IPs/hostnames must be resolvable by clients (see Q-2 pitfalls).

### Recommendation-candidate table (no decision)
| Profile | Candidate A | Candidate B | Notes |
|---|---|---|---|
| S (1 node k3s) | Standalone Valkey, hash-tagged keys, cluster-agnostic client code | Single-node `cluster-enabled yes` 1 shard (all 16384 slots), no replicas | B exercises cluster client paths in CI/dev; no HA either way; B adds MOVED/CROSSSLOT strictness for free. Single-node cluster with 0 replicas: UNVERIFIED as a supported topology in docs (cluster-tutorial recommends 3 primaries minimum for a "working" cluster) |
| M (3+ nodes) | Primary + 2 replicas + 3 Sentinels (valkey-helm 1.0, already planned) | 3 primaries + 3 replicas via valkey-operator `ValkeyCluster` (shards=3, replicasPerShard=1) | A: simplest, one primary absorbs all write load (about 50 XADD/s x 100 sessions = 5k/s + BullMQ, well within one node - our arithmetic). B: horizontal write scale, needs 6 pods and cluster-safe code everywhere. Operator is pre-1.0 (Q-2) |
| Hospital on-prem unknown | Standalone or Sentinel | Customer-provided Redis/Valkey, possibly Cluster | Client must accept all three connection modes (Q-3) |
| EKS in-cluster | Same as M | same as M | no managed Redis per brief |

## Q-2 Packaging Valkey Cluster on Kubernetes (state at 2026-11-20)

- valkey-io/valkey-operator: latest v0.9.0 (2026-11-12); v0.8.0 2026-10-22; v0.7.0 2026-09-26; not archived,
  pushed 2026-11-19; Apache-2.0; ~425 stars. API `ValkeyCluster` is `v1alpha1`.
  README states: "in active development and not ready for production use" (still present at v0.9.0).
  "Road to Release: 1.0.0" is still an open tracking issue (#89), no GA date.
  Features: shards/replicasPerShard, rolling upgrades (replicas before primaries, failover before each primary),
  PDB, ACL, TLS/mTLS, persistence PVCs, SIGTERM-triggered failover (needs Valkey 9.0+), per-node Services,
  `cluster-announce-hostname` + `preferredEndpointType: Hostname` (needs StatefulSet).
  v0.9.0 upgrade notes show rolling every cluster pod and breaking CRD/flag changes (CRDs not upgraded by Helm).
  https://github.com/valkey-io/valkey-operator , https://github.com/valkey-io/valkey-operator/releases/tag/v0.9.0 ,
  https://github.com/valkey-io/valkey-operator/issues/89 ,
  https://github.com/valkey-io/valkey-operator/blob/main/docs/valkeycluster.md
- valkey-helm: `valkey` chart 1.0.0 GA 2026-11-13 (BSD-3). Chart modes: "Standalone (No replication),
  Replication or Sentinel" - NO cluster mode in the `valkey` chart. Cluster is delivered by two OTHER charts in the
  same repo: `valkey-operator` (0.9.0) and `valkey-resources` (0.6.0, creates ValkeyCluster CRs), i.e. cluster =
  operator route, same pre-1.0 maturity. Open chart issues are sentinel/probe/RBAC items; no in-chart cluster
  feature found. https://github.com/valkey-io/valkey-helm ,
  https://github.com/valkey-io/valkey-helm/releases/tag/valkey-1.0.0
- OT-CONTAINER-KIT/redis-operator: latest v0.27.0 (2026-10-09), Apache-2.0, ~1.5k stars, active.
  `RedisCluster` CRD exists for Redis images. Valkey support: issue #1395 (2025-11-25) answer says Valkey is on
  the ROADMAP but requires a codebase refactor first; no merged PR found mentioning valkey (search returned none);
  ROADMAP.md is the only repo file mentioning Valkey. So Valkey images are NOT officially supported (running them
  may work as redis-compatible, UNVERIFIED). Open bug #1978 (2026-11-15): deleting one master pod leaves the
  recreated pod as standalone 1-slot master and the operator loops on `cluster create` (RedisCluster robustness).
  https://github.com/OT-CONTAINER-KIT/redis-operator/issues/1395 ,
  https://github.com/OT-CONTAINER-KIT/redis-operator/issues/1978
- Bitnami valkey-cluster: from 2025-08-28 Bitnami narrowed the free catalog to "Bitnami Secure Images"; most
  versioned images moved to `bitnamilegacy` (unmaintained) or behind a paid subscription; charts in the public repo
  reference `docker.io/bitnami/...` which will not keep receiving versioned tags. Repo copy of chart: version 3.0.25,
  appVersion 8.1.3, last commit touching it 2025-11-04 (no later activity), so effectively frozen at Valkey 8.1.3.
  Chart code is open (Apache-2.0 repo, license of chart not re-checked); the practical problem is the image.
  https://community.broadcom.com/blogs/beltran-rueda-borrego/2025/08/18/how-to-prepare-for-the-bitnami-changes-coming-soon ,
  https://www.docker.com/blog/broadcoms-new-bitnami-restrictions-migrate-easily-with-docker/ ,
  https://github.com/bitnami/charts/tree/main/bitnami/valkey-cluster
  Pricing of the paid tier: UNVERIFIED (one secondary source gave a figure; not from Broadcom).
- Hand-rolled StatefulSet + `valkey-cli --cluster create` Job + readiness: who does it - historically the Bitnami
  chart, and OT redis-operator (it runs `redis-cli --cluster create` itself, see #1978). Pitfalls (pod IP change, announce):
  - Pod IPs change on restart; nodes.conf stores old IPs, so need `cluster-announce-hostname` + `cluster-preferred-endpoint-type hostname`
    with stable per-pod DNS (StatefulSet + headless Service). valkey-operator docs recommend exactly this and note
    that with TLS+IP announce clients fail cert name checks; SAN like `*.<headless>.<ns>.svc.<domain>`.
    https://github.com/valkey-io/valkey-operator/blob/main/docs/valkeycluster.md
  - Cluster bus (16379) uses pod IPs/replication dials by IP in that operator; needs NetworkPolicy allowances. same doc
  - A crashed primary that restarts with a wiped /data without persistence can rejoin with stale state; operator has a wrapper
    for this (v0.9.0 notes). Without AOF, snapshot-only persistence loses recent writes. same doc/release notes
  - Create-job idempotency and "node is not empty" loops (#1978) are classic failure modes.
  - `valkey-cli --cluster create` needs IPs or resolvable names; hostnames in `create` UNVERIFIED across versions.

### Maturity / licensing table
| Option | Version (date) | Licence | Cluster mode | Production-ready? |
|---|---|---|---|---|
| valkey-io/valkey-operator | v0.9.0 (2026-11-12) | Apache-2.0 | yes (ValkeyCluster v1alpha1) | No, by its own README; 1.0 not scheduled |
| valkey-helm `valkey` | 1.0.0 (2026-11-13) | BSD-3 | no (standalone/replication/sentinel) | GA chart, not for cluster |
| valkey-helm `valkey-resources` + operator | 0.6.0 / 0.9.0 | BSD-3 / Apache-2.0 | yes via operator | same as operator |
| OT redis-operator | v0.27.0 (2026-10-09) | Apache-2.0 | RedisCluster (Redis images) | Redis only; Valkey roadmap; open cluster bugs |
| Bitnami valkey-cluster | chart 3.0.25 / Valkey 8.1.3 (2025-11) | chart Apache-2.0; images moved to Secure Images / legacy | yes | image supply risk; frozen |
| Hand-rolled STS + Job | n/a | ours | yes | we own all failure handling |

## Q-3 Key design and migration

- Hash tag rule: only text between first `{` and next `}` is hashed; `{}` empty means whole key hashed.
  https://valkey.io/topics/cluster-spec/
- Per-session keys: `stt:{<sid>}:audio|result|control|session` put one session's keys on one slot (needed only
  if one script/MULTI touches several of them), and different sessions spread over 16384 slots, so 100+ sessions at
  ~50 XADD/s each is not a hot-slot risk by itself. Hot-slot risk arises only from a coarse tag (e.g. `{stt}`)
  (percona/oneuptime guides warn the same: https://www.percona.com/?p=35345). One session = one stream write
  stream of ~50/s, trivially below single-node capacity (our arithmetic). `stt:worker:<wid>` heartbeat: tag by
  `{wid}`; a worker scanning all heartbeats needs SCAN per node (cluster has no cross-slot KEYS/SCAN; redis-py
  blocks SCAN in pipelines) - design a registry key or per-shard scan.
- Multi-key rule: multi-key commands, transactions, Lua need all keys in the same slot, otherwise application change
  needed. https://valkey.io/topics/cluster-tutorial/
- Lua: every key accessed must be passed in KEYS, all same slot (cluster-tutorial statement above covers Lua).
  Scripts that build key names inside the script are a cluster bug. Fleet admission counter in Lua: a global
  counter is one key = one slot, fine for atomicity, but it needs a single-slot tag and may need sharding of the
  counter if it becomes hot (design point, not from docs).
- BullMQ (docs: https://docs.bullmq.io/patterns/redis-cluster): Bull/BullMQ need atomic ops across keys, so
  all keys of ONE queue must share a slot. Doc shows `prefix: '{myprefix}'` or wrapping queue name `new Queue('{cluster}')`.
  Docs say: with several queues "use different prefixes so that the queues are evenly placed in the cluster
  nodes". Therefore: ONE shared prefix `{bull}` puts ALL queues on ONE slot (hot, and no spreading) -
  per-queue prefix/tag is allowed and is the documented way. Quote of the "all queues on one slot" consequence
  is our inference from the hash-tag rule; BullMQ page does not state it in those words.
  With ~15 queues, use a distinct tag per queue (e.g. prefix `{queueName}`); a BullMQ FlowProducer parent/child
  across queues needs same slot (UNVERIFIED in the docs fetched; check before using flows).
- ioredis `Redis.Cluster` (https://github.com/redis/ioredis README):
  - `natMap` ({"ip:port": {host,port}} or function) for NAT/internal-network clusters: the fix when pod IPs are
    announced but clients cannot reach them.
  - `scaleReads` default "master"; "slave"/"all" can lag; keep master for streams/queues.
  - `dnsLookup` custom lookup (ElastiCache TLS example); `redisOptions` defaults per node connection (password, tls).
  - `clusterRetryStrategy` runs when no startup node reachable; default min(100+times*2, 2000) ms.
  - `enableReadyCheck`, `slotsRefreshInterval` (off by default), `maxRedirections` default 16.
  - Pipelines: all keys in a pipeline should be on one node; `multi({pipeline:false})` not allowed; a transaction
    is not resent per-command; use `multi()` on keys sharing a hash tag.
  - Blocking commands: README's cluster section does not cover them. `blockingTimeout` is opt-in. I found no report
    of XREADGROUP BLOCK + MOVED behaving specially; related hang issue for BZPOPMIN on non-6379 ports
    (https://github.com/luin/ioredis/issues/1888 - not opened, from a search snippet). Practical position
    (UNVERIFIED): use finite BLOCK values and per-connection dedicated readers; test failover with a block open.
  - Sharded pub/sub: `shardedSubscribers: true`, `ssubscribe` channels per call must share a slot.
  - Sentinel in the same client: `sentinels`, `name`, `role`, `sentinelRetryStrategy`, `enableTLSForSentinelMode`.
- redis-py asyncio (https://github.com/redis/redis-py/blob/master/redis/asyncio/cluster.py, release v8.2.0b1 2026-11-04,
  v8.1.0 2026-07-30; docs https://redis.readthedocs.io/en/stable/clustering.html and docs/clustering.rst):
  - `RedisCluster` supports `address_remap` (callable) and `read_from_replicas`/`load_balancing_strategy`.
  - Atomic multi-key commands (mset/mget) across slots raise `RedisClusterException`; `*_nonatomic` variants split by slot.
  - Cluster pipeline: `PipelineStrategy` (non-atomic) and `TransactionStrategy` (MULTI/WATCH) exist in the
    asyncio source; transactions raise "Cannot watch or send commands on different slots"; after WATCH ack, errors
    raise `WatchError` and the whole transaction must be retried. A `PIPELINE_BLOCKED_COMMANDS` list (cluster.py)
    forbids e.g. BRPOPLPUSH, MGET, MSET, KEYS, SCAN, PUBLISH, INFO, PING in pipelines.
  - Blocking commands outside pipelines (XREADGROUP BLOCK): not documented in the pages read; UNVERIFIED.
  - Sentinel is a separate class (`redis.asyncio.sentinel`), NOT interchangeable with `RedisCluster` - no built-in
    cluster/sentinel/standalone abstraction; we would write a thin factory returning an object with a common
    surface (xadd/xreadgroup/xautoclaim/eval/pipeline). Stream commands are single-key so they work unchanged.
- Same code on standalone, Sentinel and Cluster with hash-tagged keys: hash tags are plain key text outside
  cluster mode, so key naming is portable (inference; no doc contradicts it). The client construction differs
  (ioredis: `new Redis` / `new Redis({sentinels})` / `new Redis.Cluster`; redis-py: Redis / Sentinel.master_for / RedisCluster),
  so use a config-driven factory and keep every Lua/MULTI to one slot so CROSSSLOT cannot occur. Add a CI profile
  that runs the suite against a 3-shard cluster to catch CROSSSLOT bugs early (cluster-mode errors only appear there).
- Live key migration `stt:audio:<sid>` -> `stt:{<sid>}:audio` (design options, none from docs):
  1. Session-scoped cutover: new sessions use the new key format from deploy time, existing sessions finish on old
     keys (sessions are short-lived; streams are per-session and TTL/trimmed), then drop the old-format reader. Needs
     a per-session "keyVersion" field in `stt:session:<sid>`/or a deterministic cut-over timestamp.
  2. Dual-read: consumers read new key first, fall back to old; producer writes new only for new sessions.
  3. Dual-write: only for long-lived keys (locks, leases, counters) where a short overlap window is acceptable;
     do NOT dual-write consumer-group streams (group state and PEL cannot be mirrored consistently).
  4. Cannot RENAME across slots in cluster, but on standalone/Sentinel RENAME of a stream preserves consumer groups
     (UNVERIFIED, test before relying).
  Existing per-sid keys are untouched until the rollout finishes; lock/lease/idempotency keys are short TTL so just
  flip the prefix at deploy.

## Recommendation candidates (trade-offs, no decision)
1. Key layout now, topology later: adopt `{<sid>}` hash tags and per-queue BullMQ prefixes everywhere; deploy
   standalone (S) and Sentinel (M). Cost: small code churn; benefit: Cluster-READY without operating Cluster.
   Risk: untested cluster paths rot - mitigate with a CI cluster profile (3 shards).
2. Cluster for M via valkey-operator: gives horizontal scale and per-shard failover, but the operator says
   "not ready for production use" (v0.9.0, 1.0 undated); v1alpha1 API breaks and rolls every pod at upgrade.
   Hospitals cannot be told to run an alpha operator.
3. Hand-rolled cluster STS: full control, no third-party maturity risk; cost is owning announce-hostname, TLS SANs,
   create/rebalance Jobs and failure recovery. OT redis-operator shows how subtle this is (#1978).
4. Do not choose OT redis-operator for Valkey (no Valkey support, roadmap only) or Bitnami valkey-cluster (frozen
   at Valkey 8.1.3, image licensing/supply problem since 2025-08-28).
5. Single node cluster-mode (S): provides dev/prod parity for redirect handling, loses nothing HA-wise (there was
   none), but unverified as a documented topology; fall back to standalone if the client factory is the true goal.
6. Sentinel-vs-Cluster failover in the stream design is a wash for durability: both async, PEL replicated but
   with a loss window; Cluster's detection of ~NODE_TIMEOUT+1-2 s vs Sentinel's down-after-milliseconds+election.
   Idempotent consumers and XAUTOCLAIM-based recovery are needed either way.
7. Customer-provided clusters (hospital on-prem): require the client factory to accept standalone/sentinel/cluster
   by config, and to support `natMap`/`address_remap` where pods or load balancers hide node IPs.
