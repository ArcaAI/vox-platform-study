# E-12 — disk latency on the datastores (Valkey, Postgres CNPG, etcd), Profile M

## Summary
- Tests what a slow disk does to live STT sessions: a cgroup v2 `io.max` write-IOPS limit on the Valkey primary / replicas, the CNPG primary and the k3s (embedded etcd) servers, 100 synthetic sessions per case.
- Verdict (2026-11-27): no case lost an acked frame (11 cases, 0 missing, 0 gaps). Findings F-E12-1..6 and a hospital disk preflight table. Chaos Mesh IOChaos could not inject (read-only root FS), so `io.max` replaced it.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-12-disk-latency-datastores.md`; raw `.../results/E-12-raw/`.

## What it tests and the pass bars
- Question: at what fdatasync latency (etcd-style fio recipe: 2300 B sequential writes, each followed by fdatasync) do the datastores hurt sessions? Zero acked-frame loss is the pass criterion; the other results set the preflight bars.
- Preflight bars from the doc (fio fdatasync p99): Valkey every node pass <= 10 ms (<= 100 ms showed no effect), degraded ~200 ms, fail >= ~600 ms; etcd pass < 10 ms, degraded 10-100 ms, fail >= ~250 ms toward 2 s; Postgres primary pass <= 10 ms, 100-400 ms no session impact.
- Method change F-E12-1: IOChaos replaced by cgroup `io.max` (wiops 200 / 50 / 15 / 5 map to fdatasync p99 about 81 / 103 / 207 / 608 ms on an idle disk).

## Files
| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e12chain.sh` | Whole chain: prep as E-6 r6 (Valkey up-size cpu 2 / 3Gi / maxmemory 1536mb, STT x3 synthetic at 6Gi, trim 0, entitlement 600, api 3 with required anti-affinity), per case gate + `e12-case.sh` + key and recording cleanup, EXIT restore of everything | `usage: e12chain.sh "<run>:<target>:<wiops>[:<inject-at s>:<inject s>] ..."` (defaults +90 s for 60 s); env `NSESS` (100), `GATE_TRIES` (30). Calls `/root/gx.sh`, `/root/quiet.sh` (`LVM_ONLY=1 LVM_STOP=86.5`), `/root/e6/e6-prim.sh`, `/root/e14/e14-check.sh`, `/root/e2d/e2d-keyclean.sh`, `/root/e2d/e2d-failwatch.sh`, `/root/lab-entitlement.sh`, `/root/lab-settings.sh`. Writes `/root/e12/e12-chain.log`. STOP: local-lvm >= 88 %, Valkey used_memory >= 80 % of maxmemory, or a case that leaves the cluster unhealthy | pve-node1 (as systemd unit `e12chain`) |
| `e12-case.sh` | One case: N sessions (`e4-probe-r4.mjs`) over 3 gateways, throttle at +INJ_AT for INJ_S, dsync before/during/after, verify acked frames, collect Valkey LATENCY, logs, Prometheus windows | `usage: e12-case.sh <run> <target> <wiops> [n=100] [dur=200] [inj_at=90] [inj_s=60] [hold=60]`; targets `vk-primary`, `vk-replicas`, `pg-primary`, `etcd-leader`, `etcd-quorum`; wiops 0 = control; env `STAGGER` (450 ms). Calls `e12-io.sh`, `e12-dsync.sh`, `e12-k8swatch.sh`, `/root/e6/e6-watch.sh`, `/root/e6/e6-verify.py`, `/root/etcd-control.sh`, `/root/hope-prom.py`, `/root/e14/e14-check.sh`. Output `/root/e12/<run>/` | pve-node1 |
| `e12-io.sh` | cgroup v2 `io.max` throttle on one container's scope for its volume's device; runtime only | `usage: e12-io.sh set <container-id> <maj:min> "<wiops=N ...>" \| clear <container-id> <maj:min> \| show <container-id>` | lab-cpu-1..4 (620-623) via `gx.sh` |
| `e12-dsync.sh` | N single 4 KiB `dd oflag=dsync` writes to a file, per-op microseconds sorted | `usage: e12-dsync.sh <file> [N=30]` | inside a container (valkey, postgres) or on lab-srv-1..3 (610-612) |
| `e12-k8swatch.sh` | Every 2 s the API server `/readyz` and one ConfigMap create+delete (`e12-w-<epoch>` in `default`), timed; etcd leader every 10 s | `usage: e12-k8swatch.sh <outfile> <seconds>` | lab-srv-1 (VM 610) |
| `e12-fiocal.sh` | fio calibration (etcd recipe, 20 s per step) in a transient scope with `IOWriteIOPSMax`; prints fdatasync p50/p99/p99.9 and IOPS | `usage: e12-fiocal.sh <dir> <W...>` e.g. `<dir> max 200 50 15 5`; needs fio | a lab VM (lab-srv-2 `/var/lib/rancher/k3s/server`, lab-cpu-1 `/data`) |
| `e12-silo-clean.sh` | Delete that day's synthetic recordings (`hope-recordings-arcaai/<day>/`, `hope-audio/<day>/`); prints before/after | env `DAY` (default today UTC, `YYYY/MM/DD`) | lab-srv-1 |
| `e12-analyse.py` | Summarise run dirs (pre/during/post windows) | `usage: e12-analyse.py <run-dir> [...]`; inputs per run: events.log, dsync.txt, metrics.txt, verify.*, probe.json, watch.txt, k8s.txt, valkey-latency.txt, valkey.log, sentinel.log | dev machine (run dirs copied from pve-node1 `/root/e12/`) |
| `e12-pilot.yaml` | The failed pilot: Chaos Mesh IOChaos latency 20ms on `hope-valkey-1` `/data`, 60 s | `kubectl apply -f` | lab-srv-1 (kept as the F-E12-1 record) |

