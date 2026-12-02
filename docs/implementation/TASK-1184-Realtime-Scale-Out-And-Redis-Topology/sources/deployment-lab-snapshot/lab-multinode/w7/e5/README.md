# E-5 — rolling gateway deploy under live sessions + caveat #90 duplicate-POST check

## Summary
- Tests whether `kubectl rollout restart deploy/hope-api` (x2) under 20 and 50 live real-ASR sessions loses audio or finals, and whether Traefik's `hope-api-retry` replays a creating POST when a gateway pod dies mid-request (caveat #90).
- Verdict: **v3 n50 with production trim PASS** (412 555 frames all acked, 7 862 finals, 0 holes, 331 closes all resumed); **#90 PASS** (6 mid-POST SIGKILLs: client 502, `RetryAttempts 0`, no row; 0 duplicates in 476 rows). The lost-ack window was not reached. v2 (n20 PASS, n50 confounded by a Valkey OOM, kill run failed as a test) is kept as recorded.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-5-gateway-rollout.md`.
- Caveat #53 proof scripts (`e53chain.sh`, `e53-analyse.py`) also live here; their results are in `E-2-raw/e53-finals/`, not E-5.

## What it tests and the pass bars
- Rollout: 5 rolling restarts of hope-api x2 (strategy maxSurge 1 / maxUnavailable 0, terminationGracePeriodSeconds 90) under N live sessions; N = 20 and 50, 660 s of `speech-0.wav` each, hold 240 s. Bar (e5-chain.sh header): 0 sessions and 0 acked frames lost, finals exactly once, 1012 closes resumed, rollout time recorded. v3 verdict basis (client-side, as E-19): per session `framesSent == maxAck`, `unackedAtEnd 0`, finals with no `utteranceIndex` hole, nothing after finalize.
- #90: a replay cannot add a second row (slug unique per tenant), so a replay shows as a 409 on a slug sent once, or as `RetryAttempts > 0` in Traefik's access log. Bar: 0 slugs with more than 1 row; rows equal client 201s.
- Caveat #53 proof (`e53chain.sh`): about 140 sessions x 300 s, STT x1, one gateway pod, finals logged, no kills; checks whether the driver's EOU-to-final p95 of about 263 s comes from one final per session whose `endTime` points at the start of its audio.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e5-chain.sh` | v1 chain, one rollout per run (N = 20 then 50, 180 s audio); superseded by `e5-chain2.sh`, never run | args: N list (default `20 50`); env `DUR` (180) `HOLD` (240) `PROBE` (`e4-probe-e1.mjs`); sources the `trim()` function out of `/root/e18-chain.sh`; calls `/root/e4-run.sh`, `/root/quiet.sh`, `/root/w8-setup.sh`, `/root/e18-watch.sh`, `/root/w8-sampler.sh`, `/root/e4-resume-report.py`, `gx.sh` | pve-node1 |
| `e5-chain2.sh` | v2 chain: runs `n20`, `n50` (5 rollouts each, +90 s then every 120 s, posts 2 workers 0.5 s apart) and `kill` (N 20 x 300 s, gateway force-delete at +60/+140/+220 s, 8 POST workers, no pause); patches hpa hope-api 2/2; trim 0 then 30; collects Traefik POST log, gateway logs, rows per slug | args: run names (default `n20 n50 kill`); env `DUR` (660) `HOLD` (240) `TAG`; probe `e4-probe-e9.mjs --log-all`; calls `/root/e4-run.sh` (`w7/e4/e4-run.sh`), `/root/quiet.sh` (`LVM_ONLY=1`), `e5-posts.py`, `gx.sh`, `/root/e18-chain.sh` (trim function) | pve-node1 |
| `e5-posts.py` | stream of creating POSTs via Traefik, one unique slug and one fresh TCP connection each, records client port, status, code | `e5-posts.py <out.jsonl> <tag> <workers> <seconds> [sleep_s=0.5]`; stops early when `/tmp/e5-posts-stop` exists; reads `/root/lab-secrets/values.env` (bootstrap super-admin login, value not copied); targets 10.10.1.65, Host `api.hope.invalid`, Global playground tenant | lab-srv-1 (VM 610) |
| `e5-dup.py` | #90 driver: paced keep-alive POSTs plus kill rounds with slow half-sent POSTs; per-POST record in jsonl | `e5-dup.py <out.jsonl> [rounds=3] [slow=4] [hold=1.5] [paced_workers=1] [interval=0.8]`; env `KILL=external` (v3b: waits for `/tmp/e5d-killed-<round>`, writes `/tmp/e5d-ready-<round>`); uses kubectl + `/root/lab-secrets/values.env` | lab-srv-1 (VM 610) |
| `e5v3-dup.sh` | v3a orchestrator: hpa 2/2, Traefik POST log streamed live via `/root/e5-tlog.sh`, runs `e5-dup.py` (pod force-delete), rows per slug, hpa back to 1/1 | env `ROUNDS` (3) `SLOW` (4) `HOLD` (1.5); output dir `/root/e5v3/dup` | pve-node1 |
| `e5v3-dup-k9.sh` | v3b orchestrator: same, but each kill is a SIGKILL of the victim's api process from its node (crictl inspect, host pid, `kill -9` via `gx.sh <620..623>`); starts `e5-dup.py` with `KILL=external` as unit `e5dup` | env `ROUNDS` (3) `SLOW` (4) `HOLD` (1.0); output dir `/root/e5v3/dupk9` | pve-node1 |
| `e5v3-n50.sh` | v3 n50: 50 sessions x 660 s, 5 rollouts with production trim (not touched), Valkey used_memory sampled every 5 s; client-side verdict | env `N` (50) `DUR` (660) `HOLD` (240); probe `e4-probe-e9.mjs --log-all`; calls `/root/e4-run.sh` (`KILL_TARGET=rollout`), `/root/quiet.sh` (`LVM_ONLY=1`); log `/root/e5v3-changes.log` | pve-node1 |
| `e5-rows-delete.py` | soft-deletes E-5 test rows through the API (`DELETE admin/consultation-context-schemas/:id`), paced | `e5-rows-delete.py <ids.txt> <out.jsonl> [interval=0.45]`; ids file = `<id> <slug>` lines; env `ALLOW` (default `e5_n20_,e5_n50_,e5_kill_,e5_smoke_`; `e5d_` added for the 476 v3 rows) | lab-srv-1 (VM 610) |
| `e53chain.sh` | caveat #53 proof chain: waits for `/root/e2-chain3.log` to end, sets hpa 1/1, runs `e4-run.sh e53-finals force 140 300 0 1 30` with `PROBE=e4-probe-finals.mjs`, `PROBE_ARGS="--log-finals --stagger-ms 450 --max-resume 600"`, hpa back to 1/3 | no args; calls `/root/e4clean.sh`, `/root/e4-run.sh`, `gx.sh` | pve-node1 |
| `e53-analyse.py` | caveat #53: per-final lag (arrival minus `endTime`), outliers over 10 s | `e53-analyse.py <run-dir>` (an e4-run dir with `probe.json`, probe run with `--log-finals`) | dev machine |

