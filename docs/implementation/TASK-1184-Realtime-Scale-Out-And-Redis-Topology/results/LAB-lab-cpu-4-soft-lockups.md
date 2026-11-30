# LAB: lab-cpu-4 (VM 623) guest soft lockups: host THP direct compaction under memory overcommit (2026-11-25)

## Summary
- **Cause (strongly supported, not proven by a live capture):** the guest's CPUs stall in `clear_page_erms`, zeroing pages it is touching for the first time. That is 55 of the 78 lockups in boot −1. QEMU backs guest RAM with transparent huge pages (`MADV_HUGEPAGE`), and the host's THP `defrag=madvise` makes each first touch of a 2 MiB guest region synchronously compact host memory. The host is overcommitted (VM RAM about 264 GiB on 251 GiB, swap 8/8 GiB full) and fragmented (node 0 has 20 free order-9 blocks, node 1 none at order ≥ 9). Compaction is mostly failing: 601 875 `compact_stall`, 465 125 `compact_fail` since the host booted 17 days ago.
- **Why only lab-cpu-4:** it is the only lab VM that keeps being power-cycled (E-18 / E-7 node kills: 5 boots since 11-23), so after every boot it must fault its 12 GiB back in. lab-cpu-2/3 have been up 4–5 days and are fully resident (RSS 24 / 12 GiB); lab-cpu-4 holds 6.8 GiB, all of it huge pages. The lockups cluster in the first heavy loads after a boot (W9 09:17–09:36Z) and in a later image/model-cache burst (12:56–13:08Z).
- **Recommended fix (host setting, needs the owner's word):** `echo defer > /sys/kernel/mm/transparent_hugepage/defrag`. A THP fault then falls back to 4 KiB pages at once and kcompactd/khugepaged compact in the background. It takes effect at runtime, is reversed by writing `madvise`, and persists via a tmpfiles.d line. Second recommendation: reduce host memory overcommit before VM 200 (64 GiB, GPU passthrough) comes back at teardown.
- **Status (updated 16:20Z): FIXED and verified.** With the owner's word, `defrag=defer` was applied at 16:15:46Z and persisted (§6). The same cold-start test went from 62 soft lockups to 0, and from a 7 GiB touch still unfinished after 15 min to one that took 7.3 s.

## 1. Setup / procedure (read-only, owner's "Yes, investigate", relayed 2026-11-25)
| Check | Command (host pve-node1 unless noted) |
|---|---|
| VM configs 621/622/623 | `qm config` (diffed) |
| Host kernel / journal at the lockup times | `dmesg -T`, `journalctl -k` and journal 16:15–16:40 local (= 09:15–09:40Z) |
| Host memory / NUMA / THP / KSM / swap / compaction | `free`, `swapon`, `numactl -H`, `/sys/kernel/mm/transparent_hugepage/*`, `/sys/kernel/mm/ksm/*`, `/proc/vmstat`, `/proc/pressure/memory`, `/proc/buddyinfo` |
| Per-VM NUMA memory, swap, affinity, THP | `numastat -p <qemu pid>`, `/proc/<pid>/status` (VmSwap, Cpus_allowed_list), `smaps_rollup` (AnonHugePages) |
| Guest stacks, clocksource, steal, disks | in each guest: `journalctl -b -1 -k` (lockup RIPs and traces), `current_clocksource`, `/proc/stat` steal, `lsblk`/`findmnt` |
| Live rates during E-2 (lab-cpu-4 cordoned, idle) | `/proc/vmstat` delta over 60 s |

## 2. Results
- **VM config:** lab-cpu-4 is identical to lab-cpu-3 (8 cores, 12 GiB, `cpu: host`, numa 1, balloon 0, q35/OVMF, virtio-blk with iothreads, `cache=writeback` on vda). No `affinity`, `cpuunits` or `cpulimit` is set on any VM (all may run on CPUs 0–95). Each lab CPU VM also has virtio2, a raw file on `medisk` (/mnt/medish: USB exFAT disk), mounted in the guest at `/data-medisk`. lab-cpu-2 and lab-cpu-3 have the same, so it is not specific to lab-cpu-4.
- **Host logs:** no USB/sd/exFAT errors, no I/O errors, no hung tasks or host soft lockups, no MCE/EDAC/thermal events at the lockup times. One `ghes_notify_nmi took 1.1 ms` on 11-23; daily NIC link flaps at 03:10 local, unrelated.
- **Guest lockup RIPs (boot −1, 78 lockups):** `clear_page_erms` 55, `smp_call_function_single` 10, `smp_call_function_many_cond` 9, `__pv_queued_spin_lock_slowpath` 4, `rep_movs_alternative` 2.
  - Typical trace: an ext4 buffered write (s3fs, longhorn-manager, runc, containerd) → `filemap_alloc_folio` → `__alloc_pages` → `clear_page_erms`, stuck 21–54 s.
  - The IPI and spinlock RIPs are the usual followers when one vCPU is held: the others wait on it.
- **Guest clock/steal:** kvm-clock on all three. Steal is negligible (lab-cpu-2 0.002 %, lab-cpu-3 0.003 %, lab-cpu-4 ≈ 0). No clocksource-unstable messages. So the vCPUs are not starved of host CPU; they are blocked inside a memory access.
- **Host memory:**

| Item | Value |
|---|---|
| RAM | 251 GiB total, 205 used, 33 free, 45 available |
| Swap | 8/8 GiB used (full); `pswpout` 5.0 M, `pswpin` 3.0 M pages since boot |
| NUMA | node 0 127 GiB with 27 GiB free; node 1 127 GiB with 6.4 GiB free; `numa_miss` 662 M |
| Fragmentation (`buddyinfo`, Normal zone) | node 0: 20 free order-9 blocks, 0 at order 10; node 1: 0 at order ≥ 9 |
| THP | `enabled=madvise`, `defrag=madvise` (direct compaction for madvised regions, i.e. QEMU guest RAM) |
| Compaction since boot (17 d) | `compact_stall` 601 875, `compact_fail` 465 125 (77 %), `allocstall` 277 694 |
| Memory PSI | some/full avg60 3.36 %, avg300 1.80 % (during E-2) |
| KSM | `ksmtuned` active, KSM currently off (`run=0`), 4.99 M pages still merged (about 19 GiB) |
| VM RAM configured, running VMs | about 264 GiB (lab 610–630: 152 GiB; GitLab 410/411, the legacy database/redis VMs, 400/402, 201). VM 200 (64 GiB, GPU passthrough) is stopped while its GPUs are in the lab |

- **Per-VM residency:**
  - lab-cpu-2 RSS 24.3 GiB, of which 13.4 GiB THP;
  - lab-cpu-3 12.0 GiB, 1.5 GiB THP;
  - **lab-cpu-4 6.8 GiB, all 6.8 GiB THP, 26 min after its boot**;
  - lab-gpu-1 23.3 GiB, 16 MiB THP (passthrough memory is pinned).
  - lab-cpu-4 has 0 MiB in swap; the long-running VMs have 0.2–1.2 GiB swapped.
- **lab-cpu-4 boots:** 11-23 13:58, 14:05 and 15:26; 11-25 08:46 (E-7 CPU) and 14:23 (E-7 retry). Lockups: 39 in the 11-23 → 11-25 boot, 78 in the 08:46–14:21Z boot.
- **Live 60 s sample during E-2 (lab-cpu-4 idle):** `compact_stall` +3, `allocstall_movable` +2, no swap-out, no new THP faults. The pressure is present but low while nothing on the host is faulting in fresh memory.

## 3. Analysis
1. A vCPU stuck for 20–54 s in `clear_page_erms` is not doing 20 s of work: zeroing 4 KiB takes about 1 µs. The vCPU thread is blocked on the host while the guest touches a page that has no backing yet. With THP on QEMU's RAM, that first touch is a 2 MiB host fault, and under `defrag=madvise` the faulting thread compacts synchronously. On a host this fragmented and overcommitted, compaction fails three times out of four and loops through reclaim and swap, which is full. That fits multi-second stalls on exactly the VM that is still faulting its RAM in.
2. QEMU's main loop shares those stalls (memory-slot updates, the BQL), which matches `qmp quit` timing out at the 14:22Z kill.
3. The other lab VMs avoid it because their RAM was faulted in days ago, while the host still had free contiguous memory.
4. **Not proven:** a live capture (`perf trace`/ftrace of `mm_compaction_begin` on the QEMU vCPU threads during a lockup) would prove it. That needs a reproduction (a load on lab-cpu-4 right after a boot) and is a change in itself.

## 4. Findings → recommended fix (each needs the owner's word)
1. **Host THP defrag `madvise` → `defer`** (`echo defer > /sys/kernel/mm/transparent_hugepage/defrag`; persist with `/etc/tmpfiles.d/thp-defrag.conf`: `w /sys/kernel/mm/transparent_hugepage/defrag - - - - defer`).
   - Effect: page faults stop compacting synchronously; THP comes later through khugepaged.
   - Risk: low, at runtime, reversible. Existing huge pages are untouched.
   - Verify: a load on lab-cpu-4 right after a boot with 0 soft lockups, and `compact_stall` flat across it.
2. **Reduce host overcommit before teardown.** Returning VM 200 needs 64 GiB pinned (vfio) on a host with 33 GiB free and full swap. Stopping lab-gpu-1/2 frees 48 GiB, leaving it about 16 GiB short. Shut down the other lab VMs (or at least lab-cpu-1/2, 48 GiB) before starting VM 200, and check `free`/`buddyinfo` first.
3. **Optional:** larger host swap, or a zram tier, so reclaim has room. KSM/ksmtuned: leave as is (it is off now); its 19 GiB of merged pages break into copies on write, which adds to the fault work but is not the trigger.
4. **For lab results:** lockups follow a power-cycle plus a load. Runs that place realtime pods on a freshly booted VM read the host, not HOPE. The first hours after a node-kill experiment are not a clean baseline until fix 1 is in.

## 5. Caveats
- Read-only: no live trace of compaction on the QEMU threads during a lockup (§3 #4).
- The vmstat counters are cumulative over 17 days, not split by VM. The link to lab-cpu-4 rests on the stacks, the THP residency and the boot timing.
- lab-cpu-1/3 keep no persistent guest journal, so their lockup count is unknown (lab-cpu-2: 0 since 08:00 11-25).

## 6. Fix applied and verified (owner: "Yes, apply it" relayed, plus "Yes, apply and verify" in the L-LAB session)
- **Change (16:15:46Z, pve-node1):** `/sys/kernel/mm/transparent_hugepage/defrag` `madvise` → `defer`, plus the new `/etc/tmpfiles.d/thp-defrag.conf` (`w /sys/kernel/mm/transparent_hugepage/defrag - - - - defer`). `enabled` stays `madvise`. Nothing else changed.
  - **Revert:** `echo madvise > /sys/kernel/mm/transparent_hugepage/defrag; rm /etc/tmpfiles.d/thp-defrag.conf`. Logged in LAB-DRIFT.
- **Test** (`w7/thp/thp-touch.sh`, identical before and after; lab-cpu-4 cordoned):
  - `qm shutdown` + `qm start` 623, so a new QEMU process must fault all guest RAM in again;
  - 60 s settle, then in the guest: 3 GiB anonymous memory held by python while 4 GiB is written to /dev/shm (7 GiB at once, RAM only), twice;
  - host `/proc/vmstat` deltas and the guest's soft-lockup count.

| | Before: `madvise` (15:59Z start) | After: `defer` (16:17Z start) |
|---|---|---|
| Guest soft lockups after the cold start | **62** in 16 min (8 at 16:02, all 8 vCPUs 21–23 s; 1–10 per minute to 16:15). Guest load average 80 | **0** (none during the boot or the touch; still 0 at 16:20) |
| 7 GiB touch | **never finished:** dd at 1.0 of 4 GiB after > 3 min; killed at 16:15 | **7.3 s** cold (anon 3 GiB 2.6 s + shm 4 GiB 4.7 s); warm round 4.9 s |
| QEMU fault-in | about 2.5 MiB/s (RSS 10.07 → 10.48 GiB in 3.6 min), QEMU at 5.3–5.6 cores | RSS 5.0 → 12.1 GiB in 25 s |
| Host `compact_stall` / `compact_fail` (boot + first 67 s of touch) | 1 133 + 1 161 / 1 133 + 1 152 (99 % failed); then about 160 per 40 s while stalled | **7 + 0 / 7 + 0** |
| Host `allocstall_movable` | 555 + 1 003 | **5 + 0** |
| `thp_fault_alloc` / `thp_fault_fallback` | 2 589 + 1 799 / 0 + 67 | 2 399 + 2 256 / 178 + 1 303 (falls back to 4 KiB pages instead of compacting) |
| Host swap-out during the test | 860 pages | 0 |
| Guest agent | timed out repeatedly during the stall | answered throughout |

- **Reading:** the fault is reproduced on demand under `madvise` and gone under `defer`. The cost is that more guest memory is backed by 4 KiB pages at first (khugepaged can collapse it later). That is a minor TLB cost, against vCPU stalls of 20–50 s.
- The host is still overcommitted with full swap (§4 #2, #3). The fix removes the stall mechanism, not the overcommit, so the VM 200 teardown caution stands.
- lab-cpu-4 uncordoned at 16:20Z; its pods (alloy, mlflow, qdrant-0, tts#1) are Running.

Raw: `LAB-raw/thp-before-after.tgz` (run.log, vmstat snapshots and buddyinfo for both runs, the guest lockup list, the script).

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/thp/README.md`.
- Entry script (pve-node1): `bash /root/thp-touch.sh <before-madvise|after-defer>` with lab-cpu-4 cordoned; the host change in between needs the owner's word.
- Raw data: `LAB-raw/thp-before-after.tgz`.
