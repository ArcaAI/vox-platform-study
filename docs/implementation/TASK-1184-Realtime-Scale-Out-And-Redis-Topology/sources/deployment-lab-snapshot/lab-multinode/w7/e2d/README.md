# E-2d — Valkey ceiling on Profile M (E-2 variant "d")

## Summary
- Variant of E-2 on Profile M (`hope-valkey` x3 with Sentinel, durability `replica`): does the Valkey CPU ceiling seen on Profile S (E-2c) hold on M, and what do `limits.cpu 2` and `io-threads 4` do at 300 and 400 streams. Its result is section 11 of the E-2 result doc.
- Verdict: on M at `limits.cpu 1` the primary hits the same ceiling as S (0.79 core, throttled 26 %, XADD p99 1.9 s at 300). Recommended M setting: `limits.cpu 2`, `io-threads 1` (400 streams, XADD p99 0.93 s, 0 lost, about 400 per primary). io-threads 4 at 2 cores is worse (throttled 72-74 %, p99 >= 2.5 s at 400).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-writer-topology.md` (section 11).

## What it tests and the pass bars
- Steps: A baseline (`limits.cpu 1`, io-threads 1) g3-300 and g3-400; B `limits.cpu 2` (StatefulSet rollout = a Sentinel failover); C cpu 2 plus io-threads 4 (`CONFIG SET` on all three, no restart). 3 gateways (HPA 3/3, required anti-affinity), mode `single`, hope-stt x3 synthetic at `limits.memory` 6Gi, entitlement 600, trim 10, STAGGER 450 ms, 360 s of audio.
- Measured: client and server-side XADD (`INFO latencystats` after `CONFIG RESETSTAT`), WAITAOF, replica lag, per-pod main-thread CPU, CFS throttling, memory, STT working set, sessions lost.
- Stop rules: `local-lvm` 86.5 % before each run, primary `used_memory` >= 80 % of `maxmemory` kills the driver. No other numeric pass bar stated.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e2d-run.sh` | One run (from `e2/e2-run.sh`): resolves the Sentinel primary, cleans closed sessions, pins hope-api HPA, restarts it, samples all three Valkey pods (main-thread CPU, `used_memory`, replica offsets), `CONFIG RESETSTAT` on the primary at load start, driver `stt-concurrency.mjs`, Prometheus incl. cAdvisor throttle and STT memory, etcd control, resources export | `usage: e2d-run.sh <run> <n> [duration-s=360]`; env `GW` (default 3), `STAGGER` (default 450); helpers `/root/gx.sh`, `/root/quiet.sh`, `/root/hope-prom.py`, `/root/etcd-control.sh`, `/root/resources-export.sh`, `/root/e2d/e2d-clean.sh` | pve-node1 (drives 610, 630) |
| `e2d-clean.sh` | Frees closed synthetic sessions' audio streams that have a TTL (UNLINK) on the Sentinel-resolved primary | no args | lab-srv-1 (via `gx.sh 610`) |
| `e2d-failwatch.sh` | Side data for a hope-valkey StatefulSet patch/rollout: polls the Sentinel primary every 1 s and hope-api `/health` every 5 s, logs primary changes and non-200, counts Redis error lines in hope-api/hope-stt logs, prints pod CPU limits and restarts | `usage: e2d-failwatch.sh <label> <kubectl patch json for sts hope-valkey>` | lab-srv-1 (610) |
| `e2d-keyclean.sh` | Removes the Valkey keys of CLOSED synthetic test sessions created in given epoch windows (status closed, `closed_at` set, no consultation id); dry run unless `--delete` | `usage: e2d-keyclean.sh <start>-<end>[,<start>-<end>...] [--delete]` (owner-confirmed deletion) | lab-srv-1 (610) |
| `e2d-silo-clean.sh` | Standing rule: deletes this run's synthetic recordings under `hope-recordings-arcaai/2026/11/26/` and `hope-audio/2026/11/26/` in `hope-silo-ha-0`, printing count and size first. The date prefix is fixed (it deleted nothing on 2026-11-27) | no args | lab-srv-1 (610) |
| `e2dchain.sh` | Part 1: prep, steps A, B, C x (300, 400), watchdog, per-run cleanup, EXIT trap restore | no args; log `/root/e2/e2d-chain.log`; saves `/root/e2d-*.saved.json` | pve-node1 |
| `e2dchain2.sh` | Part 2: B-g3-400, C-g3-300, C-g3-400 (runs `e2d-<step>-g3-<n>-r2`), `e2d-keyclean.sh --delete` and recordings cleanup after each run, trim of `/` and `/data` on 620-623 before each gate | no args; log `/root/e2/e2d2-chain.log` | pve-node1 |

Shared helpers: `bootstrap/pve/gx.sh`, `bootstrap/guest/lab-settings.sh`, `w7/lab-entitlement.sh`, `w7/quiet.sh`, `w7/hope-prom.py`, `w7/etcd-control.sh`, `w7/resources-export.sh`.