Host-only helpers the chains call but this folder does not hold: `/root/e5-tlog.sh` (live Traefik POST access log capture, `OUT` env), `/root/e5r-restore.sh` (manual restore after the v2 chain died). Shared: `w7/e4/e4-run.sh`, `w7/e4/e4-resume-report.py`, `bootstrap/pve/gx.sh`.

## How to run
Paths are the host copies under `/root/` (scripts keep their names there).
1. Push the scripts: `/root/push.sh 610 /root/e5-posts.py < e5-posts.py` (and `e5-dup.py`); the orchestrators run on pve-node1 from `/root/`. Approval: none beyond the lab session.
2. Disk gate: `pvesm status` local-lvm below 86.5 %; the chains call `/root/quiet.sh` (`LVM_ONLY=1`) and a watchdog stops them at 88 %.
3. STT pin (v2/v3 state): STT x2 pinned to lab-cpu-2/lab-cpu-3, the nodes holding the stt-ml-runtime image. Approval: owner's word, after the first v2 start pushed local-lvm to 88.04 %.
4. v2: `/root/e5-chain2.sh n20 n50 kill` on pve-node1 (as the result doc records it).
5. v3 n50: `/root/e5v3-n50.sh`. Approval: none beyond the lab session.
6. v3a: `/root/e5v3-dup.sh`; v3b: `/root/e5v3-dup-k9.sh` (both on pve-node1).
7. Wait: chain logs `/root/e5r-changes.log`, `/root/e5v3-changes.log`, `<dir>/dup.log`; "E5R-DONE", "DUP-DONE", "DUPK9-DONE" mark the end.
8. Pull the run dirs from pve-node1 (`/root/e4/e5r-*`, `/root/e4/e5v3-n50`, `/root/e5v3/dup`, `/root/e5v3/dupk9`) to a dev machine, gitleaks, then into `E-5-raw`.
9. Cleanup of test data needs the owner's word: SILO session prefixes by `silo-clean.sh`; rows with `e5-rows-delete.py <ids.txt> <out.jsonl>` (approval "Yes, delete both", 2026-11-23; `e5d_` rows 2026-11-24).

