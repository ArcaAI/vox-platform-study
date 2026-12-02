# E-3: `appendfsync always` vs `everysec` + `WAITAOF local` (Profile S, lab, 2026-11-21)

## 1. Summary
- **Verdict:** Profile S durability should be **`appendfsync everysec` + `sttStreaming.audioDurabilityLevel=local`** (`WAITAOF 1 0`).
  - It acks only fsynced audio and costs nothing measurable at 100 streams: XADD p99 42 ms against 48 ms without it, EOU→final unchanged.
  - The waits themselves are p50 3.3 ms and p99 73 ms, with 950/950 met.
- **`appendfsync always` is not viable with today's single audio writer.** At 100 streams the writer backlog filled within about 50 s, and the gateway shed **all 100** sessions with `1013 AUDIO_BACKPRESSURE`. XADD p50 was ≥ 2.5 s, the histogram's top bucket.
- **AC link:** E-3 decides Profile S's level (§5.3/§6.2). AC-3 (0 acked lost on a Redis kill) is proven by E-4 at the level chosen here.
- **Validity (OD-W7-6):** all three windows are valid. etcd WAL fsync p99 was 13.2–15.0 ms, which is flagged (> 10 ms) but below the 50 ms re-run line. There were no leader changes.
- **Next:** E-4 runs at level `local`. E-2 should re-test `always` with autopipelining, since many XADDs per fsync could change the B result.

## 2. Setup
- **Cluster:** lab k3s v1.34.5, 3 servers + 4 CPU workers + 2 GPU workers. Profile S (`overlays/lab-multinode/hope-s`). Images `sha-2f9ab377` (`dev-2.3` @ `5138a9af8`), api `sha256:5d3c4584…`.
- **Redis:**
  - Profile S `hope-redis`: valkey 8.1-alpine (`sha256:b21fd940…`), AOF on, `maxmemory 512mb noeviction`.
  - Pod on **lab-cpu-2**. AOF on a `local-path` PVC on the worker's data disk (VM `virtio1`, `local-lvm` thin on the shared consumer NVMe).
  - That disk: **258 fdatasync/s** single-threaded, p50 3.42 ms, p99 8.36 ms, p99.9 12.91 ms, max 40.92 ms (fio, 4 KiB, `fdatasync=1`, 20 s, measured just after the runs).
- **Gateway:** `hope-api` ×1. Its HPA was pinned to min=max=1 for the experiment, so there is one audio writer, and it was restarted before each variant. Audio writer = today's default: ONE connection, no autopipelining (OD-9; E-2 tests the alternatives).
- **STT:** `hope-stt` ×1, synthetic engine (`realtime_factor 0.1`, `jitter_ms 30`), `stt.streaming.maxConcurrent=300` (SYSTEM, set for the lab: the CPU auto-detect gave 5, which refused 95 of 100 sessions in the first warm-up).
- **Load:** lab-load (10.10.1.80) runs `stt-concurrency.mjs`, bundled from `dev-2.3`, through Traefik (`http://api.hope.invalid`), against the ArcaAI tenant with the `realtime-transcription-en` agent. Audio is synthetic 16 kHz PCM, no recordings.

| Variant | `appendfsync` (Redis `CONFIG SET`) | `sttStreaming.audioDurabilityLevel` (SYSTEM) |
|---|---|---|
| A (Profile S default) | `everysec` | `none` |
| B | `always` | `none` |
| C | `everysec` | `local` (`WAITAOF 1 0` per ack interval, W2b) |

## 3. Method
1. **Warm-up:** N=100, 60 s (`results/e3-warmup2` on lab-load). 100/100 started, 0 lost.
2. **Each variant:** `overlays/lab-multinode/w7/e3-run.sh <V> <appendfsync> <level>` on pve-node1, in the order A, B, C, 60 s apart.
   - **Config:** `CONFIG SET appendfsync`, then the HPA is pinned and the durability level is set (`bootstrap/guest/lab-settings.sh set`).
   - **Gateway:** restarted and ready, then 30 s of settling.
   - **Redis snapshot:** INFO persistence + commandstats.
   - **Load:** N=100 sessions, 180 s of audio each, 80 ms frames, 100 ms stagger.
   - **After the load:** a second Redis snapshot; Prometheus over the exact load window (`w7/hope-prom.py`); the etcd control metric (`w7/etcd-control.sh`); `pvesm status`.
