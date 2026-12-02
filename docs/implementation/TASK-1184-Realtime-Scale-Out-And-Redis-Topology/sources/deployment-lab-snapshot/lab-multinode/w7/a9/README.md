# A9 — Reconnect fix, A8b address prune and guard-lease index on build 1756

## Summary
- Acceptance check of build 1756 (`sha-19ddcb0e`, 2026-11-22): A9 (no client socket timeout on blocking reads, #79), A8b (dead-address prune decodes both sides, #80) and the guard-model test-lease index (F-A7-2, #81). One chain: roll the build, STT x3, a first load run (N=20, 120 s), then a 5 min idle SCAN window.
- Verdict: PASS on all checks. HELLO/s under load 4.6 → 0.30; errorstat_ERR 4.5 → 0.21/s; `HLEN addrs` = 3 live workers in 42 of 42 samples; P2C spread 6 / 7 / 7; idle SCAN median 0.0/s (was 21.5/s). New lab gap #82: no final is punctuated (Cadence-Fast weights not provisioned).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A9-reconnect-addrs-build-1756.md`.

## What it tests and the pass bars
Orchestrator checks (result doc §5), all PASS:
- `HLEN addrs` == 3 throughout (42 / 42).
- P2C spread within ±10 % (6 / 7 / 7: -10 / +5 / +5 %).
- HELLO/s ≈ 0 under load (0.30/s, from 4.6).
- errorstat_ERR ≈ 0 under load (0.21/s, from 4.5).
- Idle SCAN/s ≈ 0 apart from the 600 s pass and the boot SCAN (median 0.0, max 9.1).
- Pending and reclaim against A7: pending 0 across 20 audio streams mid-hold; XAUTOCLAIM calls unchanged (2.2/s).

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `a9-chain.sh` | The whole acceptance: `deploy-build.sh <tag>`, sets hope-stt HPA min=max=3 and waits for the rollout, 60 s settle, `N=20 DUR=120 first-load.sh <name>`, then `SAMPLES=30 IDLE_DIR=/root/e4/<name>-idle a7-idle.sh 3`; prints `A9-CHAIN-DONE` | `usage: a9-chain.sh <tag> [name=a9-first]`; env passed through `deploy-build.sh` (`KEEP`, `DRY`); the run used `KEEP=stt-worker` (stt-worker not yet synced, stays at 1755) | pve-node1 |

Shared helpers it calls (not in this folder): `w7/deploy-build.sh` (resolves digests from the lab registry 10.10.1.80:5000, prune + fstrim `/` and `/data` on every lab node, `kubectl set image` by digest, rollouts, prints digests), `w7/first-load.sh` (generalised `a7-first.sh`: N=20, 120 s, real engine, `err79-wire.sh` 60 s from +30 s, HELLO/ERR/XAUTOCLAIM rates, addrs/spread sampler every 5 s, pending scan mid-hold, STT logs saved to `/root/w8-logs/<name>/`), `../a7/a7-idle.sh`, `w7/err79-wire.sh`, `../e4/e4-run.sh`, `bootstrap/pve/gx.sh`.

## How to run
1. Gate: `local-lvm` below 86.5 % before the deploy (85.94 % before, 87.10 % after the deploy, 87.89 % at 08:21, 85.28 % after a prune + fstrim). Approval: orchestrator (2026-11-22); no per-step owner word recorded.
2. `/root/a9-chain.sh sha-19ddcb0e` with `KEEP=stt-worker` in the environment. Deployment pins were committed as `task-1184-lab` `f122165` (digests in the result doc).
3. Wait for `A9-CHAIN-DONE` (07:58-08:19 UTC: rollout 07:58-08:05, STT x3 settle 08:05-08:06, first load 08:06:32-08:10:11, idle x3 08:10:16-08:19:42).
4. Attribution checks by hand 08:15-08:30 (AUTH at idle; log event names; punctuation).
5. Pull `/root/deploy-<tag>/deploy.log`, `/root/e4/a9-first/`, `/root/e4/a9-first-idle/` and `/root/w8-logs/a9-first/` to a dev machine, gitleaks, store under `A9-raw/b1756-sha-19ddcb0e/`.

## Outputs and where results land
- Host: pve-node1 `/root/e4/a9-first/` (`first-load.log`, `addrs-spread.txt`, `wire.txt`, `redis-before/after.txt`, `setup.txt`, `probe.json`, `verify.*`, `events.log`, `resources/`), `/root/e4/a9-first-idle/` (`a7-idle.log`, `x3-samples.txt`), `/root/deploy-sha-19ddcb0e/deploy.log`; STT logs on lab-srv-1 `/root/w8-logs/a9-first/`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A9-reconnect-addrs-build-1756.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A9-raw/b1756-sha-19ddcb0e/` (`deploy.log`, `a9-chain.log`, `a9-first/`, `a9-first-idle/`, `cadence/`).

## Cleanup and restore
- No trap. The chain leaves hope-stt at 3 replicas (HPA 3/3) and build 1756 deployed; stt-worker stays on the 1755 image at 0 replicas.
- `deploy-build.sh` prunes unused images and trims `/` and `/data` (never `fstrim -a`, which reaches `/data-medisk`).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| a9-first (rollout) | 2026-11-22 07:58-08:05 | PASS | 13 deployments rolled by digest, imageIDs verified |
| a9-first (load) | 2026-11-22 08:06:32-08:10:11 | PASS | N=20, 120 s, STT x3: 30 001 acked, 0 dup; HELLO 0.30/s, ERR 0.21/s, addrs 3/3 in 42/42, spread 6/7/7 |
| a9-first-idle | 2026-11-22 08:10:16-08:19:42 | PASS | 29 windows: HGETALL median 0.7/s, SCAN median 0.0/s (max 9.1), net out 7.3 KB/s, ERR 0 |

## Known script bugs and deviations
- D-1: the "reconnect 10-12" and "claim 18-21" counts in `first-load.log` were false positives from broad grep patterns (`timeout_s` in `stt.vllm.model_bound`, `stt.stream.teardown_stash_claimed`, "Tail flush already claimed"); real Redis error/reconnect lines were 0. `first-load.sh` now counts the exact events (deployment `a0d091f`). Affected a9-first.
- D-2: AUTH 1.51/s is measurement tooling (the addrs/spread sampler opens 6 `valkey-cli` connections per 5 s; `valkey-cli` sends AUTH without HELLO), not product behaviour.
- D-3: A7's comparison run was STT x1 and A9's x3 (both N=20); trimming on, so the verifier's missing count is meaningless (AC-3 is E-4's job).
- D-4: lab gap #82: no final punctuated; the Cadence-Fast load fails silently (one warn; the 12 `reason: timeout` lines are only the cold start). Not fixed in this run.
- D-5: stt-worker runs the 1755 image (not synced, 0 replicas, not exercised).
- D-6: `first-load.sh` as run was deployment `02a3ec2`; the current version counts exact events (D-1).
