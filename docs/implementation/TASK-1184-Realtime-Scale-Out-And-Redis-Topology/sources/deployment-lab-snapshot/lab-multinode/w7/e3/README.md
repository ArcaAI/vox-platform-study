# E-3 — Durability: `appendfsync always` vs `everysec` + `WAITAOF local` (Profile S)

## Summary
- Tests Redis AOF durability settings against the single audio writer at 100 streams: A `everysec`/`none`, B `always`/`none`, C `everysec`/`local` (`WAITAOF 1 0`).
- Verdict: Profile S = `appendfsync everysec` + `sttStreaming.audioDurabilityLevel=local` (C: 950/950 waits met, p99 73.1 ms, no measurable cost). B (`always`) is not viable with the single-connection writer: all 100 sessions shed with `1013 AUDIO_BACKPRESSURE`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-3-durability-appendfsync-vs-waitaof.md`.

## What it tests and the pass bars
- Profile S durability level (§5.3/§6.2): an acked audio frame is never lost across a Redis crash or node power loss (AC-3, proven by E-4 at the level chosen here).
- Window validity (OD-W7-6): etcd WAL fsync p99 below the 50 ms re-run line; > 10 ms is flagged. Measured 13.2-15.0 ms (flagged, valid), no leader changes.
- Cost comparison at N=100 sessions, 180 s of audio, 80 ms frames, 100 ms stagger: sessions started/completed/lost, close codes, XADD p50/p95/p99, durability wait p50/p99 and met/unmet, ingest frames dropped, EOU→final p50/p95, driver lag p95.
- Numeric pass bars: not stated as thresholds in the result doc beyond the validity rule above; the verdict is comparative.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e3-run.sh` | One variant: `CONFIG SET appendfsync` on `hope-redis-0`, pins `hope-api` HPA to 1/1, sets `sttStreaming.audioDurabilityLevel` via `/root/lab-settings.sh` (= `bootstrap/guest/lab-settings.sh`), restarts `hope-api`, 30 s settle, Redis snapshot, runs `stt-concurrency.mjs` on lab-load, second snapshot, Prometheus window via `/root/hope-prom.py`, etcd control via `/root/etcd-control.sh`, `pvesm status`, `/root/resources-export.sh` | `usage: e3-run.sh <variant> <appendfsync> <durability-level> [n=100] [duration-s=180]`; load driver env: `HOPE_API_URL=http://api.hope.invalid`, `HOPE_STT_AGENT_SLUG=realtime-transcription-en`, sources `/root/lab-secrets/loadgen.env` on lab-load (secret path only; no values here) | pve-node1 as root; drives lab-srv-1 (610, kubectl) and lab-load (630, driver) through `/root/gx.sh` |

Shared helpers it calls: `bootstrap/pve/gx.sh` (as `/root/gx.sh`), `bootstrap/guest/lab-settings.sh`, `w7/hope-prom.py`, `w7/etcd-control.sh`, `w7/resources-export.sh`.

## How to run
1. Push `e3-run.sh` to pve-node1 `/root/`; helpers `/root/lab-settings.sh`, `/root/hope-prom.py`, `/root/etcd-control.sh`, `/root/resources-export.sh` must already be there (approval: not recorded for the 2026-11-21 runs).
2. Gate: `local-lvm` below 86.5 % (`pvesm status`). Measured 86.41-86.42 % during the runs.
3. Warm-up on lab-load: N=100, 60 s (`results/e3-warmup2`): 100/100 started, 0 lost. Needs SYSTEM `stt.streaming.maxConcurrent=300` and an STT restart (CPU auto-detect gave 5).
4. Run in order, 60 s apart: `/root/e3-run.sh A everysec none`, `/root/e3-run.sh B always none`, `/root/e3-run.sh C everysec local`.
5. Wait for `done window=…` in `/root/e3/<V>/events.log`.
6. Pull `/root/e3/<V>/` and the resources export to a dev machine, gitleaks, store as `E-3-raw/{A,B,C}/`.

## Outputs and where results land
- Host: pve-node1 `/root/e3/<V>/{events.log,redis-before.txt,redis-after.txt,driver.txt,report.json,prom.txt,etcd.txt,local-lvm.txt,resources/}`; on lab-load `/opt/loadgen/results/e3-<V>/`.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-3-durability-appendfsync-vs-waitaof.md`.
- Raw: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-3-raw/{A,B,C,resources}/`.

## Cleanup and restore
- The script has no EXIT trap and no `restore` subcommand (the header comment mentions `e3-run.sh restore`, which does not exist in the script).
- State left after E-3 (result doc §8): `appendfsync everysec` (as before); `audioDurabilityLevel=local` kept for E-4; `hope-api` HPA pinned at 1 for E-4 and restored to 1-3 after E-4; `stt.streaming.maxConcurrent=300` kept.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| warm-up | 2026-11-21 | PASS | N=100, 60 s, 100/100 started, 0 lost (first warm-up admitted only 5: STT capacity guard) |
| A | 2026-11-21 | PASS | `everysec`/`none`: 100/100/0, XADD p50/p95/p99 0.69/9.4/48.2 ms, EOU→final p50 587 ms |
| B | 2026-11-21 | FAIL | `always`/`none`: 0/100 completed, 1013 `AUDIO_BACKPRESSURE` ×100 within ~50 s, XADD ≥ 2.5 s |
| C | 2026-11-21 | PASS | `everysec`/`local`: 100/100/0, waits 950/0 met/unmet, wait p50/p99 3.3/73.1 ms, XADD p99 42.4 ms |

Times of day: not recorded in the result doc.

## Known script bugs and deviations
- D-1: an orchestrator bug ran `config get` / `info commandstats` as shell commands, so variant A has no commandstats snapshot. Fixed in `e3-run.sh` for B and C. Affected: A.
- D-2: B's `redis-before.txt` was taken after `CONFIG SET always` (script order). By design, noted in the doc.
- D-3: first warm-up admitted only 5 sessions (STT `max_concurrent_streams` auto-detect on a CPU pod); fixed by SYSTEM `stt.streaming.maxConcurrent=300` plus an STT restart. Lab-only setting, kept.
- D-4: the header comment refers to `e3-run.sh restore`, which is not implemented; restore was manual. Not fixed.
- Caveat: synthetic STT engine and one gateway + one STT pod; the 258 fdatasync/s consumer NVMe sets B's cliff.
- The resources section of the result doc was back-filled 2026-11-21 (`resources-export.sh`); hypervisor resolution "day".
