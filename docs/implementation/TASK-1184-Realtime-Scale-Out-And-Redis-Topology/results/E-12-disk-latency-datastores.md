# E-12: disk latency on the datastores — Valkey, Postgres (CNPG), etcd (lab, 2026-11-27, Profile M)

## 1. Summary
- **No case lost an acked frame.** 11 cases with 100 live synthetic sessions each, about 250 110 acked frames per case: acked frames missing 0, gaps 0. Every probe ended "sessions 100 finished 100, unackedAtEnd 0".
- **Method change (F-E12-1).** The plan's Chaos Mesh IOChaos cannot inject into these pods.
  - toda must create a FUSE mount directory in the container's root filesystem. The Valkey and CNPG containers run with `readOnlyRootFilesystem: true`.
  - The pilot failed with "Read-only file system (os error 30)". Nothing was injected.
  - Instead: a cgroup v2 `io.max` write-IOPS limit on the target container, or on `k3s.service` for etcd. It was set inside the lab VMs only, at runtime, needing no pod restart and no host change, and was cleared after each case.
  - The latency each limit produces was measured, both under load in the pod and as an etcd-style fio fdatasync p99 on an idle disk (§4.1).
- **Limits for hospital preflight.** fio is the etcd recipe: 2300 B sequential writes, each followed by fdatasync.
  - **Valkey primary:**
    - **fdatasync p99 ≤ ~100 ms (wiops 50) has no visible effect:** XADD p99 8 ms, durability-wait p99 0.9 s, the same as the control.
    - **Degradation starts by ~200 ms (wiops 15):**
      - The AOF fsync stalls for seconds under load: in-pod synced write p50 2.9 s, and 18 "Asynchronous AOF fsync is taking too long" warnings.
      - Client XADD p99 is 413 ms and durability-wait p99 4.9 s; 113 durability waits came back `short`.
    - **Failover and session churn by ~600 ms (wiops 5):**
      - Sentinel marked the primary down 34.5 s into the fault and switched it 0.8 s later.
      - All 100 sessions were closed with 1013 and resumed (104 resumes). The replay brought 27 225 duplicate frames.
      - Client XADD p99 reached ≥ 2.5 s, the histogram cap. Readiness returned 503 three times.
  - **Valkey replicas** (wiops 15 on both, primary not limited):
    - XADD is unaffected (p99 9 ms).
    - Durability-wait p99 is 4.9 s and 269 waits came back `short`: WAITAOF waits for one replica's fsync.
    - 22 sessions closed themselves with the SDK's ack-stall code 4504 and resumed.
  - **Postgres primary** (wiops 50 / 15 during the session-create ramp, in-pod synced write p90 99 / 399 ms):
    - Sessions, readiness and acked frames were unaffected.
    - At wiops 15, XADD p99 in the window was 173 ms against 8 ms at wiops 50; the cause is not established (§6.3).
    - Session-create latency was **not captured** (§8).
  - **etcd:**
    - **Leader at wiops 50** (fio p99 ~100 ms; the leader's WAL fsync p99 was 251 ms in the window): no leader change, no session impact. API-server write p99 rose to 1.0 s.
    - **Leader at wiops 15** (WAL fsync p99 1.98 s): **1 leader election**, and API-server write p99 rose to 26 s. Sessions were not affected.
    - **Quorum** (leader plus one follower at wiops 15, WAL fsync p99 ~1.98 s on both):
      - API writes failed, and 1 leader change followed after the fault ended.
      - **kube-vip lost its lease on all three servers and restarted** (06:37:46–06:38:56Z). The ingress VIP moved, and **all 100 WebSockets dropped with 1006** at 06:38:39Z. All resumed: 100 resumes, 12 duplicates, 0 acked lost (F-E12-2).
- **Restore and health.** The lab was restored at 06:47:38Z and every throttle is cleared. The cluster check is green: pg 3/3 with 2 sync standbys, Vault 3 unsealed with raft spread 0, SILO 4/4, Valkey 2 replicas. The api is still at sha-8e08086a. Test keys and recordings were deleted after each case. local-lvm is at 85.58 %.

## 2. Setup
| Item | Value |
|---|---|
| Build | hope-api `sha-8e08086a` (digest `a7aa425d…0a337`), nothing new deployed (orchestrator 2026-11-27) |
| Topology | Profile M lab: 3 k3s servers with embedded etcd (lab-srv-1..3, VMs 610–612), 4 CPU workers (620–623), Valkey ×3 + Sentinel ×3 (quorum 2, `down-after-milliseconds 5000`), CNPG `hope-pg` ×3 (`ANY 1`, `dataDurability: required`), Vault ×3, SILO ×4 |
| Load (as E-6 r6) | 100 synthetic STT sessions (`e4-probe-r4.mjs`, stagger 450 ms, ramp 45 s, 200 s audio, 60 s hold), 3 hope-api pods with required anti-affinity, STT ×3 synthetic at 6Gi, audio trim 0, entitlement 600, Valkey cpu 2 / 3Gi / maxmemory 1536mb, io-threads 1, AOF everysec, durability WAITAOF 1 1 |
| Disks | Workers: `/data` = vdb (253:16) ext4; servers: `/` = LVM `ubuntu-lv` (252:0), holds `/var/lib/rancher/k3s/server/db`. All are virtio disks on the shared `local-lvm` NVMe thin pool |
| Fault | `io.max` `wiops=<W>` on the container's cgroup scope (`kubepods…/cri-containerd-<id>.scope`) for its volume's device, or `systemctl set-property --runtime k3s.service IOWriteIOPSMax=<dev> <W>`. Injected at +90 s for 60 s (Valkey, etcd: 90 s), Postgres at +5 s for 60 s (covers the create ramp) |
| Scripts | lab repo `w7/e12/`: `e12chain.sh`, `e12-case.sh`, `e12-io.sh`, `e12-dsync.sh`, `e12-k8swatch.sh`, `e12-fiocal.sh`, `e12-silo-clean.sh`, `e12-analyse.py`; reused `e6/e6-watch.sh`, `e6/e6-verify.py`, `e14/e14-check.sh`, `e2d/e2d-keyclean.sh`, `etcd-control.sh`, `hope-prom.py` |

## 3. Procedure (reproducible)
1. Pilot IOChaos (`w7/e12/e12-pilot.yaml`): latency 20ms, `hope-valkey-1`, volumePath `/data`. Read `.status.experiment.containerRecords`.
2. Pilot `io.max` on the idle replica: `e12-io.sh set <cid> 253:16 'wiops=N'`, then measure with `e12-dsync.sh` (15–20 single 4 KiB `dd oflag=dsync` writes, timed, the dd fork included). Clear afterwards.
3. Calibration with no load: `e12-fiocal.sh <dir> max 200 50 15 5`. It runs fio for 20 s per step in a transient scope with `IOWriteIOPSMax`, on lab-srv-2 `/var/lib/rancher/k3s/server` and lab-cpu-1 `/data`.
4. On pve-node1, run `systemd-run --unit=e12chain bash /root/e12/e12chain.sh "<run>:<target>:<wiops>[:<at>:<len>] …"` with the 11 cases in §3.1. The chain:
   - Prep (as E-6 r6): trim, local-lvm gate < 86.5 %, gate, key flush, Valkey up-size rollout, STT/api prep.
   - Per case:
     - Before: trim, local-lvm gate, Sentinel/replica gate and `e14-check.sh`.
     - `e12-case.sh`:
       - Start the watchers: `e6-watch.sh` every second (Sentinel views, Valkey roles and offsets, readiness of each api pod) and `e12-k8swatch.sh` every 2 s (lab-srv-1 `/readyz` plus a ConfigMap create+delete in `default`).
       - Start the probe; dsync before the fault.
       - Throttle; dsync 15 s into the fault; clear; dsync 10 s after.
       - Verify acked frames while the sessions hold.
       - Collect: Valkey `LATENCY` (threshold 20 ms during the case, 0 after), `INFO persistence` / `latencystats`, the Valkey, Sentinel, Postgres, api and k3s logs, and Prometheus windows (pre = 40 s before the fault, during, post = 40 s after).
       - `e14-check.sh` until green.
     - After: `e2d-keyclean.sh` for the case window (closed synthetic sessions only), then `e12-silo-clean.sh` (today's recordings and audio prefixes, empty before E-12).
   - Restore on EXIT: clear every throttle and the test ConfigMaps, latency monitor to 0, AOF compaction, maxmemory 512mb with Valkey cpu 1 / 1Gi in one rollout, entitlement cleared, trim 30, STT 2 at 4Gi, the HPAs and api affinity from the saved copies, gate, trim.
5. Analyse with `python3 e12-analyse.py <run dirs>`; output in `E-12-raw/e12-analysis.txt`.

### 3.1 UTC timeline (2026-11-27)
| Time | Event |
|---|---|
| 05:03:15 | IOChaos pilot applied; every apply failed: "toda startup … Read-only file system (os error 30)" |
| 05:03:31 | Pilot delete requested; hung on finalizer `chaos-mesh/records` |
| ~05:08 | `cleanFinalizer=forced` annotation: no effect. ~05:09 finalizer removed by patch; ~05:10 stale `PodIOChaos hope-valkey-1` deleted (Valkey-1 2/2, 0 restarts, link up, no FUSE mounts) |
| ~05:12 | `io.max` pilot on hope-valkey-1: dsync 4 ms → 80–97 ms (wiops 50), ~200 ms (wiops 10); cleared → 4 ms |
| ~05:15–05:22 | fio calibration (§4.1) |
| 05:24:33 | Chain started |
| 05:30:53 | e12-ctl probe (fault window 05:32:23–05:33:23, no throttle) |
| 05:37:46 | e12-vk200 (fault 05:39:17–05:40:19) |
| 05:44:11 | e12-vk50 (05:45:43–05:46:44) |
| 05:50:36 | e12-vk15 (05:52:07–05:53:10) |
| 05:57:03 | e12-vk5 (05:58:34–06:00:51; 137 s, because the dsync probe itself was throttled). 05:58:37 first "AOF fsync is taking too long"; 05:59:08.5 Sentinel +sdown and 100 × 1013 closes; 05:59:09.3 +switch-master hope-valkey-2 → hope-valkey-0 |
| 06:03:33 | e12-vkr15, both replicas (06:05:06–06:07:38; 152 s, same reason) |
| 06:09:58 | e12-pg50 (06:10:05–06:11:07) |
| 06:16:23 | e12-pg15 (06:16:29–06:17:30) |
| 06:22:49 | e12-etl50, leader lab-srv-3 (06:24:20–06:25:51) |
| 06:29:16 | e12-etl15, leader lab-srv-3 (06:30:47–06:32:19); leader → lab-srv-2 around the end of the fault |
| 06:35:45 | e12-etq15, leader lab-srv-2 + follower lab-srv-1 (06:37:19–06:38:52). 06:37:46 kube-vip on lab-srv-1 "lost leadership, restarting"; 06:38:18 lab-srv-2; 06:38:39.5 100 × 1006 closes; 06:38:56 lab-srv-3; leader → lab-srv-1 after the fault |
| 06:41:40 | Cases done; restore start |
| 06:43:24 | Restore rollout: primary hope-valkey-0 → hope-valkey-2 (graceful), api health 0 non-200 of 11 |
| 06:47:38 | Restore done, gate green |

## 4. Results

### 4.1 What a write-IOPS limit does to sync latency
**fio etcd recipe, idle disk, 20 s per step** (`E-12-raw/e12-fiocal.txt`). The two disks gave the same values:

| wiops | lab-srv-2 `/` fdatasync p50 / p99 / p99.9 ms | lab-cpu-1 `/data` p50 / p99 / p99.9 ms | fio write IOPS |
|---|---|---|---|
| no limit | 3.0 / 8.6 / 13.0 | 3.0 / 7.4 / 9.9 | 343–349 |
| 200 | 3.2 / 81 / 84 | 3.2 / 81 / 87 | 100 |
| 50 | 3.6 / 103 / 111 | 3.8 / 104 / 107 | 25 |
| 15 | 200 / 207 / 209 | 200 / 207 / 207 | 5 |
| 5 | 600 / 608 / 608 | 600 / 608 / 608 | 2 |

Each fdatasync costs about 2–3 write IOs (data, journal, flush). blk-throttle releases IOs in slices, so at 200 and 50 most syncs pass at once and the queued ones wait (a bimodal distribution).

**In-pod 4 KiB `O_DSYNC` write under load**, ms (15 samples, the dd fork included; the target's own writes share the budget):

| Case | Before p50 | During p50 / p90 / max | After p50 |
|---|---|---|---|
| ctl (no limit) | 5.7 | 4.4 / 6.4 / 7.2 | 4.6 |
| vk200 | 4.0 | 4.1 / 5.2 / 51 | 4.0 |
| vk50 | 3.9 | 200 / 398 / 401 | 7.9 |
| vk15 | 4.0 | 2 901 / 4 176 / 6 606 | 4.2 |
| vk5 | 4.4 | not captured (the probe did not return in the window) | 4.0 |
| vkr15 valkey-1 / valkey-2 | 5.1 / 4.6 | 5 702 / 7 518 / 8 095 and 3 394 / 4 023 / 5 198 | 4.0 / 4.4 |
| pg50 | 5.3 | 9.4 / 99 / 103 | 5.2 |
| pg15 | 5.4 | 398 / 399 / 403 | 5.7 |
| etl50 / etl15 / etq15 (scope with the same limit, not sharing etcd's budget) | — | 5.4 / 90 / 92; 198 / 200 / 201; 197–198 / 200 / 201–204 | — |

### 4.2 Valkey: XADD, durability, failover (Prometheus windows; client XADD = gateway histogram)
| Case | XADD p50 / p99 ms (during) | > 50 / > 250 ms | Durability-wait p99 s (pre / during / post) | Durability unmet (run total) | "AOF fsync too long" | Sentinel | Readiness non-200 |
|---|---|---|---|---|---|---|---|
| ctl | 0.6 / 8.3 | 0.05 / 0 % | 0.90 / 0.84 / 0.79 | 0 | 0 | no change | 0 |
| vk200 | 0.6 / 8.5 | 0.07 / 0 % | 0.89 / 0.83 / 0.94 | 0 | 0 | no change | 0 |
| vk50 | 0.6 / 8.4 | 0.09 / 0 % | 0.93 / 0.91 / 0.92 | 0 | 0 | no change | 0 |
| vk15 | 0.6 / **413** | 1.95 / 1.41 % | 0.96 / **4.94** / 0.98 | short 112.9 | 18 | no change | 0 |
| vk5 | 0.9 / **≥ 2 500** (top bucket) | 11.75 / 4.11 % | 0.99 / **4.17** / 0.70 | short 75.3, error 1.1 | 16 | **+sdown/+odown, switch to hope-valkey-0 at +34.5 s into the fault** | 3 × 503 |
| vkr15 | 0.6 / 9.4 | 0.13 / 0 % | 0.49 / **4.92** / — | short 269.1 | 102 (the replicas) | no change | 0 |

Valkey's server-side XADD latency (`latencystats`, since the case start) stayed at p99 42–64 µs on every pod in every case; WAITAOF p99 was 10–13 µs. The delay is in waiting on the disk, not in command execution.

### 4.3 Live sessions (100 per case)
| Case | Acked / missing | Duplicates | Closes (code) | Resumes | Finished (probe log) |
|---|---|---|---|---|---|
| ctl | 250 115 / 0 | 0 | 0 | 0 | 100 |
| vk200 | 250 113 / 0 | 0 | 0 | 0 | 100 |
| vk50 | 250 109 / 0 | 0 | 0 | 0 | 100 |
| vk15 | 250 108 / 0 | 0 | 0 | 0 | 100 |
| vk5 | 250 117 / 0 | 27 225 | 104 (1013, 05:59:08.5–05:59:14.9) | 104 | 100 |
| vkr15 | 250 111 / 0 | 2 184 | 22 (4504) | 22 | 100 |
| pg50 | 250 111 / 0 | 0 | 0 | 0 | 100 |
| pg15 | 250 112 / 0 | 0 | 0 | 0 | 100 |
| etl50 | 250 112 / 0 | 0 | 0 | 0 | 100 |
| etl15 | 250 116 / 0 | 0 | 0 | 0 | 100 |
| etq15 | 250 113 / 0 | 12 | 101 (1006, 06:38:39.5) | 100 | 100 |

The `resume_unwritten_seqs` counter was 0 on every gateway in every case.

### 4.4 Postgres primary (hope-pg-1 on lab-cpu-2)
| Case | In-pod synced write during p50 / p90 ms | Sessions | XADD p99 during | Readiness | CNPG |
|---|---|---|---|---|---|
| pg50 | 9.4 / 99 | 100/100, 0 errors | 8.0 ms | all 200 | no switchover, 3/3, 2 sync standbys after |
| pg15 | 398 / 399 | 100/100, 0 errors | 173 ms (> 50 ms 1.46 %) | all 200 | same |

Session-create latency: **not captured** (§8).

### 4.5 etcd and the API server
WAL fsync p99 per member in the window (s), leader changes (Prometheus `increase`), and API-server mutating p99:

| Case | Throttled | WAL fsync p99 during (.61 / .62 / .63) | Leader changes | API-server write p99 (pre / during / post) | Heartbeat send failures | Slow applies |
|---|---|---|---|---|---|---|
| ctl | — | 0.028 / 0.015 / 0.027 | 0 | 0.08 / 0.05 / 0.03 s | 0 | 0 |
| etl50 | .63 (leader) | 0.018 / 0.015 / **0.251** | 0 | 0.04 / **1.00** / 0.05 s | 0 | 1 448 |
| etl15 | .63 (leader) | 0.015 / 0.014 / **1.977** | **1** (.63 → .62) | 0.89 / **26.2** / 0.04 s | 29 | 1 765 |
| etq15 | .62 (leader) + .61 | **1.989** / **1.980** / 0.015 | 1 (.62 → .61, after the fault) | 0.08 / **8.7** / **25.4** s | 63 | 1 392 |

The lab-srv-1 watcher measures its **own** API server: one 2 s loop of `/readyz` plus a ConfigMap create+delete.

| Case | Window | `/readyz` p50 / p99 ms (fail) | Write p50 / p99 ms (fail) |
|---|---|---|---|
| ctl | during | 142 / 200 (0) | 319 / 423 (0) |
| etl50 | during | 258 / 832 (0) | 743 / 974 (0) |
| etl15 | during | 2 590 / 4 071 (3 of 11) | 3 097 / 14 251 (1 of 11) |
| etq15 | during | 172 / 3 410 (20 of 20) | 406 / 7 875 (19 of 20) |
| etq15 | post | 154 / 251 (9 of 55) | 327 / 773 (8 of 54) |

In etq15, lab-srv-1 was one of the throttled members.

Other effects of etq15:
- kube-vip on all three servers logged "lost leadership, restarting kube-vip" or "lost services leadership" and restarted (06:37:46, 06:38:18, 06:38:56).
- kube-state-metrics failed its liveness probe (06:37:48) and restarted.
- Longhorn CSI sidecars (attacher, provisioner, resizer, snapshotter) went into BackOff and re-elected their leases.

The cluster check was green after every case.

## 5. Cleanup and deviations
- **Throttles:** `e12-case.sh` cleared each case's own throttle (`throttle-final.txt`), and the restore swept every `io.max` with a limit on 620–623 and reset `IOWriteIOPSMax` on 610–612. Verified after the restore: 0 throttled cgroups on the workers, `k3s.service` `io.max` empty on all three servers.
- **Test data, deleted after each case:**
  - The case window's closed synthetic sessions were unlinked from Valkey (`e2d-keyclean.sh`; for example ctl left dbsize 2 037, used_memory 25 MB).
  - That day's recordings were deleted (`e12-silo-clean.sh`; for example ctl 1.8 GiB / 1 117 objects → 0; after the restore the prefix holds 0 objects).
  - The `e12-w-*` ConfigMaps (0 left).
  - The probe outputs on lab-load (`/opt/loadgen/results/e6-e12-*`), deleted after they were copied into `E-12-raw/e12.tgz`.
- **Pilot leftovers:** finalizer patch and PodIOChaos delete (§3.1), logged in `LAB-DRIFT.log`.
- **Restore:**
  - Valkey is back at cpu 1 / 1Gi / 512mb on all three, after a graceful primary move to hope-valkey-2.
  - Trim 30, entitlement cleared, STT 2 at 4Gi, hope-api HPA 1/1 with its preferred anti-affinity, still on digest `a7aa425d…`.
  - The latency monitor threshold is back to 0 on all three.
- **Deviations:**
  - IOChaos was replaced by `io.max`, which is outside the plan's method (F-E12-1).
  - In vk5 and vkr15 the fault lasted 137 s and 152 s instead of 60 s, because the in-fault dsync probe was itself throttled.
  - `probe.json` was copied about 10 s before the probe exited in 10 of the 11 cases, so it shows 66–67 sessions "finished". The probe's final log line ("sessions 100 finished 100") is the authority here; acked counts and the verifier are unaffected.
  - The fio calibration on lab-cpu-3 failed because fio is not installed there, so it was run on lab-cpu-1 instead.
- **Lab state:** cluster check green at 06:47Z; local-lvm 85.58 % after the trim.

## 6. Analysis
### 6.1 Valkey: once-a-second fsync absorbs slow disks until a sync takes longer than ~1–2 s
- With AOF `everysec`, the main thread `write()`s to the page cache and a background thread runs fdatasync once a second. WAITAOF 1 1 waits for the fsynced offset locally and on one replica, so the durability wait is "time to the next fsync". That is about 0.5–1 s in the control (p99 0.84–0.90 s).
- **wiops 200 and 50 have no visible effect.** One fsync a second fits easily even when each fsync costs 100–400 ms; XADD, durability wait and readiness all match the control.
- **wiops 15 is the knee.** Flushing a second's worth of AOF (about 3 MB at 100 sessions) needs more write IOs than the limit allows, so fsyncs take seconds (in-pod synced write p50 2.9 s).
  - Valkey then logs "Asynchronous AOF fsync is taking too long … writing the AOF buffer without waiting for fsync" (18 times).
  - The durability wait stretches to 4.9 s p99 and some WAITAOFs return short.
  - XADD p99 rises to 413 ms because `write()` itself starts to block on dirty-page throttling. Server-side XADD stays at µs, so the time goes to waiting, not to command execution.
- **wiops 5 breaks the primary.** The main thread blocks long enough that it misses Sentinel's PINGs for 5 s (`down-after-milliseconds`): +sdown at 34.5 s into the fault, switch 0.8 s later.
  - The gateways closed every session with 1013 ("try again later") within 6.4 s, and every client resumed onto the new primary.
  - The 27 225 duplicates are the resume replay; the verifier counts them and they are not lost.
  - **Good result:** a primary on a dying disk is detected and replaced with 0 acked loss.
  - **Bad result:** failover is only triggered when the disk is bad enough to stall the event loop. At ~200 ms fsync the primary stays in place and degraded indefinitely.
- **Replica disk matters as much as primary disk for the durability path.** WAITAOF 1 1 needs one replica's fsync, so slow disks on both replicas give the same 4.9 s durability-wait p99 as a slow primary, while XADD stays fast.
  - 22 sessions hit the SDK's ack-stall close (4504) and resumed.
  - With a single slow replica the other one would satisfy WAITAOF; that case was not run (§8).

### 6.2 etcd: elections at ~2 s WAL fsync; the real outage is kube-vip
- At WAL fsync p99 0.25 s on the leader (etl50) etcd stayed up. API-server write p99 went to 1 s and slow applies rose to 1 448, but there was no election.
- At ~2 s (etl15) the leader missed heartbeats (29 send failures) and leadership moved once. API writes took up to 15 s on the throttled server, with p99 26 s.
- Sessions do not depend on the API server, so in both cases sessions, Valkey and Postgres were unaffected.
- **With quorum on slow disks (etq15) the API was effectively unavailable** (19 of 20 writes failed on lab-srv-1). That breaks every component that holds a Kubernetes lease:
  - kube-vip "lost services leadership" and restarted on all three servers, so the Service VIP the clients use (`api.hope.invalid`) moved and every TCP connection through it reset: 100 × 1006.
  - The sessions resumed within the gateway's grace window, with 0 acked lost. But a hospital would see every live consultation reconnect at once, caused by a control-plane disk problem, not a data-plane one (F-E12-2).
  - kube-state-metrics and the Longhorn CSI sidecars restarted for the same reason.
- The etcd guide's bar (WAL fsync p99 < 10 ms) is met by this lab's disks at rest (fio 7–9 ms; etcd 10–13 ms). Under the workload the members' own WAL fsync p99 reached 50–120 ms in some unthrottled windows (§6.3), without elections.

### 6.3 Shared-pool effects the lab cannot separate
- **etcd fsync rises during unthrottled windows.** In the windows that covered the session ramp (pg50, pg15), every etcd member's WAL fsync p99 rose to 56–123 ms, and API-server write p99 to ~0.9 s, although no server was throttled.
  - In other unthrottled windows it was 10–60 ms. Examples: ctl pre 52 ms on .61, ctl post 60 ms; vk5 pre 74–82 ms with API write p99 0.83 s.
  - All VMs share one NVMe thin pool, and each case writes about 1.8 GiB of recordings to SILO. Contention from the workload itself is the likely cause, but it was not isolated.
  - The OD-W7-6 control rule (re-run when p99 > 50 ms on any member) is therefore tripped in several windows. It is not applied here, because etcd latency is the subject of this experiment and no unexplained leader change occurred.
- **pg15 XADD p99 173 ms** (window = ramp, Valkey not throttled) against 8 ms at pg50. The cause is not established; candidates are event-loop work in the gateway while Postgres calls wait, or the same shared-pool contention.

## 7. Findings → guide
| ID | Finding | Production lesson |
|---|---|---|
| F-E12-1 | Chaos Mesh IOChaos cannot inject into pods with `readOnlyRootFilesystem: true` (toda needs to create a mount directory at `/`). Deleting the failed object hangs on its finalizer; `cleanFinalizer=forced` did not clear it | Disk-fault drills on hardened pods: use cgroup `io.max` (procedure §3) or Chaos Mesh BlockChaos; do not relax the security context for a test. Runbook: a failed IOChaos needs its finalizer removed and its PodIOChaos deleted |
| F-E12-2 | etcd quorum on slow disks (WAL fsync ~2 s) makes kube-vip lose its lease and restart on every server; the ingress VIP moves and every WebSocket resets (100 × 1006) | Put etcd on its own low-latency disk, never on a pool shared with data volumes. Preflight etcd disks to the etcd bar. Consider kube-vip ARP/BGP settings with longer lease timings, or an external load balancer, so a control-plane stall does not cut the data plane |
| F-E12-3 | Valkey with AOF everysec + WAITAOF 1 1 shows no effect up to ~100 ms fdatasync p99, degrades at ~200 ms (seconds-long fsync, durability wait 4.9 s p99, XADD p99 0.4 s), and fails over only at ~600 ms when the main thread stalls | **Preflight bar for Valkey volumes: fio fdatasync p99 ≤ 100 ms (target ≤ 10 ms), hard fail at ≥ 200 ms.** Alert on `aof_delayed_fsync` increase and on the "AOF fsync is taking too long" log line: a degraded primary is *not* failed over automatically |
| F-E12-4 | Replica disks are on the durability path: slow replicas give the same durability-wait stall as a slow primary | Apply the same preflight bar to every Valkey node, not just the expected primary |
| F-E12-5 | Postgres primary at fdatasync ~400 ms (wiops 15): no session, readiness or acked-frame impact | Postgres is off the per-frame path. Session-create latency still needs measuring before a bar is set (§8) |
| F-E12-6 | etcd leader at WAL fsync p99 0.25 s: no election; at ~2 s: one election and API writes up to 15–26 s, with no session impact while quorum holds | **Preflight bar for etcd disks: fdatasync p99 < 10 ms (etcd guide).** In this lab elections start between 0.25 s and 2 s; anything above ~100 ms already slows the API ~10× |

**Hospital preflight table** (fio etcd recipe, fdatasync p99 on the target volume):

| Volume | Pass | Degraded | Fail |
|---|---|---|---|
| etcd (k3s server `db`) | < 10 ms | 10–100 ms (API slow; no elections up to 0.25 s in this lab) | ≥ ~250 ms toward 2 s (elections; with 2 of 3 members slow, lease holders such as kube-vip restart and cut sessions) |
| Valkey (every node) | ≤ 10 ms (≤ 100 ms showed no effect) | ~200 ms (fsync stalls, durability wait seconds) | ≥ ~600 ms (failover, all sessions reconnect) |
| Postgres primary | ≤ 10 ms | 100–400 ms (no session impact measured) | not reached at 400 ms |

## 8. Caveats
- The fault is a write-IOPS limit, not a fixed added latency. Sync latency depends on how much the target writes. The in-pod dsync figures (under load) and the fio figures (idle, separate scope) bracket it; the preflight bars use the fio figures.
- Each step is one 60–152 s case at 100 sessions. Longer faults, other loads and real (non-synthetic) audio were not run. A single slow replica was not run.
- Session-create latency during the Postgres fault is **not captured**:
  - The probe's start-latency field (`opens[0] - startedAt`) is 0 by construction.
  - The api log trail kept no request durations.
  - The platform Prometheus HTTP histograms could not be split by job with the helper used.
- `e12-k8swatch.sh` runs on lab-srv-1 and measures its local API server. In etq15 that server was itself throttled, so its failure counts are an upper bound for the cluster.
- The leader-change counts come from Prometheus `increase` (1.23 / 1.24, that is 1 change) and from the watcher's leader samples.
- The etcd OD-W7-6 control rule was tripped in several unthrottled windows (§6.3) and was not used to discard runs.
- Disk contention from the workload on the shared NVMe pool is a confounder for every etcd number in unthrottled windows.

## Raw data
- `E-12-raw/e12.tgz`: per case `events.log`, `dsync.txt`, `metrics.txt`, `verify.*`, `probe*.json`, `watch.txt`, `k8s.txt`, `valkey-latency.txt`, `valkey.log`, `sentinel.log`, `api-trail.txt.gz`, `pg-trail.txt.gz`, `k3s-trail.txt.gz`, `targets.txt`, `throttle-final.txt`. Also `e12-chain.log`, `e12.log`, `pilot/` (IOChaos status, PodIOChaos), `cal/fiocal.txt` and `probe-logs/`.
- `E-12-raw/e12-analysis.txt`: `e12-analyse.py` output for all 11 cases.
- `E-12-raw/e12-fiocal.txt`: fio calibration.

## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e12/README.md`.
- Entry script (pve-node1): `systemd-run --unit=e12chain bash /root/e12/e12chain.sh "<run>:<target>:<wiops>[:<at>:<len>] ..."`; analysis `python3 e12-analyse.py <run dirs>`.
- Raw data: `E-12-raw/` (`e12.tgz`, `e12-analysis.txt`, `e12-fiocal.txt`).
