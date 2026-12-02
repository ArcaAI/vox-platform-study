# A7 — Sweep index check on build 1755: idle baseline, first load run, error wire capture

## Summary
- Acceptance check of the W8 A7 open-session sweep index and A8 dead-address prune on the lab, build 1755 (`sha-b2c7af21`), 2026-11-22: idle Redis cost at STT x1 and x3, a first load run (N=20, 120 s), and the wire capture that explains caveat #79.
- Verdict: A7 PASS (idle HGETALL 631/s → 0.3/s at x1, 1169/s → 0.7/s at x3; idle net out 5.2 / 9.6 MB/s → 7.5 / 7.6 KB/s). A8 FAIL (#80: `{stt:admission}:addrs` always empty on 1755, so multi-STT routing results on 1755 are invalid). #79 explained (redis-py `CLIENT MAINT_NOTIFICATIONS` handshake against Valkey 8.1). Idle SCAN ~21.5/s is the gateway's guard-lease sweep (F-A7-2).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A7-sweep-index-build-1755.md`.

## What it tests and the pass bars
Expectations (orchestrator), as recorded in the result doc §5:
- Idle HGETALL/s ~0 apart from the 600 s full pass: PASS (median 0.3 / 0.7, max 1.0; 0 windows above 5/s).
- Idle SCAN/s ~0 apart from the 600 s pass: PARTIAL (STT's SCAN gone; gateway adds ~21.5/s).
- `addrs` = live workers only (A8): FAIL (0 of 1 and 0 of 3).
- #79 error text on the wire, mapped to a pod: DONE (`CLIENT MAINT_NOTIFICATIONS` from STT).
- First load run N=20, 120 s, STT x1, real engine: no command with failed or rejected calls; 30 003 acked, 0 duplicates.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `a7-first.sh` | First load run on the new image: `w8-setup.sh` snapshot, Redis `INFO all` before/after (errorstat and cmdstat), runs `e4-run.sh` in the background (graceful, 0 kills, N=20, 120 s, hold 60 s, probe `e4-probe-w2d.mjs --log-finals`, agent `lab-realtime-transcription-vllm`, `speech/speech-0.wav`), `err79-wire.sh 60` on the Redis node from +30 s, prints non-zero failed/rejected/error deltas, maps `-ERR` client IPs to pods | `usage: a7-first.sh [vmid=621]` (VM of the node hosting `hope-redis-0`); output `/root/e4/a7-first/`. Calls `/root/e4-run.sh` (`../e4/e4-run.sh`), `/root/err79-wire.sh`, `/root/w8-setup.sh`, `/root/gx.sh` | pve-node1 (wire capture on VM 621, kubectl on 610, probe on 630) |
| `a7-idle.sh` | Idle baseline with no load: sets STT to R replicas (HPA min=max=R, scale, restart), settles 60 s, samples Valkey `INFO all` every 10 s (default 66 samples, one 600 s pass), computes HGETALL/s, SCAN/s, ops/s, net out, ERR/s, clients; lists `{stt:admission}:addrs` against live `stt:worker:*`; counts retained session hashes | `usage: a7-idle.sh [replicas...]` (default `1 3`); env `IDLE_DIR` (default `/root/e4/a7-idle`), `SAMPLES` (default 66) | pve-node1 (kubectl and valkey-cli via gx.sh 610) |

Shared helpers: `w7/err79-wire.sh` (node `tcpdump` in the Valkey pod's netns, server-to-client direction only, keeps only matched `-ERR` lines and client addresses), `w7/deploy-build.sh`, `../e4/e4-run.sh`, `bootstrap/pve/gx.sh`. The later generalisation of `a7-first.sh` is `w7/first-load.sh <name> [vmid]` (used by A9).

## How to run
1. Roll the build onto the lab by digest (the 1755 rollout ran 06:17-06:20 UTC with `kubectl set image`, after prune + fstrim of all lab nodes 06:12-06:16; `w7/deploy-build.sh <tag>` is the scripted form). Approval: orchestrator; the result doc records no per-step owner word.
2. Gate: `local-lvm` below 86.5 % (84.15 % before pulls, 85.36 % after, 83.95 % after pruning 1754 images).
3. `/root/a7-first.sh` (06:21:15-06:24:45 UTC), then `/root/a7-idle.sh` (x1 06:24:48-06:38:59, x3 06:38:59-06:54:25).
4. #80 check by hand (06:30): `HLEN {stt:admission}:addrs` x 200 at 50 ms; HKEYS/HDEL over 30 s. SCAN attribution by hand: `CLIENT LIST` x 60 at 1 s, then x 30 with idle times, `MONITOR` 5 s (SCAN lines only), around 06:4x.
5. Pull `/root/e4/a7-first/` and `/root/e4/a7-idle/` to a dev machine, gitleaks, store under `A7-raw/b1755-sha-b2c7af21/`.

## Outputs and where results land
- Host: pve-node1 `/root/e4/a7-first/` (`a7-first.log`, `setup.txt`, `redis-before.txt`, `redis-after.txt`, `wire.txt`, `events.log`, `probe.json`, `verify.*`, `etcd.txt`, `local-lvm.txt`, `resources/`) and `/root/e4/a7-idle/` (`a7-idle.log`, `x1-samples.txt`, `x3-samples.txt`).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A7-sweep-index-build-1755.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/A7-raw/b1755-sha-b2c7af21/` (`a7-first/`, `a7-idle/`).

## Cleanup and restore
- `a7-idle.sh` leaves hope-stt at the last replica count (3) with HPA min=max=3; no trap and no restore step recorded in the result doc (the A9 chain keeps STT at x3).
- `a7-first.sh` has no trap; the probe's closed sessions stay in Redis for their TTL.
- `err79-wire.sh` is read-only, no Valkey config change.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| a7-first | 2026-11-22 06:21:15-06:24:45 | PASS | N=20, 120 s, STT x1: 30 003 acked, 0 dup; errorstat_ERR +954 (4.5/s), HELLO +975; wire: 239 of 239 `-ERR` = `MAINT_NOTIFICATIONS` to the STT pod |
| a7-idle x1 | 2026-11-22 06:24:48-06:38:59 | PASS | 65 windows: HGETALL median 0.3/s, SCAN median 21.6/s (max 363), net out 7.5 KB/s; addrs 0 of 1 live (#80) |
| a7-idle x3 | 2026-11-22 06:38:59-06:54:25 | PASS (sweep) | HGETALL median 0.7/s, SCAN 21.4/s, net out 7.6 KB/s; addrs 0 of 3 live (#80) |
| #80 check | 2026-11-22 06:30 | FAIL | HLEN addrs 0 in 200 of 200 samples |

## Known script bugs and deviations
- D-1: build 1755 regression (#80, F-A7-3): the A8 prune deleted every live STT address each beat (decoded field names compared with undecoded `ZRANGEBYSCORE` bytes), so multi-STT routing, spread and failover results from 1755 are invalid; the x3 idle is valid for the sweep and SCAN only. Fixed as A8b in build 1756 (see `../a9/`).
- D-2: the 1754 comparison figures are single 10 s windows; the 1755 figures are medians of 65 windows.
- D-3: `POD_IP=` shows empty in `setup.txt` because `kubectl set env --list` omits `valueFrom` values; the pod has it.
- D-4: reclaimed-entry counts (XAUTOCLAIM) NOT CAPTURED: Redis counts calls only and the STT pod's logs went with its 06:24 restart. LATENCY not read in the first run.
- D-5: MONITOR output beyond the SCAN lines was not kept; the SCAN attribution is quoted in the result doc only.
- D-6: two pods without an IP at capture time (`hope-guardrail-…-csrs9`, `hope-redis-exporter-…-ljtjh`) not analysed.
