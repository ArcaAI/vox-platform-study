# E-6 — Valkey Sentinel failover with live sessions (Profile M, AC-4)

## Summary
- Tests Valkey primary loss on Profile M (3 Valkey + 3 Sentinel) under 240-300 live synthetic-STT sessions: pod kill, VM power-off, partition, rolling restart, and from r10 a VM stop with a slowed replica. Pass line: 0 acked frames lost, 0 `AUDIO_REPLAY_LOST`, Sentinel switch within 10 s.
- Verdict history: r3 FAIL (3 defects), r4 pod kill PASS / VM stop FAIL, r5 partition + rolling PASS, r6 VM stop PASS, r7-r8 FAIL (F-E6-11, F-E6-13), r9 PASS 3/3, r10 FAIL by design (F-E6-9 reproduced), r11 durability fixed but replay-lost 4/4, r12 3/4 replay-lost, r13 PASS 4/4.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-6-sentinel-failover-profile-m.md`.

## What it tests and the pass bars
- Setup (result doc section 2): Valkey 9.1.3 x3 + Sentinel x3 (quorum 2, `down-after-milliseconds 5000`, `failover-timeout` 60 000 then 20 000 from r4), `min-replicas-to-write 1`, AOF everysec, `audioDurabilityLevel=replica`; for E-6 only Valkey `limits.cpu 2`, `limits.memory` 3Gi (r1-r6) or 4Gi (r7+), `maxmemory` 1536mb (r1-r6) or 2048mb (r7+), io-threads 1; STT x3 synthetic (6Gi, trim 0), hope-api x3 (required anti-affinity), entitlement 600.
- Load: `e4-probe-e9.mjs` (r4+: `e4-probe-r4/r8/r9/r13.mjs`) on lab-load; 300 sessions x 110 s of `audio/synthetic-0.wav`, 450 ms stagger (240 sessions in r5-r6), failure at +115 s, hold 300 s. Throttle: the tenant allows 150 creates/min.
- AC-4: 0 acked frames missing on the new primary (`e6-verify.py`, split head / interior); Sentinel `+switch-master` <= 10 s (proposed T_fo), client writes back <= 15 s, resume p95 <= 60 s; later also: 0 `AUDIO_REPLAY_LOST`, durability `error` waits ended by +15 s, ticket refusals >= 15 s after the switch 0, idle sessions detected <= 26 s after their last inbound frame and resumed <= 35 s after the stop (r9), no split-brain writes.
- Case B (r10-r13): NetworkChaos `delay` 300 ms primary to hope-valkey-2 from about T-23 s and `replica-priority 10` on hope-valkey-2, so the trailing replica is promoted (`promoted-behind`); case A lags the loser (control).

## Files
Runs on pve-node1 unless stated; helpers called from every chain: `/root/gx.sh`, `/root/push.sh`, `/root/e2d-keyclean.sh`, `/root/e2d-silo-clean.sh`, `/root/quiet.sh`, `w7/silo-clean.sh`.
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e6chain.sh` | r1 chain: prep (trim /, /data on 620-623, gate local-lvm < 86.5 %, save HPAs and api affinity, flush closed synthetic sessions, Valkey ConfigMap 1536mb + cpu 2 / 3Gi, entitlement 600, trim 0, STT x3 6Gi, api 3/3 anti-affinity), cases via `e6-case.sh`, per-case cleanup, EXIT-trap restore; default 300 x 100 s, kill +45 s | cases podkill, vmstop, partition; calls `e6-case.sh`, `e2d-keyclean.sh`, `e2d-silo-clean.sh`, `quiet.sh` | pve-node1 |
| `e6chain-r2.sh` | resumes `e6chain.sh` after it was SIGKILLed with prep in place; checks prep, cleans r1's keys, stagger 450, 300 x 110 s, kill +115 s, hold 220 | as `e6chain.sh`; restore from `/root/e6-*.saved.json` | pve-node1 |
| `e6chain-r3.sh` | r2 with `PREV=r2`, hold 300 s, gzip+base64 probe read, verify head/interior split for vmstop | as r2 | pve-node1 |
| `e6chain-r4.sh` | r4 on api sha-603010dd, Sentinel failover-timeout 20 s, probe `e4-probe-r4.mjs`, cases podkill vmstop partition rolling | env PROBE, PROBE_ARGS, STAGGER via `e6-case.sh` | pve-node1 |
| `e6chain-r5.sh` | r5 = partition + rolling re-run, n 240; cluster GATE before/after each case; `BGREWRITEAOF` on all Valkey pods before the restore lowers memory; restore self-check | as r4 | pve-node1 |
| `e6chain-r6.sh` | r6 = VM stop re-run, n 240, gates, `aofheal` (move aside `appendonlydir` to `appendonlydir.bad-<UTC>` when a pod crash-loops on a bad AOF tail), saves Valkey logs | as r5 | pve-node1 |
| `e6chain-r7.sh` | r7 = three VM stops (VM 620) at r4's load, Valkey 2048mb / cpu 2 / 4Gi, temporary `replica-priority 0` to place the primary, offset watcher, `mount /data-medisk` check, disk gate prune + trim x3 | runs a, b, c; calls `e6-offsets.sh` | pve-node1 |
| `e6chain-r8.sh` | r8 = r7 on the F-E6-11 fix (api sha-b636e7fc), probe `e4-probe-r8.mjs`, api-digest gate, SILO cleanup after the restore | as r7 | pve-node1 |
| `e6chain-r9.sh` | r9 = r8 on the F-E6-13 fix (api sha-30e575fc, digest b771ee76745c), probe `e4-probe-r9.mjs` | as r8 | pve-node1 |
| `e6chain-r10.sh` | r10 = slowed replica: a1 (case A) then b1-b3 (case B, `LAG_PRIO=10`), NetworkChaos delay 300 ms | calls `e6-case.sh vmstop-lag` | pve-node1 |
| `e6chain-r11.sh` | r11 = r10 on the F-E6-9 fix (api sha-01d393aa, `WAITAOF 1 N`, digest 851e7d9e86d5) | as r10 | pve-node1 |
| `e6chain-r12.sh` | r12 = r11 on the F-E6-16 fix (api sha-6b534db1 = dev-2.3 a377a1748) | env `API12` (digest prefix `51a61dbb38fd`) | pve-node1 |
| `e6chain-r13.sh` | r13 = r12 with the 120 s client replay ring (probe `e4-probe-r13.mjs`, api unchanged) | env `API12` | pve-node1 |
| `e6-case.sh` | one case: record placement, resolve primary, start watcher, start probe on lab-load, fail the primary at +KILL_AT (podkill, vmstop, partition, rolling, vmstop-lag), verify while sessions hold, collect logs, delete chaos, cluster check | `e6-case.sh <run> <podkill\|vmstop\|partition\|rolling\|vmstop-lag> [n=300] [dur=100] [kill-at=45] [hold=150]`; env `PROBE` `PROBE_ARGS` `STAGGER` (450) `DOWN_S` (60) `PART_S` (60) `LAG_POD` (hope-valkey-2) `LAG_MS` (300) `LAG_AT` (85) `LAG_PRIO`; `/root/e6/lag_ms.override`; vmstop only on VMs 620/622/623 (never 621 = Traefik) | pve-node1 (drives lab-srv-1 and lab-load) |
| `e6-watch.sh` | watcher: every 1 s each Sentinel's primary and each Valkey pod's role, replicas, link, XADD counters and replication offsets; `/api/v1/health` every 5 s; `/health/ready` per api pod IP every 1 s | `e6-watch.sh <outfile> <seconds>` | lab-srv-1 (VM 610) |
| `e6-offsets.sh` | r7 100 ms replication-offset watcher (one long-lived exec per Valkey pod, plus `SENTINEL replicas` view every 0.5 s) until `<dir>/STOP` | `e6-offsets.sh <dir>` | lab-srv-1 (VM 610) |
| `e6-prim.sh` | prints `<primary pod> <node>` from the first Sentinel that answers | no args | lab-srv-1 (VM 610) |
| `e6-sentinel-apply-7cbe9a8.sh` | applies deployment 7cbe9a8 live: Sentinel `failover-timeout` 60000 to 20000 in ConfigMap `hope-valkey-sentinel-scripts` and rolls the Sentinel StatefulSet (checksum annotation) | no args | lab-srv-1 (VM 610) |
| `e6-verify.py` | verifier: per probe session reads the seqs in `stt:{id}:audio` on the current Sentinel primary and compares with the client's `maxAck`; splits head / interior; needs trim 0 | `e6-verify.py <probe.json> > verify.json` | lab-srv-1 (VM 610) |
| `e6-loki-query.py` | read-only Loki query through a `kubectl port-forward svc/loki`; modes `labels` and a LogQL range query | `e6-loki-query.py labels [l...]` or `e6-loki-query.py query <logql> <start> <end>` (jsonl on stdout); copy on the host as `/root/e6lq.py` | lab-srv-1 (VM 610) |
| `e6r7-offsets.py` | classifies each stop as `level` / `promoted-ahead` / `promoted-behind` from the Valkey logs and offset files (X, Y) | `e6r7-offsets.py <run-dir>` (with `offsets.tgz` extracted to `<run-dir>/off/`) | dev machine |
| `e6r8-idle.py` | idle-session analysis (sessions on the dead api pod): unanswered pings, 4504 detect, resume, priorOwner; reads raw closes and `sdkCloses` | `e6r8-idle.py <run-dir>...` | dev machine |
| `e6r9-score.py` | r9+ scoring: acked missing head/interior, `AUDIO_REPLAY_LOST`, close codes, 1013, claim failures, idle sessions against the 26 s / 35 s bars | `e6r9-score.py <run-dir>...` | dev machine |
| `e6r10-gap.py` | whether the acked loss fits the promoted-behind gap (bytes per XADD, gap frames, send time of lost frames) | `e6r10-gap.py <run-dir>...` | dev machine |
| `e6r11-acktl.sh` | ack timeline: Prometheus windows (30 s, stepped 15 s, T0-30 to T0+240) of acks by kind, durability unmet by reason, waits by outcome | `e6r11-acktl.sh <run-dir>...`; uses `/root/hope-prom.py` via `gx.sh 610` | pve-node1 |
| `e6r11-prom.sh` | Prometheus windows pre / lag / post and the `replicas_required` gauge per run into `<run-dir>/prom.txt` | `e6r11-prom.sh <run-dir>...` | pve-node1 |
| `e6r11-promsum.py` | summarises `prom.txt` per run | `e6r11-promsum.py <run>...` | dev machine |
| `e6r11-client.py` | client and gateway-log view of the ack stall (4504s, resumes, `AUDIO_REPLAY_LOST` against the delay start; WARN `Audio ack lag is high`) | `e6r11-client.py <run-dir>...` | dev machine |
| `e6r12-acktl-tab.py` | tabulates `e6r11-acktl.sh` output (tick/resume acks, unmet by reason, waits met/unmet) | `e6r12-acktl-tab.py <file>...` | dev machine |
| `e6r12-loki-sum.py` | Loki WARN lines (`Audio durability wait failed`, `Audio ack lag is high`) per run and pod, de-duplicated | reads `e6r12-<run>/events.log` and `loki-<run>.jsonl.gz` in the cwd; args: run names | dev machine |
| `e6r13-unacked.py` | peak unacked frames per session from the r13 probe's 1 s samples against the 1 500-frame ring | `e6r13-unacked.py <run-dir>...` | dev machine |

