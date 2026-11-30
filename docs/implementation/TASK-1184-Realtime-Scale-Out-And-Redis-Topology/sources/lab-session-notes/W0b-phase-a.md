# TASK-1184 W0b (L-TMP) Phase A hand-over, 2026-11-20

Status: prepared, NOT pushed, window NOT run. Waiting for the owner: time + push approval.

- Deployment branch `task-1184-w0b-temporal`, commit 778728f (worktree `~/Desktop/igglo/ARCAAI/hope-v2-deployment-task-1184-w0b`), on top of main 8c6b0d2. No upstream set.
- Files: `deployment/k8s/base/temporal.yaml` (NUM_HISTORY_SHARDS=512), `out-of-band/temporal-rebuild-512-dump.yaml`, `out-of-band/temporal-rebuild-512.yaml`, `docs/temporal-rebuild-512-shards.md`, README pointer.
- Live facts: auto-setup 1.25.1, historyShardCount 4 (image default), SQL visibility already, DBs temporal 246 MB / temporal_visibility 30 MB on hope-postgres-0 (PG 18.4), namespaces temporal-system + default (24h), one task queue harness-task-queue with one poller (hope-harness-worker), 94 workflows in 24h: 76 Completed, 12 Terminated, 6 Running (4 HarnessDocWorkflow + 2 WorkflowInterpreter, 0 pending activities = parked at a clinician gate, will not drain by waiting).
- Custom search attribute HarnessTenantId must be re-registered after the rebuild.
- task-959-workflow.spec.ts targets the TEST stack (localhost:7333), so it cannot prove the cluster; use the live-consult recipe instead.
- Scripts were tested on a local throwaway PG18 (dump, gate, rebuild, refuse, rollback, restore); not yet on the cluster.