## How to run
1. Preconditions: Profile M (after E-11), build `sha-e8ca4e26`; `local-lvm` below 86.5 % (start 83.87 %). Approval: owner decision "Yes, after E-11"; orchestrator "go, your way" (2026-11-26 07:55Z).
2. Part 1: push scripts (`e2d-*.sh` into `/root/e2d/` on pve-node1; `e2d-failwatch.sh`, `e2d-keyclean.sh`, `e2d-silo-clean.sh` also on lab-srv-1), then `bash /root/e2d/e2dchain.sh`.
3. Part 2 (owner "Flush test keys, rerun B-400 + C", then "Yes, trim and re-run" for the guest trim): flush with `e2d-keyclean.sh <windows> --delete` (done 09:02:36Z), then `bash /root/e2d/e2dchain2.sh`.
4. Pull `/root/e2/e2d-*/` and chain logs, gitleaks, store under `E-2-raw/e2d/`.

## Outputs and where results land
- Host: pve-node1 `/root/e2/<run>/` (`events.log`, `prom.txt`, `valkey-main.txt`, `redis-before/after.txt`, `cpu.txt`, `report.json`, `driver.txt`, `gateways.txt`, `tail.txt`, `resources/`); chain logs `/root/e2/e2d-chain.log`, `/root/e2/e2d2-chain.log` (attempt 1 kept as `e2d2-chain.attempt1.log`).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-writer-topology.md` (section 11).
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-2-raw/e2d/` (`e2d.tgz`, `e2d2.tgz`, `e2d2-chain.attempt1.log`).

## Cleanup and restore
- EXIT trap: io-threads 1 on all three, `limits.cpu` 1 (StatefulSet rollout via `e2d-failwatch.sh`), hope-stt `limits.memory` 4Gi and HPA 2/2 from saved JSON, hope-api HPA 1/1 and saved affinity, entitlement cleared, trim 30.
- Verified: 08:53Z (part 1; primary now hope-valkey-2), 10:23Z (part 2). Part 1 left the primary holding 223 MB of closed synthetic session keys (TTL ~14.6 h) until the 09:02:36Z flush.
- Per-run manual rule (LAB-DRIFT): recordings deleted from silo-ha after each run; Valkey test keys by `e2d-keyclean.sh`.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| e2d-A-g3-300 | 2026-11-26 07:49-08:51 | PASS | cpu 1: 300/300, main thread 0.79 core, throttled 25.6 %, XADD p99 1.93 s |
| e2d-A-g3-400 | 2026-11-26 | PASS | 400/400, throttled 29.1 %, p99 2.4 s; STT 5.02 GiB |
| e2d-B-g3-300 | 2026-11-26 | PASS | cpu 2: throttled 1.1 %, p99 0.53 s |
| e2d-B-g3-400 | 2026-11-26 | STOPPED | memory stop rule at 80 % (433 MB, started 207 MB from carry-over); driver stopped 08:45:12Z |
| step C (part 1) | 2026-11-26 | NOT RUN | matrix ended in B-g3-400 |
| part 2 attempt 1 | 2026-11-26 09:03:42-09:11:28 | ABORTED | disk gate (86.17 % then >= 86.5 % after the rollouts); no run, no data |
| e2d-B-g3-400-r2 | 2026-11-26 09:34:47 | PASS | 400/400, p99 0.93 s, throttled 1.6 %, 53 % of maxmemory, main thread 0.88 core |
| e2d-C-g3-300-r2 | 2026-11-26 09:48:39 | worse | io-threads 4: throttled 73.8 %, p99 0.97 s |
| e2d-C-g3-400-r2 | 2026-11-26 10:02:03 | worse | throttled 72.4 %, p99 >= 2.5 s, create p95 4.6 s |

## Known script bugs and deviations
- D-1: `e2d-silo-clean.sh` has a fixed `2026/11/26` prefix; on 2026-11-27 the chain deleted nothing (3770 objects / 4.6 GiB were deleted by hand, 01:12:27Z). Not fixed in the script.
- D-2: the per-run trim in `e2dchain2.sh` was a no-op (`fstrim -v / /data`: fstrim takes one mount point); fixed to `fstrim -v /; fstrim -v /data`. Affected attempt 2.
- D-3: the first manual trim used `fstrim -av` on 620-623, which also reached `/data-medisk` (the guests' disk images on external medisk storage, off-limits): free blocks released, no data changed. `e2dchain2.sh` now trims only `/` and `/data` (approval "Yes, trim and re-run"; the `-a` reach was a deviation, logged in LAB-DRIFT 2026-11-26T09:28Z).
- D-4: the failwatch `/health` probe every 1 s tripped the gateway rate limit in part 1 (429s are a measurement artefact); changed to every 5 s.
- D-5: step C was not run in part 1 and each run inherited memory from earlier closed sessions (B-400 started at 207 MB vs A-400 at 104 MB); fixed in part 2 by the per-run key flush.
- D-6: E-2c (S) is not like for like with E-2d (standalone Valkey 8.1.10, durability none vs M with replica durability).
- Caveat: Valkey primary moved three times in one rollout (OrderedReady rolls 2 → 1 → 0); not E-6 failover data.
