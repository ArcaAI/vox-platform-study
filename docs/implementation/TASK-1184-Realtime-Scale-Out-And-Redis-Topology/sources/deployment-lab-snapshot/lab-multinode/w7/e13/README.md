# E-13 — Valkey Cluster readiness (OD-6), runs r1 to r10

## Summary
- Tests whether the platform runs on a Valkey Cluster (3 primaries, replicas) under live STT load: client switch, pod kill, live reshard, then real failover (VM stop, network partition) over ten runs on 2026-11-27 and 2026-11-29.
- Final verdict: r10 on the F-E13-16 fix, api sha-23032849: api fix holds; partition PASS; VM stop misses one bar by about 5 s (shard that lost a replica went about 65 s without acks). 0 acked frames lost while held in every valid run.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-13-valkey-cluster-readiness.md`; raw `.../results/E-13-raw/`.

## What it tests and the pass bars
- AC-4 on the Cluster: 100 live synthetic STT sessions, acked frames verified through the Cluster (`e13-verify.py`) while sessions hold; lost acked frames must be 0.
- Per bring-up bar (r5, orchestrator): 0 x "binding store unavailable", 0 x "Stream session store is unavailable" (503), all handshakes succeed, 0 acked lost.
- r6 to r10 bars (orchestrator): acks resume after the failover with no api restart, 0 split-brain acked writes, failover time, no give-ups beyond the doc's limits. The exact numeric bars per run are in the doc: §16.4 (r6), §19.3 (r7), §21.4 (r8), §23.6 (r9), §25.3 (r10). The r10 VM-stop bar missed is a ~5 s overrun of the shard-recovery time (doc §26).
- Cluster under test: `valkey/valkey:9.1.3`, `cluster-node-timeout 5000`, `min-replicas-to-write 1`, AOF everysec; r1-r8 3 primaries + 3 replicas (6 pods), r9-r10 3 primaries x 2 replicas (9 pods, `aof-repair.sh`).

## Files
Chains and cases run on pve-node1 and drive lab-srv-1 (VM 610) through `/root/gx.sh`; everything is under `/root/e13/` on pve-node1 and lab-srv-1. Shared helpers called: `/root/gx.sh`, `/root/push.sh`, `/root/quiet.sh`, `/root/lab-settings.sh`, `/root/e14/e14-check.sh`, `w7/e10/e10-setting.py` (as `/root/e10-setting.py`), `w7/deploy-build.sh` (run as units `e13deploy*`, `e13r7-deploy`, `e13r10-deploy`, not by the chains), the load probe `e4-probe-r4.mjs` / `e4-probe-r13.mjs` on lab-load, `valkey-cluster/valkey-cluster.yaml` (pushed as `/root/e13/valkey-cluster.yaml`, not in this folder).

| File | Purpose | Inputs / args / env vars | Runs on |
|---|---|---|---|
| `e13chain.sh` | r1 chain: settings (`stt.batch.engine` temporal, `audioTrimIntervalS` 0), Cluster up, client switch, cases (control, podkill x5 planned, reshard), restore on EXIT | env `NSESS` (100); calls `e13-updown.sh`, `e13-case.sh`, `e13-keyclean.sh`, `e13-silo-clean.sh`; gate local-lvm < 86.5 %, stop 88 % | pve-node1 (unit `e13chain`) |
| `e13chain-r2.sh` | r2: reproduction on another shard (`e13-5-podkill` idx 1) and live reshard (`e13-6-reshard` 1 000 slots idx 2 to 0), api restart after each case, restore | env `NSESS`; `SWITCHED=1` (Cluster and switch from r1 stay) | pve-node1 (unit `e13chain2`) |
| `e13chain-r3.sh` | r3: re-test of the F-E13-5 fix (control, podkill idx 0, idx 1, no api restart) | env `NSESS`; run dirs `/root/e13/e13r3-<n>-<case>` | pve-node1 |
| `e13chain-r4.sh` | r4: the valid F-E13-5 re-test on api sha-af34805e (podkill idx 0 then idx 1, same api process), then restore | env `NSESS` | pve-node1 |
| `e13chain-r5.sh` | r5: F-E13-8 re-test, bring-up race x3 (fresh Cluster, all 10 clients restarted at once, control n20 x 30 s), then control n20 x 60 s and podkill n100 on the same api process; per-pod api log followers (units `e13apilog-<pod>`) | env `ITER` (3), `START` (1; resume numbering); disk gate retries prune + fstrim 3 x 90 s | pve-node1 |
| `e13chain-r6.sh` | r6: real failover, VM stop x1 then partition x1 on one api process, probe `e4-probe-r13.mjs` | api sha-6b534db1, no build; EXIT trap restores | pve-node1 (unit `e13chain-r6`) |
| `e13chain-r6b.sh` | r6b: r6 continued after the 05:31Z freeze on the same Cluster and api process, VM-stop victim excludes PG-primary / Vault-leader / CNPG-operator nodes (victim lab-cpu-4) | no setup | pve-node1 |
| `e13chain-r6c.sh` | r6c: the partition case on a fresh Cluster; adds the F-E13-13 sampler `e13-xlen.sh` | case `e13r6c-partition` | pve-node1 |
| `e13chain-r7.sh` | r7: r6 cases on the F-E13-11 fix (api sha-be0f4f6b): partition, then VM stop (skipped if no eligible victim); `EARLY_S=40` | env `API12` (first 12 hex of the api digest; chain stops if the api differs), `P7`, `V` | pve-node1 (unit `e13chain-r7`) |
| `e13chain-r8.sh` | r8: VM stop with the layout arranged by `e13-arrange.py`; `EARLY_S=40` | env `API12`, `P7` | pve-node1 |
| `e13chain-r9.sh` | r9: fixed 9-pod Cluster (3 x 2 replicas, AOF repair): `e13-arrange9.py`, case a VM stop then case b partition, `EARLY_S=40`, `END_VERIFY=1` | env `API12`, `V`; SPREAD check and gate (9/9 ready, 3 masters, 6 replicas) before each case | pve-node1 (unit `e13chain-r9`) |
| `e13chain-r10.sh` | r10: r9 again on the F-E13-16 fix (api sha-23032849) with an api/STT-free VM-stop victim and `e13-apiwatch.sh` | env `API12`, `AVOID_APP_NODES` (1 for the arranger), `V` | pve-node1 (unit `e13chain-r10`) |
| `e13-case.sh` | One case for r1-r5: N sessions through hope-api on the Cluster, fault at +KAT, verify | `e13-case.sh <run> <podkill\|reshard\|none> [n=100] [dur=200] [kill-at=90] [hold=120]`; env `VICTIM` (0), `SLOTS` (1000), `STAGGER` (450) | pve-node1 |
| `e13-case-r6.sh` | Case for r6: adds `vmstop` (`qm stop` the victim's VM, `qm start` after `DOWN_S`, boot gate) and `partition` (NetworkChaos both ways for `PART_S`, finalizers forced); records CLUSTER SLOTS / `myself` before and after, acktl.txt | usage as above plus `vmstop\|partition`; env `DOWN_S` (240), `PART_S` (60), `VICTIM_POD`, `PROBE` (`e4-probe-r4.mjs`) | pve-node1 |
| `e13-case-r7.sh` | r6 case plus an early verifier pass `EARLY_S` s after the fault | adds env `EARLY_S` | pve-node1 |
| `e13-case-r9.sh` | r7 case for a 9-pod Cluster; failover = any replica of the victim becomes master; optional verifier pass after the sessions end | adds env `END_VERIFY` (0), `MEDISK_FIX` (0) | pve-node1 |
| `e13-updown.sh` | Targeted apply of the Cluster (not `-k hope-m-valkey-cluster`), ConfigMap switch to `REDIS_MODE=cluster` with seeds, client rollout (not vLLM, not `hope-stt-worker`); `down` restores the saved ConfigMap, restarts clients, deletes Cluster objects and PVCs | `e13-updown.sh up\|down\|show`; env `NP` (9 pods), `KEEP_CLUSTER` (0); saved copy `/root/e13/platform-cm.saved.json` | lab-srv-1 |
| `e13-arrange.py` | r8: role changes only (CLUSTER FAILOVER / REPLICATE) so one eligible node holds primary P and the only replica R of another shard; exit 3 = no eligible node, 4 = failed | none; prints layout-before, actions, layout-after, `TARGET` | lab-srv-1 |
| `e13-arrange9.py` | r9: arrange 9-pod Cluster for SPREAD (no node holds two pods of one shard) and TARGET (eligible node with a primary + another shard's replica) | `[AVOID_APP_NODES=1] e13-arrange9.py [--check]` | lab-srv-1 |
| `e13-verify.py` | Verifier for AC-4 on the Cluster: per session, seqs present in `stt:{id}:audio` read through `valkey-cli -c`; needs trim off | `e13-verify.py <probe.json> > verify.json` | lab-srv-1 |
| `e13-watch.sh` | Per-second watcher: each Cluster pod role / state / XADD counters, CLUSTER NODES every 2 s, api readiness each second | `e13-watch.sh <outfile> <seconds>` | lab-srv-1 |
| `e13-apiwatch.sh` | r10: every 5 s api Ready, restart count, "Command timed out" / "Redis is unreachable" counts (F-E13-16 bars) | `e13-apiwatch.sh <out> <seconds>` | lab-srv-1 |
| `e13-xlen.sh` | r6c on: every 15 s per pod the `stt:{*}:audio` key count, summed XLEN, used_memory, call counts of xtrim/xdel/del/unlink/expire/pexpire (F-E13-13) | `e13-xlen.sh <out> <seconds>` | lab-srv-1 |
| `e13-keyclean.sh` | Wrapper that delegates to `e13-keyclean.py` (r1 version piped `valkey-cli -c` and deleted nothing, D-2) | window ranges; `--delete` | lab-srv-1 |
| `e13-keyclean.py` | Delete test keys of closed synthetic sessions on the Cluster, routing each command to the slot owner | `e13-keyclean.py <start>-<end>[,...] [--delete]` | lab-srv-1 |
| `e13-silo-clean.sh` | Delete that day's recordings (`hope-recordings-arcaai`, `hope-audio`) | env `DAY` (today UTC), `SHOW=1` lists only | lab-srv-1 |
| `e13-analyse.py` | Summarise run dirs | `e13-analyse.py <run-dir> ...` | dev machine (dirs copied from `/root/e13/`) |

## How to run
Pattern shared by all runs; the per-run approvals are the user's own words in the L-LAB session (from LAB-DRIFT.log).
1. Push the scripts to `/root/e13/` on pve-node1 and lab-srv-1 (`/root/push.sh`, one at a time); push `valkey-cluster.yaml` for `e13-updown.sh`.
2. Gate: local-lvm < 86.5 % (`pvesm status`; lab prune + `fstrim` on 620-623, VM 411 `fstrim -v /` when needed), stop at 88 %.
3. If a new api build is needed: `deploy-build.sh` as a systemd unit (KEEP = every other image). For r7 onward set `API12` to the first 12 hex of the digest.
4. Start the chain on pve-node1, e.g. `systemd-run --unit=e13chain-r10 bash /root/e13/e13chain-r10.sh`.
5. Wait for the chain log's restore line; the EXIT trap restores Sentinel, settings and deletes the Cluster.
6. Pull `/root/e13/` run dirs, `e13-analyse.py`, gitleaks, add the tgz and analysis to the raw dir.
- Approvals by run (user's own words): r1-r2 "Yes, run E-13"; r3-r4 "Yes, re-test the fix"; r5 "Yes, trim and re-test"; r6 "Yes, run E-13 r6 (Recommended)" + "Yes, if needed (Recommended)" (VM 411 trim) and "Use lab-cpu-4 instead (Recommended)" for r6b; r6c "Write up, then re-run"; r7 "Yes, run r7 (Recommended)"; r8 "Yes, run r8 (Recommended)", "Yes, one retry (Recommended)", and "Mount it and continue (Recommended)" for the manual mount; r9 "Yes, change and run r9 (Recommended)", "Yes, before r9 (Recommended)", "Yes, if fsck was clean (Recommended)"; r10 "Yes, deploy and run r10 (Recommended)", "Yes, temporary patch (Recommended)", "Yes, if needed (Recommended)". VM 411 trims #2 (before the api+stt build) and #3 each needed "Yes, trim VM 411".

## Outputs and where results land
- pve-node1: `/root/e13/<run>/` (events, failover, probe, verify, watch, metrics, Valkey / api / stt logs), `/root/e13/e13*-chain.log`; lab-srv-1 `/root/e13/` (watchers, `apilogs/`).
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-13-valkey-cluster-readiness.md`; raw `results/E-13-raw/`: `e13.tgz` (r1+r2), `e13r3.tgz` (r3+r4), `e13r5.tgz`, `e13r6.tgz`, `e13r6c.tgz`, `e13r7.tgz`, `e13r8.tgz`, `e13r9.tgz`, `e13r10.tgz`, each with a matching `*-analysis.txt`; r9 also `e13r9-aoftest.log`.

