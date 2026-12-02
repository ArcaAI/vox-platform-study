# THP — lab-cpu-4 soft lockups: cold-start 7 GiB touch test (before/after host THP defrag change)

## Summary
- Tests whether guest soft lockups on lab-cpu-4 (VM 623) after a power-cycle come from host THP direct compaction: cold-start the VM and touch 7 GiB of guest RAM, with host `defrag=madvise` and then `defrag=defer`.
- Verdict: reproduced under `madvise` (62 soft lockups in 16 min, touch unfinished after 15 min), gone under `defer` (0 lockups, touch 7.3 s). The fix (`defrag=defer`) was applied on the host with the owner's word.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/LAB-lab-cpu-4-soft-lockups.md`.

## What it tests and the pass bars
- Verify (from the doc §4): "a load on lab-cpu-4 right after a boot with 0 soft lockups, and `compact_stall` flat across it".
- Test: `qm shutdown` + `qm start` 623 (new QEMU process, guest RAM must be faulted in again), 60 s settle, then in the guest 3 GiB anonymous memory held by python while 4 GiB is written to `/dev/shm` (7 GiB at once, RAM only, no disk writes), two rounds (cold, warm). Records host `/proc/vmstat` deltas (compact_*, allocstall, thp_fault_*, pswp*), guest soft-lockup count, touch throughput, QEMU RSS and AnonHugePages.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `thp-touch.sh` | Records THP/defrag state, free memory and buddyinfo; shuts down and restarts VM 623; waits for the guest agent; writes a guest-side `touch.sh`, pushes it to `/root/thp-touch-guest.sh` in VM 623 and launches it detached (`setsid nohup`; the agent can stall during lockups); polls up to 20 min; collects guest lockup list and vmstat deltas | `usage: thp-touch.sh <tag>` (`before-madvise`, `after-defer`). Output `/root/thp/<tag>/` (`run.log`, `vm0/1/2.txt`, `buddy-before/after.txt`, `guest-lockups.txt`). Calls `/root/gx.sh`, `/root/push.sh`; reads `/var/run/qemu-server/623.pid`, `/sys/kernel/mm/transparent_hugepage/*`, `/proc/vmstat`. Hard-coded VM 623 | pve-node1 (guest part runs in VM 623) |

Shared helpers: `bootstrap/pve/gx.sh`, `bootstrap/pve/push.sh`.

## How to run
1. Cordon lab-cpu-4 (`kubectl cordon lab-cpu-4`); nothing of HOPE may be scheduled there (its pods qdrant-0, mlflow, tts#1, alloy restart with it). Approval: owner "Yes, apply and verify", 2026-11-25, L-LAB session.
2. Push `thp-touch.sh` to pve-node1 `/root/` (it uses `gx.sh` and `push.sh` already there).
3. "Before" run: `bash /root/thp-touch.sh before-madvise` (host `defrag=madvise`). Started 15:59:20/27Z.
4. Apply the host change (own approval: owner "Yes, apply it", relayed, plus "Yes, apply and verify"): `echo defer > /sys/kernel/mm/transparent_hugepage/defrag` and `/etc/tmpfiles.d/thp-defrag.conf` with `w /sys/kernel/mm/transparent_hugepage/defrag - - - - defer`. Applied 16:15:46Z.
5. "After" run: `bash /root/thp-touch.sh after-defer` (16:17:39/46Z).
6. Uncordon lab-cpu-4 (16:20Z). Pull `/root/thp/` and store as `LAB-raw/thp-before-after.tgz` (gitleaks first).

## Outputs and where results land
- pve-node1: `/root/thp/<tag>/` (see Files); guest: `/root/thp-touch.out`, `/root/thp-touch-guest.sh` in VM 623.
- hope-v2: `results/LAB-lab-cpu-4-soft-lockups.md` (§6 tables); raw `results/LAB-raw/thp-before-after.tgz`.

## Cleanup and restore
- Touch processes killed and `/dev/shm/thp-touch` removed (16:15Z after the "before" run, which was killed at > 3 min with dd at 1.0 of 4 GiB).
- lab-cpu-4 uncordoned 16:20Z after "after"; pods Running.
- Host change revert: `echo madvise > /sys/kernel/mm/transparent_hugepage/defrag; rm /etc/tmpfiles.d/thp-defrag.conf` (logged in LAB-DRIFT 2026-11-25T16:15:46Z).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| `before-madvise` | 2026-11-25 15:59 start | lockups reproduced | 62 soft lockups in 16 min, touch never finished, QEMU fault-in about 2.5 MiB/s, host compact_fail 99 % |
| `after-defer` | 2026-11-25 16:17 start | PASS | 0 lockups, 7 GiB touch in 7.3 s cold, `compact_stall` +7 |

## Known script bugs and deviations
- D-1: the "before" run was killed by hand at 16:15 (the touch never finished); the script's 20 min poll limit was not reached. Not a script bug.
- D-2: root cause is strongly supported, not proven by a live compaction trace (`perf trace`/ftrace not run); stated in the result doc.
- D-3: vmstat counters in the doc's §2 are cumulative over 17 days; the script records deltas per test only.
