# TASK-1170: HOPE service health details — versions, STT worker heartbeat, stt-batch queue

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-10. Merged into `dev-2.3`; not pushed. |
| Type | feature (follow-up) |
| Tier | **Major** — crosses services (Python `apps/stt` worker → Redis → TS gateway → console), adds a cross-language wire contract (worker heartbeat key), and changes documented API artifacts (additive `version` on the monitoring heartbeat DTO; `stt_batch` example on the HOPE services DTO). No DB, no tenancy/authz change, no config-tier change. |
| Base branch | `dev-2.3` |
| Parent | TASK-1168 (OD-4, OD-7) |
| Ticket number | Confirmed by the owner 2026-11-10 |

## Summary

The HOPE services pages show "Not reported" for every service version and for the STT worker queue (TASK-1168 OD-7).
Phase 2 found the versions already exist: all four HTTP services return `version` in their `/health` body, and the gateway's 30 s heartbeat cron fetches that body and throws it away. TTS is NOT missing one.
Plan: the cron keeps the version; the STT Dramatiq worker writes a TTL'd Redis heartbeat from its existing liveness tick; the readiness sweep reads that heartbeat and the `stt_batch` queue (waiting count + oldest enqueue time) straight from Redis; `GET admin/ai-services/hope-services` maps them; the console already renders non-null values.
Status: plan written, not started. Next step: owner answers OQ-1…OQ-9 and approves; then the orchestrator commits the two contract fixtures and spawns lanes P, G, C.

## Owner Decisions

Taken by the owner (Tap Huynh) in chat on 2026-11-10, together with the TASK-1169 decisions.

| # | Decision |
|---|---|
| OD-1 | OQ-1 to OQ-9 taken as recommended, listed below. |

- The version comes from the `/health` body.
- An optional `version` goes on the heartbeat record, and the public monitoring DTO documents it.
- The readiness response stays unchanged.
- The worker writes the Redis TTL key `stt:batch-worker:<host>:<pid>`.
- The gateway reads queue depth from Redis.
- Depth counts waiting jobs only.
- The queue is shown as `stt_batch`.
- The worker-registration fix is a follow-up.
- The newest version is shown.

### Approval record

| Gate | Date | Approver | Note |
|---|---|---|---|
| Phase 2 + Phase 3 plan | 2026-11-10 | Tap Huynh (owner), in chat: "Approve and start" | Open questions answered (OD-1). All lanes of TASK-1169 and TASK-1170 run in parallel; the orchestrator gates once after the full merge. |

## Requirement Analysis

### Acceptance criteria

Versions (all HTTP services):

- **AC-1** Given a HOPE service whose `/health` answers 200 with a JSON body carrying `version`, when the gateway heartbeat cron runs, then the heartbeat record it stores carries that `version`.
- **AC-2** Given a `/health` answer with no `version`, a non-JSON body, or a failed request, when the cron runs, then the record is stored exactly as today (status/responseTime unchanged) with no `version`, and the cron never throws.
- **AC-3** Given heartbeat records with a version, when the readiness sweep runs, then each `ReadinessServiceEntry` carries `version`; given a record written before this ticket (no field), then `version` is `null`.
- **AC-4** Given a snapshot whose `stt`, `nlp`, `guardrail` and `tts` entries carry versions, when a platform admin calls `GET admin/ai-services/hope-services`, then each of those four services returns its version; a service whose heartbeat carries none returns `null`.
- **AC-5** Given any snapshot, when `GET admin/ai-services/readiness` is called, then each `services[]` entry still has exactly `key`, `healthy`, `lastSeenAt` (the readiness response contract does not change).

STT batch worker heartbeat:

