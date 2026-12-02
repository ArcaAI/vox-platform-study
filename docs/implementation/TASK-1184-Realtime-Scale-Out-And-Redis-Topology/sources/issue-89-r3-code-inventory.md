# TASK-1184 R3 code inventory (read-only scout, branch dev-2.3)
Paths relative to hope-v2 (H) unless prefixed DEP = hope-v2-deployment/deployment/k8s.
Coverage caveat: greps were pattern-based; Python Lua = only harness run_protocol.py:912 found. Hash-tag presence not verified by running code.

## 1. Redis connection sites
Config: TS has NO REDIS_URL. All TS goes through IConfigService.getRedisConfig() -> {host,port,password} from REDIS_HOST/REDIS_PORT/REDIS_PASS (packages/applications/src/services/baseServices/_meta/config/config.service.ts:298-310). No Cluster/Sentinel option anywhere. Python uses REDIS_URL (settings.redis_url).
| file:line | lang | role | config source |
|---|---|---|---|
| packages/applications/src/services/baseServices/redis/redis-cache.service.ts:276 | TS | command + pubsub publish + eval/scan/keys (the shared RedisCacheService) | getRedisConfig |
| .../baseServices/redis/redis.service.module.ts:23-35 | TS | bullmq (BullModule.forRootAsync, connection{host,port,password}) | getRedisConfig |
| .../baseServices/redis/redis.service.ts:34,112 | TS | bullmq queue init (only reads config for logs/errors) | getRedisConfig |
| .../queue-admin/queue-events.service.ts:50-52 | TS | bullmq QueueEvents connection | getRedisConfig |
| .../baseServices/serviceHealth/serviceHealthMonitoring.service.ts:44-45 | TS | health/heartbeat writer | getRedisConfig |
| .../stt/realtime/redisSubscriber.service.ts:91-93 | TS | pubsub subscriber (dedicated conn) | getRedisConfig |
| .../stt/streaming/streamingAudioBridge.service.ts:214 (writer), :244 (reader), :505 (extra reader) | TS | writer + blocking reader (XREADGROUP :556) | getRedisConfig |
| .../text/streaming/text-stream-consumer.service.ts:48 | TS | blocking reader (XREAD BLOCK :124) | getRedisConfig |
| .../baseServices/_meta/secrets/SecretsService.ts:358 | TS | pubsub subscriber (sub.subscribe) | via cache service/duplicate (not verified) |
| apps/api/src/workers/vault-rotation.worker.module.ts:193, :212 | TS | writer/publisher + subscriber | getRedisConfig |
| apps/api/src/modules/workflows/run-event-stream-hub.ts:482 | TS | blocking reader (XREAD BLOCK :391) + control conn (eval :253, xread :199, scan :281) | getRedisConfig |
| apps/stt/src/stt/core/messaging/broker.py:134 | PY | broker (Dramatiq RedisBroker) + RedisBackend result | redis_url |
| apps/stt/src/stt/core/messaging/pubsub.py:79 | PY | pubsub publisher | settings.redis_url |
| apps/stt/src/stt/streaming/_runtime.py:162 | PY | command/streams (redis_streams.py XADD/XREADGROUP/XREAD) | settings.redis_url |
| apps/stt/src/stt/health/api/routes.py:314 | PY | health | redis_url |
| apps/stt/src/stt/core/effective_config.py:265 | PY | pubsub subscriber (arca:config:invalidate) | redis client reused |
| apps/guardrail/src/guardrail/main.py:275 | PY | command + pubsub (:139) + streams | settings.redis.redis_url |
| apps/text/src/text/main.py:171 | PY | command + streams (task_manager.py) | settings.redis_url |
| apps/nlp/src/nlp/lifespan.py:139 | PY | command + pubsub | settings.service.redis_url |
| apps/harness/src/harness/core/redis_client.py:54 | PY | pubsub subscriber (invalidation) | url arg (REDIS_URL) |
| apps/harness/src/harness/temporal/{worker.py,trajectory_delivery.py,interpreter/activities.py} | PY | run-protocol writer (grep hit REDIS_URL; construction line not captured) | REDIS_URL |
| apps/tts/src/tts/core/effective_config.py:302 | PY | pubsub subscriber | redis_url |
| apps/vllm/src/hope_vllm/core/effective_config.py:256 | PY | pubsub subscriber | redis_url |
| apps/vllm/src/hope_vllm/core/residency_heartbeat.py:190 | PY | heartbeat writer | redis_url |
TS client count (new Redis): 9 sites in 8 files (+ BullMQ x2). Python from_url/RedisBroker: 11 sites.
Deployment: single valkey 8.1 StatefulSet replicas 1, 8Gi, appendonly, requirepass, noeviction: DEP components/data-tier/redis.yaml:29 (replicas), :128 (storage), image :44/:45. No cluster mode.