3. **Gateway metrics:** `job="kubernetes-pods", service="hope-api"`:
   - `stt_gateway_audio_xadd_seconds`;
   - `stt_gateway_audio_ack_durability_wait_seconds` and `_unmet_total`;
   - `stt_gateway_audio_ingest_dropped_total`;
   - `hope_gateway_sessions_active{state="live"}`.

## 4. Results

| | A `everysec`/`none` | B `always`/`none` | C `everysec`/`local` |
|---|---|---|---|
| Load window | 194 s | 59 s (all sessions shed) | 193 s |
| Sessions started / completed / lost | 100 / 100 / 0 | 100 / **0 / 100** | 100 / 100 / 0 |
| Close codes | 1000×100 | **1013×100** `AUDIO_BACKPRESSURE`, retryAfter 1 s | 1000×100 |
| Frames sent / planned | 225 000 / 225 000 | 55 232 / 225 000 | 225 000 / 225 000 |
| XADD p50 / p95 / p99 | 0.69 / 9.4 / 48.2 ms | ≥ 2.5 s (top bucket) at p50, p95 and p99 | 0.64 / 6.6 / 42.4 ms |
| XADDs in window (≈ rate) | 227 197 (1 171/s) | 57 358 | 232 935 (1 207/s) |
| Redis `cmdstat_xadd` usec/call | 13.4 → 13.0 | 13.0 | 13.0 → 13.6 |
| Durability waits (met / unmet) | n/a | n/a | **950 / 0** |
| Durability wait p50 / p99 | n/a | n/a | **3.3 / 73.1 ms** |
| `WAITAOF` calls (commandstats) | 0 | 0 | 946, 2.4 µs/call server-side |
| Ingest frames dropped | 0 | 0 | 0 |
| EOU→final p50 / p95 | 587 / 830 ms | 2 888 / 5 379 ms | 587 / 800 ms |
| End of audio → last final p50 / p95 | 853 / 1 385 ms | n/a | 786 / 1 217 ms |
| Connect p50 / p95 | 15.8 / 55.8 ms | 5.9 / 18.4 ms | 12.3 / 26.4 ms |
| Driver lag p95 (validity) | 0.7 ms | 0.7 ms | 0.7 ms |
| etcd WAL fsync p99 (.61/.62/.63) | 14.1 / 14.2 / 13.9 ms | 14.5 / 15.0 / 14.6 ms | 13.7 / 13.9 / 13.2 ms |
| `local-lvm` | 86.41 % | 86.41 % | 86.42 % |

