# E-15: Longhorn write overhead and volume reattach (Profile M, lab)

## Summary
- Status: **Run 2026-11-28 00:26–01:31 UTC; results in §2–§9.** 0 acked writes lost in all 4 power-offs. **C3 passes; C1 and C4 fail their bars; C2 is informational.** Lab restored, test data deleted, local-lvm 84.60 %.
- **C1 fails on IOPS:** Longhorn 4 KiB random-write IOPS was 6–22 % of `local-strict` (bar ≥ 33 %), and 1 MiB writes reached 26–32 %. fdatasync p99 passed (0.35–1.24×). But Longhorn's fdatasync was *faster* than the local disk beneath it, so whether a Longhorn ack means stable media was not shown (F-E15-2).
- **C4 fails narrowly:** reattach after the attached node's power-off took 426.8 s and 423.3 s (bar ≤ 420 s). It is about 46 s to detect the node + **300 s default toleration** + about 62 s attach-detach sync after a Multi-Attach error + about 15 s attach and start (F-E15-1).
- **C3 passes:** a replica node's power-off stalled writes for 8.27 / 8.28 s (Longhorn's 8 s replica timeout), and the volume was healthy 83 / 84 s after `qm start`. **C2:** Longhorn costs 6–13 % of XADD ops/s at `everysec`.
- **r3 (2026-11-29, §12–§13): boot gate (k3s-agent `RequiresMountsFor=/data /data-medisk` on lab-cpu-1..4) held in 3 of 3 boots. C4t b PASSES (132.7 s, 0 lost), so F-E15-1 is fixed 2/2 (112.6 / 132.7 s). C5 FAILS: powering off both replica nodes lost 24 acked fsync'd writes (the last ~2.4 s; one 4 KiB block zero-filled after auto-salvage), confirming F-E15-2.** A chain bug kept both nodes off ~78 min instead of 240 s; lab green afterwards.
- **r2 (2026-11-29, §10–§11): C4 with `tolerationSeconds: 30` PASSES once: reattach 112.6 s (r1 426.8 s), 0 acked lost.** C4t b and the both-replica case C5 were not run: after the power-off lab-cpu-1 booted with neither `/data` nor `/data-medisk` mounted (F-E15-3 widened), so Vault-2, PG-2 and Valkey-1 ran on empty root-disk dirs for ~22 min. Fixed with the user's word (mount + pod restarts), no data lost, lab green.
- **Incident (F-E15-3):** after the 2nd power-off, lab-cpu-1's `/data-medisk` was not mounted at boot (fsck killed), so SILO ran on 3/4 drives for 8 min. Fixed by one `mount` (user's word); SILO 4/4.

## 1. Pre-flight and plan

### 1.1 What E-15 must answer
From README §6 (E-15, OD-18/OD-23) and research Q-7:
- What Longhorn adds to the write path: fsync p99, IOPS and throughput, against `local-strict` on the same disk. Q-7 marked this UNVERIFIED on Proxmox virtual disks.
- What it adds to the Valkey XADD path. Valkey stays on `local-strict` under OD-23, so C2 is a check of that decision, not a candidate for change.
- How long a volume takes to reattach after a node power-off with "Pod Deletion Policy When Node is Down" set. Q-7 quotes 1–7 min from the docs.
- Whether data acked before the power-off survives.

README §6 says "within the targets set in Q-7", but Q-7 sets no numbers. The bars in §1.5 are therefore **proposed**, and the orchestrator accepts or changes them before the run.

### 1.2 Lab state at pre-flight (2026-11-28, read-only checks)
| Item | Value |
|---|---|
| Longhorn | v1.12.2: manager, engine, ui and instance-manager on lab-cpu-1..4; CSI sidecars from the 2026-10-28 builds |
| Longhorn nodes | lab-cpu-1..4, all Ready and schedulable. Disk `/data/longhorn` on each (lab-cpu-1/2 147 GiB `vdb`, lab-cpu-3/4 40 GiB `vdb`); 0 storage scheduled |
| Longhorn volumes | 0. No PVC uses a Longhorn class |
| Settings | `node-down-pod-deletion-policy=delete-both-statefulset-and-deployment-pod`; `default-replica-count=2`; `default-data-locality=disabled`; `replica-soft-anti-affinity=false`; `engine-replica-timeout=8` s; `replica-replenishment-wait-interval=600` s; `auto-delete-pod-when-volume-detached-unexpectedly=true`; `node-drain-policy=block-if-contains-last-replica`; `storage-over-provisioning-percentage=100`; `storage-minimal-available-percentage=25` |
| Storage classes | `longhorn-replicated` (driver.longhorn.io, 2 replicas, `best-effort` locality, ext4, `staleReplicaTimeout 30`, WaitForFirstConsumer, Delete); `longhorn-static`; `local-strict` and `local-path` (both rancher.io/local-path on `/data/local-path`, WaitForFirstConsumer); `local-medisk` |
| Stale Longhorn pods | `csi-attacher-…-6cwzx` and `csi-snapshotter-…-jmhm7` in ContainerStatusUnknown, `longhorn-ui-…-fwpxg` in Error, all 7 d 18 h old and left over from E-12's disk stalls. A second replica of each is Running. Left as they are and recorded here; not part of E-15 |
| iscsid | active on lab-cpu-1 and lab-cpu-3 (checked) |
| fio | 3.36 on lab-cpu-1 and lab-cpu-2; **not installed** on lab-cpu-3 |
| Valkey image | `valkey/valkey:9.1.3@sha256:3add1a33…` already on the nodes (has `valkey-server` and `valkey-benchmark`), so C2 pulls no new image |
| Pods on lab-cpu-1 | `hope-api` (the only api pod), `hope-stt` (1 of 2), `hope-stt-batch-temporal`. No data-tier primaries |
| Pods on lab-cpu-2 | `hope-valkey-0`, `hope-valkey-sentinel-1`, `hope-vault-0`, `hope-silo-ha-0`, the CNPG operator, barman-cloud, a PgBouncer pooler |
| Pods on lab-cpu-3 / -4 | `hope-silo-ha-3`, Temporal and Temporal UI / `hope-silo-ha-2`, `hope-valkey-2` |
| Production Valkey durability | `appendfsync everysec` + `WAITAOF 1 0` (E-3 verdict) |
| Pod eviction after NotReady | no `default-*-toleration-seconds` flag set on the API server, so the k8s default of 300 s applies |
| local-lvm | **85.63 %** (1 793 056 768 KiB; 1 point ≈ 17.9 GB). That is 0.87 points (about 15.6 GB) under the 86.5 % start gate and 2.37 points under the 88 % stop |
| medisk | 81.01 %. Not used by E-15 |
| lab-cpu-1 root | 87 % (50 of 60 GB, including the stray root-disk dirs left for lab teardown). E-15 writes only to `/data` |

### 1.3 Placement
- **lab-cpu-1 is the attached node** for every case. It has fio, holds no data-tier primary, and its `/data` has 116 GiB free.
- To keep test replicas off lab-cpu-2 (Valkey, Vault, the pooler), E-15 adds a Longhorn node tag `e15` to lab-cpu-1, -3 and -4. The test classes then set `nodeSelector: "e15"`, and the tags come off in cleanup.
- All test objects go in a new namespace `e15`. The test StorageClasses are lab-only and deleted in cleanup:
  - `e15-lh-2r`: a copy of `longhorn-replicated` with the node selector.
  - `e15-lh-1r-strict`: 1 replica, `dataLocality: strict-local`. This is the Longhorn form of `local-strict` that D-23 allows.
- Nothing in `hope-v2` is changed. The production `longhorn-replicated` class stays as it is.

### 1.4 Cases
**C1: fio overhead.**
- One 4 GiB PVC per class (`local-strict`, `e15-lh-2r`, `e15-lh-1r-strict`), each mounted by an idle `valkey:9.1.3` pod (`sleep infinity`) pinned to lab-cpu-1.
- fio runs on the lab-cpu-1 host against each pod's mount path under `/var/lib/kubelet/pods/…`, so no fio image is pulled.
- Three rounds. The class order rotates each round, to spread the shared-NVMe noise E-0 found.
- Each round, for each class:
  1. **The etcd recipe** (E-0/E-12): 2300 B sequential writes with fdatasync, 22 MiB. Gives fdatasync p50/p99/p99.9.
  2. **4 KiB random write**: direct, iodepth 16, 1 GiB file, 30 s. Gives IOPS and clat p99.
  3. **1 MiB sequential write**: direct, iodepth 4, 30 s, the same file. Gives MB/s.
- Host load (`vmstat`, `iostat` on lab-cpu-1 and pve) is sampled during each step.