## How to run
Host copies under `/root/e6/` (and `/root/` for chains) on pve-node1; probes on lab-load `/opt/loadgen/`. Every run needed the user's own word in the L-LAB session (see Runs); recorded as "approval".
1. Push scripts to the host and the watcher/verifier to lab-srv-1: `/root/push.sh 610 /root/e6/<file> < <file>` (never two pushes at once; `push.sh` uses a fixed chunk path).
2. Probe install (r4+): build `w7/e4-probe/build.sh` bundle, copy to lab-load `/opt/loadgen/e4-probe-r<N>.mjs`, check sha256 and `node --check`. Approval: user via orchestrator.
3. Deploy the api build under test (r4, r8, r9, r11, r12): `w7/deploy-build.sh sha-<tag>` with KEEP = every other image; dry run first must resolve only `api`; digest gate in the chain. Approval: "Yes, deploy and run r<N> (Recommended)". VM 411 `fstrim -v /` when local-lvm is >= 86.5 % (approval "Yes, trim VM 411").
4. Pre-check: 1 session, 10 s audio, 40 s idle (pings and pongs, no close); the gauge `stt_gateway_audio_durability_replicas_required` must read 2.
5. Gate: local-lvm < 86.5 % (`pvesm status` on pve-node1); chain gates: all hope-v2 pods Ready, primary with 2 online replicas, 1 Sentinel view (r5+); stop at 88 %, at primary used_memory >= 80 % of maxmemory.
6. Start the chain as a systemd unit: for example `systemd-run --unit e6chain-r13 --setenv=API12=51a61dbb38fd /root/e6chain-r13.sh` (r13); r1-r9: `/root/e6chain*.sh`. Cases run in order and each calls `e6-case.sh`.
7. Wait for `E6-CASES-DONE` and the restore gate in the chain log (`/root/e6/e6r<N>-chain.log`).
8. Pull the run dirs (`/root/e6/<run>/`) as tgz, gitleaks, then `E-6-raw/e6r<N>.tgz`; run the scorers.
9. SILO cleanup after the restore again (late recordings from sessions closing during the restore).

