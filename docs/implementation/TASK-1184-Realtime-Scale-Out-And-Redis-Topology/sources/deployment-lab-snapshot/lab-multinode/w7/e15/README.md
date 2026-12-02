# E-15 — Longhorn write overhead and volume reattach (Profile M), runs r1 to r3

## Summary
- Tests what Longhorn adds to the write path versus `local-strict` (C1 fio, C2 Valkey XADD) and how a Longhorn volume behaves when its replica node, its attached node, or both replica nodes are powered off (C3, C4, C4t, C5).
- Verdict: r1 (2026-11-28) C3 PASS, C1 and C4 FAIL their bars, C2 informational; r2 (2026-11-29) C4t a PASS (112.6 s); r3 (2026-11-29) boot gate held 3 of 3, C4t b PASS (132.7 s), C5 FAIL (24 acked writes lost with both replica nodes off, F-E15-2).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-15-longhorn-overhead-reattach.md`; raw `.../results/E-15-raw/`.
- `dropin/10-wait-data-mounts.conf` is a systemd drop-in left installed on VMs 620-623 (F-E15-3 boot fix).

## What it tests and the pass bars
Bars (doc §1.5, proposed and applied as written; §10.3 for r2/r3):
- C1: `e15-lh-2r` etcd-recipe fdatasync p99 <= 3x `local-strict` in the same round **and** 4 KiB random-write IOPS >= 33 % of `local-strict`, in at least 2 of 3 rounds.
- C2: informational; if `e15-lh-2r` with `everysec` costs more than 20 % of XADD ops/s, OD-23 ("Valkey on `local-strict`") is confirmed.
- C3 (hard stop of the node holding only a replica): 0 acked seqs lost, 0 duplicates, no I/O error in the pod, longest ack gap <= 15 s, volume healthy within 10 min of `qm start`.
- C4 (hard stop of the attached node): 0 acked lost, 0 duplicates, reattach (`qm stop` to first new ack) <= 7 min.
- C4t (r2/r3, `tolerationSeconds: 30` on the test pod only): 0 lost, 0 duplicates, reattach <= 420 s, in both runs (expected about 150 s).
- C5 (r2/r3, both replica nodes lab-cpu-3 + lab-cpu-4 powered off together, writer pinned to lab-cpu-1): 0 acked writes lost once both are back; stall, time to healthy and replica outcome reported with no bar.

## Files
Shared helpers called: `/root/gx.sh`, `/root/quiet.sh` (`LVM_ONLY=1 LVM_STOP=86.5`), `/root/e14/e14-check.sh` (`w7/e14/`), `/root/e13/e13-silo-clean.sh` (`w7/e13/`, `SHOW=1`). All scripts live under `/root/e15/` on the machine named in the last column.

| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e15chain.sh` | r1 chain: C1, C2, C3a, C3b, C4a (Deployment), C4b (StatefulSet); disk gate, 88 % watcher, EXIT trap starts any of 620/622/623 that is off and removes `e15` objects | env `CASES` (`c1 c2 c3a c3b c4a c4b`); log `/root/e15/e15-chain.log` | pve-node1 (unit `e15chain`) |
| `e15chain-r2.sh` | r2 chain: C4t a/b with `TOL=30`, C5; adds `medisk` mount check and kcm/Longhorn log capture (`klogs`) | env `CASES` (`c4ta c4tb c5`) | pve-node1 (unit `e15chain-r2`) |
| `e15chain-r3.sh` | r3 chain = r2 plus the boot-gate evidence per boot (mounts, `ActiveEnterTimestampMonotonic` of `data.mount`, `data\x2dmedisk.mount`, `k3s-agent`, journal), fixed SILO-pod check (D-7), `CASES="c4tb c5"`; if a disk is missing it records that k3s holds, then `e2fsck -p` + mount + `systemctl start k3s-agent` | env `CASES` | pve-node1 (unit `e15chain-r3`) |
| `e15r2-end.sh` | Finish r2 after the chain was killed: finishes c4ta (read and check the file), removes writer, PVC, namespace, StorageClasses, tags; health check | uses the chain's own functions; log `/root/e15/` | pve-node1 |
| `e15r3-end.sh` | Finish r3 after the chain hung in C5 (D-9): finishes C5 and restores; logs `E15R3-END-DONE` | as above; log `/root/e15/e15r3-chain.log` | pve-node1 |
| `e15-setup.sh` | Lab-only Longhorn test objects: namespace `e15`, StorageClasses `e15-lh-2r` (copy of `longhorn-replicated` + nodeSelector `e15`) and `e15-lh-1r-strict`, node tag `e15`; refuses to run if any Longhorn node already has tags | `e15-setup.sh up \| tags <node...> \| down` | lab-srv-1 |
| `e15-c12.sh` | C1/C2 volumes: one 4 GiB PVC per class (`local`, `r2`, `r1`) and one idle valkey pod on lab-cpu-1 (dir `/d/vk`, fio uses `/d/fio`) | `e15-c12.sh up \| down \| path <k> \| place` (k = local, r2, r1) | lab-srv-1 |
| `e15-fio.sh` | C1 fio on one volume's host path: etcd recipe (2300 B sequential + fdatasync, 22 MiB), 4 KiB randwrite (libaio, direct, iodepth 16, 30 s + 5 s ramp, 1 GiB), 1 MiB sequential write (direct, iodepth 4, 30 s + 5 s ramp) | `e15-fio.sh <dir> <tag> <outdir>` | lab-cpu-1 (host, via `gx.sh 620`) |
| `e15-c2.sh` | C2: `valkey-benchmark` XADD (256 B, 100 000 requests, 50 clients, loopback) in each pod, `appendfsync everysec` then `always`, 2 runs each, class order rotated; prints CSV | none | lab-srv-1 |
| `e15-w.sh` | C3/C4/C5 fsync writer on a 2 GiB `e15-lh-2r` volume: one `seq,epoch,pod` line per ~100 ms appended with `dd oflag=dsync`; `ack` printed only after dd returns 0 | `e15-w.sh up deploy\|sts \| file \| down`; env `TOL` (tolerationSeconds on unreachable/not-ready, test pod only), `NODES` (default `lab-cpu-1,lab-cpu-3,lab-cpu-4`) | lab-srv-1 |
| `e15-follow.sh` | One `kubectl logs -f --timestamps` per writer pod UID into `<dir>/logs/<uid>.log` until `<dir>/STOP` exists | `e15-follow.sh <dir>` | lab-srv-1 |
| `e15-watch.sh` | About 1 sample/s until `<dir>/STOP`: node Ready + taints, pods, VolumeAttachments, Longhorn volume state / robustness, engine replica modes, replicas | `e15-watch.sh <dir> <node[,node]> <pv>` | lab-srv-1 |
| `e15-analyse.py` | Analyser for C3/C4/C5: every acked seq must be in the file once (an ack above the file's last seq counts as lost unless the pod's later lines cover it); timeline from `qm stop/start` epochs and watcher samples | `e15-analyse.py <case-dir> <chain-log> <case-id>` | dev machine (pulled bundle) |
| `dropin/10-wait-data-mounts.conf` | systemd drop-in `[Unit] RequiresMountsFor=/data /data-medisk` so `k3s-agent` starts only after both data disks are mounted; fstab keeps `nofail`. sha256 `9be48e4ef7f15deef0cb9740b5d77080ed2613af46ca794e8cd0e265b3dbf1a5` | installed at `/etc/systemd/system/k3s-agent.service.d/10-wait-data-mounts.conf` on lab-cpu-1..4 (VMs 620-623), then `systemctl daemon-reload`; k3s-agent not restarted | VMs 620-623 (kept after the run) |

