# E-2 — Audio-writer topology (single / autopipeline / pool) and the Valkey ceiling on Profile S

## Summary
- Tests the gateway's audio writer modes (`sttStreaming.audioWriter.mode` single, autopipeline, pool x4) at 100-300 synthetic streams on Profile S, then (E-2b, E-2c) the per-pod knee above 150 streams and the single Valkey ceiling with 2-3 gateways.
- Verdict: D-9 keep `single` (default); `pool` (4) is required only with `appendfsync always`; autopipelining gives no gain. Per-pod knee between 150 and 200 streams (size at <= 150 per pod); with gateways at <= 150 streams each the single Profile S Valkey is bound from about 300 streams by its 1-core CPU limit.
- The Profile M variant of the Valkey ceiling (E-2d, same result doc) is documented in `../e2d/README.md`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-writer-topology.md`.

## What it tests and the pass bars
- Per run, over the load window: XADD p50/p95/p99 and share over 10/25/50 ms, durability waits (met/unmet), ingest frames dropped, gateway CPU (metrics-server), Redis memory/CPU, STT frame-order (redelivery) log count, etcd WAL fsync p99 (control metric).
- Validity (OD-W7-6): etcd WAL fsync p99 above 50 ms invalidates a run (> 10 ms flagged). Sessions lost and frames dropped must be 0 for a clean run.
- Stop rules in the chains: `local-lvm` >= 88 % (`quiet.sh`), Valkey `used_memory` >= 80 % of `maxmemory` (kills the load driver).
- No numeric XADD pass bar is stated in the result doc; modes are compared.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e2-run.sh` | One run: `quiet.sh` LVM gate, `e4clean.sh` (free closed sessions' audio streams), `CONFIG SET appendfsync`, HPA pinned GW/GW, sets writer mode (+ `poolSize`) with `lab-settings.sh`, restarts `hope-api`, proves topology (`writers.txt`: gateway gauge + `CLIENT LIST`), Valkey main-thread sampler (every ~5-7 s), `kubectl top` sampler, driver `stt-concurrency.mjs`, Prometheus window via `hope-prom.py`, STT redelivery count, etcd control, `pvesm status`, `resources-export.sh` | `usage: e2-run.sh <run> <single\|autopipeline\|pool> <poolSize\|-> <everysec\|always> <n> [duration-s=180]`; env `STAGGER` (ms, default 100; N > 150 needs >= 400 because session creation counts in the 150/min throttle), `GW` (gateway pods, default 1); `/root/lab-secrets/loadgen.env` on lab-load (path only); agent `realtime-transcription-en` | pve-node1 (drives 610, 630) |
| `e2-summary.py` | One table row per run from run directories (parses `prom.txt`, `driver.txt`) | `usage: e2-summary.py <dir-with-run-subdirs> [run ...]` | dev machine or pve-node1 |
| `e2-tail.sh` | Share of audio XADDs slower than 10, 25 and 50 ms in each run's window (the histogram p99 sits in the 25-50 ms bucket for every mode) | `usage: e2-tail.sh <run> [run ...]`; reads `/root/e2/<run>/events.log`, writes `tail.txt` | pve-node1 |
| `e2prep3.sh` | Prep for the w2d matrix: entitlement 400 (`lab-entitlement.sh`), trim 10 s, hope-stt x3 (HPA 3/3, scale, restart) | no args; runs inside lab-srv-1 via `gx.sh 610` | lab-srv-1 (610) |
| `e2check3.sh` | Prints `stt=<ready/replicas/updated> ent=<maxConcurrentSessions>` | no args | lab-srv-1 (610) |
| `e2restore3.sh` | Restore after the w2d matrix: entitlement cleared, trim 30, mode `single`, hope-stt 1/1, `appendfsync everysec`, hope-api HPA 1-3 + restart | no args | lab-srv-1 (610) |
| `e2chain3.sh` | w2d matrix (2026-11-21, older image): waits for prep (`e2check3.sh`), runs single / autopipeline / pool x4 at N = 100, 200, 300 (`w2d-{s,a,p4}-<n>`), `e2-tail.sh`, restore, `e4clean.sh` | no args; calls `e2-run.sh` with `STAGGER` 100 (N=100, 180 s) or 450 (300 s) | pve-node1 |
| `e2chain4.sh` | E-2b: above 150 streams on `sha-6dee185f`: cordons lab-cpu-4, entitlement 400, trim 10, hope-stt x3 synthetic, gateway pinned 1/1; runs `e2b-{s,a,p4}-{200,300}` (STAGGER 450, 300 s); Valkey watchdog (80 %); EXIT trap restores all and uncordons | no args; saves HPAs to `/root/e2b-hpa-*.saved.json`; log `/root/e2/e2b-chain.log` | pve-node1 |
| `e2chain5.sh` | E-2c: Valkey ceiling on S: gateways 2 then 3 with REQUIRED hostname anti-affinity, entitlement 600, trim 10, hope-stt x3 synthetic, runs `e2c-g2-300`, `g3-300`, `g3-400`, `g3-500` only if the g3-400 Valkey main thread stayed < 0.8 core (STAGGER 450, 360 s); Valkey watchdog; EXIT trap restores | no args; saves `/root/e2c-hpa-*.saved.json`, `/root/e2c-api-affinity.saved.json`; log `/root/e2/e2c-chain.log` | pve-node1 |

Shared helpers called: `bootstrap/pve/gx.sh` (as `/root/gx.sh`), `bootstrap/guest/lab-settings.sh`, `w7/lab-entitlement.sh`, `w7/hope-prom.py`, `w7/etcd-control.sh`, `w7/quiet.sh`, `w7/resources-export.sh`, `/root/e4clean.sh` (not in repo). `e2-run.sh` header requires `hope-api` on an image with W2c (`sha-d695cf1d` or later) and durability level `local` as left by E-3.

## How to run
1. Gate: `local-lvm` below 86.5 % (`pvesm status`; `quiet.sh` stops at >= 88 %). Host quiet: VM 411 CPU < 150 % three checks in a row (inside the chains).
2. Push the scripts to pve-node1 `/root/` (helpers as listed). Approval: not recorded per step; E-2b/E-2c were started by the orchestrator (2026-11-25), restores are in the EXIT traps.
3. Original matrix (2026-11-21): `e2-run.sh <run> <mode> <poolSize|-> <fsync> <n> [dur]` per run, e.g. `e2-run.sh s-100 single - everysec 100`, `e2-run.sh p4-100 pool 4 everysec 100`, `e2-run.sh always-p4-100 pool 4 always 100`; then `e2-tail.sh <runs>`. The exact original chain scripts are not in the repo.
4. Above 150 streams: `systemd-run`/foreground `bash /root/e2chain4.sh` (E-2b), then `bash /root/e2chain5.sh` (E-2c). The chains run to completion and restore by trap.
5. Pull `/root/e2/<run>/` and the chain logs to a dev machine, gitleaks, store under `E-2-raw/`.
- Mode is read once when the gateway's bridge connects: every run restarts `hope-api` (HPA pinned).

## Outputs and where results land
- Host: pve-node1 `/root/e2/<run>/{events.log,cpu.txt,writers.txt,valkey-main.txt,gateways.txt,redis-before.txt,redis-after.txt,driver.txt,report.json,prom.txt,tail.txt,stt-order.txt,etcd.txt,local-lvm.txt,resources/}`; chain logs `/root/e2/e2b-chain.log`, `/root/e2/e2c-chain.log`; invalid first attempt kept on lab-srv-1 `/root/e2-invalid/`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-writer-topology.md` (sections 1-8 original, 9 E-2b, 10 E-2c, 11 E-2d).
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-raw/` (`s-100`…`p4-300`, `always-*`, `e2b/`, `e2c/`, `w2d/`; `e2d/` belongs to `../e2d/`; `e53-finals`, `r61` belong to other experiments, not recorded here).

## Cleanup and restore
- `e2chain4.sh` / `e2chain5.sh` EXIT trap: entitlement cleared, `stt.streaming.audioTrimIntervalS` 30, writer mode `single`, `appendfsync everysec`, HPAs re-applied from the saved JSON (hope-stt 2/2, hope-api 1/1), hope-stt scaled to 2 and both deployments restarted, hope-api affinity restored from `/root/e2c-api-affinity.saved.json` (E-2c), lab-cpu-4 uncordoned (E-2b). Verified 15:54Z (E-2b) and by 17:24Z (E-2c).
- `e2chain3.sh` ends with `e2restore3.sh` and `e4clean.sh`.
- Original matrix state left (result doc §8): `audioWriter.mode=single`, `appendfsync everysec`, HPA 1-3, gateway restarted; `poolSize` row (4) remains unused.
- Manual per-run cleanup (standing rule, in LAB-DRIFT): delete the synthetic recordings in SILO (`hope-recordings-arcaai` and `hope-audio`) after each matrix, by the run's own window or session ids.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| s-100, a-100, p4-100 | 2026-11-21 | PASS | 100 streams, 0 lost; XADD p99 44-48 ms in all three modes |
| s-200 | 2026-11-21 | INVALID | etcd fsync p99 52.8-56.6 ms (CI pipeline 1745 inside the window); ~150 sessions (entitlement cap) |
| a-200 | 2026-11-21 | flagged | etcd p99 19.0-24.5 ms; worst tail |
| p4-200, s-300, a-300, p4-300 | 2026-11-21 | PASS | ~150 sessions started (ENTERPRISE cap 150, caveat #48); tail grows, gateway 0.94 core p95 |
| always-a-100 | 2026-11-21 | FAIL | autopipeline with `always`: all 100 sessions shed with 1013, XADD p50 2.46 s |
| always-p4-100 | 2026-11-21 | PASS | pool x4 with `always`: 100/100, 0 lost, XADD p50 13 ms, p99 238 ms |
| w2d-s/a/p4-100/200/300 (e2chain3) | 2026-11-21 | not used | older image; three runs with etcd p99 150-230 ms and one cut-short window; never written up |
| e2b-s-200, a-200, p4-200 | 2026-11-25 14:47:52-15:54:04 | PASS | 200/200 started, 0 lost; XADD p99 339-844 ms |
| e2b-s-300, a-300 | 2026-11-25 | PASS | 300/300, 0 lost; p99 2.0-2.4 s |
| e2b-p4-300 | 2026-11-25 | PASS (partial) | 281/300 started: 17 create timeouts + 2 HTTP 500; 0 lost |
| e2c-g2-300 | 2026-11-25 16:23:00-17:10:28 | PASS | 300/300, Valkey main thread 0.80 core, throttled 26 % |
| e2c-g3-300 | 2026-11-25 | PASS | 300/300, 0.80 core, throttled 27 % |
| e2c-g3-400 | 2026-11-25 | STOPPED | all 3 STT pods OOM-killed at 4 GiB (17:07:35-36Z); Valkey memory 98 %; driver killed; g3-500 not run |

## Known script bugs and deviations
- D-1: the first 200/300 attempt (100 ms stagger, during CI) was invalid and kept in `/root/e2-invalid/` on lab-srv-1. Fixed by STAGGER >= 400 for N > 150 (the 150/min `default` throttle tier also counts session creation).
- D-2: s-200 invalid (CI pipeline 1745 in the window); a-200 flagged by etcd fsync.
- D-3: the 200/300 runs of 2026-11-21 reached only ~150 sessions (entitlement `maxConcurrentSessions` 150, caveat #48); E-2b/E-2c set the override (400, 600) through `lab-entitlement.sh` and cleared it afterwards.
- D-4: hope-api exports no process/Node metrics (caveat #50), so gateway CPU comes from metrics-server at 15 s.
- D-5: E-2c g3-400: STT x3 on the synthetic engine was OOM-killed at its 4 GiB limit; E-2d raised it to 6 GiB.
- D-6: the E-2b/E-2c chains cordon lab-cpu-4 (E-2b only, guest soft lockups) so realtime capacity was 3 CPU nodes in E-2b.
- Not recorded: the original per-run command lines of 2026-11-21 (no chain script for them is in the repo).
