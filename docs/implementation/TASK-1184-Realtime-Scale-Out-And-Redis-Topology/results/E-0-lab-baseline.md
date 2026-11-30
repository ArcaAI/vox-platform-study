# E-0: lab baseline health (TASK-1184 §6.2)

## Summary

- **Result: partial pass.**
  - VIP failover passes on a graceful `qm shutdown`: 3.8–4.8 s, against < 5 s.
  - VIP failover **fails** on a hard `qm stop`: 19.8 s.
  - etcd WAL fsync p99 **fails**: 23–26 ms idle and ~16 ms under load, against < 10 ms.
- Root cause of the fsync failure: the server VMs sit on `medisk`, which is **exFAT on a USB SSD**. With three etcd members writing to it at once, fio fdatasync p99 is 23–24 ms. The same test on `local-lvm` (NVMe) gives 8.2–8.4 ms.
- Node detection: NotReady 47–70 s after power-off. Recovery: Ready 25–30 s after `qm start`.
- **Update 2026-11-20, 07:07–07:49 UTC: D-E0-1 was approved and done, but the move to `local-lvm` did NOT fix fsync (§5).**
  - etcd WAL p99 after the move: 23–25 ms idle and ~28.5 ms under load.
  - The shared NVMe pool is busier than the USB disk was: in interleaved single-writer fio, `local-lvm` gives p99 16.3–16.9 ms and `medisk` 6.3 ms.
  - Neither pool reliably meets 10 ms on this host while dev, GitLab and the runners share it.
  - **D-E0-3 decided 2026-11-20 by the owner: (a).** Keep the servers on `local-lvm` and record etcd WAL fsync p99 beside every lab experiment result as a control metric.
- D-E0-2 (kube-vip lease) is still open. E-2 onwards can run as is: control-plane timing is not on their measured path.
- Lab: 3 servers + 2 agents on `pve-node1`, k3s v1.34.5+k3s1, measured 2026-11-20 05:55–06:21 UTC. Manifests: `hope-v2-deployment` branch `task-1184-lab` @ `ac7026f` (`deployment/k8s/overlays/lab-multinode/`, runbook `docs/lab-multinode.md`).

## 1. Setup

| Item | Value |
|---|---|
| Servers | `lab-srv-1..3` (VMID 610–612, 10.10.1.61–63): 4 vCPU / 8 GB, `balloon 0`, CPU `host`, 64 GB raw root on **`medisk`** |
| Agents | `lab-cpu-1..2` (620/621, 10.10.1.71/72): 12 vCPU / 24 GB, 64 GB root + 150 GB `/data` on `local-lvm` |
| Probe host | `lab-load` (630, 10.10.1.80), outside the cluster |
| k3s | v1.34.5+k3s1, embedded etcd (`--cluster-init`), `--disable=servicelb`, servers tainted `CriticalAddonsOnly=true:NoExecute`, `--etcd-expose-metrics`, `etcd-snapshot` every 12 h and keeps 5 |
| VIP | kube-vip v1.3.1, ARP, leader election with lease 15 s / renew 10 s / retry 2 s (generator defaults), VIP 10.10.1.60:6443 |
| Add-ons running during the test | Longhorn 1.12.2, Chaos Mesh 2.8.8, kube-prometheus-stack 93.4.1, Traefik |
| Time sync | systemd-timesyncd, `System clock synchronized: yes` on all 5 nodes |

The pass line of 10 ms comes from the etcd v3.6 FAQ, verified 2026-11-20: "monitor wal_fsync_duration_seconds (p99 duration should be less than 10ms)", https://etcd.io/docs/v3.6/faq/.

## 2. etcd fsync

Source: Prometheus, `histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[W])))`. The histogram buckets are 8/16/32 ms, so a p99 between them is interpolated.

| Window | srv-1 | srv-2 | srv-3 | fsync/s per member | Verdict |
|---|---|---|---|---|---|
| Idle (after install), [10m] | 22.9 ms | 25.7 ms | 26.3 ms | 3.9 | **fail** |
| Write load, [5m]: 4 writers creating and deleting ConfigMaps (≈ 6,330 API writes in ~4 min) | 15.7 ms | 15.9 ms | 15.9 ms | 25.7–26.4 | **fail** |
| Same load: share of fsyncs > 8 ms / > 16 ms | 8.6 % / 0.74 % | 10.1 % / 0.85 % | 9.7 % / 0.86 % | | |
| Same load: WAL fsync p50 | 3.2 ms | 4.9 ms | 4.8 ms | | |
| Same load: backend commit p99 | 27.5 ms | 26.2 ms | 27.0 ms | | |

