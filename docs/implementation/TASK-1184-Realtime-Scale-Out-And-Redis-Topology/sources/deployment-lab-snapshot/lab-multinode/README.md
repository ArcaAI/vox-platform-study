# overlays/lab-multinode — TASK-1184 simulated multi-node lab (Profile S / M)

## Summary
- Manifests, bootstrap scripts and experiment scripts for the separate lab k3s cluster on `pve-node1`: 3 servers, 4 CPU agents, 2 GPU agents and 1 load VM; VIP `10.10.1.60`. **Not dev**: no Argo Application, not in CI `OVERLAYS`. Everything here is applied by hand.
- Each experiment has its own folder under `w7/<exp>/`, with a README covering what it tests, its files, run order, outputs, cleanup, runs and known bugs. The index below maps experiment → folder → hope-v2 result doc → raw dir.
- **Related files:**
  - operator runbook (build, health check, secrets, etcd recovery, teardown): [`docs/lab-multinode.md`](../../../../docs/lab-multinode.md);
  - every lab change ever made: [`w7/LAB-DRIFT.log`](w7/LAB-DRIFT.log);
  - the old → new script paths from the 2026-11-30 move into per-experiment folders, which LAB-DRIFT and older docs still use: [`w7/PATH-MAP.md`](w7/PATH-MAP.md).
- **Status 2026-11-30:** all TASK-1184 experiments are closed, and the lab is due for teardown (runbook §7).

## Experiment index
Result docs and raw dirs are in the **hope-v2** repo under `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/` (written `results/` below). The per-run list (r1…rN, dates, verdicts) is hope-v2 `results/lab-experiments-index.md`.