## Cleanup and restore
- EXIT trap of every chain: NetworkChaos removed, VMs running, `e13-updown.sh down` (ConfigMap back to Sentinel with the 3 seeds, 10 clients restarted, Cluster Job/StatefulSet/PDB/Service/ConfigMap and PVCs deleted), `stt.batch.engine` back to dramatiq and `audioTrimIntervalS` back to 30, test keys (`e13-keyclean`) and recordings (`e13-silo-clean`) deleted, `e14-check.sh`, prune + trim.
- Manual: Chaos Mesh finalizers forced/cleared during partitions (as in E-6 r10); empty PodNetworkChaos records kept for teardown; r8 mount of `/data-medisk` and k3s-agent start by hand after a VM stop (F-E15-3).

## Runs
| Run | Date (UTC) | Verdict | Note |
|---|---|---|---|
| r1 | 2026-11-27 11:25-11:55 | FAIL (F-E13-5) | control PASS (0 of 250 115 lost); podkill stalled every ack on the pod until api restart; stopped at e13-3 |
| r2 | 2026-11-27 12:00-12:23 | podkill FAIL (F-E13-5 reproduced), reshard PASS | 1 000 slots in 22.3 s, clean |
| r3 | 2026-11-27 13:04-13:35 | INVALID (F-E13-8) | api pod started during the switch never reached the store |
| r4 | 2026-11-27 13:42-14:03 | PASS | F-E13-5 fix (sha-af34805e): two kills 250 115 / 250 112 acked, 0 lost |
| r5 | 2026-11-27 14:47-15:46 | PASS | F-E13-8 fix (sha-afd5c5b0): 3 bring-ups, 0 x 503, 20/20 handshakes; kill regression 250 108, 0 lost |
| r6 (r6b) | 2026-11-29 05:24-06:20 | VM stop FAIL; partition not run | acks stopped on all shards (F-E13-11); AOF crash loop (F-E13-12) |
| r6c | 2026-11-29 06:37-07:01 | PASS (partition) | failover 18.4 s, 0 of 214 171 lost, 25 sessions gave up |
| r7 | 2026-11-29 08:16-08:45 | PASS (partition); VM stop skipped | F-E13-11 fix sha-be0f4f6b; failover 18.4 s |
| r8 | 2026-11-29 08:54-09:47 | FAIL on the bar; 0 acked lost while held | F-E13-14 and F-E13-12 |
| r9 | 2026-11-29 10:03-11:21 | FAIL (api Redis client, F-E13-16) | Valkey level holds: failover 12.2 s, 0 NOREPLICAS, AOF repair 904 bytes |
| r10 | 2026-11-29 12:30-13:14 | partition PASS; VM stop misses one bar by about 5 s | F-E13-16 fix sha-23032849: api timeouts stop 12.9-13.8 s after failover |