## 2. Multi-key / Lua / scan operations
Single-key Lua (KEYS[1] only, trivially cluster-safe): SET NX EX leader locks (see S7), refresh etc below.
| file:line | op | keys | all in KEYS? | same slot w/o tags? |
|---|---|---|---|---|
| provider-capacity/provider-capacity.constants.ts:152 (called service.ts:134) | Lua ZSET + SETEX | hope:provider-capacity:streams:<provider>:<tenant> + hope:provider-capacity:stream-owner:<session> | yes (KEYS[1],[2]) | NO (needs tag) |
| provider-capacity.constants.ts:124 (service.ts:95) | Lua INCR | hope:provider-capacity:rpm:... | yes, 1 key | n/a |
| auth/refresh-token.service.ts:115,241 | Lua GET/DEL/DEL/SETEX | KEYS[1] refresh-token:<h>, KEYS[2] refresh-token-consumed:<h>; ARGV[1] refresh-token-family: PREFIX + ":<h>" builds a key INSIDE the script | NO (family key built from ARGV) | partial: [1],[2] differ by prefix -> NO; family key undeclared = cluster violation |
| consultation/lifecycle/lifecycle-event.publisher.ts:99-105 (eval :354,:390,:616) | Lua RPUSH/LTRIM/EXPIRE + appendLiveFrame | KEYS 1-4: consultation:*:<cid>:replay, :seq, consultation:live:<tenant>:replay, :seq (4 keys, two entity ids) | yes | NO (consultation id vs tenant id) |
| lifecycle-event.publisher.ts:114 (ACTIVITY_SCRIPT, :357) | Lua SET NX + live frame | consultation:live:activity:<cid>, live:<tenant>:replay, :seq | yes | NO |
| lifecycle-event.publisher.ts:132 (LIVE_REPLAY_SCRIPT :551) | Lua GET+LRANGE | live:<tenant>:replay + :seq | yes | NO (differ only in suffix, no braces) |
| packages/async-contract/src/run-protocol.ts:1246 (RUN_APPEND_LUA; used run-event-stream-hub.ts:253; Python mirror harness run_protocol.py:912) | Lua INCR/XADD/HSET | RUN_SEQ_KEY, RUN_EVENTS_KEY, RUN_DEDUPE_KEY = <PREFIX><runId>:seq/:events/:dedupe (:1209-1213) | yes (KEYS[1..3]) | NO unless runId wrapped in {} (not seen) |
| run-event-stream-hub.ts:225 | 3x EXPIRE NX parallel | same 3 run keys | separate cmds | ok (not atomic) |
| run-event-stream-hub.ts:391 | XREAD BLOCK multi-stream | ...STREAMS ...keys (many runs) | n/a | NO: multi-stream XREAD across slots -> CROSSSLOT |
| run-event-stream-hub.ts:281 | SCAN MATCH RUN_EVENTS_KEY('*') | run events | n/a | per-node scan needed |
| consultation/note-generation/note-generation.service.ts:291,314; consultation-job.service.ts:240 | Lua watch add/take/check | noteJobWatchKey(cid) single | yes | single key |
| consultation/workflow-dispatch/encounter-refinalize.service.ts:732,916,942,999,1020,1056 | Lua (DUE_SCRIPT: ZSET PENDING_NOTE_REQUEST_DUE_KEY :732) | 1 key each | yes | single key each; DUE_SCRIPT may touch other keys inside script: NOT VERIFIED |
| consultation/capture-lock/consultation-capture-lock.service.ts:203 | Lua | captureLockRedisKey (1) | yes | single |
| consultation/live-documentation/live-documentation.service.ts:2900,7771,7833,7863,7926,8002,8037,11092 | Lua lock/owner/claim/snapshot | 1 key each | yes | single |
| consultation/transcript-record/transcript-record.service.ts:1343 | Lua | not inspected | ? | ? |
| consultation/lifecycle/consultation-lifecycle.service.ts:962,1030 | Lua DEL / marker | encounterStopped key (1) | yes | single |
| consultation/jobs/job-idempotency.service.ts:88 | Lua SET NX | 1 key | yes | single |
| baseServices/storage/tenant-bucket-storage.gate.ts:116 | Lua INCR-if-cached | 1 | yes | single |
| governed-prompt/governed-prompt-registry.service.ts:679 | Lua | not inspected | ? | ? |
| baseServices/rateLimiting/rate-limiting.service.ts:61-70, :243 | pipeline (non-MULTI) | rate_limit:<k>:<window>, :<window-1> | n/a | NO (window number differs; fails on non-cluster-aware pipeline w/ cross-slot) |
| rate-limiting.service.ts:210-213 | KEYS rate_limit:<k>:* then DEL(...keys) | multi-key DEL | n/a | KEYS+multi-DEL: cluster risk |
| harness run_protocol.py:912 | Lua XADD | see run-protocol | | |
Other multi-key: guard-model-test-lease DEL singles; no MGET/MSET/SUNIONSTORE/RENAME/BLMOVE found in scanned TS/Py src. Python XREAD/XREADGROUP: stt redis_streams.py:384 (group), :808; text task_manager.py:382,:466; guardrail evaluation_outbox.py:348 (single stream each, not multi). MULTI/EXEC: none found; transaction=True: none found.
### SCAN / KEYS usage (cluster: per-node)
| file:line | cmd | pattern |
|---|---|---|
| baseServices/redis/redis-cache.service.ts:495 (keys), :526 (scan) | KEYS / SCAN generic wrapper | caller-defined |
| authorization/policy.engine.ts:915,1016,1051 | cache.keys(pattern) | policy cache patterns |
| baseServices/rateLimiting/rate-limiting.service.ts:210 | KEYS | rate_limit:<k>:* |
| serviceAccount/service-account.service.ts:614 | cache.keys | TOKEN_KEY_PREFIX* |
| tenant-checkpoint/restore/post-commit.ts:142 | KEYS | SERVICE_ACCOUNT_TOKEN_PREFIX* |
| auth/refresh-token.service.ts:293 | scan | refresh-token-family member prefix* |
| ai-readiness/stt-batch.reader.ts:47 | scan | stt:batch-worker:* |
| model-residency/vllm-fleet.reader.ts:78 | scan | vllm heartbeat pattern |
| guardrail-policy/guard-model-test-lease.service.ts:190 | scan | GUARD_TEST_LEASE_PREFIX* |
| platform-metrics/socket-registry.service.ts:61,88 | scan | KEY_PREFIX*, TENANT_MAP_PREFIX* |
| apps/api/.../run-event-stream-hub.ts:281 | SCAN | run events |
| apps/guardrail/src/guardrail/services/job_processor.py:192,264 | KEYS | guardrail:status:* |
| apps/stt/src/stt/streaming/session_manager.py:7348 | scan | not captured |
Count: 14 TS files + 3 PY files using SCAN/KEYS.

