# Temporal rebuild onto 512 history shards (dev) — window runbook

## Summary

- Dev Temporal runs `numHistoryShards: 4` (the `auto-setup` image default, never set in `base/temporal.yaml`). The count is immutable after first start. OD-26 (owner, 2026-11-20): 512 for every environment, and rebuild dev now.
- Change in Git: ONE env var, `NUM_HISTORY_SHARDS=512` in `base/temporal.yaml`. Everything else is hand-applied out-of-band Jobs: `temporal-rebuild-512-dump.yaml` (backup) and `temporal-rebuild-512.yaml` (rename-aside + empty re-provision, and rollback).
- Window cost: Temporal and every harness-backed run are down for roughly 15 to 25 minutes. Workflows parked at a clinician gate cannot drain by waiting (§3, step 4): the owner decides approve, reject or terminate.
- Status: EXECUTED on dev 2026-11-20 (05:25 to 05:32 UTC, owner approved push and termination). Evidence: hope-v2 `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/W0b-temporal-rebuild.md`. Lessons from the run are marked **[run 2026-11-20]** below.

## 0. Facts this runbook rests on (read-only inventory, 2026-11-20 ~05:00 UTC)

| Item | Value |
|---|---|
| Image | `temporalio/auto-setup:1.25.1`, `hope-temporal`, 1 replica, wave 2; UI `temporalio/ui:2.34.0` wave 3 |
| Persistence | PostgreSQL 18.4 `hope-postgres-rw` (StatefulSet `hope-postgres-0`), role `temporal`, DBs `temporal` (246 MB) and `temporal_visibility` (30 MB), both `C.UTF-8`, schema versions 1.14 and 1.6 |
| Visibility | already SQL (`visibilityStore: postgres12`, DB `temporal_visibility`). `operator cluster describe`: `persistenceStore postgres12`, `visibilityStore postgres12` |
| Shards | `operator cluster describe -o json` → `historyShardCount: 4`; rendered `docker.yaml` `numHistoryShards: 4`; template line `numHistoryShards: {{ default .Env.NUM_HISTORY_SHARDS "4" }}` |
| Namespaces | `temporal-system` (168 h), `default` (24 h retention). Only `default` is used |
| Custom search attribute | `HarnessTenantId` (Keyword) on `default`, registered by `out-of-band/temporal-search-attributes.yaml`. A new database LOSES it (re-register, step 11) |
| Workers | exactly one poller identity on `harness-task-queue`: `hope-harness-worker-*` (workflow + activity). No other task queue seen. Backlog 0 |
| Clients | only `hope-harness` and `hope-harness-worker` (`TEMPORAL_ADDRESS=hope-temporal:7233`, `TEMPORAL_NAMESPACE=default`, `TEMPORAL_TASK_QUEUE=harness-task-queue`). `hope-api` has no Temporal config |
| Workflows (24 h) | 94 total: 76 Completed, 12 Terminated, **6 Running** |
| Running now | 4 × `HarnessDocWorkflow`, 2 × `WorkflowInterpreter`, all started 03:20 to 03:36 UTC, **0 pending activities each**. `HarnessDocWorkflow` ends in a clinician gate (`approval` signal raced against a durable SLA timer that escalates and keeps waiting), so they do not finish on their own |
| Payloads | envelope-encrypted with Vault transit key `hope-temporal` (TASK-1108). Unaffected by the rebuild; the key is not in Temporal |
| Argo | Application `hope-v2-dev` (ns `argocd`, management cluster on VM 400), `main`, path `deployment/k8s/overlays/dev`, `automated: {prune: true}`, `selfHeal` off. Pre-window it already reads `OutOfSync / Missing` on the benign TTL'd Jobs (§9 of the deployment runbook); record the baseline, do not chase it |
| Disk | node `/` 79 GB free; the dump is well under 1 GB |

The `auto-setup` start script initialises schema in whatever database it finds, writes `numHistoryShards` to `cluster_metadata` on the first start against an EMPTY `temporal` database, and creates the `default` namespace (1 day retention).

## 1. Approach chosen, and why