## How to run
1. Push scripts: chains to pve-node1 `/root/e15/`, the `e15-*` helpers to lab-srv-1 and `e15-fio.sh` to lab-cpu-1 (`/root/push.sh`, one at a time); the doc checked sha256 prefixes on all machines.
2. Gate: local-lvm < 86.5 % (`quiet.sh`; prune + `fstrim` on 620-623 if needed), stop at 88 % (watcher).
3. r3 only: install the drop-in on 620-623 first (approval "Yes, add the drop-ins (Recommended)"), `daemon-reload`.
4. Start on pve-node1: `systemd-run --unit=e15chain bash /root/e15/e15chain.sh` (r1), `e15chain-r2.sh` (r2), `e15chain-r3.sh` (r3); env `CASES` selects cases.
5. Wait for the chain's restore line; if a chain hangs or a disk is unmounted, freeze it and finish with `e15r2-end.sh` / `e15r3-end.sh`.
6. Pull `/root/e15/<case>` dirs and chain logs to a dev machine, `e15-analyse.py <case-dir> <chain-log> <case-id>`, gitleaks, store tgz and analysis in the raw dir.
- Approvals (user's own words in the L-LAB session): r1 (2026-11-28) "Yes, run E-15 (Recommended)" (qm stop/start of 620/622/623, node tag, `e15-*` StorageClasses, namespace, disk-gate prune + trim) and "Yes, mount it (Recommended)" for the `/data-medisk` repair; r2 (2026-11-29) "Yes, run both (Recommended)" and "Mount it and continue", then "Finish c4ta, stop there (Recommended)" and a word to mount `/data` and restart six pods; r3 "Yes, add the drop-ins (Recommended)", "Yes, run both (Recommended)", "Mount it and continue" (not needed).

## Outputs and where results land
- pve-node1 `/root/e15/` (chain logs `e15-chain.log`, `e15r3-chain.log`, `lvm-watch.log`); lab-srv-1 `/root/e15/c*` case dirs (`watch.log`, `follow.log`, `logs/<uid>.log`, `w.log`, `read.txt`), `c2.csv`; lab-cpu-1 `/root/e15/c1` (fio JSON). Raw copies were deleted after bundling; the scripts stay in `/root/e15`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-15-longhorn-overhead-reattach.md`; raw `results/E-15-raw/`: `e15.tgz` + `e15-analysis.txt` + `f-e15-3-medisk-mount.txt` (r1), `e15r2.tgz` + `e15r2-c4ta-analysis.txt` + `e15r2-data-fix.txt` + `f-e15-3-r2-lab-cpu-1-journal.txt` (r2), `e15r3.tgz` + `e15r3-bootgate.txt` + `e15r3-c4tb-analysis.txt` + `e15r3-c5-analysis.txt` (r3).

## Cleanup and restore
- Chain EXIT trap: any of 620/622/623 not running is started, writers and watchers stopped, `e15-setup.sh down` (namespace `e15`, both `e15-*` StorageClasses, node tags `[]`, 0 Longhorn volumes), SILO count (0), `e14-check`, trim. Test data (PVCs, Longhorn volumes) deleted.
- Manual: `mount /data-medisk` on VM 620 (r1 01:36:02Z, r2 02:53:21Z); `e2fsck -p /dev/vdb` + `mount /data` on VM 620 and restart of hope-vault-2, hope-pg-2, hope-valkey-1, Prometheus, Grafana, Alertmanager (r2 03:15Z); VMs 622/623 started by hand at 05:07:08/10Z (r3).
- Kept: the four `k3s-agent` drop-ins. Lab prune + fstrim at the end (r1: 86.38 to 84.60 %).

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| r1 C1 | 2026-11-28 00:27-00:45 | FAIL | fdatasync p99 0.35-1.24x passes; 4 KiB IOPS 6-22 % of local (bar >= 33 %) |
| r1 C2 | 2026-11-28 00:45-00:50 | informational | Longhorn costs 6.1 / 12.7 % of XADD ops/s at `everysec` |
| r1 C3a, C3b | 2026-11-28 00:51, 00:59 | PASS x2 | 0 lost; stall 8.27 / 8.28 s; healthy 83 / 84 s after `qm start` |
| r1 C4a, C4b | 2026-11-28 01:07, 01:20 | FAIL x2 on time | reattach 426.8 / 423.3 s (bar 420 s), 0 lost; F-E15-1 |
| r2 C4t a | 2026-11-29 02:50 | PASS | 112.6 s, 0 lost; then F-E15-3 on both disks, C4t b and C5 not run |
| r3 C4t b | 2026-11-29 03:42 | PASS | 132.7 s, 0 lost; boot gate held 3 of 3 boots |
| r3 C5 | 2026-11-29 03:48-05:11 | FAIL | 24 acked writes lost (seqs 613-636, one zero-filled 4 KiB block); F-E15-2 |

## Known script bugs and deviations
- D-1 (r1): no host `iostat` on pve, per-step host load not captured; VM 411 quietness gated with `quiet.sh`. D-2: C2 has no p99.9 (valkey-benchmark CSV). D-3: bars applied before the orchestrator accepted them. D-4: the `/data-medisk` repair was not in the plan (user's word).
- D-5 (r2): C4t b and C5 not run ("Finish c4ta, stop there"). D-6: chain frozen (SIGSTOP) then killed (SIGKILL) instead of ending on its own; finished by `e15r2-end.sh`. D-7: the chain's SILO-pod check misparsed `kubectl get pod -o wide` when the restarts column holds "(... ago)"; fixed in `e15chain-r3.sh`. D-8: `/data` mount and pod restarts not in the plan.
- D-9 (r3): `( vmstop 622 ) & ( vmstop 623 ) & wait` also waited for the disk-watcher loop, so 622/623 stayed off about 78 min instead of 240 s; chain killed and C5 finished by `e15r3-end.sh`. Fix for re-use: `wait $pid1 $pid2`; not applied in `e15chain-r3.sh`. D-10: the analyser change described in doc §13.5 (`e15-analyse.py`).
- F-E15-3 (boot): the `nofail` data-disk mount was skipped after hard power-offs (fsck killed by SIGTERM); fixed on the lab by the drop-in, not by a script change.