## How to run
1. Push (one at a time, `/root/push.sh <VMID> <dest> < file`): scripts to pve-node1 `/root/e12/`, lab-srv-1 `/root/e12/` (plus `/root/etcd-control.sh`), `e12-io.sh` to 620-623, `e12-dsync.sh` to 610-612, `e12-fiocal.sh` to a lab VM.
2. Gate: local-lvm < 86.5 % (`quiet.sh` inside the chain); cluster gate green.
3. Calibration (no load): `e12-fiocal.sh <dir> max 200 50 15 5` on lab-srv-2 and a worker.
4. Start on pve-node1: `systemd-run --unit=e12chain bash /root/e12/e12chain.sh "<run>:<target>:<wiops>[:<at>:<len>] ..."` with the 11 cases of the doc (ctl, vk200, vk50, vk15, vk5, vkr15, pg50, pg15, etl50, etl15, etq15).
5. Wait for `restore done` in `/root/e12/e12-chain.log`.
6. Pull `/root/e12/` from pve-node1, `e12-analyse.py <run dirs>`, gitleaks, add `e12.tgz`, `e12-analysis.txt`, `e12-fiocal.txt` to the raw dir.
- Approvals: the doc records the build as "orchestrator 2026-11-27, nothing new deployed". LAB-DRIFT.log 2026-11-27 entries log the pilot, the script pushes and the chain; no per-step user approval is quoted.