| Experiment | Folder | hope-v2 result doc | Raw dir |
|---|---|---|---|
| E-0 lab baseline / control-plane failover | [`w7/e0`](w7/e0/README.md) | `results/E-0-lab-baseline.md` | `results/E-0-raw/` |
| E-1 real ASR on vLLM (GPU pool) | [`w7/e1`](w7/e1/README.md) | `results/E-1-real-asr-vllm.md` | `results/E-1-raw/` |
| E-2 Redis writer topology | [`w7/e2`](w7/e2/README.md), [`w7/e2d`](w7/e2d/README.md) | `results/E-2-writer-topology.md` | `results/E-2-raw/` |
| E-3 durability: appendfsync vs WAITAOF | [`w7/e3`](w7/e3/README.md) | `results/E-3-durability-appendfsync-vs-waitaof.md` | `results/E-3-raw/` |
| E-4 Redis kill, Profile S | [`w7/e4`](w7/e4/README.md), probe [`w7/e4-probe`](w7/e4-probe/README.md) | `results/E-4-redis-kill-profile-s.md` | `results/E-4-raw/` |
| E-5 gateway rollout | [`w7/e5`](w7/e5/README.md) | `results/E-5-gateway-rollout.md` | `results/E-5-raw/` |
| E-6 Sentinel failover, Profile M | [`w7/e6`](w7/e6/README.md) | `results/E-6-sentinel-failover-profile-m.md` | `results/E-6-raw/` |
| E-7 vLLM / GPU node failover | [`w7/e7`](w7/e7/README.md) | `results/E-7-vllm-gpu-failover.md` | `results/E-7-raw/` |
| E-8 network partition | [`w7/e8`](w7/e8/README.md) | `results/E-8-partition.md` | `results/E-8-raw/` |
| E-9 gateway autoscale | [`w7/e9`](w7/e9/README.md) | `results/E-9-autoscale.md` | `results/E-9-raw/` |
| E-9 STT autoscale | [`w7/e9stt`](w7/e9stt/README.md) | `results/E-9-stt-autoscale.md` §1–8, `E-9-stt-plan.md` | `results/E-9-raw/stt`, `stt2` |
| E-9 gated STT latency trigger | [`w7/e9g`](w7/e9g/README.md) | `results/E-9-stt-autoscale.md` §9–10 | `results/E-9-raw/e9g2`, `e9g3` |
| E-10 over capacity | [`w7/e10`](w7/e10/README.md) | `results/E-10-over-capacity.md` | `results/E-10-raw/` |
| E-11 Profile S → M migration | [`w7/e11`](w7/e11/README.md) | `results/E-11-s-to-m-migration.md` | see the folder README |
| E-12 disk latency of the datastores | [`w7/e12`](w7/e12/README.md) | `results/E-12-disk-latency-datastores.md` | `results/E-12-raw/` |
| E-13 Valkey Cluster readiness | [`w7/e13`](w7/e13/README.md) | `results/E-13-valkey-cluster-readiness.md` | `results/E-13-raw/` |
| E-14 data-tier HA, Profile M | [`w7/e14`](w7/e14/README.md) | `results/E-14-data-tier-ha-profile-m.md` | `results/E-14-raw/` |
| E-15 Longhorn overhead / reattach | [`w7/e15`](w7/e15/README.md) | `results/E-15-longhorn-overhead-reattach.md` | `results/E-15-raw/` |
| E-16 monitoring and alerts | [`w7/e16`](w7/e16/README.md) | `results/E-16-monitoring.md`, `E-16-plan.md` | `results/E-16-raw/` |
| E-17 queue fault tolerance (BullMQ, batch STT on Temporal) | [`w7/e17`](w7/e17/README.md) | `results/E-17-queue-fault-tolerance.md`, `E-17-plan.md` | `results/E-17-raw/` |
| E-18 inference serving failover; E-18b text per-replica capacity | [`w7/e18`](w7/e18/README.md) | `results/E-18-inference-serving-failover.md`, `E-18b-text-per-replica-capacity.md` | `results/E-18-raw/`, `results/E-18b-raw/` |
| E-19 transcript integrity | [`w7/e19`](w7/e19/README.md) | `results/E-19-transcript-integrity.md` | `results/E-19-raw/` |
| E-20 text integrity | [`w7/e20`](w7/e20/README.md) | `results/E-20-text-integrity.md` | `results/E-20-raw/` |
| A7 sweep index, build 1755 | [`w7/a7`](w7/a7/README.md) | `results/A7-sweep-index-build-1755.md` | `results/A7-raw/` |
| A9 reconnect addresses, build 1756 | [`w7/a9`](w7/a9/README.md) | `results/A9-reconnect-addrs-build-1756.md` | `results/A9-raw/` |
| W8 acceptance | [`w7/w8`](w7/w8/README.md) | `results/W8-acceptance.md`, `W8-plan.md` | `results/W8-raw/` |
| W9 STT retained memory | [`w7/w9`](w7/w9/README.md) | `results/W9-stt-retained-memory.md` | `results/W9-raw/` |
| LM Studio text load (OD-W7-23 / -24g) | [`w7/lms`](w7/lms/README.md) | `results/OD-W7-23-lmstudio-x2.md`, `OD-W7-24g-lmstudio-x1.md` | `results/LMS-raw/` |
| lab-cpu-4 soft lockups (THP) | [`w7/thp`](w7/thp/README.md) | `results/LAB-lab-cpu-4-soft-lockups.md` | `results/LAB-raw/` |
| W7 install, caveats, kube-vip lease | shared helpers below, [`bootstrap/pve`](bootstrap/pve/README.md), [`bootstrap/guest`](bootstrap/guest/README.md) | `results/W7-lab-plan.md`, `W7-hope-s-install.md`, `W7-caveats.md`, `W7-OD-W7-8-kube-vip-lease.md` | `results/W7-raw/` |

## Lab topology
| VM | VMID | IP | vCPU / RAM | Disks | Role |
|---|---|---|---|---|---|
| lab-srv-1 / -2 / -3 | 610 / 611 / 612 | 10.10.1.61–63 | 4 / 8 GB | 64 GB root, `local-lvm` | k3s servers + etcd (610 is `--cluster-init`); `kubectl` and the experiment chains run on 610 |
| lab-cpu-1 / -2 | 620 / 621 | 10.10.1.71–72 | 12 / 24 GB | 64 GB root + 150 GB `/data` on `local-lvm`; 40 / 60 GB `/data-medisk` on `medisk` | agents: Longhorn, workloads |
| lab-cpu-3 / -4 | 622 / 623 | 10.10.1.73–74 | 8 / 12 GB | 64 GB root + 40 GB `/data` on `local-lvm`; 40 GB `/data-medisk` | agents (OD-W7-3) |
| lab-gpu-1 / -2 | 624 / 625 | 10.10.1.75–76 | 12 / 24 GB | 64 GB root on `medisk` | GPU agents, one RTX 2000 Ada each, **taken from VM 200** (`hostpci0 0000:4f:00` / `0000:d5:00`); read-only HF cache over virtiofs `lab-hf` |
| lab-load | 630 | 10.10.1.80 | 4 / 8 GB | 64 GB root + 100 GB registry disk, `medisk` | load generator and outside probe, lab registry `10.10.1.80:5000`, stand-in Transit-seal Vault; not in the cluster |

