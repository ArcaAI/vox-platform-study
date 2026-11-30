# E-0 — Lab baseline: node NotReady/Ready and control-plane VIP failover

## Summary
- Tests a k3s server power cycle (node status detection, recovery) and kube-vip control-plane VIP failover, plus the etcd WAL fsync baseline (measured separately, not by these scripts).
- Verdict: partial pass. VIP failover on graceful `qm shutdown` 3.8-4.8 s (bar < 5 s) PASS; on hard `qm stop` 19.8 s FAIL; etcd WAL fsync p99 FAIL on `medisk` and on `local-lvm` (D-E0-3 decided (a): record it as a control metric).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-0-lab-baseline.md`.

## What it tests and the pass bars
- VIP outage on server power-off: bar < 5 s (graceful `qm shutdown` passes at 3.8-4.8 s; hard `qm stop` 19.8 s, matches the 15 s kube-vip lease + retry).
- Node NotReady detection after power-off: 47-70 s (controller-manager node-monitor grace 50 s plus watcher sampling).
- Node Ready after `qm start`: 25-30 s (about 14.5 s of it UEFI boot to guest agent).
- etcd WAL fsync p99 < 10 ms (etcd v3.6 FAQ). Measured by Prometheus `histogram_quantile(0.99, sum by (instance, le) (rate(etcd_disk_wal_fsync_duration_seconds_bucket[W])))` and fio (2300 B sequential writes with fdatasync, 22 MB); no script for these is in this folder.
- Method: the target is the server holding the kube-vip lease `plndr-cp-lock`; `lab-load` probes `https://10.10.1.60:6443/livez` every ~100 ms (500 ms timeout; 401 = API alive); a surviving server polls the target's Ready condition and the lease holder every ~1 s.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e0-failover.sh` | One power cycle: starts the probe on lab-load and the watcher on a surviving server, powers the target off (`qm shutdown --timeout 180` or `qm stop`), waits for NotReady, holds 30 s, `qm start`, waits for guest agent and Ready, holds 20 s, pulls both logs. Calls shared `bootstrap/pve/gx.sh` (installed as `/root/gx.sh`) | `usage: e0-failover.sh <run-name> <shutdown\|stop> [target-vmid]`; target defaults to the VM holding the lease; uses `qm config`, `k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml`; no env vars | pve-node1 (probe on VM 630, watcher on a surviving server VM 610/611/612 via gx.sh) |
| `e0-analyse.py` | Reads `events.log`, `probe.log`, `watch.log` (epoch ms) of one or more run dirs and prints power-off duration, worst VIP outage and failed-probe count, NotReady and Ready timings, VIP holder timeline | `usage: e0-analyse.py <run-dir> [...]` | pve-node1 or dev machine (reads `/root/e0/<run>`) |

## How to run
1. Pre-check: `/root/gx.sh` present on pve-node1; the result doc records 5 nodes Ready and 3 etcd members with a leader before and after the runs.
2. Copy `e0-failover.sh` to pve-node1 `/root/` (approval: not recorded for the 2026-11-20 runs; the result doc records only D-E0-1 and D-E0-3 as owner decisions).
3. Run `/root/e0-failover.sh g1 shutdown` (graceful, target = lease holder). Result doc runs: g1 `shutdown` lab-srv-1, g2 `shutdown` lab-srv-3, g3 `shutdown` lab-srv-1, h1 `stop` lab-srv-3.
4. The script waits for Ready by itself (about 4 min per run); wait for the `done` event in `/root/e0/<run>/events.log`.
5. Analyse: `python3 e0-analyse.py /root/e0/<run>`.
6. Pull `/root/e0/<run>/` to a dev machine, gitleaks, then store as `E-0-raw/` in hope-v2.
- D-E0-1 (move the server disks to `local-lvm` with `qm disk move … local-lvm --delete 1`, one server at a time, then a graceful power cycle and trim) was done 2026-11-20 with the owner's approval (D-E0-1 "approved and done 2026-11-20").

## Outputs and where results land
- Host: pve-node1 `/root/e0/<run>/{events,probe,watch}.log` (epoch ms), `/root/e0/<run>/events.log`; transient `/root/probe-<run>.log` on VM 630 and `/root/watch-<run>.log` on the watcher VM.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-0-lab-baseline.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-0-raw/` (`analysis.txt`, `etcd-fsync-load-window.txt`, `etcd-fsync-after-move-to-local-lvm.txt`, `resources/<run>/`).

## Cleanup and restore
- No EXIT trap. The script itself restarts the powered-off VM and waits for Ready; it stops the probe and the watcher (`pkill -f probe-<run>.log`, `pkill -f watch-<run>.log`) after pulling the logs.
- Manual: if the script dies mid-run, `qm start <target>` and `pkill` both loops by hand (not recorded as needed).
- After all runs: 5 nodes Ready, 3 etcd members with leader lab-srv-2, no pod outside Running/Completed, VIP answers. No etcd snapshot or VM snapshot was used.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| g1 | 2026-11-20 06:06 | PASS (VIP) | `qm shutdown` lab-srv-1, VIP outage 4.8 s, NotReady 69.3 s, Ready 25.8 s after start |
| g2 | 2026-11-20 06:10 | PASS (VIP) | `qm shutdown` lab-srv-3, VIP 4.6 s, NotReady 71.9 s, Ready 29.9 s |
| g3 | 2026-11-20 06:14 | PASS (VIP) | `qm shutdown` lab-srv-1, VIP 3.8 s, NotReady 55.1 s, Ready 25.3 s |
| h1 | 2026-11-20 06:17 | FAIL (VIP) | `qm stop` lab-srv-3, VIP outage 19.8 s (target < 5 s), NotReady 47.8 s, Ready 29.0 s |
| etcd fsync, medisk | 2026-11-20 05:55-06:21 | FAIL | p99 22.9-26.3 ms idle, 15.7-15.9 ms under load |
| etcd fsync, after move to local-lvm | 2026-11-20 07:07-07:49 | FAIL | p99 23-25 ms idle, ~28.5 ms under load; D-E0-3 decided (a) by the owner 2026-11-20 |

## Known script bugs and deviations
- D-1: the graceful runs took longer to reach NotReady (55-72 s) than the hard stop (48 s); not investigated (g1-g3, h1).
- D-2 (D-E0-2): the hard power-off VIP failover (19.8 s) misses < 5 s; kube-vip lease 15 s / renew 10 s / retry 2 s. A shorter lease (5/3/1 s) was proposed, not applied or re-measured in this experiment. Open.
- D-3 (D-E0-1): servers moved from `medisk` to `local-lvm`; it did not fix fsync (shared NVMe busier than the USB disk). D-E0-3 (a): keep, record fsync p99 beside every later experiment.
- D-4: the probe cadence is ~117 ms in practice (0.1 s sleep plus curl time), not exactly 100 ms.
- The result doc's resources section was back-filled 2026-11-21 with `w7/resources-export.sh`; hypervisor rrd was at 30-minute resolution, so host figures are identical across rows.