## Known script bugs and deviations
- D-1 (r1): the verifier piped through `valkey-cli -c` misread streams as empty; replaced by the Cluster-aware `e13-verify.py`. Fixed.
- D-2 (r1): `e13-keyclean.sh` r1 deleted nothing; now delegates to `e13-keyclean.py`. Fixed.
- D-3 (r1): the e13-2 case loop waited about 11 min for a promotion that never came; loop now ends on "no-failover". Fixed.
- D-4 (r1): podkill x5 planned, 2 ran; e13-3 stopped by the operator once F-E13-5 was clear.
- D-5 (r1): first two deploy attempts did not run (script not executable; a proxmox-mcp-plus container restart); then a detached unit.
- D-6 (r1): the watcher's CLUSTER NODES lines were not written; not fixed in r1 (`e13-watch.sh` header now documents them).
- R-1 (r3/r4): r3 invalid (F-E13-8); r4 re-ran the two kills on one api process. R-2/R-4/R-5 (r4/r5): local-lvm passed 86.5 % after image pulls and Cluster up/down cycles; a prune + fstrim each time; r5 gate now retries 3 x 90 s.
- D-8 (r6): chain frozen at 05:31Z (aborted `e13r6-1-vmstop`, no fault); killed and continued as r6b. D-9: a bare `wait` in the case script was replaced by a wait on the VM only. D-10 (r6b): `log()` commented out by a `#` on line 12, so log lines were lost; fixed in r6c. D-11: the victim node also held another shard's only replica. D-12: aborted run's keys not deleted (window end read from a ` done$` line); fixed in r6c.
- D-13 (r7/r8): early verifier took a pod with an incomplete slot map; the verifier must use a full-map view. D-14 (r9 try 0): `e13-arrange9.py` call hit `$2` unbound under `set -u`, its EXIT trap ran the full restore, no case ran; fixed for try 1. D-15 (r9): victim node also ran an STT pod; resolved in r10 by `AVOID_APP_NODES=1`. D-16 (r10): the partition switch detector in `e13-case-r9.sh` read the isolated victim's own stale view and logged NO-SWITCH; detection only; fix described in the doc, not recorded as applied.
- r8: chain frozen 09:26:54-09:28:51Z for the manual `/data-medisk` mount; final verifier at T+710 s is not used as a loss count.
- The "met waits" Prometheus query returns 0 in all runs (probably a wrong label); recovery is shown by unmet counters and 0 unacked.
