# Temporal S → M: four roles × 2 replicas on CNPG (TASK-1184 W6b)

## Summary

- **New environments only.** A Profile M environment is installed with `numHistoryShards: 512` from day one (OD-26). There is no in-place change of the shard count: it is immutable once the `temporal` database is initialised.
- **An S environment that already runs 512 shards** (dev since W0b, 2026-11-20) moves to M with no data step. The same database gets four server roles instead of the all-in-one `auto-setup` pod. That is a rolling switch at commit A, with no window.
- **An S environment with any other shard count** is rebuilt first, with `docs/temporal-rebuild-512-shards.md` (W0b; on `main`). Workflow history is not kept beyond the dump.
- **Status:** render-checked; not run.

## 1. What M runs

| Role | Object | Replicas | Ports (gRPC / membership) |
|---|---|---|---|
| frontend | base `hope-temporal` Deployment, patched (Service `hope-temporal:7233` unchanged) | 2 | 7233 / 6933 |
| history | `hope-temporal-history` | 2 | 7234 / 6934 |
| matching | `hope-temporal-matching` | 2 | 7235 / 6935 |
| worker (system workflows) | `hope-temporal-worker` | 2 | 7239 / 6939 |

All four run `temporalio/server:1.25.1`, the same server version as S's `auto-setup:1.25.1`, so the schema needs no change. They read the shared `hope-temporal-ha-env` ConfigMap: `NUM_HISTORY_SHARDS=512`, SQL visibility on `temporal_visibility`, explicit pool sizes (112 connections in total against CNPG `max_connections` 300). They reach Postgres **directly** through `hope-postgres-rw`, never through the transaction pooler. Pods find each other through the broadcast address they write into `cluster_membership` (`TEMPORAL_BROADCAST_ADDRESS` = pod IP).

## 2. Check the shard count before anything else

```bash
NS=<ns>
kubectl -n $NS exec deploy/hope-temporal -- temporal operator cluster describe --address hope-temporal:7233 -o json | grep -i historyShardCount
```
512 → continue. Anything else → stop; rebuild first.

## 3. Fresh Profile M install

1. Postgres: `out-of-band/postgres-bootstrap.yaml` creates the `temporal` role and the `temporal` and `temporal_visibility` databases.
2. Schema and the `default` namespace: `kubectl -n $NS apply -f deployment/k8s/out-of-band/temporal-ha-schema.yaml`, then `kubectl -n $NS logs -f job/hope-temporal-ha-schema` until `temporal-ha-schema OK`. The server pods crash-loop until the schema exists; that is expected and they recover by themselves.
3. Search attributes: `out-of-band/temporal-search-attributes.yaml`, as on S.
4. Verify:
   ```bash
   kubectl -n $NS get deploy -l 'app in (hope-temporal,hope-temporal-history,hope-temporal-matching,hope-temporal-worker)'   # 2/2 each
   kubectl -n $NS exec deploy/hope-temporal -- temporal operator cluster health --address hope-temporal:7233   # SERVING
   kubectl -n $NS exec deploy/hope-temporal -- temporal operator cluster describe --address hope-temporal:7233  # historyShardCount 512
   kubectl -n $NS exec deploy/hope-temporal -- temporal operator namespace describe -n default --address hope-temporal:7233
   ```
   Then run the harness end to end (the W0b gate): one consultation through to a note.

*(verify on lab)*: the 1.25.1 `temporalio/server` image's `SERVICES`, `BIND_ON_IP`, `TEMPORAL_BROADCAST_ADDRESS`, `SQL_VIS_MAX_CONNS` and `PUBLIC_FRONTEND_ADDRESS` env handling (docker `config_template.yaml`), and the `temporal` CLI inside `auto-setup:1.25.1`.

## 4. S (512) → M, in place (at commit A)

Nothing to run by hand. The sync replaces the auto-setup pod with the frontend role and starts history, matching and worker. Running workflows continue: shards move to the new history pods, and Temporal's upgrade guide expects brief, retryable latency while that happens. At the Postgres cutover, the four roles reconnect to the CNPG primary through the same `hope-postgres-rw`.

**Rollback:** remove `data-tier-ha` from the overlay. Base's auto-setup pod returns on the same database; it re-runs its idempotent schema step, which is harmless.

## 5. Failover tests (E-14)

```bash
# Workflow loop: start N short workflows per second on a test task queue, count failures and the completion latency.
kubectl -n $NS delete $(kubectl -n $NS get pod -l app=hope-temporal-history -o name | head -1) --wait=false   # one history pod
# Postgres failover under load: the Postgres runbook §9 kill test, with this loop running.
```
Pass (Q-8): no workflow lost. Completions resume after the shard move (history) or the CNPG promotion (Postgres). Errors seen by callers are retryable. Temporal's behaviour across a Postgres failover has not been verified anywhere yet; this test is the first measurement.