| Option | Verdict |
|---|---|
| **A. Rename-aside + empty re-provision (chosen)** | Database names stay `temporal` / `temporal_visibility`, so `base/temporal.yaml`, `postgres-bootstrap.yaml`, the docs and every NEW environment keep one canonical name. The only Git change is one env var. Nothing is dropped; the old pair stays on the same server as `*_pre512` and is an instant rollback source. Cost: ordering discipline (below) |
| B. New database names (`temporal_s512`) | Atomic and race-free, but dev would diverge from base (names would have to change in base, the bootstrap Job, three docs and the reset recipe) or carry a permanent dev-only overlay patch |
| C. `DROP` and recreate with the schema tool | Destroys the only copy in place, and needs the same ordering as A |

**The one hazard in A:** the shard count is written by the FIRST `hope-temporal` start against an empty `temporal` database. If any pod built from the OLD manifest (4 shards) starts between the rename and the new commit syncing, it initialises the fresh database with 4 shards and the window is wasted. So Argo auto-sync stays paused and `hope-temporal` stays at 0 replicas from step 7 until step 10, and the rebuild Job refuses to run while ANY session is open on a `temporal*` database.

Approvals needed before step 1: **a confirmed time** and **permission to push `task-1184-w0b-temporal` to deployment `main`** (a push to `main` deploys, §6 step 9). Neither is implied by this runbook.

## 2. Access used (read-and-verify surfaces, plus the sanctioned out-of-band exception)

```bash
# kubectl through the Rancher proxy (memory: cluster-kubectl-via-rancher-proxy). Extract the
# token inside the command and never print it.
K() { kubectl --server=https://rancher.taphuynh.dev/k8s/clusters/c-nfhxq --token="$RANCHER_TOKEN" \
        --certificate-authority=/etc/ssl/cert.pem -n hope-v2-dev "$@"; }
```

- Read: Rancher MCP (`kubernetes_get/list/logs/exec`), `temporal` CLI through `kubectl exec deploy/hope-temporal -- temporal ... --address hope-temporal:7233`.
- Mutations inside the window (all announced): the two `out-of-band` Jobs, `kubectl scale` of `hope-harness`, `hope-harness-worker`, `hope-temporal` (temporary drift while Argo is paused; the sync restores the manifests), pausing and resuming Argo auto-sync, one `git push`.
- The Rancher MCP has no delete verb: Jobs finish and expire by TTL; a re-run needs a new Job name.
- Do NOT print `/etc/temporal/config/docker.yaml` from the Temporal pod: it contains the rendered database password.

## 3. The window

Times are wall clock; keep a log of every command output for `results/W0b-temporal-rebuild.md`.

### Step 0. Announce
The owner is told the date and time beforehand (OD-21). At start say: "dev harness paused, Temporal rebuilding onto 512 shards, expected ≤ 25 min; hope-api harness-backed runs will answer unavailable; nothing else is touched". Do not touch VM 200, Redis, MinIO, Vault or any non-Temporal database. The GitHub Actions runners on VM 200 are unaffected.

### Step 1. Pre-flight (read-only)
```bash
K get pods -o wide | grep -E 'temporal|harness|postgres'
K exec deploy/hope-temporal -- temporal operator cluster describe --address hope-temporal:7233 -o json | grep -E 'historyShardCount|serverVersion'   # expect 4
K exec deploy/hope-temporal -- temporal workflow list --address hope-temporal:7233 --namespace default --query 'ExecutionStatus="Running"' --time-format iso
K exec hope-postgres-0 -- psql -U postgres -At -c "select datname, pg_size_pretty(pg_database_size(datname)) from pg_database where datname like 'temporal%'"
```
Also: Argo status of `hope-v2-dev` (record Sync/Health and revision), and GitLab: no `hope-v2` pipeline mid-`promote-dev` (a promotion commit landing on deployment `main` during the window would race the push). `git -C <worktree> fetch origin` and confirm the branch still sits on `origin/main` (rebase if not, re-run §Step 9 checks).