## 3. Key namespaces (TS=T, Py=P; X = wire contract across languages)
| prefix | owner file:line | T | P | notes |
|---|---|---|---|---|
| stt:audio:/stt:result:/stt:control:/stt:session:<sid> , stt:worker:<id> | apps/stt/src/stt/streaming/redis_streams.py:76-96; TS streamingAudioBridge.service.ts | Y | Y | X wire contract (streams) |
| stt:batch-worker:<host>:<pid> | ai-readiness/inference-readiness.constants.ts:105 | Y | Y(heartbeat writer, stt worker.py:264) | X |
| dramatiq:stt_batch, dramatiq:stt_batch.msgs, dramatiq:__events__ | inference-readiness.constants.ts:129-130; transcriptionRealtime.service.ts:35 | Y | Y (Dramatiq broker.py:134) | X; Dramatiq uses LIST/ZSET/HASH keys, multi-key Lua internal |
| bull:<queue>: | BullMQ default (no prefix override found in src) | Y | N | BullMQ needs {prefix} hash tag for Cluster |
| text:task:, text:stream:<taskId>, text:gen:cancel:, text:idem: | apps/text/.../task_manager.py:44-46; generate.py:213,501; TS text-stream-consumer.service.ts:83 | Y | Y | X (text:stream) |
| guardrail:jobs:pending / :processing, guardrail:results, guardrail:status:, guardrail:evaluations:outbox | apps/guardrail/.../job_processor.py:57-60; evaluation_outbox.py:60 | ? | Y | Py only (TS not confirmed) |
| hope:provider-capacity:rpm|streams|stream-owner: | provider-capacity.constants.ts:22-34 | Y | N | |
| refresh-token:, refresh-token-family:, refresh-token-consumed: | auth/refresh-token.service.ts:76-78 | Y | N | |
| auth:user-nbf: | auth/jwt-revocation.service.ts:26 | Y | N | |
| consultation:live:<tenant>[:replay|:seq], consultation:live:activity:<cid>, <lifecycleChannel>:replay/:seq | lifecycle-event.publisher.ts:52-72 | Y | N | |
| run stream: RUN_STREAM_KEY_PREFIX<runId>:seq/:events/:dedupe | packages/async-contract/src/run-protocol.ts:1209-1213 | Y | Y (harness run_protocol.py) | X wire contract |
| rate_limit:<key>:<window> | rate-limiting.service.ts:56 | Y | N | |
| monitoring:heartbeat:, inference:readiness:snapshot, model:inventory:lastReport | ai-readiness constants:48-54; model-inventory.constants.ts:14 | Y | ? | vllm heartbeat written by Py residency_heartbeat.py |
| vllm heartbeat key (scan pattern) | model-residency/vllm-fleet.reader.ts:78 | Y | Y | X |
| *:lock leader keys | see S7 | Y | N | |
Prefix values for RUN_STREAM_KEY_PREFIX, vllm heartbeat, text provider token keys not captured.

