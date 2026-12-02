# TASK-1184 L-LAB — lab cluster ready (2026-11-20)

- Lab k3s HA cluster on pve-node1 (NOT dev): servers 610–612 (10.10.1.61–63; on local-lvm since 07:21 UTC, D-E0-1), agents 620/621 (.71/.72), lab-load 630 (.80). VIP 10.10.1.60:6443, LB pool .65–.69.
- k3s v1.34.5+k3s1; kube-vip v1.3.1; Longhorn 1.12.2 (v1); storage classes `longhorn-replicated` (2 replicas) and `local-strict`; Chaos Mesh 2.8.8; kube-prometheus-stack 93.4.1 (ns monitoring).
- kubectl: no kubeconfig on the Mac. Run pve root via the proxmox-mcp-plus container tunnel, then `echo '<script>' | /root/gx.sh 610` (k3s kubectl on lab-srv-1).
- Manifests and runbook: hope-v2-deployment branch `task-1184-lab` @ 54660e3 (`deployment/k8s/overlays/lab-multinode/`, `docs/lab-multinode.md`).
- E-0: hope-v2 `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-0-lab-baseline.md` (commits 614d19bdb + 6295d0c3c on agent/task-1184-lab-61aac7).
- Traps:
  - `medisk` is exFAT on a USB SSD, so etcd fsync p99 is 16–26 ms. Do not put Redis AOF or Postgres WAL there.
  - Template 902 has a static 10.10.1.100 (= VM 400): clone with `link_down=1`.
- Host capacity after the lab: local-lvm 76.7 %, medisk 88.6 % (only ~113 GB left: no more VMs on medisk), ~89 GB RAM available.
- D-E0-1 move done 07:07–07:21 UTC, but etcd fsync p99 is still ~24 ms idle and ~28 ms loaded: the shared NVMe is not faster than USB for flushes. Record fsync p99 beside every lab experiment (D-E0-3 decided by the owner 2026-11-20: keep local-lvm, report fsync p99 for each run window, flag > 10 ms).
- Host now: local-lvm 78.1 %, medisk 68.5 %.

## W7 (2026-11-21)
- 7 nodes: + `lab-cpu-3/4` 622/623 (.73/.74, 8c/12G, 40 GB data). GPU VMs move to 624/625 (.75/.76).
- kube-vip lease 5/3/1 (OD-W7-8). Hard stop 8.7–10.6 s, but etcd fsync p99 was 307–400 ms (pipeline 1741 + dev loading the NVMe) → invalid under OD-W7-6, re-run when the host is quiet.
- Installed: KEDA 2.21.0 (RBAC from `keda-env` BEFORE waiting), cert-manager v1.21.3, CNPG 1.30.2 + Barman plugin v0.16.0. W6b's CNPG chart sha256 pin was wrong; corrected to 9df3f074… (matches index.yaml + GitHub asset).
- Lab CA on lab-srv-1, Transit seal Vault on lab-load (10.10.1.80:8200), namespace `hope-v2` with generated Secrets. Missing only `hope-registry-creds` (OD-W7-2 token → `/root/lab-secrets/registry-token` on lab-srv-1, format `user:token`, then `bash /root/lab-secrets.sh registry`).
- App overlays `overlays/lab-multinode/hope-s|hope-m` (+ `lab-app`), render-checked; images not pinned yet (pipeline 1741 still building).
- Commits: deployment `task-1184-lab` 7563f23; hope-v2 results bb7f3014f.
- 2026-11-21 later: SttAudioAckDurabilityUnmet alert (3197548); lab Valkey Cluster component for E-13, smoke-tested (06d3061); KEDA metrics apiserver needed the servers' flannel IPs (06d3061); pipeline 1741 digests pinned in lab-app (84a39db). Clean OD-W7-8 re-run: VIP 8.7–13.0 s at fsync p99 13–14 ms (results 7d794bcfb) — owner decision (a)/(b)/(c) in that file §7.