### Step 2. Pause Argo auto-sync
Argo `argocd` MCP `update_application` (or `kubectl patch application hope-v2-dev -n argocd --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'` on the management cluster). Read back `syncPolicy`: no `automated` block, `retry` kept. Remember the exact original: `automated: {prune: true}`.

### Step 3. Gate new workflow starts
```bash
K scale deploy/hope-harness --replicas=0        # the only starter of harness workflows
K get deploy hope-harness hope-harness-worker
```
`hope-harness-worker` stays up for the drain so any activity in flight can finish. Both Deployments have an HPA (`minReplicas: 1`); a Deployment at 0 replicas disables its HPA, and the sync in step 10 restores `replicas: 1`.

### Step 4. Drain or decide
Poll `workflow list --query 'ExecutionStatus="Running"'` once a minute for up to 10 minutes.
- Workflows with pending activities are given the time to finish.
- **Workflows with 0 pending activities will not finish**: `HarnessDocWorkflow` waits at the clinician gate. Ask the owner, naming the workflow IDs (listed in step 1): (a) a clinician approves or rejects them in the console first, or (b) terminate them. Terminating leaves the matching HOPE-side draft row in `PENDING_REVIEW` with no workflow behind it (dev data; the ticket accepts that dev history is not kept beyond the DB backup). Record the IDs in the results file either way.
```bash
K exec deploy/hope-temporal -- temporal workflow terminate --address hope-temporal:7233 --namespace default \
  --query 'ExecutionStatus="Running"' --reason "TASK-1184 W0b rebuild onto 512 shards, owner-approved" --yes
```
Gate to proceed: `workflow count --query 'ExecutionStatus="Running"'` is `0`.

### Step 5. Stop the worker
```bash
K scale deploy/hope-harness-worker --replicas=0
```

### Step 6. Backup: pg_dump of the platform databases onto a retained PVC (not in Git)
```bash
K apply -f deployment/k8s/out-of-band/temporal-rebuild-512-dump.yaml     # PVC hope-temporal-pre512-dump + Job hope-temporal-dump
K wait --for=condition=complete job/hope-temporal-dump --timeout=600s
K logs job/hope-temporal-dump
```
The Job dumps `hope` (the platform database, ~1.2 GB), `mlflow`, `temporal` and `temporal_visibility` with `pg_dump -Fc`, plus `pg_dumpall --globals-only` (roles; the file holds password hashes, so the PVC is not to be exported). The PVC is a `local-path` directory on VM 200, the GPU VM (owner request, 2026-11-20). It sits on the same disk as the live Postgres PVC, so it protects against operator error, not against loss of that disk; copy it off-node if that matters. Restoring `hope` with `pg_restore` warns about circular foreign keys on the TimescaleDB catalog table `continuous_agg`: wrap it in `timescaledb_pre_restore()` / `timescaledb_post_restore()` or restore with `--disable-triggers`. Restoring `hope` also needs the same Vault transit keys that encrypted its PHI columns (memory `cluster-vault-vs-k8s-secret-drift`). Evidence to keep: the dump directory (`/dump/<UTC stamp>/`), the `executions` and `executions_visibility` row counts before and after each dump, the TOC entry counts, and SHA256SUMS. It is a logical `pg_dump -Fc` of each database, taken after the worker is stopped. The nightly pgBackRest backup (cluster-wide physical + WAL) is a second, independent copy; note its last success (`hope-postgres-backup-*` Job) in the log.

### Step 7. Stop Temporal
```bash
K scale deploy/hope-temporal --replicas=0
K exec hope-postgres-0 -- psql -U postgres -At -c "select count(*) from pg_stat_activity where datname like 'temporal%'"   # expect 0
```
Argo is paused, so nothing recreates the pod. `hope-temporal-ui` may stay up (it holds no database session).