**C2: Valkey XADD path.**
- A throw-away standalone `valkey-server` pod (no auth, ClusterIP only, namespace `e15`) on lab-cpu-1 with `appendonly yes`. Its PVC is on each class in turn.
- `valkey-benchmark -n 200000 -c 50 XADD e15:s '*' f <256 B>` runs from the same pod over loopback, so the network is not measured.
- It runs with `appendfsync everysec` (the production setting) and then `always`. `always` stands in for the fsync wait that `WAITAOF 1 0` adds per ack: valkey-benchmark cannot issue WAITAOF after each XADD. This is a stated proxy.
- Records ops/s and p50/p99/p99.9, two runs each.

**C3: a node holding only a replica is hard-stopped (×2).**
- A 2 GiB `e15-lh-2r` volume is attached on lab-cpu-1. Its second replica is on lab-cpu-3 (run 1) or lab-cpu-4 (run 2).
- A writer pod appends `seq,timestamp` lines with `dd oflag=dsync` every 100 ms and prints each acked seq.
- A `kubectl logs -f --timestamps` follower on lab-srv-1 records the acks.
- `qm stop` of the replica node at T+60 s, then `qm start` at T+5 min.
- Records:
  - the longest gap between acks;
  - volume robustness: healthy → degraded → healthy;
  - when the replica rebuild starts and ends;
  - any I/O error in the pod.
- At the end the writer stops and the whole file is checked: every acked seq must be present, and no seq may appear twice.

**C4: the attached node is hard-stopped (×2).**
- Run 1 uses a Deployment (1 replica); run 2 uses a StatefulSet (1 replica). Each has a 2 GiB `e15-lh-2r` volume, the same writer, and replicas on lab-cpu-1 and lab-cpu-3.
- `qm stop 620` (lab-cpu-1) at T+60 s.
- Records each step, watched from lab-srv-1 every second:
  1. node NotReady;
  2. the `node.kubernetes.io/unreachable` taint;
  3. the pod Terminating (expected after the default 300 s toleration);
  4. Longhorn's force-delete;
  5. the new pod scheduled;
  6. VolumeAttachment on the new node;
  7. the pod Running;
  8. the first new ack.
- **Reattach time = `qm stop` → first new ack.** Then the file is checked as in C3.
- `qm start 620` after the first new ack. Records the node's rejoin, that it gets no second attachment, and how long the replica rebuild back onto lab-cpu-1 takes.
- Side effect: the lab's only `hope-api` pod and one `hope-stt` pod are on lab-cpu-1, so the lab api is down until Kubernetes reschedules it, about 5–6 min. No sessions run during E-15. The api's return is recorded (`/health/ready` 200) and the lab is checked with `e14-check.sh` before the next case.