- Context under load: API server ConfigMap write p99 was 36 ms and peer RTT p99 6.3 ms. There were **no leader elections** during the load. `etcd_server_leader_changes_seen_total` stayed at 1, the initial election.
- Idle p99 is higher than loaded p99. At about 4 fsync/s, the tail comes from a few slow USB flushes.

**Disk check (fio, the etcd-style test: 2300 B sequential writes with fdatasync, 22 MB):**

| Disk | Writers at once | fdatasync p50 | p99 | p99.9 | max |
|---|---|---|---|---|---|
| `medisk` (USB exFAT), lab-srv-1 alone | 1 | 4.1 ms | 9.2 ms | 14.4 ms | 20.7 ms |
| `medisk`, srv-1 + srv-2 + srv-3 together | 3 | 9.9 ms | **23.2–24.0 ms** | 33.8–35.4 ms | 57–176 ms |
| `local-lvm` (NVMe thin), lab-cpu-1 root alone | 1 | 3.2 ms | 6.5 ms | 8.6 ms | 13.2 ms |
| `local-lvm`, cpu-1 + cpu-2 together | 2 | 5.1 ms | **8.2–8.4 ms** | 10.9–11.3 ms | 17–81 ms |

**Reading:**
- All three etcd members share one USB disk, so their fsyncs queue behind each other. That alone gives about a 24 ms p99.
- The NVMe pool stays under 10 ms with two concurrent writers. It is shared with dev and with the lab's Longhorn data disks, so the margin is thin.
- NVMe without power-loss protection still costs about 3–5 ms per flush. Both pools use `cache=writeback`, so the flush reaches the device.

## 3. Server power cycle: node status and VIP failover

Method (`overlays/lab-multinode/w7/e0/e0-failover.sh` and `e0-analyse.py`):
- The target is the server holding the kube-vip lease, so one cycle measures both node status and VIP failover.
- `lab-load` probes `https://10.10.1.60:6443/livez` every ~117 ms with a 0.5 s timeout. An answer of 401 means the API is up.
- A surviving server polls the target's Ready condition and the lease holder every ~1.3 s.
- Sequence: power-off, wait until the watcher sees NotReady, hold 30 s, `qm start`, wait for Ready.

| Run (UTC) | Fault | Target | Power-off took | **VIP outage** | VIP moved to | Power-off → NotReady | `qm start` → guest agent | **`qm start` → Ready** |
|---|---|---|---|---|---|---|---|---|
| g1 06:06 | `qm shutdown` | lab-srv-1 | 3.5 s | **4.8 s** | lab-srv-3 (+5.1 s) | 69.3 s | 14.5 s | **25.8 s** |
| g2 06:10 | `qm shutdown` | lab-srv-3 | 2.4 s | **4.6 s** | lab-srv-1 (+3.6 s) | 71.9 s | 14.4 s | **29.9 s** |
| g3 06:14 | `qm shutdown` | lab-srv-1 | 2.8 s | **3.8 s** | lab-srv-3 (+2.4 s) | 55.1 s | 14.5 s | **25.3 s** |
| h1 06:17 | `qm stop` (hard) | lab-srv-3 | 1.1 s | **19.8 s** | lab-srv-2 (+18.8 s) | 47.8 s | 14.4 s | **29.0 s** |

- **VIP, graceful: pass, but with little margin.** On ACPI shutdown kube-vip gives up its lease and a peer takes it in 2–5 s.
- **VIP, hard power-off: fail.** The holder cannot release the lease, so failover waits for the 15 s lease to expire plus a retry. 19.8 s matches that.
- **NotReady detection** follows the controller-manager's node-monitor grace period, 50 s by default, plus the watcher's ~1.3 s sampling.
  - The graceful runs took longer (55–72 s) than the hard stop (48 s). This was not investigated.
  - Pod eviction would follow after the default 300 s tolerations. That is the E-7 question, not E-0.
- **Ready after `qm start`** is 25–30 s, about 14.5 s of it UEFI boot to guest agent. etcd and the apiserver rejoined without manual help.
- No `k3s etcd-snapshot` or VM snapshot was used to recover.

**After all runs:**
- 5 nodes Ready and 3 etcd members with a leader (lab-srv-2).
- No pod outside Running/Completed. Longhorn nodes Ready and schedulable.
- The VIP answers.
- The host had 89 GB RAM available, `local-lvm` was at 76.7 % and `medisk` at 88.6 %.