### Step 8. Rename-aside and re-provision empty databases
```bash
K apply -f deployment/k8s/out-of-band/temporal-rebuild-512.yaml          # Job hope-temporal-rebuild, MODE=rebuild
K wait --for=condition=complete job/hope-temporal-rebuild --timeout=300s
K logs job/hope-temporal-rebuild
```
Expected log: `renamed aside: temporal -> temporal_pre512 ...`, two `provisioning empty ...` blocks, a final listing of FOUR `temporal*` databases (`temporal`, `temporal_pre512`, `temporal_visibility`, `temporal_visibility_pre512`) and `rebuild OK`. The Job refuses (and changes nothing) when a session is open, when a `*_pre512` name already exists, or on a replica. Check the new database is empty: `psql -U postgres -d temporal -At -c "select count(*) from pg_tables where schemaname='public'"` is `0`.

### Step 9. Apply through Git (owner approval required)
Local checks first, in the worktree `~/Desktop/igglo/ARCAAI/hope-v2-deployment-task-1184-w0b`:
```bash
git fetch origin && git status -sb          # branch must be a fast-forward of origin/main
kubectl kustomize deployment/k8s/overlays/dev | grep -B1 -A1 NUM_HISTORY_SHARDS   # value "512"
kubectl kustomize deployment/k8s/overlays/dev | kubeconform -strict -ignore-missing-schemas -summary
git push origin task-1184-w0b-temporal:main      # ONLY after the owner's explicit yes in the session
```
The deployment CI's eight jobs run on the push; Argo tracks `main`, so a red CI job does not stop the sync: watch it.

### Step 10. Resume Argo and let the waves roll
Restore `syncPolicy.automated = {prune: true}` (selfHeal stays off). **[run 2026-11-20]** The Application has `ignoreDifferences` on Deployment `/spec/replicas`, yet the sync still set `hope-temporal`, `hope-harness` and `hope-harness-worker` back to `replicas: 1` because it re-applied those Deployments (their templates changed or were being rolled). Do not rely on it: read the replica counts after the sync and `K scale` any that stayed at 0. Expected order: `hope-temporal` (wave 2, new pod with `NUM_HISTORY_SHARDS=512`, first start runs `setup-schema` on the empty databases, about 1 to 3 minutes), `hope-temporal-ui` (3), `hope-harness-worker` (4, replicas back to 1), `hope-harness` (5), `hope-api` (6). `hope-db-migrate` is recreated by the sync and should report "No pending migrations"; `hope-smoke-test` should pass. If auto-sync does not start within a minute, run a manual sync WITHOUT a revision (memory `post-reboot-health-check-recipe`: a pinned revision is refused while auto-sync is on). If a replica count stayed at 0, `K scale ... --replicas=1` is the fallback, then note the drift.

### Step 11. Verify Temporal
```bash
K logs deploy/hope-temporal | tail -50                                         # schema setup OK, services started
K exec deploy/hope-temporal -- temporal operator cluster describe --address hope-temporal:7233 -o json | grep -E 'historyShardCount|serverVersion|visibilityStore'
#   historyShardCount: 512   <- the acceptance value
K exec deploy/hope-temporal -- temporal operator namespace list --address hope-temporal:7233      # default exists, 24h retention
# Re-register the custom search attribute (new Job name; the old Job may still exist and the MCP cannot delete):
sed 's/name: hope-temporal-search-attributes$/name: hope-temporal-search-attributes-512/' deployment/k8s/out-of-band/temporal-search-attributes.yaml | K apply -f -
K wait --for=condition=complete job/hope-temporal-search-attributes-512 --timeout=180s
K exec deploy/hope-temporal -- temporal operator search-attribute list --address hope-temporal:7233 --namespace default | grep HarnessTenantId
K exec deploy/hope-temporal -- temporal task-queue describe --address hope-temporal:7233 --task-queue harness-task-queue   # a hope-harness-worker poller on workflow AND activity
```
Register the attribute BEFORE any workflow starts, or `hope-harness` degrades every start to a memo-only start.

### Step 12. Verify a harness workflow end to end
**[run 2026-11-20]** A governed run needs a super-admin or tenant-admin session minted from a real login (no cached `scripts/.session` existed and passwords are not entered by agents). The substrate proof used was `HarnessPingWorkflow` started with `temporal workflow execute --type HarnessPingWorkflow --task-queue harness-task-queue --input '"<text>"'`: it runs on the real `hope-harness-worker`, executes `ping_activity`, and returns a `binary/encrypted` result (Vault transit codec working). The governed clinical run (below) is still the stronger proof when a session is available.