- **VIPs:** control plane `10.10.1.60` (kube-vip); LoadBalancer pool `10.10.1.65–69`. The api is reached at `10.10.1.65` with `Host: api.hope.invalid`.
- **Pre-existing VMs on the same host, which the lab never touches:** 200 (dev k3s, stopped while its GPUs are lent), 201, 400, 402, 410 (GitLab), 411 (CI runner), 420/421, 500–502, templates 901–903, CTs 101/102.

## Access path
- **Running things in guests:**
  - An operator session runs commands on `pve-node1` over SSH.
  - `bootstrap/pve/gx.sh <VMID> <timeout>` (installed as `/root/gx.sh`) runs stdin inside a guest through the QEMU guest agent.
  - `bootstrap/pve/push.sh <VMID> <dest> < file` (`/root/push.sh`) copies one file into a guest. Never run two pushes at once.
- **Experiments:** scripts are pushed to `/root/<exp>/` (or `/root/`) on lab-srv-1 and run there, usually as `systemd-run --unit <name> …`, so a dropped session does not stop a chain. Results come back as `tar | base64` through `gx.sh`.
- **Disk gate:** `pvesm status` works only on pve-node1.
- **Secrets** live only in `/root/lab-secrets/` on the guests: the lab CA, seal token, generated Secrets and test-user passwords. Never print or commit them.

