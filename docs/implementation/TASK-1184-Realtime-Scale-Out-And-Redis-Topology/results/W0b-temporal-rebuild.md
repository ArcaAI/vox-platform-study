# W0b: dev Temporal rebuilt onto 512 history shards (results)

## Summary

- **Done, 2026-11-20, 05:25 to 05:32 UTC.** Dev Temporal `historyShardCount` went 4 → **512**; Argo `hope-v2-dev` is Synced/Healthy at deployment `main` `1013a64`; smoke test 8/8.
- Harness proof: `HarnessPingWorkflow` COMPLETED on the real `hope-harness-worker` (encrypted result, 170 ms) after the rebuild. **A governed clinical run (consultation → note) was NOT run**: it needs a login session that an agent does not create (below).
- Backups on VM 200: `hope`, `mlflow`, `temporal`, `temporal_visibility` + roles, plus the old Temporal pair kept in place as `*_pre512`.
- Owner decisions used: window time left to the agent; the 6 parked workflows terminated; push to deployment `main` approved ("Yes, go").

## What changed

| Where | Change |
|---|---|
| deployment `base/temporal.yaml` | `NUM_HISTORY_SHARDS=512` (the `auto-setup` template defaulted to 4; verified in `config_template.yaml`) |
| deployment `out-of-band/temporal-rebuild-512-dump.yaml`, `temporal-rebuild-512.yaml` | dump Job + PVC; rename-aside / re-provision / rollback Job |
| deployment `docs/temporal-rebuild-512-shards.md` | the window runbook (updated with this run's lessons), README pointer |
| deployment `main` | pushed `8c6b0d2..1013a64`. A docs-only runbook commit `509fd33` was pushed after the window (`1013a64..509fd33`, no resource change) |

Approach: **rename-aside + empty re-provision** (names stay `temporal` / `temporal_visibility`; old data kept as `temporal_pre512` / `temporal_visibility_pre512`; nothing dropped). SQL visibility was already in place.

## Before (read-only inventory)

`auto-setup:1.25.1`, `historyShardCount: 4`, PostgreSQL 18.4 (`temporal` 246 MB, `temporal_visibility` 30 MB), namespaces `temporal-system` and `default` (24 h), custom attribute `HarnessTenantId`, one poller (`hope-harness-worker`) on `harness-task-queue`, 94 workflows in 24 h (76 Completed, 12 Terminated, 6 Running). Argo baseline: OutOfSync / Missing (benign TTL'd Jobs: `hope-db-migrate`, `hope-qdrant-init`, `hope-smoke-test`). Pre-existing unhealthy pods, unrelated: `hope-stt-69655678b6-g56lp` (Init:ContainerStatusUnknown), `hope-stt-worker-6f86c859d7-n2czl` (Error).

## Evidence per runbook step

| # | Step | Evidence |
|---|---|---|
| 0 | Announce | Owner told in session; "pick any time", then "Yes, go" |
| 1 | Pre-flight | no running GitLab pipelines in `arca/hope-v2` or `arca/hope-v2-deployment`; branch fast-forward of `origin/main` `8c6b0d2`; 6 workflows Running |
| 2 | Pause Argo | `syncPolicy.automated` removed (retry kept); original `{prune: true}` restored at step 10 and read back |
| 3 | Gate starts | `hope-harness` scaled to 0 (05:25:56) |
| 4 | Drain | the 6 Running (4 `HarnessDocWorkflow`, 2 `WorkflowInterpreter`; IDs below) had 0 pending activities, so terminated: `Started batch for job ID: 9608a5a0-94bf-4124-9169-c65134da74e9`, then count `Total: 0` |
| 5 | Stop worker | `hope-harness-worker` scaled to 0 |
| 6 | Backup | first attempt failed within 1 s on a refused connection (fresh-pod/NetworkPolicy race), nothing written; fixed with a `pg_isready` wait; second run `hope-temporal-dump-2` OK |
| 7 | Stop Temporal | `hope-temporal` scaled to 0; `0 sessions on temporal* dbs` |
| 8 | Rebuild | Job `hope-temporal-rebuild` OK |
| 9 | Push | `8c6b0d2..1013a64  task-1184-w0b-temporal -> main`; render check showed `NUM_HISTORY_SHARDS` `"512"` |
| 10 | Resume Argo, waves | synced `1013a643`; Temporal, UI, worker, harness back at 1; Argo Synced / Healthy, `operationState` Succeeded 05:31:40 |
| 11 | Verify | below |
| 12 | Harness run | below |
| 13 | Health check | below |

### Backup (step 6), stored on VM 200 (PVC `hope-temporal-pre512-dump`, `/dump/20261120T052642Z/`)

```
globals.sql: 41 lines
hope: dump TOC entries=1063; 264M
mlflow: dump TOC entries=320; 128K
temporal: executions rows before=125 after=125; dump TOC entries=121; 13M
temporal_visibility: executions_visibility rows before=125 after=125; dump TOC entries=64; 52K
82217935409fef762e4e4c518e67d62137c1f4cc2900d5a3ba4cc50723a6f5e3  ./hope.dump
5822e1dcd84ecd8c3018c6202683ddac0159d3e172e48b76161e9b86afad0e7a  ./mlflow.dump
1c7b46bec650711225b228eeae64a309aa361e961d4b9ca8192fbef55aae223b  ./temporal.dump
9e411ddb259ee42e4f945ff4a0b6526bf64b3c48f0792cd4d39017de23bfe785  ./temporal_visibility.dump
efcbb0ea3f25abb413561f545c044abbe5cdd960d28fc58807e8606b434303c3  ./globals.sql
```

- `hope` is the platform database. `pg_dump` warned about circular foreign keys on the TimescaleDB table `continuous_agg`; a restore needs `timescaledb_pre_restore()` / `timescaledb_post_restore()` or `--disable-triggers`.
- `globals.sql` holds role password hashes: do not export the PVC. It is on the same disk as live Postgres (VM 200 `/dev/vdb`), so it guards against operator error, not disk loss. Restoring `hope` also needs the same Vault transit keys.
- The master session (#89 Redis) took its own read-only backup at 05:17Z of every database (`hope`, `mlflow`, `postgres`, `temporal`, `temporal_visibility`), the roles and a Valkey RDB snapshot, on VM 200 at `/home/dell/backups/task-1184-predb-20261120T0517Z/` with an off-host copy to Proxmox `pve-node1:/mnt/medish/hope-backups/`. Its reply arrived after this window ran, so the dump above was taken anyway. Cluster objects created for it (outside Git, for cleanup): PVC `hope-temporal-pre512-dump`; Jobs `hope-temporal-dump` (failed, no data), `hope-temporal-dump-2`, `hope-temporal-rebuild`, `hope-temporal-search-attributes-512`.

### Rebuild (step 8)

```
renamed aside: temporal -> temporal_pre512, temporal_visibility -> temporal_visibility_pre512
temporal|7654 kB   temporal_pre512|246 MB   temporal_visibility|7654 kB   temporal_visibility_pre512|30 MB
rebuild OK
```

### Verify (step 11)

```
"serverVersion": "1.25.1",  "clusterId": "95f89203-20fb-4331-a904-b75c7478b1f6",
"historyShardCount": 512,   "persistenceStore": "postgres12",  "visibilityStore": "postgres12"
namespaces: temporal-system (168h0m0s), default (24h0m0s)
schema setup ran on the empty database (versions v1.0 to v1.14)
Job hope-temporal-search-attributes-512: registered HarnessTenantId (Keyword)
poller: workflow + activity  1@hope-harness-worker-58956444f7-knwtw, backlog 0
```

The old cluster id was `a4e77351-97fb-4efb-a9ab-d8aa107059c0`. Startup log noise (22 "failed reaching server" while auto-setup waited, 2 "Namespace default is not found" before it was created) is expected.

### Harness run (step 12)

```
temporal workflow execute --type HarnessPingWorkflow --task-queue harness-task-queue --workflow-id w0b-512-ping-1 --input '"w0b-512-check"'
... 11 events: ActivityTaskScheduled/Started/Completed, WorkflowExecutionCompleted
RunTime 170ms   Status COMPLETED   ResultEncoding binary/encrypted (Vault transit key)
```

`hope-harness` `/api/v1/health/ready`: `{"status":"healthy","checks":{"temporal":{"status":"healthy","address":"hope-temporal:7233"}}}`.

**Not done:** the governed clinical run (live consultation → `summary/async` → `HarnessDocWorkflow` / `WorkflowInterpreter`, memory `arcaai-live-consult-e2e-recipe`). It needs a super-admin or tenant-admin session from a real login, and no cached session existed. `apps/api/tests/e2e/task-959-workflow.spec.ts` targets the TEST stack (`localhost:7333`), so it cannot prove the cluster.

### Health check (step 13)

```
api-dev.taphuynh.dev /api/v1/health/ready  HTTP 200
hope-smoke-test: api, text, guardrail, harness, nlp, tts, stt, admin-console ... all OK (8/8)
hope-db-migrate: "No pending migrations to apply."
Argo hope-v2-dev: Synced 1013a643, Healthy; syncPolicy.automated {prune: true} (selfHeal off)
```

Pods not Running/Completed: only the three that were already broken before the window (two stt, the failed first dump pod).

## Terminated workflows (dev, owner-approved)

`harness-doc-01a1f704-c692-7b37-85f7-ed20a0f6a271`, `harness-doc-01a1f704-68ec-755e-a801-e7b8a168d8d0`, `harness-doc-01a1f6fb-37e1-7693-8a8f-6a7844e20561`, `harness-doc-01a1f6f6-30c1-7ae8-9c3e-3acf7ed73168`, `workflow-interpreter-01a1f704-cc0c-7c19-ab07-bd10418c4953`, `workflow-interpreter-01a1f704-6e5c-782e-91b4-6bc90e51fd9a`. The four `HarnessDocWorkflow`s were parked at the clinician gate; their HOPE-side drafts stay `PENDING_REVIEW` with no workflow behind them.

## Surprises worth keeping

1. Argo `ignoreDifferences` on Deployment `/spec/replicas` did not stop the sync from setting the scaled-down Deployments back to 1. Read the counts after a sync anyway.
2. A fresh Job pod's first Postgres connection can be refused for about a second (NetworkPolicy programming). Add a wait.
3. Executing a command that dumps the rendered Temporal config prints the DB password: never print `/etc/temporal/config/docker.yaml`.

## Left open

- The `*_pre512` databases, PVC `hope-temporal-pre512-dump` and the failed pod `hope-temporal-dump-dpxq5` stay until the owner says to drop them (no delete verb on the Rancher MCP).
- Rollback (`MODE=rollback`) and `pg_restore` were tested locally only.
- Governed clinical-path run (needs a login session).