## Outputs and where results land
- Host: `/root/e4/e5r-{n20,n50,kill}` (v2), `/root/e4/e5v3-n50`, `/root/e5v3/dup`, `/root/e5v3/dupk9`, `/root/e5r-kill-posts.jsonl`-style posts files, `/root/e5r-changes.log`, `/root/e5v3-changes.log`; on lab-srv-1 `/root/<NAME>-posts.jsonl`.
- hope-v2 result doc: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-5-gateway-rollout.md`.
- hope-v2 raw: `results/E-5-raw/{n20,n50,kill}/`, `results/E-5-raw/v3/{n50,dup90-graceful-delete.tgz,dup90-sigkill.tgz,dup90-sigkill-traefik-502-lines.txt,e5v2-silo-clean.out}`. The #53 proof lands in `results/E-2-raw/e53-finals/`.

## Cleanup and restore
- `e5-chain2.sh` end: `trim 30`, hpa hope-api back to 1/1 (log lines "hpa hope-api back to 1/1", "E5R-DONE"). `e5v3-*.sh` end: hpa hope-api 1/1. `e5-chain.sh` ended with `trim 30`.
- v2 chain died after the kill run's POSTs (slug list of 85 554 too long for the row query); restored by hand with `/root/e5r-restore.sh` (trim 30, hpa 1/1, 15:15Z).
- Manual and still open at the time of the doc: STT pin to lab-cpu-2/lab-cpu-3 stays (experiment-only, logged; reverting restarts STT).
- Test data: 4 394 `e5_*` rows soft-deleted (4 394 of 4 394 answered 200); 476 `e5d_*` rows soft-deleted 2026-11-24 (see E-8 doc §8); 90 v2 SILO sessions (1 506 objects, 2.26 GiB) removed, v3 n50 sessions and one 15:21Z smoke session not touched.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| v2 n20 | 2026-11-23 (start 14:26Z) | PASS (rollouts) | 165 025 / 165 025 frames, 0 holes, 153 closes all resumed; Valkey OOM at 14:40:44 after the rollouts (trim 0) |
| v2 n50 | 2026-11-23 | confounded | rollouts 1-3 clean; 4-5 overlapped OOM at 14:55:02; 8 finals lost in 4 sessions; verify invalid |
| v2 kill | 2026-11-23 | failed as test | every POST near the kills got 429; 29 091 client-port-exhausted errors; #90 NOT EXERCISED |
| v3 n50 (production trim) | 2026-11-23 15:30-15:59Z | PASS | 412 555 frames acked, 7 862 finals, 0 holes, 331 closes / 331 resumes, Valkey peak 87 MB |
| v3a pod force-delete | 2026-11-23 | not a #90 test | 12/12 slow POSTs answered 201; force delete still drains the request |
| v3b SIGKILL from node | 2026-11-23 (15:39:34Z, 15:40:27Z, 15:41:20Z) | PASS (#90) | 6 slow POSTs: 502, RetryAttempts 0, no row; 476 rows, 0 duplicates |
| e53-finals (caveat #53) | 2026-11-21 | proven (see E-2 docs) | dated from `W7-caveats.md`/E-2 raw dir name; not part of the E-5 doc |
| first v2 start | 2026-11-23 14:14Z | stopped | disk watchdog at 88.01 %; restarted 14:26Z |

## Known script bugs and deviations
- D-1: `e5-chain.sh` was never run (superseded by v2: one rollout per run).
- D-2: v2 `n20`/`n50` ran with trim 0 (gated), which filled Valkey's 512 MB `noeviction` limit; OOM caused 1013 sheds, 500 INTERNAL.UNEXPECTED and 8 lost finals in n50. Fixed by v3 (production trim).
- D-3: v2 kill run: rate limiter answered 429 to every POST around each kill; the POST driver ran out of client ports (Errno 99). Fixed by v3 (`e5-dup.py` paced, keep-alive).
- D-4: `e5-posts.py` records the client port for a Traefik match, but Traefik sees every client as `10.42.0.0` (SNAT): the port match does not work. Not fixed.
- D-5: `e4-run.sh` gateway-kill victim picked from Prometheus could be an already-deleted pod (kill 3 of v2 kill run, exit). Fixed in deployment 884fb8e (victim picked among existing pods).
- D-6: kubectl log rotation lost Traefik's n20 window; the kill run used live streaming (`/root/e5-tlog.sh`). STT logs for v2 not captured (STT pods restarted when trim was restored).
- D-7: v3a `--force --grace-period=0` delete does not break an in-flight request; replaced by v3b SIGKILL from the node.
- D-8: v2 chain died after the kill run's POSTs (row query too long); restored by hand.
- D-9: the lost-ack window (kill after insert, before reply) is not reachable with a 15 ms create; not covered.
- D-10: v3 n50: `e4-run.sh` stopped at verify-start (exit 1) because the server read-back cannot see trimmed entries; the verdict is client-side by design.
- D-11: 4 aborted-start 502 lines at 15:38:36Z in v3b come from an aborted first start (driver stopped with 4 slow POSTs half-sent); no row created.