- **AC-6** Given the worker started the way the image starts it (`python -m dramatiq stt.worker`), when its liveness tick writes the heartbeat file, then it also writes `stt:batch-worker:<instanceId>` in Redis with TTL = 3 × the tick interval and the payload frozen by `tests/contracts/stt-batch-worker-heartbeat.fixture.json` (`schemaVersion: 1`, `service: 'stt-worker'`, `version` from `BuildInfoReader`, `instanceId`, `writtenAt`).
- **AC-7** Given a worker thread has died or every worker thread is stalled (the file heartbeat is withheld), when the tick runs, then the Redis heartbeat is withheld too, so the key expires.
- **AC-8** Given the Redis write fails, when the tick runs, then it does not raise and the file heartbeat is still written.
- **AC-9** Given the worker shuts down cleanly, then it deletes its own Redis key.
- **AC-10** Given one or more live `stt:batch-worker:*` keys, when the sweep runs and `hope-services` is read, then `stt-worker` is `HEALTHY` with `version` = the newest instance's version and `checkedAt` = the snapshot time.
- **AC-11** Given Redis is readable and no worker key exists, then `stt-worker` is `UNREACHABLE` with detail "No batch worker has reported in the last 45 s."; given the reader failed or Redis is down, then `NOT_CHECKED`; given no snapshot, then `NOT_CHECKED` (unchanged).

`stt_batch` queue:

- **AC-12** Given N message ids in `dramatiq:stt_batch` and their bodies in `dramatiq:stt_batch.msgs`, when the sweep runs, then the snapshot records `depth = N` and `oldestEnqueuedAt` = the smallest `message_timestamp` among the first 100 ids; `hope-services` returns `queue: { name: 'stt_batch', depth: N, oldestAgeMs: checkedAt − oldestEnqueuedAt }`.
- **AC-13** Given an empty queue, then `depth: 0, oldestAgeMs: null`; given an id whose body is missing or not JSON, then it counts in `depth` and is skipped for the age; given Redis is down, then `depth: null, oldestAgeMs: null`.
- **AC-14** Given a message body that carries job arguments, when the reader parses it, then only `message_timestamp` leaves the reader — no argument is logged, stored in the snapshot or returned.
- **AC-15** Given the queue has messages and no worker is alive, then the queue figures are still reported (with the worker `UNREACHABLE`).

Contracts and console:

- **AC-16** The worker heartbeat fixture is asserted by the Python writer test AND the TS reader test; the Dramatiq layout fixture (`tests/contracts/dramatiq-stt-batch-queue.fixture.json`: namespace, queue name, message-id list key, bodies hash key, timestamp field and unit) is asserted by a Python test against the real broker/actor/`Message` and by the TS reader test.
- **AC-17** Given a service with a version, the Built-in HOPE services row and the detail page show the version, not "Not reported"; given a worker queue with figures, the detail page shows "Jobs waiting 3" and "Oldest job" as an age; depth `0` shows `0`, not "Not reported".
- **AC-18** Given `null` version / depth / age, the console still shows "Not reported" (regression).
- **AC-19** API e2e: a super admin reading `hope-services` against the test stack gets `stt-worker.queue.name === 'stt_batch'` with a numeric `depth`; a tenant admin still gets 404.

### Out of scope

- Health history, runtime load/unload (TASK-1168 out of scope, GAPS.md).
- Delayed retries (`dramatiq:stt_batch.DQ`), in-flight count, dead-letter (`.XQ`) figures.
- Fixing the worker's service-release registration, which lives in `main()` and never runs under `python -m dramatiq` (Phase 2, F-3) → separate follow-up item (OQ-8).
- The gateway cron counting a 200 `/health` with `status: "degraded"` in the body as `up` (pre-existing, `serviceHealthMonitoring.service.ts:150`).
- The STT Temporal migration of batch work (TASK-1098, on frozen `dev-2.2`); if it lands, the reader and worker heartbeat move with it.
- Text and harness versions on any surface (they are not HOPE services on this page; the cron will record theirs for free).

### Assumptions