### 1.5 Proposed bars (to be accepted before the run)
| Case | Pass when | Basis |
|---|---|---|
| C1 | `e15-lh-2r` etcd-recipe fdatasync p99 ≤ 3× `local-strict` in the same round, **and** 4 KiB random-write IOPS ≥ 33 % of `local-strict`, in at least 2 of 3 rounds. The numbers for all three classes are reported either way | No Q-7 target exists. A 3× limit keeps a Longhorn volume usable for single-replica stores (OD-23's use) on this lab, where the local p99 itself is 8–17 ms (E-0) |
| C2 | Informational: reported against OD-23. If `e15-lh-2r` with `everysec` costs more than 20 % of XADD ops/s, OD-23's "Valkey on `local-strict`" is confirmed with that number | Valkey placement is already decided |
| C3 | 0 acked seqs lost, 0 duplicates, the pod sees no I/O error, the longest ack gap ≤ 15 s (engine-replica-timeout 8 s + margin), and the volume is healthy again within 10 min of `qm start` | Longhorn should drop the lost replica and keep serving |
| C4 | 0 acked seqs lost, 0 duplicates, and reattach (`qm stop` → first new ack) ≤ 7 min, the top of Q-7's 1–7 min | Q-7, with the deletion policy on |

A failed bar is recorded with its numbers and is not re-run silently.

### 1.6 Disk cost and gates
- Live data at the peak:
  - C1: 1 GiB (local) + 2 GiB (2 replicas) + 1 GiB (1 replica strict) of fio files, plus about 0.1 GiB of ext4 metadata per Longhorn replica.
  - C2: under 0.2 GiB of AOF.
  - C3/C4: under 0.1 GiB of writer data per volume, plus the rebuild copy of used blocks.
- **The estimated peak is about 5 GiB, roughly +0.3 points**, so about 85.9 % from today's 85.63 %. No new images are pulled.
- Gate before each case: local-lvm must be under 86.5 %. If it is not, run `k3s crictl rmi --prune; fstrim /; fstrim /data` on VMs 620–623, the same as E-13 §15 (`lvmgate`, 3 tries). A watcher samples local-lvm every 60 s and stops the chain at 88 %.
- After each case:
  - delete its pods and PVCs;
  - check that the Longhorn volume and its `replicas/` dir on each node are gone;
  - run `fstrim /data` on the nodes that held replicas, and record local-lvm.
- No VM 411 trim is expected.

### 1.7 Approvals needed in this session (the user's own word)
1. `qm stop` / `qm start` of lab VMs: **620 (lab-cpu-1)** in C4 ×2, and **622 (lab-cpu-3)** and **623 (lab-cpu-4)** in C3. These are hard power-offs, as in E-7/E-14.
2. Lab-only Longhorn changes:
   - the `e15` node tag on lab-cpu-1/3/4;
   - the two `e15-*` StorageClasses;
   - the `e15` namespace and its pods.

   All are removed in cleanup.
3. The disk-gate prune and trim on VMs 620–623, if a gate needs it.

**Approved 2026-11-28** by the user's own word in the L-LAB session: "Yes, run E-15 (Recommended)". This covers items 1–3. The orchestrator had not yet accepted the §1.5 bars when the run started. They are applied as written, and every number is reported in full, so the verdict can be re-judged against changed bars.

Not requested and not done: the F-E13-8 cache-error fault injection; any install; any change to the production classes, Longhorn settings, the deletion policy or toleration seconds; VM 411; `/mnt/medish`, the medisk storage, hope-models, hope-vault-init, and the kept PVCs and databases.

### 1.8 Test data and cleanup
- E-15 runs no STT sessions, so it creates **no recordings**. The SILO recordings object count is read before and after each case to prove that.
- Test data is:
  - the fio files;
  - the AOF files and the `e15:s` stream;
  - the writer files.

  All of it lives on the `e15` PVCs and is deleted with them after each case.
- Final cleanup:
  - delete the `e15` namespace;
  - delete the `e15-*` StorageClasses;
  - remove the Longhorn node tags;
  - check that 0 Longhorn volumes and 0 `e15` PVs are left;
  - run `e14-check.sh` and record local-lvm.

  Every step is logged in `LAB-DRIFT.log`.

### 1.9 Estimated duration
About 2.5 h: C1 ~25 min, C2 ~20 min, C3 2 × 15 min, C4 2 × 25 min, plus setup and cleanup.

## 2. Setup as run
- Scripts are in the lab repo `w7/e15/` (commit 6156800, plus the analyser added with this write-up):
  - on the host: `e15chain.sh` (systemd unit `e15chain`);
  - on lab-srv-1: `e15-setup.sh`, `e15-c12.sh`, `e15-c2.sh`, `e15-w.sh`, `e15-watch.sh`, `e15-follow.sh`;
  - on lab-cpu-1: `e15-fio.sh`;
  - run locally: `e15-analyse.py`.
- The scripts matched the repo on all three machines (sha256 prefixes checked after the copy).
- Ran as planned in §1.3–§1.4, with these details:
  - Node tags: lab-cpu-1/3/4 for C1/C2; lab-cpu-1 + the victim for C3; lab-cpu-1 + lab-cpu-3 for C4.
  - Every PVC got the node it was meant to get. C1: `local` on `/data/local-path/…` (`/dev/vdb` ext4); `r2` with replicas on lab-cpu-1 and lab-cpu-3; `r1` on lab-cpu-1 only. Both Longhorn volumes were `/dev/longhorn/pvc-…` ext4.
  - fio files after C1 were 1.1 GiB on each volume.
- Writer: one `seq,epoch,pod` line every ~100 ms, appended with `dd oflag=dsync`. The ack is printed after dd returns. One `kubectl logs -f --timestamps` per pod UID went to lab-srv-1, and the watcher sampled about once a second.
- Lab state at start (00:26:50): e14-check green (pg 3/3, sync_standbys 2, vault 3 unsealed / 1 leader, silo 4/4, valkey replicas 2, 0 pods not ready, 0 nodes not ready), hope-api ready, local-lvm 85.64 %, SILO recordings for 2026/11/28: 0 objects.

## 3. Timeline (UTC, 2026-11-28)
| Time | Event |
|---|---|
| 00:26:48 | chain start; health green; SILO 0 objects; namespace, StorageClasses and tags created |
| 00:27:03–00:45:21 | C1. Round 1 starts 00:28:40, round 3 ends ~00:45. VM 411 quiet gate passed before each round |
| 00:45:21–00:49:5x | C2; then the C1/C2 PVCs are deleted (0 Longhorn volumes, 0 e15 PVs) and `/data` is trimmed |
| 00:51:24.83 | C3a: `qm stop 622` (lab-cpu-3, the replica node); `qm start` at 00:55:27.08; healthy at 00:56:51 |
| 00:59:33.73 | C3b: `qm stop 623` (lab-cpu-4); `qm start` at 01:03:34.94; healthy at 01:05:07 |
| 01:07:44.64 | C4a (Deployment): `qm stop 620` (lab-cpu-1, the attached node); first new ack at +426.8 s; `qm start 620` at 01:14:55.52 |
| 01:17:22 | local-lvm peak, **86.66 %**. The disk gate before C4b ran prune + trim: 86.35 % |
| 01:20:53.17 | C4b (StatefulSet): `qm stop 620`; first new ack at +423.3 s; `qm start 620` at 01:27:58.62 |
| 01:28:09–01:28:10 | lab-cpu-1 boot: the `/data-medisk` fsck reports "clean" and is then killed by SIGTERM, so the disk is not mounted (§6) |
| 01:30:43–01:31:25 | E15-DONE. Restore: namespace, SCs and tags removed (0 PVs, 0 volumes); check shows silo 3/4, 1 pod not ready |
| 01:36:02–01:36:56 | `mount /data-medisk` on VM 620 (user's word). hope-silo-ha-1 Running; SILO 4/4; check fully green |
| 01:37:51 | cleanup prune + fstrim on 620–623: local-lvm 86.38 → **84.60 %** |
| 01:39:25 | lab-side raw copies deleted |

## 4. Results

### 4.1 C1: fio on lab-cpu-1 (`E-15-raw/e15.tgz:c1/*.json`)
| Round | Class | fdatasync p50 / p99 / p99.9 (ms) | 4 KiB randwrite IOPS | randwrite clat p99 (ms) | 1 MiB seq write (MB/s) |
|---|---|---|---|---|---|
| 1 | local-strict | 3.03 / 8.09 / 11.34 | 84 582 | 1.35 | 957 |
| 1 | e15-lh-2r | 1.89 / 9.90 / 17.17 | 5 270 | 23.46 | 250 |
| 1 | e15-lh-1r-strict | 1.45 / 10.03 / 16.58 | 5 931 | 22.68 | 284 |
| 2 | local-strict | 3.52 / 10.81 / 16.71 | 64 758 | 3.33 | 878 |
| 2 | e15-lh-2r | 0.64 / 4.08 / 9.76 | 9 484 | 6.39 | 250 |
| 2 | e15-lh-1r-strict | 0.44 / 3.82 / 5.21 | 14 170 | 4.36 | 282 |
| 3 | local-strict | 3.49 / 10.81 / 23.72 | 66 858 | 3.33 | 952 |
| 3 | e15-lh-2r | 0.65 / 4.08 / 6.32 | 11 338 | 4.62 | 249 |
| 3 | e15-lh-1r-strict | 0.47 / 3.98 / 6.65 | 11 874 | 4.88 | 303 |

| Round | 2r: fdatasync p99 vs local | 2r: IOPS % of local | 1r strict: p99 vs local | 1r strict: IOPS % |
|---|---|---|---|---|
| 1 | 1.22× | 6.2 % | 1.24× | 7.0 % |
| 2 | 0.38× | 14.6 % | 0.35× | 21.9 % |
| 3 | 0.38× | 17.0 % | 0.37× | 17.8 % |

- Medians over the 3 rounds:

  | Class | fdatasync p99 | 4 KiB IOPS | 1 MiB write |
  |---|---|---|---|
  | local | 10.81 ms | 66 858 | 952 MB/s |
  | 2r | 4.08 ms | 9 484 | 250 MB/s |
  | 1r strict | 3.98 ms | 11 874 | 284 MB/s |

- 1 MiB sequential write on Longhorn reached 26–32 % of local.
- **Bar:**
  - fdatasync p99 ≤ 3×: **passes 3/3**.
  - IOPS ≥ 33 %: **fails 3/3**.
  - So **C1 fails**.
- Round 1 is the slowest for every Longhorn number. It ran first on freshly created volumes, while each 1 GiB file was being written for the first time, so Longhorn was allocating space in its sparse replica files (an inference; not separately measured).
- The 1 replica `strict-local` class was no faster than 2 replicas in round 1, and only modestly faster in rounds 2–3, by 25 % / 5 % on IOPS. Most of the cost is the Longhorn engine/iSCSI path, not the second replica (an inference from these numbers).
- Host contention: VM 411 was quiet before each round (quiet.sh). No host iostat exists on pve; per-step host load was **not captured** (planned in §1.4, `iostat` is not installed).

### 4.2 C2: Valkey XADD, 100 000 requests, 50 clients, loopback (`c2.csv`)
| fsync | Run | Class | ops/s | p50 / p95 / p99 / max (ms) |
|---|---|---|---|---|
| everysec | 1 | local | 74 184 | 0.351 / 0.567 / 0.799 / 8.4 |
| everysec | 1 | 2r | 69 686 | 0.367 / 0.663 / 0.959 / 18.1 |
| everysec | 1 | 1r strict | 63 171 | 0.455 / 0.847 / 1.095 / 10.9 |
| everysec | 2 | 1r strict | 71 073 | 0.367 / 0.743 / 0.999 / 9.1 |
| everysec | 2 | 2r | 65 359 | 0.415 / 0.799 / 1.079 / 44.3 |
| everysec | 2 | local | 74 906 | 0.351 / 0.583 / 0.799 / 5.2 |
| always | 1 | local | 2 542 | 18.08 / 35.71 / 49.31 / 84.2 |
| always | 1 | 2r | 6 169 | 5.50 / 18.14 / 21.36 / 39.9 |
| always | 1 | 1r strict | 8 317 | 4.26 / 16.22 / 23.42 / 42.0 |
| always | 2 | 1r strict | 7 981 | 4.59 / 15.85 / 21.12 / 38.6 |
| always | 2 | 2r | 7 759 | 5.06 / 14.14 / 18.40 / 37.9 |
| always | 2 | local | 2 594 | 17.89 / 33.02 / 42.59 / 126.4 |

- **everysec, the production setting:** `e15-lh-2r` costs **6.1 % and 12.7 %** of ops/s against local (run 1, run 2). p99 rises from 0.80 to 0.96–1.08 ms, and max latency from 5–8 ms to 18–44 ms. That is under the 20 % in §1.5, so XADD throughput alone does not decide OD-23. OD-23 stands on its other grounds: double replication, and the CNPG and silo guidance.
- **always, the WAITAOF proxy:** Longhorn is **2.4–3.2× faster** than the local disk. The same pattern appears in C1's fdatasync: a flush on a Longhorn volume completes sooner than on the ext4 `/data` it sits on. See F-E15-2.
- valkey-benchmark `--csv` gives p50/p95/p99/max, not p99.9; p99.9 is **not captured** (§1.4 listed it).
- After C2, each stream was deleted and the AOF rewritten (16 KiB left per volume) before the PVCs were deleted.

### 4.3 C3: hard stop of the node with only a replica (`c3a/`, `c3b/`; `e15-analysis.txt`)
| | C3a (lab-cpu-3, VM 622) | C3b (lab-cpu-4, VM 623) |
|---|---|---|
| Acks / file lines / acks after the file read | 3 883 / 3 859 / 24 | 3 911 / 3 887 / 24 |
| **Acked lost / duplicates / holes / I/O errors** | **0 / 0 / 0 / 0** | **0 / 0 / 0 / 0** |
| **Longest gap between acks** | **8.27 s**, from T0+0.78 s | **8.28 s**, from T0+0.85 s |
| Engine marks the replica ERR | +25.8 s | +26.1 s |
| Volume `degraded` | +46.2 s | +26.1 s |
| Node Unknown + unreachable taint | +53.7 s | +47.2 s |
| `qm start` | +242.2 s | +241.2 s |
| Node Ready | +260.8 s | +260.1 s |
| Replica rebuild (WO) to healthy | +315.5 → **+325.6 s** (~10 s) | +315.4 → **+325.7 s** (~10 s) |
| Healthy after `qm start` | 83.4 s | 84.5 s |

- **Bar: passes on both runs.** 0 lost, 0 duplicates, 0 I/O errors. The stall was 8.27 and 8.28 s against the 15 s limit, and the volume was healthy 83–84 s after `qm start`, well inside 10 min.
- The 8.3 s stall is the `engine-replica-timeout` (8 s). The write to the lost replica waits that long; then the engine drops the replica and acks from the other one.

### 4.4 C4: hard stop of the attached node (`c4a/`, `c4b/`; `kcm-attach-lab-srv-3.log`)
| Step (s from `qm stop 620`) | C4a Deployment | C4b StatefulSet | Source |
|---|---|---|---|
| Last ack before stop | −0.09 | −0.08 | writer |
| Node Unknown + unreachable taint (first sample) | +52.7 | +45.7 | watcher |
| Taint eviction deletes the pod | +352.2 | +345.6 | kube-controller-manager `taint_eviction.go` |
| Replacement pod appears (lab-cpu-4, Pending) | +354.9 | +363.3 | watcher |
| Old VolumeAttachment gone; Longhorn volume `detaching/faulted` for ~1 s, then `detached` | +354.9 → +357.1 | +346.7 → +348.4 | watcher |
| "Multi-Attach error: volume is already … attached" to lab-cpu-1 | +355.1, +380.2 | +363.1 | kube-controller-manager |
| `VolumesAreAttached failed … not found`, then `AttachVolume started` on lab-cpu-4 | **+415.2** | **+407.4** | kube-controller-manager |
| Attach succeeded | +425.5 | +415.8 | kube-controller-manager |
| New pod Running | +427.7 | +424.4 | watcher |
| **First new ack = reattach time** | **+426.8 s** | **+423.3 s** | writer |
| `qm start 620` | +430.9 | +425.5 | chain |
| Volume healthy (rebuild onto lab-cpu-1) | +513.7 (82.8 s after start) | +500.9 (75.4 s after start) | watcher |
| Acks / file lines / after read | 1 728 / 1 705 / 23 | 1 678 / 1 656 / 22 | |
| **Acked lost / duplicates / holes / I/O errors** | **0 / 0 / 0 / 0** | **0 / 0 / 0 / 0** | |
| The new pod's first line continues after | seq 625 = the last ack before stop | seq 630 = the last ack before stop | |

- **Bar: fails on both runs**, by 6.8 s and 3.3 s over the 420 s limit. Integrity passes: 0 acked lost, and nothing un-acked reached the file either.
- Where the ~425 s goes (C4b):
  - about 46 s for the node to go Unknown;
  - **300 s** of the default `node.kubernetes.io/unreachable` toleration before taint eviction;
  - about **62 s** from eviction until the attach-detach controller attaches on the new node (61.8 s in C4b, 63.0 s in C4a);
  - about 16 s for the attach, the mount and the first write.
- The 62 s: the controller's own state still listed the volume as attached to lab-cpu-1 after the old VolumeAttachment was gone. It refused the new attach with Multi-Attach errors until its periodic `VolumesAreAttached` sync failed on the missing object and cleared that state. Then it attached at once.
- Longhorn's deletion policy did not shorten anything. The pod was deleted by the taint-eviction controller at the 300 s toleration, so the policy only matters for force-removing a pod that is already Terminating. It was not observed doing anything earlier.
- C4a only:
  - The first replacement pod `…-ddnp8` was deleted at 01:14:34Z (kubelet: "context canceled") and replaced by `…-5drxv`. Which controller deleted it is **not captured**: no Longhorn manager or k3s line names it. `auto-delete-pod-when-volume-detached-unexpectedly=true` is the likely one. It was not on the critical path, because the attach was waiting on the sync either way.
  - After the move to lab-cpu-4, Longhorn's `best-effort` locality tried a third, local replica. It stayed unscheduled because lab-cpu-4 had no `e15` tag. This is a test artifact of the node tags, and the volume was healthy with 2 replicas.
- lab api impact: lab-cpu-1 held the only hope-api pod. `health after c4a/c4b` showed `api_ready=1` when checked; the outage window itself was **not captured** (no api probe ran).

## 5. Verdict against the §1.5 bars
| Case | Bar | Result |
|---|---|---|
| C1 | p99 ≤ 3× and IOPS ≥ 33 %, 2 of 3 rounds | **FAIL**: p99 passes 3/3 (0.35–1.24×); IOPS is 6.2–21.9 % in 3/3 |
| C2 | informational, against OD-23 | everysec costs 6.1 / 12.7 %, under the 20 % line, so throughput alone does not decide OD-23 |
| C3 | 0 lost, stall ≤ 15 s, healthy ≤ 10 min | **PASS** ×2: 0 lost; 8.27 / 8.28 s; 83 / 84 s |
| C4 | 0 lost, reattach ≤ 7 min | **FAIL** ×2 on time: 426.8 / 423.3 s. Integrity passes (0 lost) |

## 6. Findings
| Id | Finding | Evidence | Suggested next step (owner decision) |
|---|---|---|---|
| F-E15-1 | Losing the attached node keeps an RWO Longhorn volume unusable for about 7 min. That is 300 s of default `unreachable` toleration + about 62 s of attach-detach Multi-Attach sync + about 60 s of detection and attach. Longhorn's node-down deletion policy does not shorten it | §4.4; `kcm-attach-lab-srv-3.log` | For single-replica stateful pods on `longhorn-replicated`, set `tolerations: node.kubernetes.io/unreachable` and `not-ready` with `tolerationSeconds` (e.g. 30). That should cut about 270 s; the expected ~2.5 min is untested. A re-run of C4 with it would prove it |
| F-E15-2 | A flush on a Longhorn v1 volume completes faster than on the local ext4 it sits on: fdatasync p99 4 ms vs 10.8 ms, and `appendfsync always` 2.4–3.2× faster. E-15 cannot show that a Longhorn ack means the data is on stable media on any replica. Every power-off here left at least one replica's node running | §4.1, §4.2 | A case that powers off **both** replica nodes after acked writes (or the whole host's lab VMs) before relying on Longhorn for durability; until then, treat the Longhorn ack as "acked by replica processes", not "on disk" |
| F-E15-3 | After the 2nd hard power-off of lab-cpu-1, the `/data-medisk` (`vdc`) fsck at boot replayed the journal and printed "clean", then was killed by SIGTERM 1 s later. The `nofail` mount was skipped, and hope-silo-ha-1 sat in ContainerCreating ("path /data-medisk/silo-ha does not exist") from 01:28 to 01:36:56. SILO served 3/4 drives (EC:2) meanwhile. The 1st power-off (C4a) booted cleanly. Why systemd killed the fsck is **not captured** | §3; `E-15-raw/f-e15-3-medisk-mount.txt` (fsck unit journal for both boots, silo-ha-1 events) | A post-boot check that every `local-medisk` / `local-strict` hostPath is mounted before kubelet starts pods (or drop `nofail` for data disks), in the node runbook |
| F-E15-4 | Longhorn random 4 KiB writes are 6–22 % of local IOPS on this lab (iSCSI frontend + replica processes on one shared NVMe) | §4.1 | Confirms OD-23: no I/O-heavy store on Longhorn. Longhorn suits low-rate single-replica volumes only |

## 7. Cleanup and deviations
- **Test data deleted:** all 7 e15 PVCs and their Longhorn volumes (fio files, AOF and streams, writer files). Afterwards there were 0 Longhorn volumes, 0 replicas and 0 e15 PVs, `/data/longhorn/replicas` was empty on 620–623, and there were no `e15` dirs under `/data/local-path`.
- The `e15` namespace, both `e15-*` StorageClasses and the node tags are removed (tags `[]` on all four).
- **SILO recordings:** 0 objects for 2026/11/28 before, after every case, and at the end. E-15 created none.
- **Lab:** all lab VMs running. e14-check fully green at 01:36:56. hope-api ready.
- Raw copies deleted: lab-srv-1 `/root/e15/c*` and `c2.csv`, lab-cpu-1 `/root/e15/c1`, and the `/tmp` bundles. The scripts are left in `/root/e15` for a re-run.
- **Disk:** 85.64 % at start, peak 86.66 % at 01:17:22 (after C4a; the pods that moved off lab-cpu-1 pulled images on other nodes, inferred). The gate's prune + trim gave 86.35 %; 86.37 % at the end; cleanup prune + fstrim gave **84.60 %**. The 88 % stop was never reached. No VM 411 trim.
- **Deviations from §1:**
  - **D-1:** No host iostat: pve has no `iostat`, so per-step host load is not captured. VM 411 quietness was gated with `quiet.sh` instead.
  - **D-2:** C2 has no p99.9 (valkey-benchmark CSV).
  - **D-3:** The bars were applied before the orchestrator had accepted them (§1.7).
  - **D-4:** The `mount /data-medisk` repair (§3, F-E15-3) was not in the plan. It was done with the user's own word: "Yes, mount it (Recommended)".
- Earlier lab state was left untouched: the stale Longhorn pods from §1.2 (one csi-snapshotter in ContainerStatusUnknown, longhorn-ui in Error). The stale csi-attacher pod was no longer listed after lab-cpu-1 rebooted.

## 8. Raw data
- `E-15-raw/e15.tgz` (sha256 prefix 57a1a62af1e6169e, 0.36 MB; secret scan clean) contains:
  - `c1/` (fio JSON);
  - `c2.csv`;
  - `c3a/`, `c3b/`, `c4a/`, `c4b/` (`watch.log`, `follow.log`, `logs/<uid>.log`, `w.log`, `read.txt`);
  - `chain.log`;
  - `lvm-watch.log`;
  - `kcm-attach-lab-srv-3.log` (56 lines: taint eviction, Multi-Attach and attach lines);
  - `e15-analysis.txt`.
- `E-15-raw/e15-analysis.txt`: the analyser output for C3/C4.
- `E-15-raw/f-e15-3-medisk-mount.txt`: the F-E15-3 evidence.
- Transfer checks (sha256 prefixes, lab = local):

  | Bundle | sha256 prefix |
  |---|---|
  | c3a | 75fdeb44a906487b |
  | c3b + c4a | a1e871a234ee862e |
  | c4b | 4728c3f178faf4aa |
  | c1 | 2858a06ba2f10c04 |

## 9. Caveats
- One shared NVMe under every disk: local-strict, both Longhorn replicas and the CI VM all share it. Absolute numbers are lab numbers. The ratios are the result, and they varied by round (C1 round 1 against rounds 2–3).
- The Longhorn replicas talk over `vmbr1` inside one host, so a real 2-node network would add latency that is not measured here.
- C4 ran 2 times, with one victim node (lab-cpu-1), so the spread is not established.
- The api outage during C4 was not measured.

## 10. r2: C4 with a 30 s toleration, and both replica nodes powered off (plan, 2026-11-29)

### 10.1 Goal
The orchestrator asked for the two open cases from §6, and the user approved them in its session (2026-11-29, "Yes, run both").
- **C4t (F-E15-1 re-test), ×2.** C4 as in §1.4: hard-stop the attached node lab-cpu-1 (VM 620); replicas on lab-cpu-1 and lab-cpu-3. Run a = Deployment, run b = StatefulSet.
  - The **test pod only** gets tolerations `node.kubernetes.io/unreachable` and `not-ready`, NoExecute, `tolerationSeconds: 30`. This is the lab-only `e15-w.sh` env `TOL=30`; nothing in deployment main changes.
- **C5 (F-E15-2), ×1.** Hard-stop **both** replica nodes, lab-cpu-3 (VM 622) and lab-cpu-4 (VM 623), at the same time, under write load.
  - The writer pod is pinned to lab-cpu-1 (`NODES=lab-cpu-1`), and the `e15` tag is on lab-cpu-3/4 only, so the attached node holds no replica.
  - Both VMs stay off 240 s, then `qm start` together.

### 10.2 Measurements
- **C4t:** reattach time = `qm stop` → first ack from the new pod, broken down as in §4.4:
  - detection (node Unknown + taint);
  - eviction (taint-eviction deletes the pod);
  - Multi-Attach sync (eviction → `AttachVolume started` on the new node);
  - attach + start (→ first ack).

  Sources: the ~1 s watcher, the writer logs, and the attach-detach / taint-eviction lines from all three k3s servers' journals (`r2-<case>-kcm-61x.log`). Also acked lost, duplicates, holes, I/O errors, and the rebuild after `qm start`.
- **C5:**
  - write behaviour while both replicas are gone: stall or `ioerr`, and for how long;
  - the volume state (faulted? auto-salvage?) and the pod's fate (restart, delete);
  - acked writes lost after both nodes are back, checked against the file;
  - time to volume healthy;
  - which replicas faulted, were salvaged or were rebuilt (watcher + longhorn-manager log lines for the PV).
- **After every boot:** `/data-medisk` mounted on the rebooted node (F-E15-3), and the SILO pod there 1/1.

### 10.3 Bars
| Case | Bar |
|---|---|
| C4t | 0 acked lost, 0 duplicates, and reattach **≤ 420 s** (§1.5), in both runs. Expected ~150 s: ~46 s detection + 30 s toleration + ~62 s sync + ~15 s attach |
| C5 | **0 acked writes lost** once both nodes are back. Stall / error duration, time to healthy and replica outcome are reported with no bar |

### 10.4 Approvals (the user's own word in the L-LAB session, 2026-11-29)
- "Yes, run both (Recommended)". This covers:
  - `qm stop` / `qm start` of VM 620 ×2 and VMs 622 + 623 together ×1;
  - the lab-only Longhorn tag, the `e15-*` StorageClasses and the `e15` namespace (all removed after);
  - the 30 s toleration on the test pod;
  - prune + fstrim on 620–623 for the disk gate;
  - deleting all test data.
- "Mount it and continue": if `/data-medisk` is missing after a boot, mount it on that node only, log it and continue.
- Side effect, as in r1: the lab's only hope-api pod is on lab-cpu-1, so the lab api is down for a few minutes in each C4t.

### 10.5 Disk and duration
- local-lvm **84.91 %**. The gate is 86.5 % before each case, with a stop at 88 % (60 s watcher). r1 peaked at +1 point after a C4.
- About 1 h: C4t 2 × ~12 min, C5 ~20 min, plus setup and cleanup.

### 10.6 Scripts (lab repo `w7/e15/`, this commit)
- `e15chain-r2.sh`: the host chain, unit `e15chain-r2`. It adds `medisk` and `klogs` to the r1 chain.
- `e15-w.sh`: new env `TOL` and `NODES`.
- `e15-watch.sh`: now takes a comma list of nodes.
- `e15-analyse.py` is unchanged.

## 11. r2: results (2026-11-29 02:49–03:18Z)

### 11.1 Summary
- **C4t a (Deployment, 30 s toleration) PASSES:** reattach **112.6 s**, against 426.8 s in r1 and the 420 s bar. **0 acked writes lost**, 0 duplicates, 0 holes, 0 I/O errors (14 519 acks, 14 491 file lines, 28 after the read).
  - Breakdown: detection 47.4 s + toleration 30.0 s + Multi-Attach sync 29.8 s + attach and start 5.4 s.
  - The sync wait halved against r1 (29.8 s vs 61.8–63.0 s). **F-E15-1 is confirmed fixed by `tolerationSeconds: 30` for one run.**
- **C4t b and C5 were NOT run.** After C4t a's power-off, lab-cpu-1 booted with **neither `/data` nor `/data-medisk` mounted**. That is F-E15-3, now on both data disks.
  - Six pods on lab-cpu-1 started on empty directories on the root disk: hope-vault-2, hope-pg-2 (crash-looping), hope-valkey-1, Prometheus, Grafana and Alertmanager.
  - The chain was frozen before it could power off a node again. With the user's word, `/data` was checked and mounted and the six pods were restarted onto their real data. Then, also with the user's word, the run ended after C4t a.
- **No data was lost.** The real directories on `/data` were intact (pg-2 8.9 G, valkey-1 3.0 G, vault-2 5.7 M, Prometheus 14 G). After the restarts e14-check was fully green: pg 3/3, 2 sync standbys, Vault 3 unsealed, raft spread 0, Valkey 2 replicas, 0 pods not ready.
- **The test volume stayed degraded for ~23 min** (lab-cpu-1's Longhorn disk was "not ready" without `/data`). It rebuilt in ~40 s once `/data` was mounted.
- Lab restored, test objects deleted, 0 Longhorn volumes, 0 recordings, local-lvm **84.98 %**.

### 11.2 Setup as run
- **Approvals:** the user's own word in the L-LAB session, 2026-11-29. Before the run: "Yes, run both (Recommended)" and "Mount it and continue" (for `/data-medisk`). During the run: "Mount /data, restart pods (Recommended)" and "Finish c4ta, stop there (Recommended)".
- **Scripts:** lab bf5f332 (sha256 matched on host and lab-srv-1): `e15chain-r2.sh` (unit `e15chain-r2`), `e15-w.sh` (TOL / NODES), `e15-watch.sh` (several nodes). End script `e15r2-end.sh` (this commit, unit `e15r2-end`).
- **Start (02:49:08):** e14-check green, hope-api ready, local-lvm 84.92 %, 0 recordings for 2026/11/29.
- **C4t a:**
  - tags lab-cpu-1 + lab-cpu-3;
  - Deployment `e15w` on lab-cpu-1 with the two tolerations, `tolerationSeconds: 30` (checked on the pod);
  - volume `pvc-35f9a338…` attached/healthy on lab-cpu-1, replicas lab-cpu-1 + lab-cpu-3.

### 11.3 Timeline (UTC, 2026-11-29; T0 = `qm stop 620` 02:50:46.62)
| Time | T0 + | Event | Source |
|---|---|---|---|
| 02:50:46.60 | −0.02 | last ack before the stop | writer |
| 02:50:46.62 | 0 | `qm stop 620` (returned +1.2 s) | chain |
| 02:51:34 | +47.4 | lab-cpu-1 Unknown + `unreachable` taint; Longhorn volume `attached/unknown` | watcher |
| 02:52:03.98 | **+77.4** | taint-eviction deletes the pod (30 s toleration) | kcm (lab-srv-3) |
| 02:52:04.09 | +77.5 | Multi-Attach error (volume attached to lab-cpu-1); replacement pod Pending on lab-cpu-4; volume `detaching` | kcm, watcher |
| 02:52:06.7 | +80.1 | old VolumeAttachment gone; volume `detached` | watcher |
| 02:52:33.78 | **+107.2** | `AttachVolume started` on lab-cpu-4 | kcm |
| 02:52:38.13 | +111.5 | `AttachVolume.Attach succeeded` | kcm |
| 02:52:39.2 | **+112.6** | **first ack from the new pod = reattach time** | writer |
| 02:52:46.2 | +119.6 | `qm start 620` | chain |
| 02:52:57–58 | — | lab-cpu-1 boots: `local-fs.target` reached 02:52:58.19; `/data` (lab-data) fsck replays its journal and finishes 02:52:58.63, but `/data` is never mounted; the `/data-medisk` fsck is killed (SIGTERM) 02:52:58.68 | lab-cpu-1 journal |
| 02:53:21 | +154.6 | chain: `/data-medisk` NOT mounted → `mount /data-medisk` rc 0 (user's word) | chain |
| 02:53:24 | +157.9 | lab-cpu-1 Ready | watcher |
| 02:59:32 | — | chain: "SILO pod on lab-cpu-1: none". A parse error in the chain's awk (the restarts column shifted the node field); hope-silo-ha-1 was in fact 1/1 Running from ~02:57 | chain, `kubectl describe` |
| 03:02:43 | — | Longhorn: `ReplicaSchedulingFailure: precheck new replica failed: disks are unavailable` (lab-cpu-1 disk NoDiskInfo, after the 600 s replenishment wait) | volume condition |
| 03:12–03:14 | — | L-LAB finds `/data` unmounted on lab-cpu-1 and six pods on root-disk dirs; chain frozen (SIGSTOP) 03:14:10 | |
| 03:15:22 | — | `e2fsck -p /dev/vdb` clean; `mount /data` rc 0 (user's word) | `e15r2-data-fix.txt` |
| 03:15:35–03:16:18 | — | 6 pods deleted and Ready again on their real data; e14-check green | `e15r2-data-fix.txt` |
| 03:16:45 | — | chain killed (SIGKILL, no trap); `e15r2-end.sh` started | chain |
| 03:16:47 | +1 521 | volume `attached/healthy/lab-cpu-4` (lab-cpu-1 replica rebuilt from +1 505.6 to +1 515.9 s) | watcher |
| 03:17:25–03:18:28 | — | c4ta file read and checked; writer and PVC deleted; e15 namespace, StorageClasses and tags removed; health green; restore done, local-lvm 84.98 % | chain |

### 11.4 C4t a result against r1 (§4.4)
| Step (s from `qm stop`) | r1 C4a | **r2 C4t a** |
|---|---|---|
| Detection: node Unknown + taint | +52.7 | +47.4 |
| Eviction (taint-eviction deletes the pod) | +352.2 | **+77.4** (= detection + 30 s) |
| Multi-Attach sync: eviction → `AttachVolume started` | 63.0 s (+415.2) | **29.8 s** (+107.2) |
| Attach succeeded | +425.5 | +111.5 |
| New pod Running | +427.7 | +113.1 |
| **Reattach (first new ack)** | **426.8 s** | **112.6 s** |
| Acked lost / duplicates / holes / I/O errors | 0 / 0 / 0 / 0 | **0 / 0 / 0 / 0** |
| Healthy after `qm start` | 82.8 s | ~23 min (blocked by the unmounted `/data`; ~40 s after the mount) |

- **Bar (§10.3): PASS** for C4t a: 112.6 s ≤ 420 s, and 0 lost. The prediction was ~150 s. The sync wait came out shorter than in r1, possibly because the old pod was already gone when the controller's next 30 s `VolumesAreAttached` pass ran. This was **not isolated**.
- The replacement went to lab-cpu-4, as in r1. The new pod continued after seq 651, which was the last line in the file. Nothing un-acked reached the file.
- Only one run (Deployment). The StatefulSet run (C4t b) was not done, so the spread is **not established**.

### 11.5 F-E15-3, again and wider
- **What happened:** on this boot `local-fs.target` was reached before the `/data` fsck finished its journal replay. Both data disks are `nofail` in `/etc/fstab`, so nothing waited for them.
  - The `/data` fsck then finished clean, but `data.mount` never ran: the journal has no "Mounting /data" line.
  - The `/data-medisk` fsck was killed by SIGTERM 0.05 s later, as in r1.
  - Kubelet started pods onto the empty mount points.
- **Why** systemd stopped both mount jobs is **not captured**. The journal shows the jobs ending, not the cause.
- **Impact:** every pod on lab-cpu-1 with a `local-path` / `local-strict` volume ran on an empty root-disk directory for ~22 min.
  - hope-vault-2 joined the raft as a follower on empty storage (committed index 1 743, 2 509 behind) and was catching up.
  - hope-pg-2 crash-looped. hope-valkey-1 was Unknown. Prometheus crash-looped.
  - Longhorn's disk on lab-cpu-1 was not ready, so the test volume could not rebuild there.
  - The root-disk directories they wrote to (4 KiB–2.6 MiB) are now hidden under the `/data` mount and are on the teardown list.
- This boot fault appeared in 2 of the 3 hard power-offs of lab-cpu-1 in E-15 (r1 C4b, r2 C4t a). It also explains the empty "SILO pod" checks after E-6 VM stops: the mountwatch there fixed `/data-medisk`, but `/data` was not checked.
- **Recommendation (owner decision):** drop `nofail` (or add `x-systemd.device-timeout` plus a required mount) for `/data` and `/data-medisk` on the lab nodes. Also gate kubelet on `RequiresMountsFor=/data /data-medisk`, so a node never starts pods on empty mount points.
  - Until then, every power-off case must check both mounts after boot.
  - **C4t b and C5 should wait for that fix**, because each powers off nodes that carry `/data` volumes for Vault, PG and Valkey.

### 11.6 Findings (r2)
| Id | Finding | Next step |
|---|---|---|
| F-E15-1 | **Fixed for the test pod by `tolerationSeconds: 30`:** reattach 112.6 s, against 426.8 / 423.3 s | Apply to single-replica stateful pods on `longhorn-replicated` (owner decision); C4t b for spread |
| F-E15-3 | **Widened:** after a hard power-off, **both** `nofail` data disks can come up unmounted (2 of 3 lab-cpu-1 power-offs); pods then run on empty root-disk dirs, including Vault, PG and Valkey | Boot gating (§11.5) before any further power-off test |
| F-E15-5 (new) | Longhorn cannot rebuild onto a node whose `/data/longhorn` disk is missing: `ReplicaSchedulingFailure: disks are unavailable` after the 600 s replenishment wait, and the volume stays degraded | Covered by the F-E15-3 fix |
| F-E15-2 | Not tested (C5 not run) | C5 after the F-E15-3 fix |

### 11.7 Cleanup and deviations
- **Test data deleted:** the c4ta PVC and its Longhorn volume (0 left), the `e15` namespace, both `e15-*` StorageClasses, and the node tags (`[]` on all four). SILO recordings for 2026/11/29: 0 objects before, after and at the end.
- **Lab:** e14-check fully green at 03:18:21, hope-api ready, local-lvm 84.98 %. The 88 % stop was never reached (peak 84.98 %).
- **Changed on lab-cpu-1 with the user's word:**
  - `mount /data-medisk` (02:53:21);
  - `e2fsck -p /dev/vdb` + `mount /data` (03:15:22);
  - restart (pod delete) of hope-vault-2, hope-pg-2, hope-valkey-1, prometheus-…-0, grafana-…, alertmanager-….

  No init, unseal key or token was used. The root-disk directories under the `/data` mount were not deleted.
- **Deviations from §10:**
  - **D-5:** C4t b and C5 not run (user: "Finish c4ta, stop there").
  - **D-6:** the chain was frozen (SIGSTOP) and then killed (SIGKILL) instead of ending on its own. c4ta was finished by `e15r2-end.sh`, which uses the chain's own functions. Its EXIT trap did the teardown.
  - **D-7:** the chain's SILO-pod check misparsed `kubectl get pod -o wide` when the restarts column has "(… ago)". It reported "none" while the pod was Running.
  - **D-8:** the `/data` mount and the pod restarts were not in the plan (user's word, 03:14Z).
- Raw: `E-15-raw/e15r2.tgz` (sha256 f69319d7ae7e6e04, 0.43 MB, secret scan clean):
  - `c4ta/` (watch, follow, logs, w.log, read.txt);
  - the chain logs;
  - `r2-c4ta-kcm-61{0,1,2}.log`;
  - `r2-c4ta-lhmgr.log` (351 lines);
  - the `/data` fix;
  - the lab-cpu-1 boot journal.

  Also `E-15-raw/e15r2-c4ta-analysis.txt`, `f-e15-3-r2-lab-cpu-1-journal.txt` and `e15r2-data-fix.txt`.

## 12. r3: boot gate, then C4t b and C5 (plan, 2026-11-29)

### 12.1 Boot fix (done before the run)
- The user's decision in the orchestrator's session was "k3s waits for disks". In the L-LAB session the user approved it: "Yes, add the drop-ins (Recommended)".
- **Inventory:** only lab-cpu-1..4 (VMs 620–623) have the data disks: `/data` (`LABEL=lab-data`) and `/data-medisk` (UUID), both `nofail`. Their unit is `k3s-agent`. lab-srv-1..3 (`k3s`) and lab-gpu-1/2 have neither, so they get no drop-in.
- **Drop-in, the same on all four:** `/etc/systemd/system/k3s-agent.service.d/10-wait-data-mounts.conf`, sha256 `9be48e4ef7f15deef0cb9740b5d77080ed2613af46ca794e8cd0e265b3dbf1a5` (lab `w7/e15/dropin/`). It sets `[Unit] RequiresMountsFor=/data /data-medisk`.
  - Installed 2026-11-29 ~03:35Z, then `daemon-reload`. k3s-agent was **not** restarted and stayed active.
  - `systemctl show` lists `Requires=` and `After=` on `data.mount` and `data\x2dmedisk.mount` on all four.
  - fstab is unchanged (`nofail` kept). The drop-ins stay in place after the run.
- **Before the fix** (lab-cpu-2 journal): `/data-medisk` was mounted on 2026-11-21 at 02:49, 39 min **after** k3s-agent started at 02:10. That is the same ordering gap, on another node, earlier.

### 12.2 Proving the gate
- After every boot in r3 the chain records:
  - both mounts (`findmnt`);
  - `ActiveEnterTimestamp(Monotonic)` of `data.mount`, `data\x2dmedisk.mount` and `k3s-agent`, so k3s must start after both;
  - `systemctl show -p RequiresMountsFor,After`;
  - the boot journal's fsck, mount and k3s lines;
  - the pods bound to the node and the node's Ready state.
- **If a disk is missing**, the chain first records that k3s-agent is not active and the node has no running pods. Then it runs `e2fsck -p` + `mount` on that disk and `systemctl start k3s-agent` (user: "Mount it and continue") and records again.

### 12.3 Cases
- **C4t b:** as §10.1, the StatefulSet `e15w` with `tolerationSeconds: 30`, then `qm stop 620`. Bar: reattach ≤ 420 s and 0 acked lost, with the breakdown from §11.4.
- **C5:** as §10.1: replicas on lab-cpu-3 + lab-cpu-4, writer pinned to lab-cpu-1, `qm stop 622` + `qm stop 623` together, 240 s off, then start both. Bar: 0 acked writes lost after both are back; stall/error duration, time to healthy and replica outcome are reported.
- **Chain:** `e15chain-r3.sh` (lab, this commit) = `e15chain-r2.sh` with the §12.2 check, a fixed SILO-pod check (D-7) and `CASES="c4tb c5"`.
- **Approval:** "Yes, run both (Recommended)" (L-LAB session, 2026-11-29). It covers `qm stop` / `qm start` of 620 ×1 and 622 + 623 ×1, the lab-only e15 objects, the toleration on the test pod, the disk-gate prune + trim, and deleting the test data.
- Disk: local-lvm ~85.0 %, gate 86.5 %, stop 88 %.

## 13. r3: results (2026-11-29 03:35–05:11Z)

### 13.1 Summary
- **Boot gate works in 3 of 3 boots.** On every reboot (lab-cpu-1 once, lab-cpu-3 and lab-cpu-4 once each), both `/data` and `/data-medisk` were mounted, and `k3s-agent` started only after them, 2–3 s later. No pod ran on an empty directory.
  - The negative case (a disk missing → k3s holds) did **not** occur, so it was **not observed**.
- **C4t b (StatefulSet, 30 s toleration) PASSES:** reattach **132.7 s** (bar 420 s; C4t a 112.6 s; r1 C4b 423.3 s). 0 acked lost, 0 duplicates, 0 holes, 0 I/O errors.
- **C5 (both replica nodes powered off) FAILS integrity: 24 acked writes were lost.** These are seqs 613–636, acked from T0−1.75 s to T0+0.73 s.
  - After the salvage, the file's size still covered them, but the 4 KiB block that held them came back **zero-filled**: 1 112 NUL bytes from byte 28 672 = 7 × 4 096.
  - **F-E15-2 is confirmed: an acked fsync on a Longhorn v1 volume is not on stable media on any replica.** It survives a single-node loss, not the loss of both replica nodes.
- **The C5 outage was ~78 min, not the planned 240 s.** A chain bug (D-9: `wait` also waited for the chain's own disk watcher) left 622/623 off from 03:48:56 to 05:07:08. L-LAB started them by hand. The loss happened at the power-off, so the outage length does not change it.
- C5 write behaviour: the first write after the stop failed at T+0.84 s ("No data available"), then every retry failed with I/O error for 79 min (4 312 `ioerr`).
  - The volume was faulted from +36 s and auto-salvage was retried every 30 s.
  - After both nodes were back: salvaged from the lab-cpu-3 replica, new pod acking at 73 s after `qm start`, healthy at 112 s after `qm start` (the lab-cpu-4 replica rebuilt as a new one).
- Lab restored, test data deleted, e14-check green, local-lvm **86.23 %** (under the 86.5 % gate). The drop-ins stay in place.

### 13.2 Setup as run
- **Approvals:** the user's own word in the L-LAB session, 2026-11-29:
  - "Yes, add the drop-ins (Recommended)";
  - "Yes, run both (Recommended)";
  - "Mount it and continue" (for a missing data disk; not needed).
- **Drop-in:** as §12.1, on 620–623, sha256 `9be48e4e…dbf1a5`. Chain `e15chain-r3.sh` (lab 33e8679, sha256 `01b382ad16c8` on host and repo). End script `e15r3-end.sh` (this commit).
- **Start (03:40:27):** health green, local-lvm 85.00 %, 0 recordings.
- **C4t b:** StatefulSet `e15w`, volume `pvc-27893542…` on lab-cpu-1 + lab-cpu-3.
- **C5:**
  - tags lab-cpu-3 + lab-cpu-4;
  - Deployment `e15w` pinned to lab-cpu-1 (`NODES=lab-cpu-1`);
  - volume `pvc-dd64e115…` attached on lab-cpu-1 with replicas on lab-cpu-3 + lab-cpu-4 (a third, local replica stayed unscheduled because lab-cpu-1 had no tag, as in r1).

### 13.3 Boot-gate evidence (`E-15-raw/e15r3-bootgate.txt`)
| Boot | `/data` / `/data-medisk` | `data.mount` | `data\x2dmedisk.mount` | `local-fs.target` | `k3s-agent` starting → started | Node / SILO |
|---|---|---|---|---|---|---|
| lab-cpu-1 (C4t b) | vdb / vdc | 03:45:04 (mono 4.67 s) | 03:45:04 (4.37 s) | 03:45:04.44 | 03:45:06.23 → 03:45:10.63 (mono 10.54 s) | Ready; 20 pods; silo-ha-1 ready |
| lab-cpu-3 (C5) | vdb / vdc | 05:07:18 (3.71 s) | 05:07:18 (4.13 s) | 05:07:18.13 | 05:07:21.12 → 05:07:25.18 (9.43 s) | Ready; 13 pods; silo-ha-3 ready |
| lab-cpu-4 (C5) | vdb / vdc | 05:07:56 (4.04 s) | 05:07:56 (4.45 s) | 05:07:56.26 | 05:07:58.19 → 05:08:02.50 (10.12 s) | Ready; 13 pods; silo-ha-2 ready |

- `systemctl show -p RequiresMountsFor,After k3s-agent` on each: `RequiresMountsFor=/data /data-medisk`, `After=` includes both mount units.
- **r2 vs r3:** the r2 lab-cpu-1 boot had no "Mounting /data" at all, and pods started on empty directories. r3's three boots mounted both disks first. Whether the gate itself made the mounts happen this time, or the boots were simply clean, cannot be told from three boots. **The gate's holding behaviour with a missing disk is not shown.**

### 13.4 C4t b (T0 = `qm stop 620` 03:42:30.75)
| Step | T0 + | Source |
|---|---|---|
| Last ack before stop | −0.06 s | writer |
| Node Unknown + `unreachable` taint | +44.4 s | watcher |
| Taint-eviction deletes `e15w-0` | **+74.5 s** | kcm (lab-srv-3) |
| Old VolumeAttachment gone, volume `detached` | +77.1 s | watcher |
| New `e15w-0` Pending on lab-cpu-4 | +87.9 s | watcher |
| Multi-Attach error | +87.5 s | kcm |
| `AttachVolume started` on lab-cpu-4 | **+125.3 s** | kcm |
| Attach succeeded | +131.9 s | kcm |
| **First ack from the new pod = reattach** | **+132.7 s** | writer |
| `qm start 620` | +140.7 s | chain |
| Volume healthy (lab-cpu-1 replica rebuilt) | +215.0 s (74 s after start) | watcher |
| Acks / file lines / after the read | 1 836 / 1 816 / 20 | |
| **Acked lost / dup / holes / ioerr / NUL bytes** | **0 / 0 / 0 / 0 / 0** | `e15r3-c4tb-analysis.txt` |

- **Breakdown:** detection 44.4 s + toleration 30.1 s + Multi-Attach sync **50.8 s** + attach and start 7.4 s = 132.7 s.
  - The sync wait was 29.8 s in C4t a and 61.8–63.0 s in r1, so it varies with where the controller's periodic sync falls.
  - The StatefulSet replacement keeps its name, so the new pod waited for the old one's deletion (+74.4 s) before scheduling (+87.9 s).
- **Bar: PASS** (≤ 420 s, 0 lost). With C4t a: 112.6 / 132.7 s. **F-E15-1 is fixed by `tolerationSeconds: 30` in 2 of 2 runs.**

### 13.5 C5 (T0 = `qm stop 622` + `qm stop 623`, both 03:48:55.20)
| Step | T0 + | Source |
|---|---|---|
| Last ack (seq 636) | +0.73 s (the VMs' `qm stop` returned at +1.20 / +1.27 s) | writer |
| First failed write: `dd: error writing '/d/w.log': No data available` (seq 637) | +0.84 s | writer |
| Every later retry: `Input/output error` (4 311 lines, ~1 s apart) until the old pod was deleted | +17.8 s → +4 788.8 s | writer |
| Engine marks both replicas ERR | +25.6 s | watcher |
| Volume `detaching/faulted` | +35.9 s | watcher |
| lab-cpu-3 / lab-cpu-4 Unknown + taint | +46.2 / +53.4 s | watcher |
| Volume `detached/faulted`; both replicas stopped | +55.6 s | watcher |
| "All replicas are failed, auto-salvaging volume", repeated every ~30 s while the nodes were off | +75 s → | longhorn-manager |
| `qm start 622` / `623` (by hand, D-9) | +4 691.5 / +4 693.6 s | chain log |
| lab-cpu-3 Ready / lab-cpu-4 Ready | +4 711.6 / +4 751.5 s | watcher |
| Volume `attaching` (salvage), lab-cpu-3 replica running | +4 748.5 s | watcher |
| Volume `attached/degraded` on lab-cpu-1, engine = the lab-cpu-3 replica (`r-1e58cc16`) RW only | +4 757.6 s | watcher |
| Replacement pod `…-65ztz` Running ("start last=613") | +4 765.8 s | watcher, writer |
| **First new ack** (seq 614, new content) | **+4 764.9 s** (73.4 s after `qm start`) | writer |
| Old pod `…-hvj5w` deleted | +4 789.9 s | watcher |
| New lab-cpu-4 replica `r-9075264e` WO (rebuild) → volume **healthy** | +4 797.0 → **+4 803.1 s** (111.6 s after `qm start`) | watcher |

- **Integrity** (`e15r3-c5-analysis.txt`, content match on seq + epoch):
  - 1 484 acks; 1 437 file records; **24 acked records lost: seqs 613–636 of pod `…-hvj5w`, acked at T0−1.75 … T0+0.73 s**; 0 duplicates.
  - The file holds seqs 1–612 intact, then `613,1795924133.4`: the first 16 bytes of record 613, which end exactly at the 4 KiB boundary (byte 28 671).
  - Then 1 112 NUL bytes, which is about records 613 (rest) … 636 (24 × ~46 B). Then the new pod's records from seq 614 on.
  - The ext4 inode size covered the lost records, but their data block read back as zeros after the salvage.
  - **Interpretation:** each `dd oflag=dsync` returned after the Longhorn engine got acks from both replica processes. Those replicas had not put the block on stable storage before their VMs lost power: in the guest page cache of lab-cpu-3/4, or in the host's virtual-disk cache. Which layer is **not isolated**.
- **The writer's seq reuse:** the new pod continues from the file's last seq (613), so seqs 614–636 were written again with new content. The r1/r2 analyser matched by seq only, and would have counted this as 3 lost. It now matches by content, splits records at zero-filled runs and reports NUL bytes. The r2 C4t a and r3 C4t b results are unchanged under the fix (0 lost).
- **Replica outcome:**
  - the lab-cpu-3 replica (`r-1e58cc16`) was the salvage source;
  - the lab-cpu-4 replica (`r-64fab0fe`) was not reused;
  - a new lab-cpu-4 replica (`r-9075264e`) was rebuilt in ~6 s.
- **Bar (§10.3): FAIL**, 24 acked writes lost.

### 13.6 Findings (r3)
| Id | Finding | Next step (owner decision) |
|---|---|---|
| F-E15-1 | **Fixed** by `tolerationSeconds: 30` on the pod: 112.6 / 132.7 s (r1 423–427 s). The sync wait varies 30–51 s | Put the tolerations on single-replica stateful workloads on `longhorn-replicated` |
| **F-E15-2** | **Confirmed:** losing both replica nodes at once lost the last ~2.4 s of acked fsync'd writes (24 records, one 4 KiB block zero-filled). The volume came back by auto-salvage from one replica, consistent at the filesystem level but missing acked data | Do not treat a Longhorn v1 ack as durable against a correlated loss of all replica nodes (on this lab: one Proxmox host). Keep replicas on independent failure domains, or keep durability-critical data off Longhorn (as OD-23 already does for Valkey) |
| F-E15-3 | **Gate installed:** k3s-agent `RequiresMountsFor=/data /data-medisk` on lab-cpu-1..4. 3 of 3 boots mounted both disks before k3s; the missing-disk case was not observed | Put the drop-in into the node runbook / deployment guide (path and sha256 in §12.1) |
| F-E15-5 | Not reproduced in r3 (every node's `/data` was mounted) | — |

### 13.7 Cleanup and deviations
- **Test data deleted:** both PVCs and Longhorn volumes (0 left), namespace `e15`, both `e15-*` StorageClasses, node tags (`[]` ×4). SILO recordings 0 before, after each case and at the end.
- **Lab:** e14-check fully green after C5 and after the restore (pg 3/3, 2 sync standbys, Vault 3 unsealed, raft spread 0, SILO 4/4, Valkey 2 replicas, 0 pods / 0 nodes not ready). hope-api ready.
- **Disk:** 85.00 % at start, 85.01 % after C4t b, **86.23 %** after C5 and at the end. The rise came during the 78 min outage and the rebuilds (pods rescheduled while two nodes were down, inferred). That is under the 86.5 % gate, and the 88 % stop was never reached. No VM 411 trim.
- **Kept on purpose:** the four drop-ins (`/etc/systemd/system/k3s-agent.service.d/10-wait-data-mounts.conf`).
- **Deviations:**
  - **D-9:** the chain's `( vmstop 622 ) & ( vmstop 623 ) & wait` hung: a bare `wait` also waits for the chain's background disk-watcher loop. 622/623 stayed off ~78 min. L-LAB started them at 05:07:08/10 (covered by "Yes, run both"), killed the chain without its trap, and finished C5 with `e15r3-end.sh` (the chain's own functions), whose trap did the teardown. **Fix for any re-use: `wait $pid1 $pid2`.**
  - **D-10:** the analyser change described in §13.5.
- Raw: `E-15-raw/e15r3.tgz` (sha256 cb5d1021be9b323f, 0.26 MB, secret scan clean):
  - `c4tb/` and `c5/` (watch, follow, logs, w.log with the zero block, read.txt);
  - the chain and end logs;
  - `r3-*-kcm-61x.log`;
  - `r3-*-lhmgr.log` (C5: 1 807 lines incl. the salvage);
  - both analyses;
  - `c5-zero-block.txt`.

  Also `e15r3-bootgate.txt`, `e15r3-c4tb-analysis.txt`, `e15r3-c5-analysis.txt`, and `e15r2-c4ta-analysis.txt` (re-scored with the fixed analyser).

## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e15/README.md` (file table, approvals, runs r1 to r3, the `dropin/` boot gate).
- Entry scripts (pve-node1): `systemd-run --unit=e15chain bash /root/e15/e15chain.sh` (r1); `e15chain-r2.sh` (r2), `e15chain-r3.sh` (r3); env `CASES` selects cases. Analysis: `python3 e15-analyse.py <case-dir> <chain-log> <case-id>`.
- Raw data: `E-15-raw/` (`e15.tgz`, `e15r2.tgz`, `e15r3.tgz` with analysis and evidence files).
