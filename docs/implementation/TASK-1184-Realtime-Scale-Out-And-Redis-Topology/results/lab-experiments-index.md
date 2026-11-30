# TASK-1184 lab experiments index

## Summary
- This index lists every experiment run on the TASK-1184 multi-node lab (pve-node1, VMs 610–630, 2026-11-20 … 2026-11-30): its result doc, raw dir, deployment folder, and every run with its date and verdict.
- **Scripts and how to reproduce:** each experiment's folder in the `hope-v2-deployment` repo, under `deployment/k8s/overlays/lab-multinode/w7/<exp>/README.md`. It covers files, run order, approvals, disk gate, outputs, cleanup and known script bugs.
- **The lab itself:** topology, access path, shared helpers and lab-wide rules are in `deployment/k8s/overlays/lab-multinode/README.md`. Every lab change is in `w7/LAB-DRIFT.log`, and the old script paths cited before 2026-11-30 are mapped in `w7/PATH-MAP.md`.
- **Status:** all experiments closed (E-13 by OD-W7-66, E-17 after T2-R2), with the lab due for teardown. Verdicts below are as the result docs record them, so read the doc for bars and caveats.

| Experiment | Result doc | Raw dir | Deployment folder (`lab-multinode/…`) | Runs (id date verdict) |
|---|---|---|---|---|
| E-0 lab baseline | `E-0-lab-baseline.md` | `E-0-raw/` | `w7/e0` | g1 2026-11-20 PASS (VIP); g2 PASS; g3 PASS; h1 FAIL (VIP 19.8 s); etcd fsync on medisk FAIL; fsync after the move to local-lvm FAIL |
| E-1 real ASR on vLLM | `E-1-real-asr-vllm.md` | `E-1-raw/` | `w7/e1` | e1val, n16, n32, n64 2026-11-21 PASS; n100 and n130 past the knee; n64-silo PASS; e1b n64/n100/n130 2026-11-22; e1c-c64 n100/n130 2026-11-22 (failover runs: see E-7) |
| E-10 over capacity | `E-10-over-capacity.md` | `E-10-raw/` | `w7/e10` | base 2026-11-23 PASS (baseline); cap 2026-11-23 PASS; tenant 2026-11-23 PASS |
| E-11 Profile S → M migration | `E-11-s-to-m-migration.md` | none (evidence inline) | `w7/e11` | prep 2026-11-21/22 done; Vault w1 2026-11-26 ABORTED; Vault w2 PASS; Postgres PASS; MinIO PASS; Valkey w1 ROLLED BACK; MinIO app check PASS (playback not done); Valkey w2 ABORTED at the gate; Valkey w3 PASS |
| E-12 disk latency | `E-12-disk-latency-datastores.md` | `E-12-raw/` | `w7/e12` | pilot 2026-11-27 FAIL (no injection); 11 cases (ctl, vk200, vk50, vk15, vk5, vkr15, pg50, pg15, etl50, etl15, etq15) PASS, 0 acked lost |
| E-13 Valkey Cluster readiness | `E-13-valkey-cluster-readiness.md` | `E-13-raw/` | `w7/e13` | r1 2026-11-27 FAIL (F-E13-5); r2 pod kill FAIL, reshard PASS; r3 INVALID; r4 PASS; r5 PASS; r6/r6b 2026-11-29 VM stop FAIL; r6c partition PASS; r7 partition PASS (VM stop skipped); r8 FAIL; r9 FAIL (F-E13-16); r10 2026-11-29 partition PASS, VM stop 65 s vs 60 s (closed OD-W7-66) |
| E-14 data-tier HA, Profile M | `E-14-data-tier-ha-profile-m.md` | `E-14-raw/` | `w7/e14` | r1 2026-11-26 RPO 0, API recovery FAIL (F-E14-1/2); r2 2026-11-27 INVALID; r3 PASS on the fixes; r4 PASS |
| E-15 Longhorn overhead / reattach | `E-15-longhorn-overhead-reattach.md` | `E-15-raw/` | `w7/e15` | r1 2026-11-28: C1 FAIL, C2 info, C3 PASS, C4 FAIL; r2 2026-11-29 C4t a PASS; r3 C4t b PASS, C5 FAIL (24 acked lost) |
| E-16 monitoring and alerts | `E-16-monitoring.md`, `E-16-plan.md` | `E-16-raw/` | `w7/e16` | P0 2026-11-24 FAIL (3 gaps); F1, F2, F3 PASS; F4a aborted (direction `to` had no effect); F4b PASS; fix check 2026-11-24 PASS (LogShipperSilent not quiet); re-check 2026-11-25 PASS |
| E-17 queue fault tolerance | `E-17-queue-fault-tolerance.md`, `E-17-plan.md` | `E-17-raw/` | `w7/e17` | 2026-11-25 Q: Q1 INVALID, Q4 PASS, Q2 INVALID, Q3 INVALID, Q2b PASS, Q1r PASS, Q3r PASS; T BLOCKED; T-R: T0 PASS, T1c FAIL (413), T1c2/T1a/T1b/T1g PASS, T2 not exercised, T3 PASS; V PASS. 2026-11-29 T2-R: M stopped, M21 PASS, S INVALID, S2 PASS, P PASS, R NOT CAUGHT. 2026-11-30 T2-R2: U1 INVALID, U1b PASS, U5 PASS, P2 PASS, X size/duration PASS + random bytes accepted (F-T2R2-1), X2 PASS |
| E-18 inference serving failover, E-18b | `E-18-inference-serving-failover.md`, `E-18b-text-per-replica-capacity.md` | `E-18-raw/`, `E-18b-raw/` | `w7/e18` | 2026-11-22: gw PASS, stt PASS, node b1757/b1760/b1763 FAIL; 2026-11-23: b1766, b1767 FAIL (resume time), b1767h PASS, b1767s PASS (p95 22.1 s); E-18b first start aborted, run v2 INVALID, measured run engine-limited, spread FAIL at C = 2 |
| E-19 transcript integrity | `E-19-transcript-integrity.md` | `E-19-raw/` | `w7/e19` | 2026-11-23 first set: base PASS, drop2 FAIL, drop10/drop30/dropfin/sockkill/gw/stt PASS, node FAIL, redis FAIL, base-gw PASS; r2 12:58–13:29: base, node, redis, drop2, drop10 PASS |
| E-2 writer topology | `E-2-writer-topology.md` | `E-2-raw/` | `w7/e2`, `w7/e2d` | 2026-11-21 s/a/p4-100 PASS, s-200 INVALID, a-200 flagged, always-a-100 FAIL, always-p4-100 PASS; e2b 2026-11-25 PASS; e2c-g2-300 and g3-300 PASS; e2c-g3-400 STOPPED (STT OOM); e2d 2026-11-26: A-300/A-400 PASS, B-300 PASS, B-400 STOPPED, part 2 attempt 1 ABORTED (disk gate), B-400-r2 PASS, C-300-r2/C-400-r2 worse (io-threads 4) |
| E-20 text integrity | `E-20-text-integrity.md` | `E-20-raw/` | `w7/e20` | 2026-11-23: base, clientkill, netdrop10, netdrop30, gw PASS, text FAIL (hang); r2: text, lms, node, hang PASS, node2 gap, node2b FAIL; r3 node2b PASS |
| E-3 durability | `E-3-durability-appendfsync-vs-waitaof.md` | `E-3-raw/` | `w7/e3` | 2026-11-21 A PASS, B FAIL (all 100 sessions shed with 1013), C PASS |
| E-4 Redis kill, Profile S | `E-4-redis-kill-profile-s.md` | `E-4-raw/` | `w7/e4`, `w7/e4-probe` | 2026-11-21: kill9 FAIL, force-naive FAIL, graceful / graceful-naive / force-trim-on INVALID, gated and g50/gdbg AC-3 PASS; W2d re-run 5 runs; build 1756 2026-11-22: old-x1, w2d-x1, old-x5, w2d-x5 PASS (one invalid first chain) |
| E-5 gateway rollout | `E-5-gateway-rollout.md` | `E-5-raw/` (caveat #53 run: `E-2-raw/e53-finals`) | `w7/e5` | v2 n20 2026-11-23 PASS; v2 n50 confounded (Valkey OOM); v2 kill failed as a test; v3 n50 PASS; v3a force-delete not a #90 test; v3b SIGKILL PASS (#90) |
| E-6 Sentinel failover, Profile M | `E-6-sentinel-failover-profile-m.md` | `E-6-raw/` | `w7/e6` | r1, r2 2026-11-26 INVALID; r3 FAIL; r4 pod kill PASS, VM stop FAIL, partition/rolling confounded; r5 2026-11-27 PASS; r6 PASS; r7 2026-11-28 FAIL; r8 FAIL 2/3; r9 PASS 3/3; r10 FAIL by design; r11 FAIL; r12 FAIL 3/4; r13 2026-11-29 PASS 4/4 |
| E-7 vLLM / GPU node failover | `E-7-vllm-gpu-failover.md` | `E-7-raw/` | `w7/e7` (+ `w7/e1/e1-failover.sh`) | e1-fo-pod 2026-11-21 PASS; e7-gpu-vm 2026-11-21 FAIL; builds 1756 / 1757 / 1760 2026-11-22 FAIL / FAIL / PASS; e7cpu (synthetic ASR) 2026-11-25 PASS; e7r aborted before load; e7r2 (real ASR) PASS |
| E-8 network partition | `E-8-partition.md` | `E-8-raw/` | `w7/e8` | r1 d30/d120/d300 2026-11-23 partial/FAIL/FAIL; r2 d120, d300 2026-11-24 FAIL; r3 d120, d300 PASS; r4 d120 2026-11-25 PASS |
| E-9 gateway autoscale | `E-9-autoscale.md` | `E-9-raw/` | `w7/e9` | 2026-11-24: r1 stopped by the disk guard; memory-validate PASS; r2 FAULT; r3 drains PASS but 3 → 2 blocked; r3b PASS |
| E-9 STT autoscale | `E-9-stt-autoscale.md` §1–8, `E-9-stt-plan.md` | `E-9-raw/stt`, `E-9-raw/stt2` | `w7/e9stt` | e9stt 2026-11-24 scale-up PASS, drain not tested; e9stt2 2026-11-25 PASS (one drain) |
| E-9 gated STT latency trigger | `E-9-stt-autoscale.md` §9–10 | `E-9-raw/e9g2`, `E-9-raw/e9g3` | `w7/e9g` | e9g 2026-11-25 INVALID (synthetic ASR); e9g2 inconclusive; e9g3 PASS at the metric level |
| A7 sweep index, build 1755 | `A7-sweep-index-build-1755.md` | `A7-raw/` | `w7/a7` | 2026-11-22: a7-first PASS, idle x1 PASS, idle x3 PASS (sweep only), #80 check FAIL |
| A9 reconnect addresses, build 1756 | `A9-reconnect-addrs-build-1756.md` | `A9-raw/` | `w7/a9` | 2026-11-22: rollout, load and idle PASS |
| W8 acceptance | `W8-acceptance.md`, `W8-plan.md` | `W8-raw/` | `w7/w8` | first passes on sha-c2f6c579 2026-11-22 INVALID; A1 2026-11-22 PASS; A3 PASS; K3 data PASS, spread FAIL (50/34/16); R3 PASS; #79 capture informational |
| W9 STT retained memory | `W9-stt-retained-memory.md` | `W9-raw/` | `w7/w9` | aborted start 2026-11-25 09:02; W9 2026-11-25 09:06–10:41 retained plateau, not a leak |
| LM Studio text load | `OD-W7-24g-lmstudio-x1.md`, `OD-W7-23-lmstudio-x2.md` | `LMS-raw/` | `w7/lms` | x2 2026-11-21 does not fit; lmsx1 capacity valid, failover discarded; lmsfo partly usable; lmsfo2 valid failover; base valid |
| lab-cpu-4 soft lockups (THP) | `LAB-lab-cpu-4-soft-lockups.md` | `LAB-raw/` | `w7/thp` | before-madvise 2026-11-25 15:59 reproduced (62 lockups); after-defer 16:17 PASS (0 lockups) |
| W7 install, caveats, kube-vip lease | `W7-lab-plan.md`, `W7-hope-s-install.md`, `W7-caveats.md`, `W7-OD-W7-8-kube-vip-lease.md`, `W0b-temporal-rebuild.md` | `W7-raw/` | `bootstrap/pve`, `bootstrap/guest`, `w7/` shared helpers | install steps, not runs (see `docs/lab-multinode.md` §3 and §10) |

Cross-experiment docs: `scaling-experiments-report.md` (the report), `multi-node-scaling-strategy.md`, `deployment-guide.md`.

**Dev cluster checks after the lab** (dev, not the lab):
- `traefik-dev-best-practices.md`: the Traefik review, T-1 to T-15. T-1, T-3 and T-4 were applied 2026-11-30 (deployment `fdbc150`, follow-up `7f29344`).
- `T-2-traefik-stream-timeouts.md` (raw `T-2-raw/`): SSE and WebSocket past 60 s on dev, run 2026-11-30. PASS with a heartbeat, held 720 s; idle streams are cut at about 125 s at the edge.

**Sources collected into this ticket on 2026-11-30.** These are copies; each folder's README names its source of truth.
- `../sources/issue-89-*.md`, `../sources/task-1184-25-user-ha-deployment-sizing.md`: the research rounds, sizing and the issue #89 discussion and comment draft. They were copied from the agent hub with its frontmatter removed.
- `../sources/lab-session-notes/`: the lab and wave sessions' hand-over notes, 2026-11-20 to 2026-11-30. Their only other copy was outside git.
- `../sources/deployment-lab-snapshot/`: every `lab-multinode/` script, per-experiment README and `PATH-MAP.md`, plus the deployment-side lab, data-tier and inference docs. Taken at deployment `7f29344`, which stays the source of truth; `lab-secrets.sh` and `LAB-DRIFT.log` are read there. The `w7/<exp>` paths in the table resolve under `../sources/deployment-lab-snapshot/lab-multinode/`.

**Dev cluster scripts used around the lab window** (not lab experiments):
- `devstop-restore-2026-11-21.sh` brings hope-v2-dev on VM 200 back; it is run on VM 200.
- `vm200-cleanup-2026-11-21.sh` is the owner-approved VM 200 disk cleanup.