## 4. What this means and what needs the owner

| # | Finding | Option | Recommendation |
|---|---|---|---|
| D-E0-1 (**approved and done 2026-11-20; did not help, §5**) | etcd on `medisk` is about 2.5× the 10 ms fsync guidance, because all three members share one USB exFAT disk | (a) keep it and record fsync as a control metric in every experiment; (b) move the 3 server disks to `local-lvm` (`qm disk move`, one server at a time, etcd healthy between moves): +192 GB thin, estimated p99 ≈ 8–9 ms but shared with dev | **(b) before E-6/E-12**, which measure failover and disk-latency limits and would otherwise inherit USB noise. (a) is enough for E-2/E-3. Hospital preflight (AC-9) should use the same fio test with the 10 ms line |
| D-E0-2 | Hard-power-off VIP failover is 19.8 s against < 5 s | Shorten the kube-vip lease to 5 / 3 / 1 s (`vip_leaseduration`, `vip_renewdeadline`, `vip_retryperiod`). Expect about 6–8 s, at the cost of more API writes. Or accept that the < 5 s target covers graceful loss only | Retune and re-measure in a later E-0 run, after D-E0-1. Faster lease renewal adds etcd writes, which is another reason to move it to NVMe first |

## 5. After moving the servers to `local-lvm` (D-E0-1, 2026-11-20)

**Move.** One server at a time, live (`qm disk move … local-lvm --delete 1`, about 190 s per 64 GB). Then a graceful power cycle and a trim.
- The power cycle is needed because after a live mirror QEMU ignores guest discards until it reopens the disk.
- etcd had 3/3 members with a leader before each move.
- Afterwards: 5/5 Ready, `local-lvm` at 78.1 %, `medisk` at 68.5 %.

**etcd WAL fsync**, same queries and the same write load as §2:

| Window | srv-1 | srv-2 | srv-3 | fsync/s | > 8 ms | > 16 ms | vs `medisk` (§2) |
|---|---|---|---|---|---|---|---|
| Idle 07:23–07:33 UTC, [10m] | 24.3 ms | 23.2 ms | 25.2 ms | 6.5 | 19–28 % | 1.8–2.4 % | about the same (22.9–26.3 ms) |
| Load 07:33–07:38 UTC, [5m] (≈ 7,100 API writes) | 28.3 ms | 28.7 ms | 28.6 ms | 28.7–29.2 | 25–37 % | 4.1–4.2 % | **worse** (15.7–15.9 ms) |

- Under load, backend commit p99 was 44–47 ms and the API server's ConfigMap write p99 was 48 ms.
- There were no leader changes in the load window: `increase(etcd_server_leader_changes_seen_total)` was 0.

**Disk check at the same time** (fio as in §2):

| When (UTC) | Disk | Writers | p50 | p99 |
|---|---|---|---|---|
| 07:41 | `local-lvm`, srv-1+2+3 | 3 | 16.2–16.5 ms | **43.8–45.4 ms** |
| 07:43 | `local-lvm`, srv-1 | 1 | 6.7 ms | 19.3 ms |
| 07:46 / 07:48 | `medisk`, lab-load | 1 | 5.3 / 5.1 ms | **6.3 / 6.3 ms** |
| 07:47 / 07:49 | `local-lvm`, lab-cpu-1 | 1 | 6.9 / 6.8 ms | **16.3 / 16.9 ms** |
| ~06:00 (§2) | `local-lvm`, lab-cpu-1 | 1 | 3.2 ms | 6.5 ms |

The host NVMe (`nvme0n1`) is busy with its other users:
- During the fio run: 862–989 writes/s, 303–323 flushes/s, utilisation 77–85 %.
- In a quiet 20 s window: 80 flushes/s, utilisation 22 %.
- Lifetime writes of the sharing VMs: VM 411 (GitLab runner) about 8.2 TB, VM 200 (dev) about 5.1 TB.

**Reading:**
- The NVMe is a consumer drive (Samsung 990 PRO) without power-loss protection.
- Every guest flush goes through `cache=writeback`, then a dm-thin metadata commit, then a real device flush. It also competes with dev and CI flushes.
- So `local-lvm` fsync latency depends on what dev and CI are doing. It was 6.5 ms p99 at 06:00 and 16–19 ms at 07:45.
- `medisk` holds only `lab-load` now and measured 6.3 ms. It was slow in §2 because three etcd members queued on one USB link.
- **On this single host, neither pool gives etcd a steady p99 under 10 ms.** That is a lab limitation, not a Profile M finding. Hospital nodes would have their own disks; the fio test with the 10 ms line belongs in preflight (AC-9).

