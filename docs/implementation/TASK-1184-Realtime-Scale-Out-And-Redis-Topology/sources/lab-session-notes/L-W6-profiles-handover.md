# L-W6 (TASK-1184 W6) — profiles S/M, Valkey Sentinel, KEDA, alerts, preflight — hand-over, 2026-11-20

Branch `agent/task-1184-w6-profiles-e9aef4` (hope-v2-deployment, worktree `.claude/worktrees/task-1184-w6-profiles-e9aef4`),
cut from `task-1184-lab` @ ddd4e9c. Commits 62a61e7, 28dbb0a, 1bb69f8. Nothing pushed, nothing applied.

## What exists
- overlays/profile-s (base + data-tier + network-policies + realtime-drain + realtime-observability), namespace hope-v2.
- overlays/profile-m = resources ../profile-s + components redis-ha, redis-ha/clients, data-tier-ha (PLACEHOLDER), realtime-autoscaling/gateway, keda/platform-rbac, keda/platform-ingress; Valkey PVC -> local-strict.
- components/redis-ha: valkey-helm 1.0.0 hydrated (render.sh, sha256 efb89085…), namespace rewritten to ${POD_NAMESPACE}. Release/fullname hope-valkey, master set `hope`.
- components/redis-ha/clients: REDIS_MODE=sentinel, REDIS_ENDPOINTS=3 sentinel pod names :26379, REDIS_SENTINEL_NAME=hope; deletes hope-redis; exporter -> Sentinel; egress 26379.
- eks/components/redis-ha-zones + aws-prod now uses redis-ha (+clients). Deliberate aws-prod render change.
- scripts/preflight-ac9.py (+16 tests, CI job `preflight`). check-autoscaling.py admits cpu/memory triggers on CPU targets.

## Merge notes
- components/data-tier-ha/kustomization.yaml: add/add with L-W6b -> take W6b's.
- .gitlab-ci.yml: W1's `redis-topology` job (branch task-1184-w1-render-check) inserts after `autoscaling`; my hunks are elsewhere. Its script passes on all my renders.
- secret-keys.inventory.yaml: I added REDIS_SENTINEL_PASS (hope-secrets) and a hope-valkey-auth block at the end; W6b may append too.

## Lab deploy needs (in order)
1. Secrets in the lab namespace: hope-secrets (+REDIS_SENTINEL_PASS), hope-valkey-auth {default=REDIS_PASS, sentinel=REDIS_SENTINEL_PASS}, plus base's usual ones.
2. KEDA 2.21 per components/keda/README.md (watchNamespace = lab ns), example-env CIDRs for the lab.
3. Lab overlay on profile-m: set namespace (repeat `namespace:`), re-patch the ScaledObject serverAddress/queries if ns != hope-v2, cap replicas: profile-m FAILS check-capacity on 2 CPU agents (needs OD-24's 4 workers).
4. preflight: `scripts/preflight-ac9.py --profile m --namespace <ns> --allow-no-gpu --fsync-warn-only` (lab: 2 workers -> nodes FAIL is expected and known).

## OD-32 follow-up (commit after 1bb69f8)
- components/gpu-sharing: device-plugin ConfigMap (whole/ts-2/ts-4/ts-8) in gpu-operator, selected per node by
  label `nvidia.com/device-plugin.config`; ClusterPolicy patch in its README. base/gpu-time-slicing.yaml (dev) untouched.
- preflight: GPU inventory (model, MiB, compute capability, driver, physical count, units, sharing), `--gpu-inventory`
  JSON, `--rendered` unit-demand check. Model-agnostic.
- Finding: the render requests 6 GPU units (lmstudio 4, stt 1, stt-worker 1). Profile S on ONE GPU fails
  gpu-demand unless that node is labelled ts-8 (or lmstudio's 4-unit request is reduced per environment).