## 4. Pub/sub
| channel | publisher | subscriber |
|---|---|---|
| arca:config:invalidate (PYTHON_CONFIG_INVALIDATION_CHANNEL) | TS settings-registry-write.service.ts:517 | Py: stt/nlp/text/tts/harness/vllm/guardrail effective_config.py (e.g. stt :265) |
| guardrail:config:invalidate | TS guardrail-policy.service.ts:835 | Py guardrail tenant_config.py:1373 |
| arca:secrets:invalidate | TS vault-rotation-worker.ts:91 | TS SecretsService.ts:358 |
| app-settings:invalidate | TS appSettings.service.ts:572 | TS :598 |
| rate-limit-rules:invalidate; tenant-lock:invalidate; authorization:audit; live-doc:config (CONFIG_CONTROL_CHANNEL) | TS (constants listed) | TS |
| consultation:live:<tenant>; lifecycle channel per consultation; notification user/tenant channels (notification-fanout.ts:104-105); harness live-assist/assurance/progress per consultation | TS (cache.publish; some inside Lua via appendLiveFrame channel ARGV) | TS SSE (redis-channel-sse.ts) |
| stt:transcription:<jobId> | Py stt pubsub.py:125 | TS redisSubscriber.service.ts:246 |
Cluster note: classic SUBSCRIBE/PUBLISH is broadcast cluster-wide (works, scales poorly); no SPUBLISH use found. PUBLISH inside Lua (lifecycle frames) is allowed.
No psubscribe found in scan (not exhaustively verified).

## 5. Postgres
| fact | file:line |
|---|---|
| Prisma 7 config datasource url = migration URL (DIRECT_URL preferred, else DATABASE_URL) | packages/database/prisma.config.ts:24-27,47-48; src/migration-url.ts:4-5 |
| Runtime: pg driver adapter, DATABASE_URL required, pool via PRISMA_PG_MAX (default 5) | packages/database/src/client.ts:45-66; rules 02-database-prisma.md:130 |
| Only one prisma.config.ts found under packages (packages/database) | find |
| PgBouncer: NO config in cluster ("k3s has NO pooler today"); only docs/comments/dashboards | .claude/rules/02-database-prisma.md:130; 09-infrastructure-devops.md:85-90 |
| PY direct PG: guardrail SQLAlchemy+asyncpg (main.py:304-308; core/config.py:247 default DSN, normaliser :266-277; tenant_config.py:623) | |
| PY direct PG: harness asyncpg lazy, DATABASE_URL (eval/judge/selection.py:150,159) | |
| STT mentioned as "read-only DB" mirror in guardrail docs; stt/text/nlp/tts direct DB not confirmed by grep | |
| Temporal persistence: DB=postgres12, DBNAME=temporal, VISIBILITY_DBNAME=temporal_visibility, POSTGRES_SEEDS from secret TEMPORAL_DB_HOST, port 5432 | DEP base/temporal.yaml:76-100,57 |