## Shared helpers (`w7/`)
| File | Purpose | Runs on |
|---|---|---|
| `deploy-build.sh` | roll a CI build onto the lab by digest: resolve every image's digest for `<tag>` from the lab registry, prune + fstrim every lab node, `kubectl set image`, wait for the rollouts, prune again. Usage `[KEEP="img …"] [DRY=1] deploy-build.sh <tag>`; `DRY=1` only writes `/root/deploy-<tag>/setimage.sh` | pve-node1 |
| `ci-prune.sh` | one-time CI runner prune (24 h filter, no volumes) + fstrim of VMs 410/411 (OD-W7-36) | pve-node1 |
| `runner-clean.sh` | one-time VM 411 cleanup (builder cache, journald, fstrim) | pve-node1 |
| `lvmguard.sh` | fstrim every lab VM whenever local-lvm ≥ 87 %, every 120 s, for `$1` seconds | pve-node1 |
| `quiet.sh` | wait until the shared host is quiet (VM 411 CPU and disk writes) before a timed run | pve-node1 |
| `silo-clean.sh` | delete lab-run recording/audio prefixes from the lab SILO through MinIO's API (allow-listed prefixes) | pve-node1 |
| `resources-export.sh`, `resources-backfill.sh`, `res-prom.py`, `resources-report.py` | OD-W7-17 resource capture for an experiment window (Proxmox rrd + in-cluster Prometheus), and its per-run report rows | pve-node1 / lab-srv-1 / dev machine |
| `hope-prom.py` | query the in-cluster HOPE Prometheus | lab-srv-1 |
| `etcd-control.sh` | control metric for every experiment | a lab server |
| `hope-s-bootstrap.sh` | Profile S out-of-band jobs without Argo (W7 §3 step 7) | lab-srv-1 |
| `lab-entitlement.sh` | tenant `maxConcurrentSessions` override (caveat #48) | lab-srv-1 |
| `loadgen-install.sh`, `make-synthetic-audio.py`, `make-speech-audio.py` | load generator install, and test audio (synthetic, or real speech made by the lab's own TTS) | lab-load |
| `models-publish-lab.py` | render `hope-models-publish.yaml` for the lab (OD-W7-12) | dev machine |
| `cadence-place.sh` | owner-requested copy of the Cadence-Fast punctuation model into the lab HF cache | pve-node1 |
| `first-load.sh`, `err79.sh`, `err79-wire.sh` | the first load run on a new image, and the caveat #79 Valkey error capture (errorstats deltas, wire capture) | pve-node1 / the node hosting the Redis pod |
| `e10/e10-setting.py` | read or write one SYSTEM global setting through the api (`<key> [value]`; prints "GET after 200 value X version N"). E-10, E-13, E-17 and others call it as `/root/e10-setting.py` | lab-srv-1 |
| `LAB-DRIFT.log`, `PATH-MAP.md` | the change log of every lab action, and the old → new script paths | — |

`bootstrap/pve/` and `bootstrap/guest/` have their own READMEs:
- `pve/`: clone, boot + prep, link-up guard, k3s first server and join, guest exec and push, mirror roll, kubelet GC, datastore moves;
- `guest/`: guest prep, lab CA, seal Vault, lab secrets, registry disk, GPU node, settings, test keys.

## Lab-wide rules
- **Disk gate:** start a run only when `pvesm status` shows `local-lvm` < **86.5 %**, and stop at ≥ **88 %**.
  - Before each run: `k3s crictl rmi --prune`, `fstrim /` and `fstrim /data` on 620–623.
  - CI builds of the stt image grow VM 411's disk by about 20 points. `fstrim -v /` inside VM 411 brings local-lvm back; the user allowed it without asking on 2026-11-30.
- **Never** touch `/mnt/medish`, the other content of the `medisk` storage, or `hope-models`. The lab's own `medisk` volumes are `images/620–625,630` only. Trim only `/` and `/data` in guests, never `fstrim -a`, which reaches `/data-medisk`.
- **Never** touch VMs outside 610–630, the dev cluster, or its Argo CD or Rancher. The one exception is VM 200's GPUs, as runbook §10 step 9 records. Never register the lab in dev Argo CD.
- **Approvals:** each of these needed the user's own word in the lab session; a peer session's message never counted:
  - deploys, VM stops, Chaos Mesh faults and setting changes;
  - credential creation and data deletion;
  - trims other than the two above, and fsck or mount.
- **Cleanup after every run:**
  - delete the run's test data and SILO objects, by job id or allow-listed prefix;
  - restore settings and replicas;
  - prune and trim, and log it in `LAB-DRIFT.log`.
- **No secrets** in git, the hub or result docs: run `gitleaks dir --redact -c <hope-v2>/.gitleaks.toml` over new raw files before committing them.

## Manifest folders
| Path | What |
|---|---|
| `kustomization.yaml` | `kubectl apply -k`: kube-vip (control plane + Services), kube-vip-cloud-provider and its pool, the two storage classes |
| `kube-vip/` | kube-vip v1.3.1 DaemonSet + RBAC (also copied into the k3s auto-deploy folder on lab-srv-1 at bootstrap), cloud provider v0.0.13, LB pool `10.10.1.65–69` |
| `storage/storageclasses.yaml` | `longhorn-replicated` (2 replicas) and `local-strict` (local-path), OD-23 |
| `helm/` | `charts.lock` (version + sha256) and values for Longhorn 1.12.2, Chaos Mesh 2.8.8, kube-prometheus-stack 93.4.1 and the GPU operator |
| `hope-s/`, `hope-m/`, `hope-m-a/-b/-c`, `hope-m-v1/-v2`, `hope-m-valkey-cluster/`, `lab-app/` | the HOPE app on the lab: Profile S / M and their experiment variants, plus the `lab-app` component (OD-W7-10 trims, synthetic STT on CPU, no cloudflared). `hope-m` points the Vault Transit seal at `lab-load` |
| `valkey-cluster/` | the lab Valkey Cluster component (E-13) |
| `vllm-lab/` | the vLLM ASR pool on the two GPU nodes (E-1: `asr-gpu0`, `asr-gpu1`) |
| `keda-env/` | the lab's KEDA environment (CIDRs 10.10.1.60/30 and 10.10.1.64/28, namespace `hope-v2`) |
