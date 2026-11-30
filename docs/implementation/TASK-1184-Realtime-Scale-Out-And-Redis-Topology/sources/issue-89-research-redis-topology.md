---
name: issue-89-research-redis-topology
type: research
project: hope-v2
status: final
updated: 2026-11-20
agent: claude
---

## Summary
Cited source notes (gatherer, Sonnet) behind [[issue-89-scaling-discussion]]. Claims without a primary source are marked UNVERIFIED.

# Issue 89 research: Redis/Valkey topology for HOPE (gathered 2026-11-20)

Read-only research. Tags: UNVERIFIED = not confirmed from a primary source. Fetch tool summaries were
produced by a small model, so quotes/numbers are as reported by it; re-check before citing externally.

## 1. Topology comparison

Root cause of the incident (not a source claim): scaling a StatefulSet of standalone Valkey pods gives N independent
empty DBs behind one Service; replicas are only replicas if `replicaof`/Sentinel/Cluster is configured.

| Topology | Failover | Data-loss window | Min nodes | Ops cost |
|---|---|---|---|---|
| Standalone (+AOF) | none; restart of pod | up to ~1s with AOF everysec (https://valkey.io/topics/persistence/) | 1 | lowest |
| Standalone + replica (manual promote) | manual | async replication; recent writes lost on promote | 2 | low |
| Primary/replica + Sentinel | automatic, Sentinel quorum | async: acked writes can be lost; partitioned old primary may keep accepting writes then discarded; mitigate with `min-replicas-to-write 1`, `min-replicas-max-lag 10` at availability cost (https://valkey.io/topics/sentinel/) | >=3 Sentinels on independent failure domains + 1 primary + >=1 replica. Docs advise against 2 Sentinels (same URL) | medium; client must be Sentinel-aware |
| Valkey/Redis Cluster | automatic, majority of primaries; roughly NODE_TIMEOUT + few s | async; acked writes can be lost; `WAIT` reduces not eliminates (https://valkey.io/topics/cluster-spec/) | >=3 primaries; recommended 6 (3+3 replicas) (https://valkey.io/topics/cluster-tutorial/) | highest; cluster-aware clients, hash-tag discipline |
| ElastiCache cluster-mode disabled, Multi-AZ | replica with least lag promoted, "typically just a few seconds", DNS primary endpoint | async, "small amount of data might be lost" (https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html) | 1 primary + >=1 replica in other AZ | low (managed) |
| ElastiCache cluster-mode enabled | same, per shard; Multi-AZ on by default | same | >=1 shard with replica | needs cluster client (see 3, 4) |
| ElastiCache Valkey 9.0+ with durability / MemoryDB | Multi-AZ transaction log; sync writes zero loss, async writes may lose up to 10 s uncommitted (same ElastiCache URL); MemoryDB stores data durably in a Multi-AZ transaction log (https://docs.aws.amazon.com/memorydb/latest/devguide/what-is-memorydb.html) | near zero for committed writes | multi-AZ | managed, higher price (price UNVERIFIED) |

Single k8s node: Sentinel/Cluster give NO real HA when all pods share one node/disk; failover only protects against pod/process
failure, not node loss. Sentinel docs say to place Sentinels on machines that fail independently (https://valkey.io/topics/sentinel/).
Real HA needs >=3 nodes (or >=2 nodes + a third Sentinel location) with pod anti-affinity. (Inference from the cited docs.)
ElastiCache: Multi-AZ and AOF are mutually exclusive on the ElastiCache engine (AutoFailover URL above).

Streams caveat: group state and entries replicate asynchronously; "Sentinel and Valkey Cluster failover is a best-effort check and may
promote a replica that lacks some data" (https://valkey.io/topics/streams-intro/).

## 2. Kubernetes options (2025-2026)

- Bitnami: after 2025-08-28 versioned images moved from docker.io/bitnami to bitnamilegacy (no updates) or paid "Bitnami Secure Images";
  free tier only `:latest`, dev use (https://github.com/bitnami/charts/issues/36215, https://www.docker.com/blog/broadcoms-new-bitnami-restrictions-migrate-easily-with-docker/).
  Exact per-chart dates UNVERIFIED. Bitnami valkey chart supports `architecture=replication` + `sentinel.enabled=true` (search result, https://hub.docker.com/r/bitnamicharts/valkey). bitnamilegacy is a stopgap, not a long-term base.
- Official valkey-io/valkey-helm (BSD-3): README lists standalone, replication, Sentinel in the `valkey` chart; cluster via a separate `valkey-operator` + `valkey-resources` (https://github.com/valkey-io/valkey-helm).
  Jan 2026 blog said Sentinel was "next upcoming", Cluster planned (https://valkey.io/blog/valkey-helm-chart/); valkey.io blog index lists "Helm Chart 1.0.0 GA" (2026-11-12) with Sentinel failover, TLS, ACL, metrics (https://valkey.io/blog/). I could not open the 1.0.0 post: treat Sentinel GA status as UNVERIFIED, check releases page.
- valkey-io/valkey-operator: ValkeyCluster CRD; v0.1.0 was "first alpha, non-production"; v0.7.0 requires K8s >=1.32 (https://newreleases.io/project/github/valkey-io/valkey-operator/release/v0.7.0). Blog Nov 2026 mentions plans for a 1.0 (https://valkey.io/blog/). Pre-1.0: maturity UNVERIFIED/low.
- OT-Container-Kit redis-operator: Apache-2.0, standalone/cluster/replication/sentinel, active (1,050 commits); no Valkey mention on README (https://github.com/OT-CONTAINER-KIT/redis-operator).
- Spotahome redis-operator: Sentinel-based HA, Apache-2.0, **archived by owner 2026-06-11, read-only** (https://github.com/spotahome/redis-operator). Avoid.
- Others seen, not evaluated: chideat/valkey-operator, hyperspike valkey-operator, Momento operator, Percona writeup (https://www.percona.com/blog/managing-valkey-cluster-in-kubernetes/).
- Valkey server itself is BSD-3 (Linux Foundation fork); Redis 8 licensing not researched here (UNVERIFIED).

## 3. Client support

ioredis (https://github.com/redis/ioredis/blob/main/README.md):
- Sentinel: `new Redis({sentinels:[{host,port}], name:'mymaster', password, sentinelPassword, role:'master'|'slave', preferredSlaves})`. Asks Sentinels for the current master on reconnect; commands issued during failover are queued and run on the new connection. `enableTLSForSentinelMode` needed for TLS to data nodes. `sentinelRetryStrategy` default min(times*10,1000) ms. Note: our current `new Redis({host,port,password})` needs rewriting.
- Cluster: `new Redis.Cluster(startupNodes, {scaleReads:'master'(default)|'slave'|'all', natMap, redisOptions:{password}, enableReadyCheck, clusterRetryStrategy, maxRedirections, retryDelayOnFailover})`. Docs: `retryDelayOnFailover * maxRedirections > cluster-node-timeout`. natMap is needed when announced IPs are unreachable from clients (k8s/NAT).
- Cluster pipelines: all commands in one pipeline must target the same node; `multi()`/`exec()` not resent per command.
- Blocking + failover: `blockingTimeout` (opt-in, default off; deadline = command timeout + `blockingTimeoutGrace` 100ms; on expiry resolves null) guards zombie connections; unfulfilled blocking commands are resent on reconnect unless `autoResendUnfulfilledCommands:false`; `maxRetriesPerRequest` flushes pending commands with an error (README above).
- Known pitfall: ioredis Sentinel relies on the socket closing; with a paused/hung master (`docker pause`, `DEBUG SLEEP`) failover not detected, stalls for minutes (https://lightrun.com/answers/luin-ioredis-sentinel-failover-not-detected-when-connection-hangs, mirror of GitHub issue; status of fix UNVERIFIED). Mitigation: finite `BLOCK` (e.g. 1-5 s), dedicated connection per blocking reader, `blockingTimeout`, TCP keepalive/`commandTimeout`.
- Pitfall: a blocked consumer's XREADGROUP is not replayed correctly if the consumer group/entries were lost on failover (async replication; see 1) -> consumer must handle NOGROUP and re-create group; XAUTOCLAIM recovers pending entries only if the PEL replicated.

redis-py asyncio:
- Sentinel: `from redis.asyncio.sentinel import Sentinel; Sentinel([(host,26379),...]).master_for('mymaster')`; client "detects failover and reconnects" (https://redis.readthedocs.io/en/stable/examples/asyncio_examples.html). Clients from `master_for` must be closed by the caller (https://redis.readthedocs.io/en/stable/connections.html). `from_url` has no Sentinel form in what I read (redis-py `sentinel://` scheme: UNVERIFIED).
- Cluster: `redis.asyncio.cluster.RedisCluster`: needs `await initialize()`, `max_connections` per node (default 100), `load_balancing_strategy` for replica reads, not fork/thread safe (connections page above). Pipeline/transaction limits in asyncio cluster: UNVERIFIED.

## 4. Compatibility in Cluster mode

- BullMQ: needs hash-tag prefix, `prefix:'{myprefix}'` or queue name `'{cluster}'`; different queues should use different tags to spread load (https://docs.bullmq.io/bull/patterns/redis-cluster). Queue-per-slot means one queue cannot scale beyond one shard.
- Dramatiq RedisBroker: builds `redis.Redis`/`ConnectionPool.from_url`; extra kwargs go to `redis.Redis(**)`; no Cluster or Sentinel awareness; Lua scripts called with a single key (`namespace`) and other keys built inside Lua (https://raw.githubusercontent.com/Bogdanp/dramatiq/master/dramatiq/brokers/redis.py). Lua builds keys internally from ARGV, so in Cluster mode they are not declared and would not share a slot safely: treat as NOT cluster-compatible (inference; no official statement found). Sentinel only via third-party `dramatiq-sentinel` (https://github.com/huwylphimet/dramatiq-sentinel via search; maturity UNVERIFIED), or pass own `client=` with a Sentinel master client (the `client` kwarg exists, same source).
- Streams in Cluster: single-key XADD/XREADGROUP/XAUTOCLAIM fine; our keys `stt:audio:<id>` etc. each live on their own slot; no hash tag needed unless one command/script/MULTI touches several of them. Multi-key commands, transactions and Lua only work when all keys hash to one slot; apps using them without hash tags "are not supported" (https://valkey.io/topics/cluster-tutorial/). Hash tag = text between first `{` and next `}` (https://valkey.io/topics/cluster-spec/).
- Best practice/hot-slot: tag by session (`{<sessionId>}:audio|result|control`) to allow atomic ops across a session's keys while spreading sessions across slots; never tag by tenant or a constant (single slot = single shard = no scaling). (Reasoned from cluster-spec; no primary source on "hot slot" wording.)
- Our Lua/MULTI services and distributed locks need an audit for cross-key ops before any Cluster move. Single-key locks fine.

## 5. Throughput

- Command execution is single-threaded; threads only for I/O/parsing; for CPU-bound needs run more instances (https://valkey.io/topics/benchmark/).
- Pipelining is the big lever: example 16-deep pipelining ~403k SET / ~508k GET rps vs ~72-79k rps unpipelined default benchmark (same page; hardware unstated).
- Connections: >60k connections sustain ~50k q/s; 30k connections halves throughput vs 100 (same page). Redis is happy with few connections; per-session connections for 100 streams is fine, thousands is not.
- Valkey 8 I/O threads: ~1.19M rps vs 360K on 7.2 with 8 I/O threads, 650 clients, c7g.16xlarge, 512 B SET (https://valkey.io/blog/unlock-one-million-rps/). Needs big multi-core hardware; irrelevant at our scale.
- Our load: 100 streams x ~50 XADD/s = ~5,000 writes/s plus consumer reads; at least an order of magnitude under one instance's unpipelined ceiling (arithmetic, not a source). Sharding is justified by memory (data > one node's RAM) or >~100k+ ops/s sustained, not by 100 audio streams. ioredis `enableAutoPipelining` gives 35-50% claimed gain (ioredis README).

## 6. Persistence and memory

- AOF everysec: lose at most ~1 s of writes; `always` is "very very slow, very safe"; use RDB+AOF together for PostgreSQL-like safety; AOF/RDB use fork + copy-on-write, fork can pause ms to ~1 s on large datasets (https://valkey.io/topics/persistence/). RAM overhead of rewrite not quantified there.
- Replicas are not a substitute: replication is async, so replicas + AOF are complementary (AOF = restart durability, replica = availability). ElastiCache cannot combine Multi-AZ with AOF (see 1).
- `noeviction`: writes error once `maxmemory` hit; with replication set maxmemory lower to leave room for replication and AOF buffers (https://valkey.io/topics/lru-cache/). Our 512mb vs ~90 MB peak is ~5.7x headroom; container memory limit should be >= maxmemory + fork COW + buffers (rule of thumb up to 2x with AOF rewrite: UNVERIFIED).
- Streams: memory proportional to length; bound with `XADD MAXLEN ~` / `XTRIM MINID`; `XDEL` does not free until a whole node empty; no time-based trim (https://valkey.io/topics/streams-intro/). Unbounded `stt:audio:*` under noeviction means OOM on writes.
- Alerting (suggestion, no source): used_memory/maxmemory >70/85%, rejected-write errors (OOM), stream length per key, replication lag/offset, AOF rewrite failures, connected_clients.

## Recommendation for this platform (trade-offs, not a decision)

1. Immediate: pin StatefulSet to replicas=1 (or make secondaries true replicas); the disappearance was independent standalone DBs.
2. Option A, stay standalone (+AOF everysec, bound streams with MAXLEN, alert on memory). Zero client change, simplest, fits Dramatiq/BullMQ/Lua as is. Exposes: pod restart downtime and up to ~1 s loss; node loss = loss of the single-node cluster anyway.
3. Option B, primary+replica+Sentinel (>=3 Sentinels). Gives real HA only with >=3 nodes/anti-affinity; needs ioredis `sentinels` config, redis-py `Sentinel.master_for`, and a Dramatiq story (own `client=` or third-party package). Keeps single-key/Lua/MULTI semantics, so least app-code risk. Failover still loses async writes and needs blocking-read hardening (finite BLOCK, blockingTimeout, NOGROUP recovery). Chart: Bitnami (licensing risk), official valkey-helm (Sentinel GA status UNVERIFIED), OT-Container-Kit operator; avoid archived Spotahome.
4. Option C, Cluster: not justified by throughput; Dramatiq has no Cluster support, BullMQ needs prefixes, Lua/MULTI services need hash-tag audit, needs >=3 primaries (6 pods). Highest cost; only for data > one node RAM.
5. Hospital on-prem single node: Options B/C add moving parts with no node-level HA; A + backups (RDB snapshots) is the honest posture. AWS EKS: ElastiCache cluster-mode DISABLED with Multi-AZ keeps one primary endpoint and compatibility with Dramatiq/BullMQ/Lua; cluster-mode enabled inherits section 4 constraints; Valkey 9 durability/MemoryDB if zero loss needed (cost UNVERIFIED).
6. Hybrid: split by workload (audio streams vs queues/caches) onto separate instances if one must differ; adds config surface (rule: config tiers).