**D-E0-3, the owner decides next:**

| Option | Expected effect | Cost |
|---|---|---|
| (a) Keep the servers on `local-lvm`, record fsync p99 as a control metric in every experiment, and flag runs where it exceeds 10 ms | No change; numbers swing with dev/CI load | None |
| (b) Split the members: one server on `medisk`, two on `local-lvm`. A commit needs the leader plus one follower, so the faster disk carries it | Likely below (a) under load; not measured | 3–4 min live move of one server |
| (c) Move all three back to `medisk` | §2 numbers: ~16 ms loaded, ~24 ms idle | About 10 min; `medisk` back to ~88 % |
| (d) Lab-only `cache=unsafe` on the server disks (flushes ignored) | Far below 10 ms, but unrealistic. A host crash could corrupt all 3 members at once | Changes what E-6/E-12 measure; not recommended |

**Decided 2026-11-20 (owner, Tap Huynh): (a).** Every later lab experiment (E-2 onwards) reports `histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[<run window>])))` for its run window and flags runs above 10 ms. Original recommendation: (a) now, with fsync p99 recorded beside every result, and (b) only if a later experiment turns out to be sensitive to it. Neither (b) nor (c) reaches 10 ms on the numbers we have.

## 6. Not done in E-0

- GPU VMs and the GPU phase, out of scope for this phase.
- IOChaos / NetworkChaos runs: Chaos Mesh is installed and idle. They belong to E-8 and E-12.
- Agent power-off (E-7) and Longhorn node-loss reattach (E-15).

Raw data: `E-0-raw/` holds the per-run event logs (epoch ms), the analyser output, the Prometheus load-window readouts (before and after the move) and the fio runs.

## Resources (OD-W7-17, back-filled 2026-11-21)
Captured by deployment `w7/resources-export.sh` (runbook §10.3) over each run's exact window:
- **In-guest:** cluster Prometheus, 15 s steps (node-exporter, cAdvisor, DCGM).
- **Hypervisor:** Proxmox rrd at the resolution its retention still held when back-filled.

Full per-run tables, CSV series and NOT CAPTURED lists are linked in the last column. Nothing is estimated.

- **rrd at 30-minute resolution:** the window is older than 24 h, so every run falls in the same bucket and the host and VM figures are identical across rows. Treat them as context, not per-run measurements.
- **Pods and GPUs NOT CAPTURED:** HOPE was not installed and the GPU nodes did not exist yet. VMs 622–625 did not exist either.
- **Reading:** the servers' CPU stayed at or below 15 % p95. The 57 % on lab-srv-3 in h1 is the stopped server's boot. No resource limit was near; the result is the etcd/VIP behaviour itself.

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
|---|---|---|---|---|---|---|---|---|---|
| g1 | lab-srv-2 11.9 (12.3) | - | 80.6 | - | 6.32 / 1.04 | 1.12 | week | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm622, vm623, vm624, vm625 | [table](E-0-raw/resources/g1/table.md) |
| g2 | lab-srv-1 12.9 (13.3) | - | 1.65 | - | 6.32 / 1.04 | 1.12 | week | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm622, vm623, vm624, vm625 | [table](E-0-raw/resources/g2/table.md) |
| g3 | lab-srv-2 14.3 (14.3) | - | 0.124 | - | 6.32 / 1.04 | 1.12 | week | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm622, vm623, vm624, vm625 | [table](E-0-raw/resources/g3/table.md) |
| h1 | lab-srv-3 57.1 (57.1) | - | 0.14 | - | 6.32 / 1.04 | 1.12 | week | gpu_fb_used_mib, gpu_power_w, gpu_temp_c, gpu_util_pct, pod_cpu_cores, pod_mem_ws_bytes, vm622, vm623, vm624, vm625 | [table](E-0-raw/resources/h1/table.md) |

## Scripts and how to reproduce

- Deployment folder: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e0/README.md.
- Entry script (on pve-node1 as root): `/root/e0-failover.sh <run> <shutdown|stop> [target-vmid]`, e.g. `/root/e0-failover.sh g1 shutdown`; analyse with `python3 e0-analyse.py /root/e0/<run>`.
- The etcd fsync and fio measurements (§2, §5) were taken with Prometheus queries and fio by hand; no script for them is in the folder.
- Raw data: `E-0-raw/` (this directory).