## Outputs and where results land
- pve-node1: `/root/e12/<run>/` (events.log, dsync.txt, metrics.txt, verify.*, probe*.json, watch.txt, k8s.txt, valkey-latency.txt, valkey.log, sentinel.log, api/pg/k3s trails, targets.txt, throttle-final.txt), `/root/e12/e12-chain.log`. lab-load: `/opt/loadgen/results/e6-e12-*` (deleted after copying).
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-12-disk-latency-datastores.md`; raw `results/E-12-raw/{e12.tgz,e12-analysis.txt,e12-fiocal.txt}`.

## Cleanup and restore
- `e12-case.sh` clears its own throttle; the chain's EXIT `restore` sweeps every `io.max` with a limit on 620-623, resets `IOWriteIOPSMax` on 610-612, deletes `e12-w-*` ConfigMaps, sets latency monitor to 0, compacts AOF, returns maxmemory 512mb and Valkey cpu 1 / 1Gi in one rollout, clears entitlement, trim 30, STT 2 at 4Gi, restores HPAs and api affinity from `/root/e12-hpa-*.saved.json` and `/root/e12-api-affinity.saved.json`, then gate and trim.
- Per case: `e2d-keyclean.sh` (closed synthetic sessions), `e12-silo-clean.sh` (recordings), probe outputs on lab-load deleted after copying.
- Manual: the pilot's finalizer patch and stale PodIOChaos delete (2026-11-27 05:09-05:10Z, LAB-DRIFT). Lab prune plus `fstrim` of `/` and `/data` on 620-623 after the run.

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| IOChaos pilot | 2026-11-27 05:03 | FAIL (no injection) | toda "Read-only file system"; finalizer hang, cleaned 05:09-05:10 |
| e12-ctl | 2026-11-27 05:30:53 | PASS | no throttle; 250 115 acked, 0 missing |
| e12-vk200 | 05:37:46 | PASS | no visible effect |
| e12-vk50 | 05:44:11 | PASS | no visible effect (XADD p99 8.4 ms) |
| e12-vk15 | 05:50:36 | PASS (0 loss), degraded | XADD p99 413 ms, durability wait p99 4.94 s, 18 AOF warnings |
| e12-vk5 | 05:57:03 | PASS (0 loss) | Sentinel switch at +34.5 s, 104 x 1013 closes, 27 225 duplicates; fault ran 137 s |
| e12-vkr15 | 06:03:33 | PASS (0 loss) | both replicas, 22 x 4504, durability p99 4.92 s; fault 152 s |
| e12-pg50 | 06:09:58 | PASS | no impact |
| e12-pg15 | 06:16:23 | PASS | XADD p99 173 ms in window, cause not established |
| e12-etl50 | 06:22:49 | PASS | leader lab-srv-3, no election, API write p99 1.0 s |
| e12-etl15 | 06:29:16 | PASS (0 loss) | 1 leader election, API write p99 26 s |
| e12-etq15 | 06:35:45 | PASS (0 loss), kube-vip restarts | 100 x 1006 closes, 100 resumes, F-E12-2 |
Restore done 2026-11-27 06:47:38Z.

## Known script bugs and deviations
- D-1: IOChaos (plan method) cannot inject into `readOnlyRootFilesystem` pods; replaced by `io.max` (F-E12-1). `e12-pilot.yaml` is the failed pilot. Not fixable in the scripts.
- D-2: in vk5 and vkr15 the fault lasted 137 s and 152 s instead of 60 s because the in-fault dsync probe was itself throttled. Not fixed.
- D-3: `probe.json` was copied about 10 s before the probe exited in 10 of 11 cases (66-67 "finished"); the probe log's last line is the authority. Not fixed.
- D-4: the fio calibration failed on lab-cpu-3 (fio not installed) and ran on lab-cpu-1 per the result doc; LAB-DRIFT.log (2026-11-27 05:30Z) still names lab-cpu-3 and VMs 611/622 for the push. Not reconciled.
- D-5: session-create latency during the Postgres fault was not captured (probe start-latency field is 0 by construction; no request durations in the api trail). Not fixed.
- D-6: `e12-k8swatch.sh` measures lab-srv-1's own API server; in etq15 that server was throttled, so its failure counts are an upper bound.
- D-7: etcd OD-W7-6 control rule (re-run when p99 > 50 ms) tripped in several unthrottled windows and was not applied (shared NVMe pool contention is a confounder).
