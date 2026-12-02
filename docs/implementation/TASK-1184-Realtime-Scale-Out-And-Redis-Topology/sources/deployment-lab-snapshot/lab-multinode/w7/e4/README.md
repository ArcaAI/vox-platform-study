# E-4 — Redis kill and restart with live sessions (Profile S)

## Summary
- Tests AC-3 (0 acked audio frames lost) and resume liveness when the single Redis (`hope-redis-0`, valkey, AOF `everysec`, durability level `local`) is killed or restarted under live realtime STT sessions.
- Verdict: original run (2026-11-21) FAIL (2 640 and 7 833 acked frames lost, SDK/gateway resume race); after the W2 fixes AC-3 PASS in all 4 final runs on build 1756 (0 of ~112 530 acked lost, 30/30 sessions resumed after every kill, 2026-11-22). Open: 1013 reconnect churn and same-seq duplicate finals.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-4-redis-kill-profile-s.md`.
- `e4-run.sh` is a shared driver reused by later experiments (W8 acceptance, E-5, E-6, E-11, E-18 …); only E-4 is documented here. The probe client lives in `../e4-probe/` (README there).

## What it tests and the pass bars
- AC-3: `acked_missing` must be 0 (frames in `1..maxAck` of each session with no entry in the Redis stream `stt:{sid}:audio`). Acks are cumulative.
- Resume liveness: every session resumes after every kill (final: 30/30 per kill).
- Validity (OD-W7-6): etcd WAL fsync p99 below the 50 ms re-run line (> 10 ms flagged; measured 10-13.9 ms), no leader changes.
- Kill modes: `kill9` = `pkill -9 -x valkey-server` from the node (container restarts in place; crash-loop back-off 10/20/40/80 s), `force` = `kubectl delete pod --grace-period=0 --force` (new pod, new IP), `graceful` = `kubectl delete pod`.
- Clients: `naive` (sends as soon as `sendPcm16` accepts) and `gated` (nothing sent between reconnect and `resumed`); old SDK = vox-node @ 5138a9af8 (`e4-probe.mjs`), W2d SDK = vox-node @ bdc8e55d7 (`e4-probe-w2d.mjs`).

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e4-run.sh` | One run: `quiet.sh` local-lvm gate (exit 3 at ≥ 88 %), starts the probe on lab-load as unit `e4probe-<run>`, performs the kills (redis kill9/force/graceful; also `KILL_TARGET=stt|gateway|node|rollout` added by later experiments), waits for PING after each, then verify, etcd control, `pvesm status`, `resources-export.sh` | `usage: e4-run.sh <run> <kill9\|force\|graceful> [n=50] [duration-s=600] [kills=5] [first-at=90] [every=120]`; env `KILL_TARGET` (default redis), `AGENT` (default `realtime-transcription-en`), `AUDIO` (default `audio/synthetic-0.wav`), `PROBE` (default `e4-probe.mjs`), `PROBE_ARGS`, `HOLD` (probe hold, default 420 s), `DOWN_S`, `NODE_VMID`, `NODE_FALLBACK`, `ROLLOUT_DEPLOY`. Calls `/root/quiet.sh`, `/root/gx.sh`, `/root/push.sh`, `/root/hope-prom.py`, `/root/e4-verify.py` (= `e4-probe/verify.py`), `/root/etcd-control.sh`, `/root/resources-export.sh`. Secrets: `/root/lab-secrets/loadgen.env` on lab-load (path only) | pve-node1 as root; drives lab-srv-1 (610), lab-load (630), the node VM via gx.sh |
| `e4-final.sh` | The final E-4 on build 1756: for each run sets SYSTEM `stt.streaming.audioTrimIntervalS` 0 and restarts STT (gated on the gateway serving 0 and STT's own `applied` log line), quiet gate, waits for Redis < 200 MB, captures setup/idle/Redis snapshots and a sampler, calls `e4-run.sh`, saves gateway/STT logs, calls `e4-resume-report.py`, restores trim 30 | `usage: e4-final.sh [runs...]` (default `old-x1 w2d-x1 old-x5 w2d-x5`); fixed N=30, DUR=300, HOLD=300, agent `lab-realtime-transcription-vllm`, `speech/speech-0.wav`; runs old-x1/w2d-x1 = kill9 ×1 at +60 s; old-x5/w2d-x5 = force ×5 at +30 s then every 60 s. Calls `/root/w8-setup.sh`, `/root/w8-idle.sh`, `/root/w8-sampler.sh` (on 611), `/root/e4-resume-report.py` | pve-node1 as root |
| `e4chain8.sh` | W2d re-run chain: after chain6 prints CHAIN-DONE, three runs (old SDK kill9 ×1, "W2d SDK" kill9 ×1, "W2d SDK" kill9 ×5), each with clean, fresh Redis, 2-session preflight (fails on any 4401), post gateway counts | no args; reads `/root/e4-chain6.log`; calls `/root/e4prep7.sh`, `e4clean.sh`, `e4apirestart.sh`, `e4post.sh`, `e4restore2.sh`, `e4freshredis.sh`: not in this folder (not recorded) | pve-node1 |
| `freshredis.sh` | Pushed as `/root/e4freshredis.sh`: if `hope-redis-0` has restartCount ≠ 0, deletes the pod, waits for PING, prints restartCount (so every kill9 run starts with no crash-loop back-off) | no args; `KUBECONFIG=/etc/rancher/k3s/k3s.yaml` | lab-srv-1 (610) |
| `e4-resume-report.py` | Per kill: sessions resumed after Redis answered PING and p50/p95 of that delay; closes by code; gateway sheds by reason; AC-3 totals from `verify.err` | `usage: e4-resume-report.py <run-dir> [...]` (needs `events.log`, `probe.json`, `verify.err`; optional `api-resume-trail.jsonl.gz`) | pve-node1 or dev machine |

Verifier: `../e4-probe/verify.py` (E-4 uses it as `/root/e4-verify.py`).

## How to run
1. Preconditions (set once, result doc §3/§8.1): `audioDurabilityLevel=local`, `appendfsync everysec`, `stt.streaming.maxConcurrent=300`, `hope-api` HPA pinned 1/1, STT trimming OFF (original: env `STREAMING_AUDIO_TRIM_INTERVAL_S__MOVED_TO_CONTROL_PLANE=0` on `hope-stt`; W2d onward: SYSTEM `stt.streaming.audioTrimIntervalS=0`). Approval: not recorded as a separate step; E-4 followed E-3.
2. Push probe bundles to lab-load `/opt/loadgen/` (`../e4-probe/build.sh`), scripts to pve-node1 `/root/`, `freshredis.sh` to lab-srv-1 as `/root/e4freshredis.sh`.
3. Gate: `local-lvm` below 86.5 % (`e4-run.sh` stops itself at ≥ 88 %).
4. Original runs (result doc §3: `HOLD=240`, 50 sessions × 200 s, 5 kills; exact per-run command lines not recorded): `HOLD=240 /root/e4-run.sh <run> <kill9|force|graceful> 50 200 5 <first> <every>`; the gated client is the probe's `--client gated` option (passed via `PROBE_ARGS`); W2d re-run: `PROBE=… HOLD=240 /root/e4-run.sh <name> kill9 50 200 <kills> 30 30` through `e4chain8.sh`.
5. Final: `/root/e4-final.sh` (all four) or `/root/e4-final.sh old-x1`.
6. Between runs: UNLINK the closed sessions' audio streams (synthetic data, TTL ~1 h) or Redis hits `maxmemory`; restart `hope-api` and run a 2-session preflight.
7. Pull `/root/e4/<run>/` to a dev machine, gitleaks, store under `E-4-raw/`.

## Outputs and where results land
- Host: pve-node1 `/root/e4/<run>/{events.log,probe.json,probe-pre.json,verify.json,verify.err,probe-out.txt,etcd.txt,local-lvm.txt,resources/}`; final adds `setup.txt, idle-baseline.txt, redis-before.txt, redis-after.txt, latency-latest.txt, sampler.log, resume-report.md`; lab-load `/opt/loadgen/results/e4-<run>/`; lab-srv-1 `/root/w8-logs/e4f-<run>/` (gateway and STT logs).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-4-redis-kill-profile-s.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-4-raw/` (per-run folders, `final-b1756/`, `repro-cache-giveup/`, `resources/`).

## Cleanup and restore
- `e4-run.sh` has no trap. `e4-final.sh` restores trim to 30 at its end (`trim 30`, only on normal completion; `set -e` can skip it).
- Lab state after the original E-4 (restored 2026-11-21 ~06:45 UTC): STT trim env removed, `rateLimit.maxRequests` back to 150 (version 3), `hope-api` HPA back to 1-3 and gateway restarted, 2-session smoke 189 sent / 188 acked. Kept: `audioDurabilityLevel=local`, `stt.streaming.maxConcurrent=300`, `appendfsync everysec`; apt timers disabled on lab VMs 610-630.
- After the final runs: `latency-monitor-threshold` restored to 10 ms at 10:20 UTC 2026-11-22 (it reverts to 0 on Redis restart).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| force-trim-on | 2026-11-21 | INVALID | force, naive, 50×200, 5 kills; trimming still on (86 379 "missing" were trimmed) |
| kill9 | 2026-11-21 | FAIL | kill9 naive 50×200, 5 kills: 2 640 / 37 765 acked lost, 50/50 sessions |
| graceful | 2026-11-21 | INVALID | all refused 4401 (gateway cache client dead) |
| kill9-gated | 2026-11-21 | PASS (AC-3), partial | gated, 2 kills: 0 / 19 026 acked lost; cache client gave up at kill 1 |
| graceful-naive | 2026-11-21 | INVALID | all refused 4401 |
| force-naive | 2026-11-21 | FAIL | 7 833 / 69 518 acked lost, 50/50; probe killed 22 s after kill 5 by unattended-upgrade |
| force-gated | 2026-11-21 | PASS (AC-3), partial | 0 / 17 869; every resume refused (refresh-ticket 429) |
| g50 | 2026-11-21 | PASS (AC-3) | force gated 50×60, 1 kill: 0 / 20 510, 133 resumes |
| gdbg | 2026-11-21 | PASS (AC-3) | force gated 3×60, 1 kill: 0 / 2 253 |
| w2d-kill9 | 2026-11-21 09:15-10:30 | PASS (AC-3) | old SDK, 5 kills: 0 / 38 023; resumed 50/0/0/0/0 |
| w2d-force | 2026-11-21 | PASS (AC-3) | old SDK `--max-resume 600`, 5 kills: 0 / 73 441; resumed 50/49/49/0/0 |
| w2d-oldsdk-kill9x1 | 2026-11-21 | PASS (AC-3), liveness FAIL | 0 / 19 750; 0 of 50 resumed (92 × 4401, ticket race) |
| w2d-sdk-kill9x1 | 2026-11-21 | AC-3 NOT MEASURED | old SDK (mislabelled); verifier failed (guest-agent clash with a resource export); 50/50 resumed |
| w2d-sdk-kill9 | 2026-11-21 | PASS (AC-3) | old SDK (mislabelled), 5 kills: 0 / 21 080 |
| old-x1 | 2026-11-22 09:22:14 | PASS | final, build 1756: 112 530 acked / 0 missing, 30/30 resumed |
| w2d-x1 | 2026-11-22 09:35:15 | PASS | 112 532 / 0, 30/30; 1 duplicate final |
| old-x5 | 2026-11-22 09:46:19 | PASS | 112 533 / 0, 30/30 after each of 5 kills |
| w2d-x5 | 2026-11-22 10:03:27 | PASS | 112 534 / 0, 30/30 after each of 5 kills; 6 duplicate finals in 5 sessions |
| first final chain (invalid-trim-on) | 2026-11-22 08:21-09:07 | INVALID for AC-3 | STT booted with stale trim 30 (caveat #83); kept in `E-4-raw/final-b1756/invalid-trim-on/` |

## Known script bugs and deviations
- D-1: the "W2d SDK" runs of 2026-11-21 used the OLD SDK: the deployed `e4-run.sh` predated its `PROBE` variable (caveat #62). Affected w2d-sdk-kill9x1, w2d-sdk-kill9. Fixed (PROBE honoured; final used both SDKs).
- D-2: w2d-sdk-kill9x1 verifier failed because a resource export ran through lab-srv-1's guest agent at the same time (caveat #58). Not re-run in that form.
- D-3: first kill9 W2d attempt ran on the OLD gateway (server-side apply conflicted with the HPA on `spec.replicas`, caveat #54), and the retry started in CrashLoopBackOff; both discarded (`e4-invalid/` on pve-node1). Fixed: every kill9 run starts on a fresh pod (`restartCount 0`, `freshredis.sh`).
- D-4: `unattended-upgrade` restarted `qemu-guest-agent` on lab-load and killed the probe (force-naive, 06:10:42). Fixed: apt timers disabled on all lab VMs; the probe runs as its own `systemd-run` unit.
- D-5: kill9 ×5 at 30-60 s spacing runs into the CrashLoopBackOff (outages 26-97 s), so later kills leave no time to resume (schedule artifact, caveat #57); the final runs use `force` for ×5.
- D-6: the SYSTEM `audioTrimIntervalS` was ignored by STT at boot before W2d (§6.4, fixed in W2d); in the final chain the first run used the stale value 30 (caveat #83) and `e4-final.sh` was extended (commit `10a74f8`) to gate on the gateway serving the value and STT's `applied` log line.
- D-7: `e4chain8.sh` depends on helper scripts not in this folder (listed above); `latency-monitor-threshold` is lost on every Redis restart (F-E4-F5).