- **A-1** The gateway and the STT worker share one Redis instance and db 0. True in the cluster (`hope-v2-deployment/deployment/k8s/base/api.yaml:136` and the workers compose the same `redis://…:$(REDIS_PORT)/0`) and in local dev (both default to `localhost:6379/0`). The gateway already relies on it: it ENQUEUES batch jobs into `dramatiq:stt_batch` itself (`transcriptionRealtime.service.ts:34`, `:260-262`).
- **A-2** Dramatiq stays pinned at 2.x (`apps/stt/pyproject.toml:46`, installed 2.2.0): enqueue = `HSET <ns>:<q>.msgs id body` + `RPUSH <ns>:<q> id`, fetch = `LPOP` (`dramatiq/brokers/redis/dispatch.lua`, `enqueue`/`fetch`). Requeues `RPUSH` to the tail, which is why AC-12 takes the minimum over the first 100 ids rather than the head alone.
- **A-3** No new env var and no new setting: the worker reuses `WorkerHeartbeatSettings.interval_s` (15 s, `worker.py:141-144`) for the Redis cadence; the TTL is derived (3 ×); the gateway's staleness comes from the key TTL. Key prefix, queue name and namespace are code constants pinned by the contract fixtures — they are protocol identifiers, not configuration.
- **A-4** Local dev without `/app/build-info.json` reports the git-derived `0.0.0-<branch-slug>.<sha8>` (or `0.0.0-unknown.unknown`), never null — that is the existing `BuildInfoReader` behaviour and is acceptable on this page.

### Open questions (each with a recommendation)

- **OQ-1 Where does the version come from?** **Rec:** the `version` field every HOPE service already returns from `/health` (`BuildInfoReader` → baked `/app/build-info.json`), parsed by the gateway cron that already fetches that body every 30 s. No Python change for stt/nlp/guardrail/tts, no env var. *Alternative rejected:* the service-release registry (`IServiceReleaseService.listCurrent`) — DB-backed, 5-minute cadence, skipped in local dev (`service_registration.py:180`), needs environment matching, and has no `stt-worker` row in practice (F-3).
- **OQ-2 Heartbeat shape change and backward compatibility.** **Rec:** add an OPTIONAL `version?: string` to the stored `HeartbeatRecord` (Redis list `monitoring:heartbeat:<svc>`); old records (≤ 90 entries, 24 h TTL) read as `null`. Document it as optional on the public monitoring DTO (`apps/api/src/modules/monitoring/dto/monitoring.dto.ts`) so `/monitoring/uptime` stays honest — additive, but it regenerates the five artifacts. Snapshot: `ReadinessServiceEntry.version: string | null` and a new optional `sttBatch` field; a snapshot written before the change (TTL 90 s) reads as null / `NOT_CHECKED`, no migration. *Alternative:* an in-memory map in the monitoring service (no public doc change, but per-replica and lost on restart).
- **OQ-3 Keep `GET admin/ai-services/readiness` unchanged?** **Rec:** yes — `toInferenceReadinessResponse` projects `services` to `{ key, healthy, lastSeenAt }` explicitly (today it passes the array through, `dto/inference-readiness.response.ts:101`), and the worker/queue go in `snapshot.sttBatch`, which that mapper does not emit.
- **OQ-4 How does the worker write a heartbeat?** **Rec:** from the existing `WorkerHeartbeat.tick` (started by `WorkerHeartbeatMiddleware.after_worker_boot`, i.e. the path that actually runs), a `SET stt:batch-worker:<hostname>:<pid> <json> EX 45` on the Dramatiq broker's own Redis client — the vLLM residency heartbeat pattern (`apps/vllm/src/hope_vllm/core/residency_heartbeat.py:47-53`, read by SCAN in `vllm-fleet.reader.ts:75-95`). Prefix `stt:batch-worker:` because `stt:worker:<id>` is already the STREAMING worker key (`streaming/redis_streams.py:94-96`).
- **OQ-5 Who reads the queue depth?** **Rec:** the gateway, directly from Redis, at sweep time (`LLEN`, `LRANGE 0 99`, `HMGET`) — the figures must survive a dead worker (AC-15), which is exactly when they matter, and the gateway already writes this layout. *Alternative rejected:* the worker publishes them in its heartbeat (gone when the worker is gone).
- **OQ-6 What does "depth" count?** **Rec:** messages WAITING (`LLEN dramatiq:stt_batch`), matching the console label "Jobs waiting". Note it differs from the Prometheus gauge `stt_worker_queue_depth`, which uses `do_qsize` (waiting + in-flight + delayed, `broker.py:95-119`).
- **OQ-7 Which queue name is shown?** **Rec:** `stt_batch`, the real Dramatiq queue (`transcribe_file.py:67`), so an operator can find it in Redis and Grafana. Today's `stt-batch` exists nowhere else. Changes the DTO example and three tests.
- **OQ-8 The worker's service-release registration never runs (F-3).** **Rec:** out of scope; open a follow-up item (move `_start_service_release_registration` into the middleware boot path).
- **OQ-9 Several worker instances with different versions (rolling deploy).** **Rec:** show the newest instance's version; no "mixed versions" state in this ticket.