## 5. Raw data
`results/E-3-raw/{A,B,C}/`:
- `events.log` (epoch s);
- `driver.txt` and `report.json` (driver);
- `prom.txt` (every query, verbatim);
- `etcd.txt`;
- `redis-before.txt` and `redis-after.txt` (B's "before" was taken after `CONFIG SET always`);
- `local-lvm.txt`.

## 6. Observations and anomalies
- **B is a throughput cliff, not just slower.** With `always`, Redis fsyncs before it replies to the writes of an event-loop iteration. Today's audio writer is one connection with no autopipelining, so few XADDs share each fsync. At about 260 fsync/s on this disk, the writer cannot reach the 1 250 XADD/s that 100 streams need. The bounded queue (OD-9) then sheds every session, as designed (`AUDIO_BACKPRESSURE`, retry after 1 s). Server-side XADD CPU stayed at 13 µs/call, so the time is all fsync.
- **C is cheap because the `WAITAOF` probe rides the next fsync.** With `everysec`, a blocked `WAITAOF` makes Valkey fsync in the following event loop instead of waiting for the 1 s timer. That gives the 3.3 ms median, about one disk flush. The p99 of 73 ms is the tail of the same disk.
- **XADD p99 of about 42–48 ms in A and C** is the gateway-side client queue (one connection, 1 200/s), not Redis. E-2 compares the writer modes that target it.
- **Dead ends:**
  - The first warm-up admitted only 5 sessions: STT's capacity guard auto-detected `max_concurrent_streams=5` on a CPU pod. The fix is the SYSTEM `stt.streaming.maxConcurrent=300` plus an STT restart; it is read at startup.
  - An orchestrator bug ran `config get` / `info commandstats` as shell commands, so variant A has no commandstats snapshot. It was fixed for B/C (`w7/e3-run.sh`).

## 7. Caveats (what is lab-specific)
- **The disk** is a consumer NVMe without power-loss protection, shared with GitLab and the other lab VMs through a thin pool. 258 fdatasync/s is low against a PLP datacenter SSD (often thousands), which would move B's cliff.
- **The engine** is the synthetic STT. EOU→final reflects the gateway/Redis path plus `realtime_factor`, not ASR. Do not publish it as ASR latency (AC-11 is E-1).
- **One gateway pod and one STT pod.** The HPA was pinned for the experiment and restored afterwards (§8).
- **Valkey 8.1-alpine** is base's image. Profile M uses valkey 9.1.3 (valkey-helm), where `WAITAOF` behaviour should match but was not measured here.

## 8. Recommendation and state left behind
- **Profile S:** set `sttStreaming.audioDurabilityLevel=local` with `appendfsync everysec`. That makes the §5.3 rule "an acked frame is never lost" hold across a Redis crash or node power loss, at no measured cost.
- **Do not use `always`** with the single-connection writer. **E-2 answered the re-test (2026-11-21, `E-2-writer-topology.md`):** autopipelining also shed all 100 sessions, while a pinned pool of 4 served 100/100 (XADD p50 13 ms, p99 238 ms). So `always` needs `sttStreaming.audioWriter.mode=pool`. Originally: re-test it in E-2 with autopipelining, and size it from a disk's measured fdatasync rate in preflight (AC-9 already measures etcd fsync; adding a Redis-disk check is a follow-up).
- **Profile M** stays at `replica` (OD; W2b), to be measured in E-6.
- **Lab state after E-3:**
  - `appendfsync everysec` (as before);
  - `audioDurabilityLevel=local` (kept for E-4, which tests AC-3 at this level);
  - `hope-api` HPA still pinned at 1 for E-4; restored to 1–3 after E-4;
  - `stt.streaming.maxConcurrent=300` kept (lab).
- **Owner decisions used:** OD-W7-4 (S first), OD-W7-6 (validity rule), OD-W7-10/11/12 (service set at the time).

## Resources (OD-W7-17, back-filled 2026-11-21)
Captured by deployment `w7/resources-export.sh` (runbook §10.3) over each run's exact window:
- **In-guest:** cluster Prometheus, 15 s steps (node-exporter, cAdvisor, DCGM).
- **Hypervisor:** Proxmox rrd at the resolution its retention still held when back-filled.

Full per-run tables, CSV series and NOT CAPTURED lists are linked in the last column. Nothing is estimated.

- **hope-stt was at about one core (p95 1.0) in A and C**, at 100 streams. The synthetic engine's path is effectively single-core (caveat #53), so STT sat at its ceiling. EOU→final in A/C includes that; the durability comparison does not depend on it.
- **B (`always`):** the Redis node's busiest disk reached 77 % util, against 7–17 % in A and C. That is the fsync-bound writer of §6.
- **Reading:** host CPU p95 was 6–8 % and iowait under 1 %, with no host contention (VM 411 at 0.3 %).

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
|---|---|---|---|---|---|---|---|---|---|
| A | lab-cpu-4 25.4 (25.4) | hope-stt-699b944c9b-ts66k 1.02 | 17.2 | 0 | 7.62 / 0.383 | 0.327 | day | vm200 | [table](E-3-raw/resources/A/table.md) |
| B | lab-cpu-2 19 (19) | hope-stt-699b944c9b-ts66k 0.924 | 77.4 | 0 | 5.97 / 0.675 | 0.321 | day | vm200 | [table](E-3-raw/resources/B/table.md) |
| C | lab-cpu-4 16.5 (16.6) | hope-stt-699b944c9b-ts66k 1.01 | 6.96 | 0 | 7.83 / 0.704 | 0.348 | day | vm200 | [table](E-3-raw/resources/C/table.md) |

## Scripts and how to reproduce

- Deployment folder: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e3/README.md.
- Entry script (pve-node1, root): `/root/e3-run.sh <variant> <appendfsync> <durability-level> [n=100] [duration-s=180]`; the doc's runs: `e3-run.sh A everysec none`, `e3-run.sh B always none`, `e3-run.sh C everysec local`.
- Raw data: `E-3-raw/{A,B,C}/` (this directory).
