# Temporal: operator notes (local dev, health checks, where the rest lives)

Purpose: how Temporal, the durable-workflow substrate for `HarnessDocWorkflow`, is run locally and checked day to day, and where its cluster-side operations are documented.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (`infrastructure/docker/docker-compose.dev.yml`, `scripts/temporal-volume-hop.sh`, `scripts/harness-availability-report.py`) and `hope-v2-deployment`
(`deployment/k8s/base/temporal.yaml`, `deployment/k8s/base/config/harness.env`); no cluster was read.
See also: [`06-python-services.md`](../../../.claude/rules/06-python-services.md) · [vault/README.md](../vault/README.md#2-temporal-payload-encryption-key) · [observability/README.md](../observability/README.md)

## Where things live

| Topic | Home |
|---|---|
| Cluster manifests (`hope-temporal`, `hope-temporal-ui`, image versions, shard count), Temporal address and namespace config | `hope-v2-deployment` → `deployment/k8s/base/temporal.yaml`, `deployment/k8s/base/config/harness.env` |
| Backup and restore of the `temporal` and `temporal_visibility` databases (they share the in-cluster Postgres server with `hope` and `mlflow`) | `hope-v2-deployment` → `docs/database-backup-restore.md` |
| Rebuilding Temporal onto a different history-shard count | `hope-v2-deployment` → `docs/temporal-rebuild-512-shards.md` |
| Temporal on a laptop cluster | `hope-v2-deployment` → `docs/orbstack-local.md` |
| Payload encryption key (`hope-temporal` transit key, `HARNESS_TEMPORAL_PAYLOAD_ENCRYPTION`) | [vault/README.md](../vault/README.md#2-temporal-payload-encryption-key) |
| Workflow and activity rules, replay compatibility | [`06-python-services.md`](../../../.claude/rules/06-python-services.md) |

Temporal's durable state lives entirely in those two databases: there is no separate Temporal-native backup to learn, and a Temporal-only restore must target them by name and not touch the
application `hope` database. No CI job runs any backup or restore step.

## Local development

The Compose `temporal` profile ([`docker-compose.dev.yml`](../../../infrastructure/docker/docker-compose.dev.yml)) starts `temporal-admin-tools` (one-shot schema setup), `temporal` (shares `hope-postgres`, databases
`temporal` and `temporal_visibility`), `temporal-create-namespace` (idempotent `default` namespace) and `temporal-ui`; versions are the compose defaults. It is part of the base dev infra tier
(`pnpm infra:dev:up`; ports in [`infrastructure/README.md`](../../../infrastructure/README.md)). Local Temporal is disposable (a volume reset recreates it empty), so backup and restore do not apply;
[`scripts/temporal-volume-hop.sh`](../../../scripts/temporal-volume-hop.sh) is the version-upgrade procedure for a persistent local volume, and `pnpm infra:dev:temporal-terminate-orphans`
terminates workflows orphaned by a database reset (`pnpm db:all` runs it for you).

## Daily health checks

`hope-harness` (FastAPI) and `hope-harness-worker` (the Temporal worker, a separate process) report Temporal reachability differently by design; do not conflate the two.

```bash
# 1. Harness API's own view: best-effort connect at lifespan start, so it comes up even if Temporal is down.
#    A "harness.temporal_unavailable" log line is a symptom, not a crash.
kubectl -n hope-v2-dev logs deploy/hope-harness --tail=50 | grep -i temporal

# 2. Worker health: hard-requires Temporal; heartbeat-file liveness probe (base/harness-worker.yaml in hope-v2-deployment).
kubectl -n hope-v2-dev get pod -l app=hope-harness-worker

# 3. Duplicate-execution / 5xx / latency report (needs a reachable Temporal server).
python scripts/harness-availability-report.py --address <TEMPORAL_ADDRESS> --since-days 30
```

Dashboards and rules: the local Grafana dashboard `infrastructure/grafana/dashboards/harness-temporal.json` and local rule file
`infrastructure/docker/configs/prometheus/rules/harness-temporal.rules.yml`; in-cluster the `TemporalDown` alert lives in `hope-v2-deployment` → `deployment/k8s/base/prometheus/platform.rules.yml`
([alert delivery](../observability/README.md#alert-delivery)).

## Gotchas

- Workflow-history retention is namespace-scoped and set in the `hope-v2-deployment` namespace bootstrap, not here.
- A restore must stop `hope-temporal` and `hope-harness-worker` first (a worker polling during a restore can observe a half-restored visibility store); follow the deployment repo runbook above.