## Outputs and where results land
- Host (pve-node1): `/root/e6/<run>/` (`events.log`, `watch.txt`, Sentinel and Valkey logs `valkey.log`, probe `probe.json`, `verify.json`, `chaos.yaml`, `api-trail.txt.gz`, `stt-trail.txt.gz`, `offsets.tgz` from r7, `prom.txt` from r11), chain logs `/root/e6/e6r<N>-chain.log`, `*-post.log`; saved state `/root/e6-*.saved.json`.
- hope-v2 result doc: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-6-sentinel-failover-profile-m.md`.
- hope-v2 raw: `results/E-6-raw/` — `e6.tgz` (r1-r3, with `e6-analyse.py`, `probe-errors.txt`, `vmstop-empty-stream-sessions.probe.json`), `e6r4.tgz` ... `e6r13.tgz` with `e6r<N>-analysis.txt` and the per-run scorer outputs (`e6r7-offsets.txt`, `e6r8-idle.txt`, `e6r9-score.txt`, `e6r10-gap.txt`, `e6r11-*.txt`, `e6r12-*.txt`, `e6r13-*.txt`).

## Cleanup and restore
- Chain EXIT trap restore: wait for primary used_memory < 400 MB; ConfigMap `maxmemory` back to 512mb; Valkey limits cpu 1 / 1Gi in one rollout (r5+: `BGREWRITEAOF` on all three first, then a self-check of limits and maxmemory); clear entitlement; trim 30; STT 4Gi with HPA 2/2; api HPA 1/1 with the saved affinity; `replica-priority` back to 100; trim /, /data.
- After each run: the run's closed synthetic sessions `UNLINK`ed (`e2d-keyclean.sh <window> --delete`) and its recordings removed from SILO (`e2d-silo-clean.sh`; fixed date prefix, see D-6); AOF compacted (r5+); NetworkChaos deleted (finalizers cleared by the script from r10).
- Kept for teardown: `appendonlydir.bad-*` directories on VM 620 /data (r4 `20261127T0014Z` about 1.5 GB, r7 `20261128T0326Z` about 0.43 GB, r13 `20261129T0107Z` and `T0144Z` 413 MB each); 3 old empty PodNetworkChaos records (hope-valkey-sentinel-1, -2, prometheus); `/root/e6lq.py` on lab-srv-1.
- Manual steps that needed the user's word: `appendonlydir` move-aside (r4 "Yes, move aside"; r6 "Yes, auto move-aside" covers later runs), `mount /data-medisk` on VM 623 (r6 "Yes, mount it"), VM 411 trims.

## Runs
Dates 2026-11-26 to 2026-11-29. Approvals are the user's own words in the L-LAB session.
| run | date (UTC) | verdict | note |
|---|---|---|---|
| r1 podkill | 2026-11-26 11:02-11:09 | INVALID | stagger 100 ms, 149 of 300 creates got 429; failover 122 s; approval "Yes, all of it" |
| r2 podkill | 2026-11-26 11:10-11:20 | INVALID | failover 125 s; verify NOT CAPTURED (3.5 MB probe file timed out the guest agent) |
| r3 podkill | 2026-11-26 (kill 11:23:38.6) | FAIL | switch +122.3 s; 553 head frames lost in 55 sessions; ticket-store client dead after failover |
| r3 vmstop | 2026-11-26 (qm stop 623 11:35:38.5) | FAIL | switch +7.5 s; 356 interior acked frames lost in 3 sessions; 14 audio streams expired |
| r3 partition | 2026-11-26 (chaos 11:46:44.2) | FAIL | switch +7.9 s; 2 658 acked frames lost in 35 sessions; approval "Yes, run case 3" |
| r4 podkill | 2026-11-26 (kill 14:26:11.9) | PASS | api sha-603010dd, failover-timeout 20 s; switch +42.3 s; 0 acked lost over 262 sessions |
| r4 vmstop | 2026-11-26 (qm stop 620 14:37:27.8) | FAIL | switch +7.6 s; 10 973 interior frames lost in 120 sessions; F-E6-7 (zero AOF tail, replica crash-loop 9.6 h) |
| r4 partition / rolling | 2026-11-26 15:06-15:55 | CONFOUNDED | valkey-1 crash-looping: no healthy replica; rolling never started; restore incomplete (F-E6-8 OOM at 1Gi) |
| r5 partition | 2026-11-27 (chaos 00:46:09.9) | PASS | n 240; switch +8.0 s; 0 acked lost (330 261); approval "Yes, re-run both" |
| r5 rolling | 2026-11-27 (rollout 00:56:07.9) | PASS | switch +63.8 s after the rollout began (preStop failover 1.2 s); 0 lost (330 272) |
| r6 vmstop | 2026-11-27 (qm stop 623 01:39:10.7) | PASS | n 240; switch +7.3 s; 0 lost (330 295); F-E6-10 (`/data-medisk` not mounted, mounted by hand); approval "Yes, re-run VM stop" |
| r7 a / b / c | 2026-11-28 (qm stop 620 02:41:15.8, 02:54:27.2, 03:30:41.5) | FAIL | all `level` stops; 6 idle sessions lost whole stream (F-E6-11) each run; F-E6-7 in b; attempt 1 (02:00-02:10) held at the disk gate; approval "Yes, run r7 (Recommended)" |
| r8 a / b / c | 2026-11-28 (05:11:09.4, 05:24:23.3, 05:37:25.7) | FAIL 2 of 3 | api sha-b636e7fc; F-E6-11 fix exercised (6/6/7 idle sessions detected 19.0-25.8 s); new interior loss 5 991 / 2 893 / 0 frames (F-E6-13) |
| r9 a / b / c | 2026-11-28 (07:42:11.9, 07:55:40.3, 08:08:56.9) | PASS 3/3 | api sha-30e575fc; 0 frames lost, 0 `AUDIO_REPLAY_LOST`; switch +7.5-8.7 s; 2 of 19 idle sessions resumed after 35 s (38.0, 42.7 s; F-E6-14) |
| r10 a1 / b1 / b2 / b3 | 2026-11-28 (10:06:43.7, 10:20:18.0, 10:33:39.1, 10:46:55.6) | FAIL by design | F-E6-9 supported: promoted-behind lost 6 621 / 53 893 / 21 601 frames; control a1 lost 0 |
| r11 a1 / b1 / b2 / b3 | 2026-11-28 (12:30:17.0, 12:43:58.8, 12:57:27.3, 13:11:16.0) | FAIL | api sha-01d393aa: 0 acked frames lost 4/4, but 137-165 sessions per run `AUDIO_REPLAY_LOST` (F-E6-16: no acks until the old primary rejoined) |
| r12 a1 / b1 / b2 / b3 | 2026-11-28 (15:31:32.8, 15:44:01.9, 15:57:23.1, 16:10:33.2) | FAIL 3 of 4 | api sha-6b534db1: 0 frames lost 4/4; `AUDIO_REPLAY_LOST` in 1 / 2 / 0 / 1 sessions (F-E6-18, 60 s ring margin) |
| r13 a1 / b1 / b2 / b3 | 2026-11-29 (00:35:50.9, 01:12:17.3, 01:48:29.6, 02:01:49.7) | PASS 4/4 | 120 s ring: 0 frames lost, 0 `AUDIO_REPLAY_LOST`; peak unacked max 668-788 frames (<= 53 % of the ring); F-E6-7 in a1 and b1 |

## Known script bugs and deviations
- D-1: r1 used STAGGER 100 ms and hit the tenant throttle (429 on 149 of 300 creates); default is now 450. Chains r1 and r2 were SIGKILLed with no restore trap to keep prep in place.
- D-2: r2 verify NOT CAPTURED (probe.json 3.5 MB timed out the guest agent). Fixed in `e6-case.sh` by a gzip+base64 read (r3).
- D-3: r3 podkill numbers are not split head/interior (the split was added before vmstop); 553 missing frames are all at the head by inspection.
- D-4: the kill time is +117 to +121 s, not +115 s (primary lookup and chaos apply take 2-6 s).
- D-5: r4's cluster check after vmstop was logged but not a gate, so partition and rolling ran with `notready=1`; r4's restore reported "restore done" while valkey-0/2 stayed at cpu 2 / 3Gi for about 8 h. Fixed in `e6chain-r5.sh` (gates, restore self-check, `BGREWRITEAOF` before lowering memory).
- D-6: the chain's recordings step deleted the fixed prefix `2026/11/26/`, so r5 and r6 deleted nothing and the objects (r5 3 770, r6 1 273 + 280 hope-audio) were removed by hand afterwards under the standing per-run rule; r7 recordings written during the restore (44 objects) needed a second cleanup. Not fixed in the script (cleanup repeated after the restore from r8).
- D-7: r5 attempt 1 stopped at the start gate (placed after the api affinity patch saw a rolling pod); gate moved before the patches, retried up to 30 x 10 s.
- D-8: r6 watcher offsets NOT CAPTURED (only the host's `e6-watch.sh` copy was updated, not lab-srv-1's); updated 02:33Z.
- D-9: r7 attempt 1 held at the disk gate (local-lvm 86.55 %); the gate became prune + trim with 3 tries (539b12a).
- D-10: `e6r7-offsets.py` first version took Y from the wrong replica and read older psync lines; fixed during r7 analysis and all three runs re-analysed.
- D-11: `e6r8-idle.py` first version read raw closes only and scored 0 idle sessions on the dead pod (F-E6-12, withdrawn); fixed to merge `sdkCloses` (result doc section 15.9).
- D-12: r8 probe rebuilt a second time (sha 40703e11 to 4829aa63) to record pings and pongs.
- D-13: r10 a1's NetworkChaos did not finish deleting after the stop (finalizer); cleared by hand at 10:08:58Z, 4 s before `qm start`, then by the script from b1. The `lag_ms.override` hook was never used.
- D-14: r10 a1 first verify read a corrupted probe copy (a side `push.sh` overwrote the fixed chunk path); re-run from the intact local snapshot. The estimate of replication rate in the plan (1.7 MB/s) was about 6x low (10.7 MB/s), so lag was 33-203 MB.
- D-15: r11 first data pull produced a broken tarball (Prometheus script status lines on the same stdout); pulled again. 15 s `increase` windows return nothing at a 15 s scrape, so 30 s windows stepped by 15 s are used.
- D-16: r11 and r12 gateway logs of lab-cpu-2 pods never reached Loki (F-E6-19); kubelet log rotation cut r12 b2's trail at T+22 s; b2's lab-cpu-2 durability lines NOT CAPTURED.
- D-17: r13 a1 and b1 each took about 36 min (F-E6-7 wait for the cluster check, then `aofheal` move-aside); not a script bug.
- D-18: durability `seconds_count` NOT CAPTURED (empty from Prometheus) in r4-r7; r6 probe errors logged as `[object Object]`.
- D-19: r12 pipeline: `lab-image-sync` 36420 and `scan-gitleaks` 36419 on pipeline 1797 were not started by the lab session (same digest, no effect).
- D-20: close code 4504 meaning was not established at e8ca4e26 (later shown to be the SDK ack-stall / ping local close).