## 6. Deployment repo (DEP = deployment/k8s)
| component | fact | file:line |
|---|---|---|
| Postgres | StatefulSet hope-postgres replicas 1; image timescale/timescaledb-ha@sha256; PVC 60Gi; max_connections=200, shared_buffers=2GB; pgbackrest archive_command; Services -rw/-ro exist | base/postgres.yaml:402,424,525,47,59,136,358-374 |
| Vault | StatefulSet hope-vault replicas 1; hashicorp/vault:1.18.3; storage "file" /vault/data; NO seal stanza = Shamir, unsealed by vault-bootstrap sidecar, shares in Secret hope-vault-unseal; comment says staging/prod must not inherit | base/vault.yaml:271,283,38-39,42-105 |
| Vault agent injector | NOT found in base (no vault.hashicorp.com/agent-inject annotations; services use VAULT_ADDR env + bootstrap sidecar writes secrets) | grep base/*.yaml |
| MinIO/silo | StatefulSet hope-silo replicas 1; image pgsty/silo:RELEASE.2026-09-16...; args `server /data` (single drive, single node = NOT distributed); PVC 300Gi; base/minio.yaml is Service/ingress only | base/silo.yaml:61,89-93,171; base/minio.yaml:27 |
| Temporal | Deployment hope-temporal replicas 1; temporalio/auto-setup:1.25.1 (single combined server); numHistoryShards NOT set anywhere (grep empty) -> image default; UI replicas 1 | base/temporal.yaml:37,67; :176 |
| Redis (valkey) | StatefulSet replicas 1, 8Gi, noeviction | components/data-tier/redis.yaml:29,128 |
Overlay-level replica patches (overlays/prod|staging) NOT inspected.

## 7. @Cron jobs
| file:line | schedule | Redis leader lock |
|---|---|---|
| ai-readiness/inference-readiness.service.ts:202 | 30s | no lock found |
| baseServices/serviceHealth/serviceHealthMonitoring.service.ts:123 | 30s | no lock found (writes heartbeat keys) |
| origin-registry/origin-registry.service.ts:240 | 30s | no lock found (per-instance cache refresh) |
| guardrail-policy/guardrail-evaluation-reconciler.service.ts:54 | */5 | no lock (comment :29 "no lock: duplicate costs one query") |
| tenant-checkpoint/restore/restore-sweeper.ts:64 | 1 min | no Redis lock (DB lock-state based) |
| tenant-checkpoint/export/sweeper.ts:56 (sweep */5), :62 (retention daily) | | retention YES: tenant-checkpoint-retention:lock :34,:189 (SET NX EX via Lua); sweep :56 not confirmed |
| tenant-checkpoint/bulk/checkpoint-scheduler.ts:49 (hourly), :54 (*/5 requeue) | | schedule YES tenant-checkpoint-schedule:lock :27,:113; requeue not confirmed |
| notification/retention/notification-retention.service.ts:67 | 03:30 | YES notifications:inbox:retention:lock :33,:163 |
| consultation/recording-retention/recording-retention.service.ts:100 | 05:15 | YES recording-retention:lock :34,:327 |
| workflow-run/workflow-run-result-retention.service.ts:66 | 04:45 | YES workflow-run-result-retention:lock :17,:174 |
| composed-prompt/composed-prompt.service.ts:107 | 04:15 | YES composed-prompt-retention:lock :33,:170 |
| apps/api/src/modules/agent/agent-run.service.ts:689 | 1 min | no lock found |
| apps/api/src/modules/streaming/run-stream-orphan-sweeper.ts:53 | 10 min | no lock by design (idempotent EXPIRE NX, :40) |
Also lock-bearing non-@Cron: attachment-reaper.service.ts:169, feedback-rollup.service.ts:197 (rollup uses settings cron), provider-health PROVIDER_HEALTH_LOCK_KEY 'ai-provider-health:sweep:lock' (provider-health.constants.ts:61). All locks are single-key SET NX EX via eval: cluster-safe.
Totals: 17 @Cron decorators (grep), 6 confirmed Redis-locked, 11 not locked.
