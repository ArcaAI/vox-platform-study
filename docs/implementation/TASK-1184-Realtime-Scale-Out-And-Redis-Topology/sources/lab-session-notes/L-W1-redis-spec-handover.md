# L-W1 (TASK-1184 W1) — hand-over note, 2026-11-20

Branch `task-1184-w1-redis-spec` (hope-v2, from `dev-2.3` @ edd77f391, worktree
`.claude/worktrees/task-1184-w1-redis-spec-f5af48`). Deployment branch
`task-1184-w1-render-check` (worktree `~/Desktop/igglo/ARCAAI/hope-v2-deployment-task-1184-w1`).
Nothing merged, nothing pushed.

## Contract (what W2/W3/W5b build on)
- TS: `IConfigService.getRedisConnectionSpec(): RedisConnectionSpec` — `getRedisConfig()` is GONE.
  Factories in `packages/applications/src/services/baseServices/redis/connection/`:
  `createRedisClient(spec, 'command'|'blocking-reader'|'bullmq'|'pubsub', {connectionName, overrides})`,
  `createAudioWriter(spec, {enableAutoPipelining=false, maxQueuedCommands=10000})` →
  `{client, maxQueuedCommands}` + `isAudioWriterSaturated()` / `audioWriterBacklog()`,
  `bullmqConnection(spec)`, `finiteBlockMs`, `isNoGroupError`, `ensureConsumerGroup`, `scanKeys` (cluster-aware), `escapeGlob`.
  Topology keys in `overrides` are ignored. Every role: `reconnectOnError` → 2 on READONLY.
- Python: `hope_env.redis_connection` (needs `hope-env[redis]`, never imported by `hope_env/__init__`):
  `redis_spec_from_env(service_url)`, `create_redis(spec, 'command'|'blocking-reader'|'pubsub', **kw)`,
  `create_sync_redis(spec, 'broker')` (refuses cluster), `finite_block_ms`, `is_nogroup_error`,
  `ReResolvingSentinel(SSL)Connection` + sync twins (redis-py#3874).
- Env (both runtimes, same names): `REDIS_MODE` (unset = standalone), `REDIS_ENDPOINTS`,
  `REDIS_SENTINEL_NAME` (required for sentinel, no default), `REDIS_TLS`, `REDIS_NAT_MAP`
  (`from:port=to:port,…`); secrets `REDIS_PASS`, `REDIS_SENTINEL_PASS`. Descriptors in
  `settings-registry/descriptors/redis-topology.descriptors.ts` (category Data Plane — NOT the
  bootstrap floor: the floor sample is capped at 60 lines) + `redis.sentinelPass` platform secret.

## Deviations from §5.2 / open items for later waves
1. Audio writer: the bound is a saturation PROBE; the bridge does not shed on it yet (W2, AC-6).
2. Same-slot refusal of multi-key/Lua in cluster mode: NOT built (W5b audit).
3. Python roles: command / blocking-reader / pubsub (+ sync broker). audio-writer and bullmq are TS-only.
4. `RunEventStreamHub` control connection keeps `maxRetriesPerRequest: null` (behaviour kept).
5. `packages/database/scripts/harness-knowledge-ingest-seed.ts` still builds a BullMQ connection
   from REDIS_HOST/PORT (dev seed; `packages/database` cannot import applications).
6. Python `CHANGE_ME` = absent for both secrets in sentinel/cluster; TS filters it for the
   sentinel password only (REDIS_PASS unchanged on purpose).
7. Cluster mode: stt runtime skips the pool resize (per-node pools); guardrail `JobProcessor`
   still uses KEYS (W5b).

## Live evidence (throwaway containers t1184w1-*, ports 6391-6393, removed)
`SENTINEL FAILOVER` with the old primary alive (demoted): stock redis-py connection lost the
first post-failover write in 2 of 4 runs (`ConnectionError: Connection closed by server`);
`ReResolvingSentinelConnection` 5/5 in 4 of 4. TS `createRedisClient(command)` 5/5 in 2 of 2,
ending on ROLE master. A STOPPED primary does not reproduce #3874 (the pool's checkout probe
reconnects via the Sentinel-aware `connect()`). Probe scripts were scratch only, not committed.