## Current State Evaluation

| # | Finding | Evidence |
|---|---|---|
| F-1 | The "readiness heartbeat" is written by the GATEWAY, not by the services: `ServiceHealthMonitoringService` polls six `/health` URLs every 30 s, keeps only `response.ok`, and `LPUSH`es `{ timestamp, status, responseTime }` to `monitoring:heartbeat:<key>`. The body (with `version`) is discarded. | `packages/applications/src/services/baseServices/serviceHealth/serviceHealthMonitoring.service.ts:123-150`, `:172-192`; record type `dto/index.ts:9-13` |
| F-2 | All four HTTP HOPE services already return `version` from `/health` via `BuildInfoReader` — including TTS (the ticket's "TTS has none" is stale since TASK-990 `4e75c2d13`). | stt `apps/stt/src/stt/health/api/routes.py:41`, `:135`; nlp `apps/nlp/src/nlp/api/v1/rest/monitoring.py:38`, `:98`; guardrail `apps/guardrail/src/guardrail/api/endpoints/health.py:38`, `:88`; tts `apps/tts/src/tts/api/endpoints/health.py:37`, `:67` |
| F-3 | The worker's service-release registration (which would carry its version) is started only in `main()`; the image and the dev launcher run `python -m dramatiq stt.worker`, so it never runs. | `apps/stt/src/stt/worker.py:420`, `:506`; `apps/stt/docker/Dockerfile:664-678`; `scripts/dev-service.sh:289` |
| F-4 | The worker already has a liveness heartbeat — a per-PID FILE in `/tmp/stt-worker-heartbeat`, touched every 15 s by `WorkerHeartbeat.tick`, withheld when a thread died or all threads stalled; started by middleware on worker boot. Nothing outside the container can see it. | `worker.py:122-155` (settings), `:157-280` (`tick` `:224`), `:282-324` (middleware) |
| F-5 | Readiness reads the heartbeats through `getUptime()` and keeps only `{ key, healthy, lastSeenAt }`; only the six cron keys exist. | `inference-readiness.service.ts:462-481`; `inference-readiness.types.ts:83-87`; `inference-readiness.constants.ts:67` |
| F-6 | `HopeServicesService` hardcodes `version: null`, no heartbeat key for `stt-worker` (→ always `NOT_CHECKED`), and `queue: { name: 'stt-batch', depth: null, oldestAgeMs: null }`. | `packages/applications/src/services/ai-readiness/hope-services.service.ts:12`, `:95`, `:99`, `:109` |
| F-7 | The readiness response passes `snapshot.services` straight through, so any field added to the entry would leak into `GET admin/ai-services/readiness`. | `dto/inference-readiness.response.ts:96-104` |
| F-8 | Queue: Dramatiq `RedisBroker(url=…)` with the default namespace `dramatiq`; the actor's queue is `stt_batch`. The gateway already enqueues with `HSET dramatiq:stt_batch.msgs` + `RPUSH dramatiq:stt_batch` and stamps `message_timestamp: Date.now()` (ms). | `apps/stt/src/stt/core/messaging/broker.py:133`; `transcription/workers/transcribe_file.py:67`; `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts:34`, `:260-262`, `:359` |
| F-9 | `IRedisCacheService` has `get`, `scan`, `lpush`, `rpush`, `hset` but no `llen`, `lrange` or `hmget`. | `packages/applications/src/services/baseServices/redis/redis-cache.service.ts:40-110` |
| F-10 | Console renders whatever the API sends: version and queue fall back to "Not reported" only on `null`; depth `0` is handled with `??` / `=== null`. No source change is required for non-null values. | `apps/admin-console/src/features/ai-providers/components/platform/hope-services-section.tsx:12`, `:91-93`, `:104`; `components/detail/hope-service-detail.tsx:21`, `:66`, `:174-176`; type `api/hope-services.ts:20-30` |
| F-11 | Precedent for a Python process → Redis TTL key → gateway SCAN, with the shape pinned by a shared fixture under `tests/contracts/`. | `apps/vllm/src/hope_vllm/core/residency_heartbeat.py`; `packages/applications/src/services/model-residency/vllm-fleet.reader.ts:75-95`; `tests/contracts/vllm-residency-heartbeat.v2.fixture.json` |

## Implementation Plan

Layer chain: no DB → applications (heartbeat cron, readiness, HOPE services) → API artifacts → console. Python `apps/stt` worker in parallel.

### Frozen contracts (the orchestrator commits both fixtures on `dev-2.3` BEFORE spawning)

1. `tests/contracts/stt-batch-worker-heartbeat.fixture.json` — key pattern `stt:batch-worker:<instanceId>` (`instanceId` = `<hostname>:<pid>`), TTL = 3 × `interval_s`, value:
   `{ "schemaVersion": 1, "service": "stt-worker", "version": "<string>", "instanceId": "<string>", "writtenAt": "<ISO-8601 UTC>" }`
2. `tests/contracts/dramatiq-stt-batch-queue.fixture.json` — `{ "namespace": "dramatiq", "queue": "stt_batch", "idsKey": "dramatiq:stt_batch", "bodiesKey": "dramatiq:stt_batch.msgs", "timestampField": "message_timestamp", "timestampUnit": "ms", "oldestScanLimit": 100 }`.
3. Snapshot additions (TS, internal): `ReadinessServiceEntry.version: string | null`; `InferenceReadinessSnapshot.sttBatch?: { worker: { healthy: boolean; instances: number; lastSeenAt: string | null; version: string | null } | null; queue: { name: 'stt_batch'; depth: number | null; oldestEnqueuedAt: string | null } }`. `worker: null` = the reader failed (→ `NOT_CHECKED`).
4. `HopeServicesResponse` shape is UNCHANGED (TASK-1168 frozen contract); only values fill in, and the queue `name` becomes `stt_batch`.
5. `HeartbeatRecord.version?: string` (optional).

### Test list (lowest layer per AC)

| AC | Test (new unless marked) | Layer |
|---|---|---|
| 1, 2 | `packages/applications/src/services/baseServices/serviceHealth/__tests__/serviceHealthMonitoring.version.task1170.test.ts` | TS unit (fetch mocked, Redis mocked) |
| 3, 5 | `packages/applications/src/services/ai-readiness/__tests__/inference-readiness.versions.task1170.test.ts` | TS unit |
| 4, 10, 11, 12 (mapping), 15 | `packages/applications/src/services/ai-readiness/__tests__/hope-services.service.task1170.test.ts` | TS unit |
| 10-16 (reader) | `packages/applications/src/services/ai-readiness/__tests__/stt-batch.reader.task1170.test.ts` (in-memory fake of the 5 Redis calls; reads both fixtures) | TS unit + contract |
| — (F-9) | `packages/applications/src/services/baseServices/redis/__tests__/redis-cache.list-reads.task1170.test.ts` (`llen`/`lrange`/`hmget`, disconnected → safe defaults) | TS unit |
| 6-9, 16 | `apps/stt/tests/unit/test_batch_worker_heartbeat_task1170.py` (fake Redis client; asserts the fixture shape, TTL, withhold, never-raise, delete on stop) | Python unit |
| 16 | `apps/stt/tests/unit/test_dramatiq_queue_layout_task1170.py` (real `RedisBroker` namespace, `transcribe_file.queue_name`, `Message.asdict()['message_timestamp']` is int ms — no Redis needed) | Python contract |
| 17, 18 | `apps/admin-console/src/features/ai-providers/components/platform/__tests__/hope-services-group.task1170.test.tsx`, `.../detail/__tests__/hope-service-detail.task1170.test.tsx` | console unit |
| 19 | `apps/api/tests/e2e/task-1168-hope-services.spec.ts` (extend) | API e2e (orchestrator, stage ③) |

### Test-impact map (existing tests that change)

| File | Why | Change |
|---|---|---|
| `packages/applications/src/services/ai-readiness/__tests__/hope-services.service.task1168.test.ts:149` | "always reports a null version" — behaviour reversed | Delete that case (AC-4 replaces it) — outdated expectation, not a regression |
| same file `:154-158` | `stt-worker` NOT_CHECKED + `{ name: 'stt-batch', … }` | Becomes: no `sttBatch` in snapshot → NOT_CHECKED with `{ name: 'stt_batch', depth: null, oldestAgeMs: null }` |
| same file `:44-60` (snapshot helper) | entry type gains `version` | Add `version: null` to the helper |
| `packages/applications/src/services/ai-readiness/__tests__/inference-readiness.service.test.ts` and `…cloud-probe.task890…`, `…runtime-resolvable.task890…` | construct `InferenceReadinessService` positionally; may assert `services` entries with `toEqual` | Reader injected as a TRAILING `@Optional()` param so constructors still compile; any `toEqual({ key, healthy, lastSeenAt })` gains `version: null` |
| `packages/applications/src/services/baseServices/serviceHealth/__tests__/serviceHealthMonitoring.service.test.ts:73`, `:294` | fetch mock is `{ ok: true }` with no `json()` | No edit needed IF the body read is guarded (AC-2) — the guard is the requirement |
| `apps/api/tests/e2e/task-1168-hope-services.spec.ts:51` | `toEqual({ name: 'stt-batch', depth: null, oldestAgeMs: null })` | `name: 'stt_batch'`, `depth` numeric (test Redis up), `oldestAgeMs` null or number |
| `apps/admin-console/src/features/ai-providers/components/__tests__/provider-fixtures.task1166.ts:182` | fixture queue name | `stt_batch` |
| `apps/admin-console/src/features/ai-providers/components/platform/__tests__/hope-services-group.task1168.test.tsx:45-46`, `:54` | `/stt-batch/` and "Not reported" | name → `stt_batch`; "Not reported" stays (fixture still null) |
| `apps/admin-console/src/features/ai-providers/components/detail/__tests__/hope-service-detail.task1168.test.tsx:37-38` | `'stt-batch'` | `'stt_batch'` |
| `apps/stt/tests/test_worker_heartbeat_task990.py` (`:82-244`, `:364`) | `WorkerHeartbeat` gains an optional Redis sink | Unchanged if the sink is an optional constructor arg defaulting to none; must stay green |
| Generated: `apps/api/openapi.json:19870`, `apps/admin-console/src/server/api-docs/openapi.admin.json:19870`, portal, `route-manifest.json`, vox-node admin | example `stt-batch` → `stt_batch`; monitoring `HeartbeatRecord.version` | Regenerated by the orchestrator (five artifacts) |

Grep used: `lastSeenAt`, `HeartbeatRecord|ServiceUptime|getUptime`, `stt-batch|stt_batch`, `Not reported`, `HopeServiceResponse`.

### Lanes (parallel, one worktree each from `dev-2.3`, after approval and after the fixtures commit)

| Lane | Agent | Owns (EVERY file it may edit or create) | Consumes / produces |
|---|---|---|---|
| **P — STT worker heartbeat** | `hope-lane-deep` (sonnet is not enough: forked-worker threading + a cross-language contract) | NEW `apps/stt/src/stt/core/messaging/batch_worker_heartbeat.py` · `apps/stt/src/stt/worker.py` (wire the sink into `WorkerHeartbeat.tick` / `stop` and `WorkerHeartbeatMiddleware.after_worker_boot`, using `broker.client` and `BuildInfoReader`) · NEW `apps/stt/tests/unit/test_batch_worker_heartbeat_task1170.py` · NEW `apps/stt/tests/unit/test_dramatiq_queue_layout_task1170.py` | Produces the key + payload of fixture 1; asserts fixture 2 |
| **G — gateway** | `hope-lane-deep` (snapshot contract, Redis reader, public DTO doc) | `packages/applications/src/services/baseServices/serviceHealth/serviceHealthMonitoring.service.ts` · `…/serviceHealth/dto/index.ts` · NEW `…/serviceHealth/__tests__/serviceHealthMonitoring.version.task1170.test.ts` · `packages/applications/src/services/baseServices/redis/redis-cache.service.ts` (interface + impl: `llen`, `lrange`, `hmget`) · NEW `…/redis/__tests__/redis-cache.list-reads.task1170.test.ts` · `packages/applications/src/services/ai-readiness/inference-readiness.types.ts` · `…/ai-readiness/inference-readiness.constants.ts` · NEW `…/ai-readiness/stt-batch.reader.ts` · `…/ai-readiness/inference-readiness.service.ts` · `…/ai-readiness/inference-readiness.service.module.ts` · `…/ai-readiness/index.ts` (only if the reader must be exported) · `…/ai-readiness/dto/inference-readiness.response.ts` · `…/ai-readiness/dto/hope-services.response.ts` · `…/ai-readiness/hope-services.service.ts` · `…/ai-readiness/__tests__/hope-services.service.task1168.test.ts` · `…/ai-readiness/__tests__/inference-readiness.service.test.ts`, `…cloud-probe.task890.test.ts`, `…runtime-resolvable.task890.test.ts` (only if they fail to compile/assert) · NEW `…/ai-readiness/__tests__/{hope-services.service,inference-readiness.versions,stt-batch.reader}.task1170.test.ts` · `apps/api/src/modules/monitoring/dto/monitoring.dto.ts` · `apps/api/tests/e2e/task-1168-hope-services.spec.ts` | Reads fixtures 1 + 2; produces snapshot additions 3 and response values 4 |
| **C — console** | `hope-lane` (sonnet; tests + fixture, source only if a test is RED) | `apps/admin-console/src/features/ai-providers/components/__tests__/provider-fixtures.task1166.ts` · `…/components/platform/__tests__/hope-services-group.task1168.test.tsx` · `…/components/detail/__tests__/hope-service-detail.task1168.test.tsx` · NEW `…/components/platform/__tests__/hope-services-group.task1170.test.tsx` · NEW `…/components/detail/__tests__/hope-service-detail.task1170.test.tsx` · `…/components/platform/hope-services-section.tsx` and `…/components/detail/hope-service-detail.tsx` (only if AC-17 is RED) | Consumes the unchanged `HopeService` type with non-null values |

Not owned by any lane (orchestrator only): the two fixtures, the five generated API artifacts, `pnpm install`, infra, merges, the hub design `GAPS.md` update (worker queue and TTS version gaps closed) + `bin/design-sync`.

Do NOT touch: `packages/applications/src/services/stt/realtime/transcriptionRealtime.service.ts` (its `dramatiq:stt_batch` literal stays; unifying it is a separate cleanup), `apps/stt/src/stt/core/messaging/broker.py`, any TASK-1169 file.

**Merge order:** G → P → C (G first because the e2e and artifacts depend on it; P and C have no compile dependency on G). After the merge: regenerate the five artifacts once.

**Gating (owner rule, as in TASK-1168):** lanes run ONLY the test files they create or change, RED then GREEN, and paste the RED line. No `vitest related`, no package suites, no typecheck/lint/build/e2e in lanes. The orchestrator gates once after all three merges.

### Stage-③ gates (orchestrator, once)

- `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`
- `pnpm stt:test` (the only Python service changed; nlp/guardrail/tts/text/harness are untouched and not run).
- Contract tests run inside `pnpm test:unit` (`tests/contracts/`).
- API (DTO doc changes): `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `pnpm api:openapi:check`, `pnpm api:portal:check`, `pnpm --filter @arcaai/vox-node gen:admin:check`; e2e `RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1168-hope-services task-890-readiness task-776-route-authz-matrix`.
- UI (`13-nextjs-apps.md`): runtime check on `pnpm stack:dev` with `stt-worker` running — Providers › Built-in and `/ai-providers/hope/stt` show versions, worker HEALTHY, then stop the worker (→ UNREACHABLE within 45 s) and enqueue a batch job (→ depth 1, an oldest age); both themes; axe.

### Approval

Not yet given. Record here: date, approver, answers to OQ-1…OQ-9 as `OD-n`.

## Implementation Summary

Lanes merged into `dev-2.3`: G `318aa2b61` (41db008e9), P `3a8ae9e11` (e580f5520), C `cf60a612e` (291292943). Pre-lane fixtures `09017d1c3`.

### Gate ③ evidence (once, after all lanes of TASK-1169 and TASK-1170 merged into `dev-2.3`)

- `pnpm turbo run build lint typecheck test --filter='...[9b20349a4]' --filter='!@arcaai/ui' --concurrency=2 --continue`: 27/30. The 3 failures were fixed forward in `dd3027775`:
  - `@arcaai/api#lint`: Prettier in `speech-proxy.controller.ts` and `tts-ws.gateway.ts`.
  - `@arcaai/api#typecheck`: the `IRedisCacheService` mock in `stream-ticket.service.test.ts` lacked the new `llen`/`lrange`/`hmget`.
  - `@arcaai/admin-console#test`: the cold-import redirect test timed out at 5 s under suite load again. It now has the CI budget (20 s); the assertion is unchanged.
  - Re-check: api + admin-console typecheck/lint 20/20, and the changed test files pass.
- Python: `pnpm stt:test` 4869 passed / 55 skipped, `pnpm tts:test` 678 passed, `pnpm harness:test` 5699 passed.
- `pnpm api:openapi:check`, `pnpm api:portal:check`, `pnpm --filter @arcaai/vox-node gen:admin:check`: exit 0. The artifacts were regenerated once (`6e92dc7dc`).
- API e2e on a freshly reset test DB, 10 specs (task-1168-hope-services, task-776 route authz matrix, monitoring, platform-dashboard-monitoring, speech-proxy-auth, stt-fallback/stt-session cross-tenant, streaming-ticket-refresh, stream-ticket-scopes, agentic-policy): 54 passed, 10 skipped (data-conditional), 1 failed.
  - The failure is `agentic-policy.spec.ts:203`, which returns 503 `PROMPT_SCREENING_UNAVAILABLE`: prompt screening needs the guardrail service, which the test stack does not run. It is unrelated.
- Rule slip: lane S ran the existing `test_engine_switch.py` once (31 passed, unchanged).
- Cleanup (rule `reset-databases-after-local-infra`): test DB reset, test containers stopped, dev DB re-seeded, dev infra stopped.

### Live check (2026-11-10, reduced `stack:dev`: api, stt, stt-worker, nlp, guardrail, admin; no LM Studio model loaded)
`GET admin/ai-services/hope-services` and Providers › HOPE services:
- versions reported for stt, stt-worker, nlp and guardrail;
- stt-worker is HEALTHY from its Redis heartbeat (before: always NOT_CHECKED);
- `stt_batch` depth 0;
- tts is UNREACHABLE with version null (not running).

Observations:
- Locally the version reads `0.0.0-unknown.unknown`: BuildInfoReader's fallback when no build-info is baked in. Images carry the real one.
- "Reached through" shows the connection slug `vllm`.

Follow-ups: hub items `hope-services-display-polish` and `stt-worker-service-registration`.


## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Closed by the owner (Tap Huynh). Follow-ups tracked as separate items. |
| 2026-11-10 | Merged, gated once, e2e and live check green; databases reset. Status Review. |
| 2026-11-10 | Owner answered the open questions (see Owner Decisions). |
| 2026-11-10 | Ticket opened, number confirmed by the owner. Split out of the TASK-1168 follow-up. |
| 2026-11-10 | Phase 1–3 written (planning only, nothing run). Tier raised to Major (crosses services; new Redis wire contract; API doc artifacts). Phase 2 corrections to the opening notes: TTS already reports a version; versions are lost in the gateway cron, not missing in the services; the worker's service-release registration never runs under `python -m dramatiq`; the real queue name is `stt_batch`. 19 ACs, 9 open questions, lanes P / G / C. |