Drive a real run on dev through the governed path (memory `arcaai-live-consult-e2e-recipe`: super-admin impersonation of an ArcaAI doctor, live consultation or equivalent, then `summary/async`; token lives ~10 minutes). Evidence: the `consultation-loop-*` and `workflow-interpreter-*` runs appear on `harness-task-queue` and reach `Completed`, and the `harness-doc-*` run reaches its clinician gate and completes once approved (or the e2e's own terminal state). `workflow count` before/after.
`apps/api/tests/e2e/task-959-workflow.spec.ts` is NOT used: it targets the TEST stack (`TEMPORAL_ADDRESS=localhost:7333`, owner forbids a local HOPE for e2e), so it cannot prove the cluster. The BCMCH runner in TASK-1181 edits tenant agent versions and is not an e2e driver. Which concrete run to use is an owner choice at the window start.

### Step 13. Post-window health check
Argo Sync/Health back to the Step 1 baseline (or better), `hope-smoke-test` 8/8, `https://api-dev.taphuynh.dev/api/v1/health/ready` 200, all pods `Running` (`kubectl get pods | grep -v Running` limited to known benign Completed/Error jobs), Grafana MCP `count by (job)(up)` equal to the baseline, Loki `{namespace="hope-v2-dev"}` free of new Temporal errors. Then tell the owner "dev restored".

### Step 14. Leave behind (owner decides later)
Keep `temporal_pre512`, `temporal_visibility_pre512` and PVC `hope-temporal-pre512-dump` until the owner closes the item. Dropping them is a separate, explicitly approved step. When closed, move the lessons into hub memory (shard count is immutable; auto-setup defaults to 4) and delete the item and handoff.

## 4. Rollback

Use before step 9's push is visible as a problem, or any time after, while the `*_pre512` pair exists.
1. Pause Argo auto-sync (step 2). `K scale deploy/hope-harness deploy/hope-harness-worker deploy/hope-temporal --replicas=0`.
2. Confirm `pg_stat_activity` has no `temporal*` sessions, then apply the rebuild Job with `MODE=rollback` (the `sed` one-liner in the header of `out-of-band/temporal-rebuild-512.yaml` gives it the name `hope-temporal-rollback`): the 512 pair becomes `temporal_failed512` / `temporal_visibility_failed512` and the originals return as `temporal` / `temporal_visibility`.
3. `git revert` the commit on `task-1184-w0b-temporal` and push it (owner approval) so the manifest no longer carries 512: an old database with shard count 4 must not be started with a 512 setting. Resume Argo.
4. Verify `historyShardCount: 4`, the 94 workflows are listed again, then restart harness (scale or sync).
5. If the renamed databases were lost or damaged: restore from the dump into empty databases instead:
```bash
# a one-off Job or kubectl exec into hope-postgres-0, as postgres superuser:
createdb -T template0 -O temporal temporal_restore
pg_restore --no-owner --role=temporal -d temporal_restore /dump/<stamp>/temporal.dump     # same for temporal_visibility
```
then rename into place exactly as in step 2 of this section.
Last resort for any data-tier damage: pgBackRest restore per `docs/database-backup-restore.md`.

## 5. Not covered / open
- Dump, gate, rebuild, refusal on re-run, rollback and restore were tested on a throwaway local PostgreSQL 18; dump and rebuild also ran on the cluster (2026-11-20). Rollback and restore were never run on the cluster.
- **[run 2026-11-20]** A fresh Job pod's first connection to PostgreSQL can be refused for about a second (NetworkPolicy programming): the first dump attempt died on it. Both Jobs now wait with `pg_isready`.
- Whether the owner wants the parked `HarnessDocWorkflow`s approved or terminated (§3 step 4).
- Step 12's concrete run (owner choice).
- Production-profile follow-up (OD-20): Temporal on CNPG with 512 shards is W6b, not this lane.
