# E-2: audio-writer topology (single / autopipeline / pool) on Profile S (lab, 2026-11-21)

## 1. Summary
- **D-9:** keep the **single writer connection** as the default (OD-9). Autopipelining gives no gain: equal at 100 streams and the worst tail at about 150. A pinned **pool** matters only when Redis fsyncs on every write: it is the only mode that keeps `appendfsync always` serviceable.
- **100 streams (valid):** the three modes are within noise of each other.
  - XADD p99 44–48 ms; over 25 ms 1.8–2.6 %; over 50 ms 0.75–0.93 %.
  - Every durability wait was met (about 950 per run), and nothing was lost.
  - Pool writers are each as slow at the tail (43–46 ms), so the tail is not one connection's queue.
- **About 150 concurrent (the "200/300" runs):** the tail grows in every mode (over 25 ms 4.8–8.3 %, p99 97–227 ms). The gateway process is at **0.94 cores p95**, one Node event loop at its ceiling. So the tail follows gateway CPU, and the lever above about 150 streams per pod is more gateway pods, not more connections.
  - These runs reached only about 150 sessions: the tenant's ENTERPRISE entitlement caps concurrent sessions at 150 (caveat #48).
  - hope-stt was also at its one-core ceiling (caveat #53).
- **`appendfsync always` at 100 streams:**
  - **Autopipelining:** shed all 100 sessions (`1013`, XADD p50 2.46 s), like E-3's single writer.
  - **Pool of 4:** served 100/100 with 0 lost (XADD p50 13 ms, p99 238 ms, EOU→final 618/965 ms).
  - This answers E-3's open question (F-r): `always` needs the pinned pool.
- **Validity (OD-W7-6):**
  - s-200 is **invalid** (etcd WAL fsync p99 53–57 ms: GitLab pipeline 1745 started inside the window).
  - a-200 is flagged (24.5 ms).
  - Every other run is 12.7–16 ms with no leader changes.
- **Pending:** the same matrix above 150 streams, with an entitlement override (400) and hope-stt ×3 so STT is not the ceiling, on the W2d image.

## 2. Setup
- **Cluster:** Profile S, as in E-3.
- **Gateway image:** `hope-api` `sha-d695cf1d` (`dev-2.3` @ `27e44cace`, W2c: `sttStreaming.audioWriter.mode` `single|autopipeline|pool` + `poolSize`). Other images stay at `sha-2f9ab377`.
- **Topology checks:** the HPA is pinned 1/1 and the gateway restarted per run, because the mode is read once, when the bridge connects. Each run checks both the gateway gauge `stt_gateway_audio_writer_connections{mode}` and `CLIENT LIST` (`hope-audio-writer[-N]`) (`writers.txt`).
- **Redis:** `appendfsync everysec` unless stated, with `audioDurabilityLevel=local`.
- **STT:** synthetic engine, ×1.
- **Load:** the `stt-concurrency` driver (resume off) from lab-load, synthetic PCM.
  - 100-stream runs: 100 ms stagger, 180 s.
  - "200/300" runs: 450 ms stagger, 300 s.

## 3. Method
- **Run:** `w7/e2-run.sh <run> <mode> <poolSize> <appendfsync> <n> [dur]` (deployment repo), with `STAGGER` for N > 100. Chained, with each run gated on a quiet host (VM 411 under 150 % CPU for 1 min).
- **Per run, over the load window:** XADD quantiles overall and per writer, XADDs per second, durability waits, ingest drops, and gateway CPU (metrics-server; the gateway exports no Node metrics, caveat #50).
- **Also per run:** Redis memory and CPU, STT frame-order (redelivery) log count, etcd, `local-lvm`, and the OD-W7-17 resource export.
- **Tail shares:** the XADD histogram's p99 lands in its 25–50 ms bucket for every mode, so the shares over 10, 25 and 50 ms come from `w7/e2-tail.sh`.

## 4. Results
| Run | Writers | Started / lost | XADD p50 / p95 / p99 ms | > 10 / 25 / 50 ms | Durability wait p50 / p99 ms (met / unmet) | Gateway CPU m (med / max) | Redis mem peak MB | etcd fsync p99 ms |
|---|---|---|---|---|---|---|---|---|
| s-100 | single ×1 | 100 / 0 | 0.7 / 11.1 / 47.8 | 5.2 / 2.6 / 0.85 % | 3.7 / 96 (953 / 0) | 633 / 1025 | 169 | 13.3–14.0 |
| a-100 | autopipeline ×1 | 100 / 0 | 0.6 / 8.9 / 48.3 | 4.5 / 2.0 / 0.93 % | 2.9 / 45 (949 / 0) | 577 / 888 | 180 | 13.6–14.5 |
| p4-100 | pool ×4 | 100 / 0 | 0.7 / 9.1 / 44.0 (writers 43–46) | 4.5 / 1.8 / 0.75 % | 3.4 / 66 (956 / 0) | 603 / 617 | 188 | 12.7–13.7 |
| s-200 † | single | 151 / 3 | 0.7 / 26.3 / 99.7 | 8.2 / 5.1 / 2.6 % | 3.1 / 155 (1820 / 0) | 761 / 839 | 293 | **52.8–56.6 (invalid)** |
| a-200 | autopipeline | 152 / 0 | 1.2 / 63.8 / 227 | 12.5 / 8.1 / 5.7 % | 3.4 / 140 (1813 / 0) | 838 / 907 | 263 | 19.0–24.5 (flagged) |
| p4-200 | pool ×4 | 151 / 0 | 0.7 / 24.1 / 96.7 | 7.8 / 4.8 / 2.6 % | 3.0 / 109 (1816 / 0) | 756 / 833 | 294 | 12.7–13.3 |
| s-300 | single | 150 / 0 | 0.9 / 44.3 / 143 | 13.8 / 8.3 / 4.0 % | 3.9 / 192 (1791 / 0) | 853 / 984 | 257 | 13.8–14.2 |
| a-300 | autopipeline | 151 / 0 | 0.8 / 30.5 / 172 | 8.1 / 5.4 / 3.6 % | 2.9 / 93 (1826 / 0) | 712 / 842 | 343 | 12.6–13.6 |
| p4-300 | pool ×4 | 151 / 1 | 1.0 / 39.4 / 141 | 12.0 / 7.0 / 3.5 % | 3.8 / 185 (1818 / 0) | 828 / 1020 | 394 | 12.9–13.3 |
| always-a-100 | autopipeline | 100 / **100** (1013) | 2 460 / 2 500 / 2 500 | 99.4 / 95.7 / 93.5 % | 18 / 47 (14 / 0) | 44 / 766 | 263 | 14.6–14.9 |
| always-p4-100 | pool ×4 | 100 / 0 | 13.3 / 45.3 / 238 (writers 115–380) | 61.4 / 9.5 / 4.0 % | 18 / 123 (955 / 0) | 582 / 905 | 304 | 15.3–16.0 |

† s-200's window overlaps CI pipeline 1745: invalid under OD-W7-6 and not used in the reading. "200/300" runs: N requested; about 150 started (entitlement, caveat #48).

- **Ingest frames dropped:** 0 in every run.
- **STT redelivery log lines:** 0 at 100 streams, 4–9 at about 150 (consumer redeliveries, deduplicated by seq).
- **The driver's EOU→final p95 of about 263 s** in s-200/p4-200/a-300/p4-300 is the caveat #53 artifact: one final per session with a stale `endTime`. The gateway's commit-latency p95 was 1.5–1.9 s throughout.

## 5. Raw data
`results/E-2-raw/<run>/`:
- `events.log`, `writers.txt`, `redis-before.txt` / `redis-after.txt`;
- `driver.txt` / `report.json`, `prom.txt`, `tail.txt`;
- `cpu.txt` (metrics-server samples), `stt-order.txt`, `etcd.txt`, `local-lvm.txt`;
- `resources/<run>/` (OD-W7-17).

The first attempt at 200/300 (100 ms stagger, during CI) is kept on lab-srv-1 `/root/e2-invalid/` and is not used.

## 6. Observations
- **The tail is shared across connections.**
  - At 100 streams each pool writer's p99 (43–46 ms) equals the single writer's (48 ms).
  - Valkey's own XADD time stays at 14–16 µs per call (cumulative `cmdstat_xadd` in `redis-after.txt`), and it rewrote its AOF about every 20 s (a fork of 8.6 ms each, caveat #49), which cannot explain the over-50 ms share.
  - What remains is time inside the gateway process (event loop, GC). It is unmeasurable today (caveat #50) but tracks gateway CPU, which rises to about one core at about 150 streams.
- **Autopipelining batches commands, which helps only when the server round trip dominates.** Here the gateway's own loop dominates. Bigger batches then make the pauses lumpier: a-200 has the worst tail.
- **With `always`, every XADD waits for an fsync.** One connection, with or without autopipelining, serialises those waits and overruns the bounded queue (`AUDIO_BACKPRESSURE`). Four pinned connections give Redis four independent clients whose writes share each fsync, so 100 streams fit, at a p50 of 13 ms.

## 7. Caveats
- **About 150 is the real ceiling of this matrix,** set by the tenant entitlement. At the same point STT is saturated and the gateway is at one core. More than 150 per tenant needs an override in production too (#48).
- **Gateway CPU comes from metrics-server at 15 s:** no event-loop metric exists (#50).
- **The disk** is the lab's consumer NVMe at about 258 fdatasync/s (E-3). `always` on a PLP datacenter disk would sit closer to `everysec`.
- **One gateway pod.** The per-pod ceiling is what E-5/E-7 scale out.

## 8. Recommendation, decisions, state
- **D-9 (owner): keep `single`** (OD-9) as the default with `everysec` + `WAITAOF local`.
  - Document `pool` (4) as **required** for any estate that sets `appendfsync always`.
  - Do not adopt autopipelining.
  - Size gateway pods at **at most about 120 streams per pod** until the above-150 run measures the knee with STT out of the way.
- **Follow-ups:**
  - Node default metrics on the gateway (#50).
  - The entitlement default for ENTERPRISE (#48).
  - The above-150 re-run (pending, W2d image).
- **State left behind:** `audioWriter.mode=single` (SYSTEM), `appendfsync everysec`, the HPA back to 1–3, and the gateway restarted. The `poolSize` row (4) remains, unused in `single`.

## Resources (OD-W7-17)
Captured by `w7/resources-export.sh` over each run's load window (Prometheus 15 s, Proxmox rrd 60 s); full tables are in the linked files.
- **hope-stt** was at about 1 core in every run.
- **The gateway** was at 0.6–0.95 cores p95.
- **No node** was above 26 % CPU p95, and the host stayed at 6–14 % CPU p95.

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
|---|---|---|---|---|---|---|---|---|---|
| a-100 | lab-cpu-2 21.2 (21.2) | hope-stt-589d788d97-9g6ql 1.01 | 7.38 | 0 | 7.64 / 0.287 | 0.347 | day | - | [table](E-2-raw/resources/a-100/table.md) |
| a-200 | lab-cpu-2 25.3 (25.3) | hope-stt-589d788d97-9g6ql 1.16 | 43.4 | 0 | 10.2 / 0.62 | 2.43 | day | vm200 | [table](E-2-raw/resources/a-200/table.md) |
| a-300 | lab-cpu-2 23.4 (23.4) | hope-stt-589d788d97-9g6ql 1.03 | 4.14 | 0 | 7.44 / 0.25 | 0.368 | hour | vm200 | [table](E-2-raw/resources/a-300/table.md) |
| always-a-100 | lab-cpu-2 23.2 (23.2) | hope-stt-589d788d97-9g6ql 0.751 | 70.1 | 0 | 6.22 / 0.814 | 0.322 | hour | vm200 | [table](E-2-raw/resources/always-a-100/table.md) |
| always-p4-100 | lab-cpu-2 22.4 (22.6) | hope-stt-589d788d97-9g6ql 1.01 | 78.2 | 0 | 7.82 / 1.25 | 0.328 | hour | vm200 | [table](E-2-raw/resources/always-p4-100/table.md) |
| p4-100 | lab-cpu-2 17.2 (21.3) | hope-stt-589d788d97-9g6ql 1.01 | 19.2 | 0 | 7.77 / 0.326 | 0.33 | day | vm200 | [table](E-2-raw/resources/p4-100/table.md) |
| p4-200 | lab-cpu-2 24.6 (24.7) | hope-stt-589d788d97-9g6ql 1.02 | 15.1 | 0 | 8.24 / 0.275 | 0.289 | day | vm200 | [table](E-2-raw/resources/p4-200/table.md) |
| p4-300 | lab-cpu-2 18.8 (18.8) | hope-stt-589d788d97-9g6ql 1.04 | 2.44 | 0 | 8.58 / 0.236 | 0.344 | hour | vm200 | [table](E-2-raw/resources/p4-300/table.md) |
| s-100 | lab-cpu-2 17.4 (17.6) | hope-stt-589d788d97-9g6ql 1.01 | 6.65 | 0 | 8.64 / 0.262 | 0.313 | day | vm200 | [table](E-2-raw/resources/s-100/table.md) |
| s-200 | lab-cpu-2 25.3 (25.9) | hope-stt-589d788d97-9g6ql 1.02 | 18.4 | 0 | 14.4 / 1.19 | 28.4 | day | vm200 | [table](E-2-raw/resources/s-200/table.md) |
| s-300 | lab-cpu-2 22.8 (23.2) | hope-stt-589d788d97-9g6ql 1.16 | 24.3 | 0 | 9.21 / 0.358 | 0.352 | hour | vm200 | [table](E-2-raw/resources/s-300/table.md) |

## 9. Above 150 streams: E-2b on sha-6dee185f (2026-11-25 14:47–15:54Z, orchestrator)

### 9.1 Summary
- **The per-pod knee is between 150 and 200 streams.** One gateway pod held 200 and 300 concurrent streams with **0 sessions lost, 0 frames dropped and every durability wait met** in all six runs. But the XADD tail grows steeply:
  - at about 150 (§4): p99 97–227 ms;
  - at 200: p99 339–844 ms;
  - at 300: p99 2.0–2.4 s, with half of the XADDs over 50 ms.
- **The gateway process is above one core** (median 1.03–1.16 cores under load, max 1.23).
- **Session creation is the first user-visible failure.** Create p95 is 2.8–4.0 s at 200 and 8.8–15 s at 300. In p4-300, 19 of 300 creates failed: 17 client timeouts and 2 × HTTP 500.
- **Valkey is close behind:** 0.79–0.92 cores on its main thread (shared with the 3 STT consumers) at 200–300 streams. Adding gateway pods moves the ceiling to the single Valkey at about 300–350 streams per Profile S Redis. This is an estimate: Valkey per-call XADD stays at 18 µs.
- **Writer mode:** D-9 stands. Autopipelining has the worst tail at both sizes (p99 844 ms at 200, 2.4 s at 300). The pool of 4 is equal to single within noise. No mode moves the knee, because the bound is the event loop, not the connection.
- **Guide:** size realtime gateways at **≤ 150 streams per pod (120 with headroom)**, scale by pods, and plan a Redis split or a larger Redis before about 300 concurrent streams per Profile S estate.

### 9.2 Setup
- **Build** sha-6dee185f (hope-api image digest `4628b4f8…`). Chain `w7/chains/e2chain4.sh` (deployment fa71565), `w7/e2-run.sh` unchanged since §3.
- **Gateway** HPA pinned 1/1 and restarted per run (the mode is read at bridge connect); the writers are proven per run by the gateway gauge and `CLIENT LIST` (`writers.txt`).
- **hope-stt ×3** (HPA 3/3) on the **synthetic engine** (as §2: the writer topology is measured; real ASR at 300 streams exceeds the 2 GPUs). The prep check asserted the synthetic env, 3 STT pods, the trim applied on each, and the entitlement.
- **Tenant entitlement** `maxConcurrentSessions` override 400 (caveat #48), cleared afterwards. **Trim 10 s** (Valkey headroom), restored to 30.
- **lab-cpu-4 cordoned** for the run (orchestrator: guest soft lockups, `LAB-lab-cpu-4-soft-lockups.md`). Nothing was drained. The gateway ran on lab-cpu-1 or lab-cpu-2 and STT on lab-cpu-1/2/3 (placement logged per run), so realtime capacity was 3 CPU nodes instead of 4.
- **Load:** `stt-concurrency` driver (resume off), synthetic PCM, STAGGER 450 ms, 300 s, N = 200 and 300. Gates: VM 411 under 150 % CPU three checks in a row before each run; local-lvm < 88 %; Valkey < 80 % of maxmemory (a watchdog that never fired).
- **Supersedes** the earlier `w2d-*` matrix of 2026-11-21 (older image; three runs with etcd WAL p99 150–230 ms and one cut-short window), which was never written up and is not used.

### 9.3 Results
| Run | Started / lost | XADD p50 / p95 / p99 ms | > 10 / 25 / 50 ms | Durability wait p50 / p99 ms (met / unmet) | Create p50 / p95 ms | EOU→final p50 / p95 ms | Gateway CPU m (med / max) | Valkey CPU max m / mem peak MB | etcd fsync p99 ms |
|---|---|---|---|---|---|---|---|---|---|
| s-200 | 200 / 0 | 13.0 / 182 / 348 | 52.7 / 38.9 / 23.3 % | 5.6 / 456 (1 780 / 0) | 259 / 3 020 | 534 / 963 | 1 027 / 1 074 | 808 / 129 | 13.6–14.3 |
| a-200 | 200 / 0 | 19.6 / 422 / 844 | 58.6 / 45.1 / 34.5 % | 4.7 / 378 (1 823 / 0) | 208 / 2 847 | 566 / 1 089 | 1 046 / 1 099 | 786 / 154 | 12.8–13.7 |
| p4-200 | 200 / 0 | 18.8 / 198 / 339 | 58.8 / 43.8 / 27.4 % | 9.2 / 440 (1 757 / 0) | 230 / 4 047 | 577 / 1 110 | 1 102 / 1 205 | 829 / 181 | 13.3–14.5 |
| s-300 | 300 / 0 | 49.5 / 776 / 1 986 | 82.3 / 67.2 / 49.6 % | 28.5 / 986 (1 728 / 0) | 3 107 / 15 054 | 984 / 2 292 | 1 150 / 1 178 | 910 / 255 | 13.9–14.5 |
| a-300 | 300 / 0 | 80.0 / 1 767 / 2 396 | 79.0 / 67.7 / 56.1 % | 8.6 / 816 (1 774 / 0) | 663 / 8 781 | 1 010 / 2 387 | 1 159 / 1 230 | 842 / 290 | 12.2–13.7 |
| p4-300 | **281** / 0 (19 not started: 17 × create timeout, 2 × HTTP 500) | 46.3 / 887 / 2 109 | 79.0 / 63.8 / 47.6 % | 25.7 / 1 063 (1 676 / 0) | 1 652 / 10 816 | 914 / 2 392 | 1 117 / 1 210 | 915 / 328 | 13.2–13.9 |

- In every run: ingest frames dropped 0, every started session accepted every frame and closed 1000, STT redelivery lines 0, writers as configured (1, or 4 for pool).
- Driver pacing lag p95: 0.9 ms at 200, 4–8 ms at 300 (max 1.1–1.3 s at 300). The driver kept up.
- **Caveat #53 artifact gone:** finals per session are exactly 84 (16 800 / 200, 25 200 / 300), so the EOU→final figures are real. The re-transcription of the session head seen on sha-2f9ab377 did not occur on this build.
- All runs are valid under OD-W7-6: etcd WAL p99 12.2–14.5 ms, VM 411 quiet.

### 9.4 Analysis
1. **The gateway's event loop is the bound.** The CPU goes over one core from 200 streams on (Node's main thread plus GC and libuv threads). XADD time is time spent waiting inside the process: Valkey's own XADD stays at 18 µs per call. The tail grows superlinearly with N: p99 ≈ 0.2 s at 150, 0.35 s at 200, 2 s at 300.
2. **REST shares the same loop:** session creates queue behind audio work, and that is where users see it first (3 s create p95 at 200, 15 s at 300, client timeouts and 500s at 300). Audio integrity holds at the cost of latency. The bounded queue and durability waits did their job.
3. **Writer topology cannot help:** more connections (pool) or batching (autopipeline) does not add event-loop time. Autopipelining's larger batches make the stalls lumpier (worst p95/p99 at both N).
4. **Valkey at 0.8–0.9 cores** is the next ceiling once gateways scale out. It serves the audio XADDs plus 3 STT consumer groups, results and leases. Main-thread headroom at 300 streams is about 10 %. Splitting Redis (OD-9 topology) or a faster CPU is the lever beyond about 300 streams per estate. Estimate; not yet measured with 2+ gateway pods.

### 9.5 Findings → guide
1. **Realtime gateway sizing: ≤ 150 concurrent streams per pod, 120 recommended** (replaces "at most about 120 until measured": now measured). Above 150 the tail and the session-create latency degrade quickly; at 300 creates fail.
2. **Keep `single` (D-9).** Do not adopt autopipelining. `pool` stays only for `appendfsync always`.
3. **Scale-out signal:** the slots trigger (E-9) at ≤ 150 per pod is consistent with this knee. Add an alert on gateway CPU ≥ 0.9 core or on session-create p95 > 1 s.
4. **Profile S Redis ceiling:** plan for about 300 concurrent streams per single Valkey (main thread about 0.9 core at 300). A follow-up run with 2–3 gateway pods at 300–400 streams would measure it.

### 9.6 Caveats
- Synthetic STT (by design). Real ASR adds STT CPU and GPU limits but not gateway or Valkey work per frame.
- One gateway pod. Valkey CPU includes the STT consumers.
- Gateway CPU from metrics-server at 15 s (no event-loop metric, #50).
- lab-cpu-4 cordoned: 3 CPU nodes. The gateway pod shared its node with an STT pod in each run (placement in `e2b-chain.log`).
- **Restore verified (15:54Z):** entitlement cleared, trim 30, mode single, `everysec`, HPA hope-stt 2/2 and hope-api 1/1, both restarted, lab-cpu-4 uncordoned.
- **Recordings:** deleted under the owner's standing rule; count and size in LAB-DRIFT.

Raw data: `E-2-raw/e2b/e2b.tgz` (per run: events, writers, redis before/after, driver.txt, report.json, prom.txt, tail.txt, cpu.txt, stt-order, etcd, local-lvm, resources; `e2b-chain.log`; scripts).

## 10. Valkey ceiling with 2–3 gateways: E-2c on sha-6dee185f (2026-11-25 16:23–17:10Z, orchestrator)

### 10.1 Summary
- **With gateways at ≤ 150 streams each, the single Profile S Valkey is the bound from about 300 concurrent streams. The cause is its CPU limit, not the Valkey design.**
  - The `redis` container has `limits.cpu: 1`, and the AOF-rewrite children share that core.
  - On the plateau, the main thread held **0.80 core at 300 streams and 0.77 at 400**: it did not rise with load.
  - The container was **CFS-throttled in 26–27 % of periods at 300 and 34 % at 400**. Gateways were throttled in 2–4 % and STT in 0 %.
- **Spreading gateways helps, but only to a point.** 300 streams on 2–3 pods cut slow XADDs by more than half against one pod (E-2b s-300):
  - over 10 ms: 82 % → 30–36 %;
  - over 50 ms: 50 % → 22–24 %.
  - But p99 stays in the 1–2.5 s bucket on **every pod at once** (1.6 s with 2 gateways, 2.2 s with 3). That shared tail is the throttled Valkey, not the gateways (0.57–0.86 core each).
- **Valkey memory, not CPU, ended the matrix.** At 400 streams all three STT pods were **OOM-killed at their 4 GiB limit** (17:07:35–36Z, about 133 synthetic sessions each).
  - With no consumer to read and trim, the streams grew at ingest rate: 316 → 506 MB of 512 MB in about 15 s.
  - 298 XADDs were rejected (`noeviction`), and the gateway counted 300 ingest frames dropped.
  - The watchdog killed the driver (stop rule, 80 % of maxmemory), so g3-500 was not run.
- **Guide:**
  - Size Valkey **CPU at ≥ 2 cores** (or io-threads) before about 300 streams per estate.
  - Size **maxmemory for a consumer outage**, not the steady state: about 0.85 MB per stream at trim 10, plus 32 KB/s per stream for every second of STT outage.
  - Raise `auto-aof-rewrite-min-size`: under load the AOF rewrote **every ~10 s**.

### 10.2 Setup
- **Build** sha-6dee185f. Chain `w7/chains/e2chain5.sh` (deployment 92d20e8) and `w7/e2-run.sh` with `GW` (HPA pinned GW/GW, restarted per run) and a Valkey main-thread sampler (`valkey-main.txt`, about every 7 s).
- **Gateways:** 2, then 3, with **required** pod anti-affinity per hostname (saved spec restored by the trap).
- **hope-stt ×3** (HPA 3/3), **synthetic engine** by design (as §9: the Valkey and writer path is measured; real ASR at 300+ exceeds the 2 GPUs). Prep check at 16:26:50: synthetic=1, pods on lab-cpu-3/2/4, trim applied on 3/3, entitlement 600.
- **Tenant entitlement** 600 (cleared after). **Trim 10 s** (restored to 30). Mode `single`, `appendfsync everysec`.
- **Load:** `stt-concurrency`, synthetic PCM, STAGGER 450 ms, 360 s per session.
  - Runs: g2-300, g3-300, g3-400, and g3-500 only if g3-400's main thread stayed under 0.8 core.
- **Stop rules:** local-lvm ≥ 88 % (start 83.84 %, max 83.93 %), Valkey `used_memory` ≥ 80 % of maxmemory (kills the driver).
- **Valkey:** 8.1.10, single, `limits.cpu 1` / `memory 768Mi`, `maxmemory` 512 MiB, `noeviction`, io-threads 1, `auto-aof-rewrite-percentage 100` / `min-size 64 MB`, on lab-cpu-2 (`local-path`), next to gateway rkppq and STT jvvkc.

### 10.3 Results
| Run | Started / lost | XADD p50 / p95 / p99 ms | > 10 / 25 / 50 ms | Durability wait p50 / p99 ms (met / unmet) | Create p50 / p95 ms | EOU→final p50 / p95 ms | Gateway CPU med m (per pod) | Valkey main thread, plateau / max 20 s (core) | Valkey throttled | Valkey mem plateau MB (MB/stream) |
|---|---|---|---|---|---|---|---|---|---|---|
| g2-300 (150/pod) | 300 / 0 | 3.4 / 788 / 1 616 | 35.8 / 27.8 / 22.2 % | 4.6 / 896 (4 324 / 0) | 411 / 2 215 | 783 / 1 770 | 831, 863 | 0.80 / 0.84 | 26 % | 235–265 (0.84) |
| g3-300 (100/pod) | 300 / 0 | 2.0 / 977 / 2 176 | 30.3 / 26.2 / 23.6 % | 4.5 / 896 (6 377 / 0) | 306 / 2 124 | 778 / 2 002 | 571, 601, 628 | 0.80 / 0.85 | 27 % | 241–270 (0.86) |
| g3-400 (133/pod) | 400 / — (driver killed at +386 s) | 4.4 / 1 939 / 2 389 * | 42.1 / 36.3 / 32.7 % * | 4.6 / 969 (4 552 / 0) | — | — | 666, 692, 778 | 0.77 / 0.80 | 34 % | 278–366 (0.79), then 506 |

\* Whole 400 s window, including the 15 s after the STT OOM. On the plateau (+200 to +355 s) slow XADDs (> 50 ms) ran at about 2 000–2 400 per second of about 5 000 (about 45 %); at 300 streams, about 1 000–1 400 of 3 750 (about 30 %) (`xadd-slow-ts.txt`, per pod per 15 s).

- **g2-300 and g3-300:** 300/300 sessions completed, every frame accepted, close 1000 × 300, ingest dropped 0, driver lag p95 6 ms. Connect p95 53 / 16 ms.
- **Per-pod tail is the same on every pod** in a run: g3-300 p99 2.175 / 2.174 / 2.178 s; g3-400 2.389 / 2.388 / 2.388 s. Slow XADDs are spread evenly through the plateau (no bursts) and grow with total streams, not with streams per pod.
- **Where Valkey's main thread goes** (300 streams, 504 s): 333 s of CPU. About 131 s is command execution:
  - `eval` 36 s + `evalsha` 16 s;
  - `xreadgroup` 29 s;
  - `xadd` 26 s (17.4 µs per call, unchanged from §9);
  - `xack` 7 s, `hset` 6 s, `xtrim` 3 s.
  - The rest is socket I/O and the event loop on one thread (io-threads 1).
- **Server-side stalls are small:** latency-monitor events ≥ 10 ms inside the windows were 25–31 AOF writes (max 43 ms), 10–23 forks (max 27 ms) and command events up to 53 ms. No stall near the 1–2.5 s client tail.
- **AOF rewrite churn:** `aof_rewrites` 441 → 480 → 512 (512 forks since the pod start). The log shows a rewrite every 10–12 s under load: the AOF doubles past `min-size` 64 MB in that time at 9.6–12.8 MB/s of audio. Each rewrite forks (15 ms fork, 33–68 MB CoW) and the child burns CPU inside the same 1-core limit.
- **g3-400 end, timeline** (load start 17:01:27Z):

| Time (s) | Event |
|---|---|
| +365 to +373 | Synthetic STT pods reach the 4 GiB limit. The cgroup OOM kills `python` on lab-cpu-2 (17:07:35) and lab-cpu-4 (17:07:36); lab-cpu-3 is also killed (its dmesg clock is unreliable, and Loki shows its log stopping at +373 to +378). STT log rate drops from about 40/s to 0–5/s on all three. |
| +369 to +384 | Valkey memory 386 → 485 → 506 MB. The main thread drops to about 0.1–0.3 core, because the consumers' XREADGROUP/XACK/XTRIM stop while XADD continues. |
| +379 | `Error forwarding audio frame` × 296 on gateway 9mzcx: the XADDs rejected under `noeviction` (`rejected_calls` 298, `ingest_dropped` 300). |
| +385 to +400 | Watchdog: STOP at 98 %, then 92 / 89 / 84 / 83 %. Driver SIGTERM, sessions closed; the matrix ends and the restore runs. |

### 10.4 Analysis
1. **The Valkey ceiling here is a Kubernetes limit, not Valkey.**
   - One core is the hard ceiling for the main thread, the bio threads and the AOF-rewrite children together.
   - Under 300 streams, the main thread uses about 0.8 core and the rewrite children the rest. The kernel then throttles the container in about a quarter of all 100 ms periods.
   - A throttled period stalls every client at once. That fits a tail which is identical on every gateway, independent of streams per gateway, and absent from Valkey's own command latency.
2. **The cost per stream is about 2.7 millicores** of main thread at 300 (0.80 / 300). Only about 40 % is command execution; the rest is socket I/O.
   - So `io-threads` (Valkey 8) and a CPU limit of 2 are the two cheap levers to test first.
   - A shard split (OD-9 topology) comes after them.
3. **Gateways are no longer the bound at ≤ 150 per pod.** CPU is 0.57–0.86 core with 2–4 % throttling.
   - Session-create p95 is still about 2.1–2.2 s at 300 with 2 or 3 gateways. It does not improve with the third gateway, so it waits on the shared tier (Valkey and Postgres), not the gateway loop as in §9.
   - Inferred from the equal p95, not traced.
4. **Memory is a function of time buffered, not only of streams.**
   - At trim 10, about 0.84 MB per stream sits in the streams: about 26 s of 16 kHz PCM at 32 KB/s.
   - Any consumer outage adds 32 KB/s per stream. At 400 streams that is 12.8 MB/s, so 512 MB lasts about 15 s from the steady state.
   - A hand-off (E-7: resume ≤ 8 s) fits; a whole-STT outage does not.
   - With the default trim 30, the steady state is roughly double (estimate, not measured here).
5. **The STT OOM is a lab artefact with a production lesson.**
   - The synthetic engine at about 133 sessions per pod reached 4 GiB (W9: real ASR plateaus at 2.2–2.5 GB at ≤ 24 sessions).
   - It shows the coupling: lose every consumer, and Valkey fills within seconds and starts rejecting audio. Frames were rejected, not silently lost: counted, and not acked to the client. Whether the clients would have replayed them is unknown, because the driver was stopped 7 s later.

### 10.5 Findings → guide
1. **Profile S Valkey at `limits.cpu: 1` carries about 300 concurrent streams.** Above that, latency degrades for every gateway together. For more:
   - raise the limit to 2 (or remove it and keep the request);
   - test `io-threads 2–4`;
   - then split (OD-9).
   - E-2d (proposed): the same g3-300/400 with `limits.cpu 2`, then io-threads 4.
2. **Alert on Valkey CFS throttling > 10 %** (`container_cpu_cfs_throttled_periods_total`), next to the gateway CPU ≥ 0.9 core alert from §9.5.
3. **maxmemory sizing:** `streams × (0.85 MB at trim 10, or about 1.5 MB at trim 30) + streams × 32 KB/s × the longest consumer outage to survive`, then under 80 %.
   - Example: 300 streams, trim 30, a 30 s outage = 450 + 290 MB = about 0.75 GB, so maxmemory at least 1 GB.
   - The container limit (768 Mi today) must sit above maxmemory plus the fork CoW (up to 68 MB seen).
4. **Raise `auto-aof-rewrite-min-size`** for realtime estates (for example 512 MB–1 GB) so the AOF does not rewrite and fork every 10 s.
5. **STT memory (lab synthetic):** keep STT pods well under 130 sessions at 4 GiB. Real-ASR sizing stays W9's.
6. **D-9 (single writer) stands** and the gateway size of ≤ 150 per pod (§9.5) stands. Scale-out now meets Valkey's CPU, as §9 estimated (300–350).

### 10.6 Caveats
- **Synthetic STT** (by design). The 400 run ended through STT OOM, so there is no clean Valkey-CPU-only reading at 400. g3-500 was not run (stop rule; main thread 0.80 ≥ 0.8 anyway).
- **Gateway rollout in the g3 runs:** the per-run `rollout restart` left one surge pod Pending under required anti-affinity (4 CPU nodes; the scheduler reason was not captured).
  - So the 3 serving gateways were 2 pods from 16:23 plus 1 pod from the g3-300 restart, not 3 fresh pods.
  - Mode (`single`) and settings were constant, and the writer gauges show 1 writer per pod, so the measurement holds.
- **Co-location:** Valkey shared lab-cpu-2 with one gateway and one STT pod. Host still overcommitted (swap full).
- Valkey CPU from `INFO cpu` (main thread) and cAdvisor throttle ratios at 15 s. The p99 values are histogram interpolations inside the 1–2.5 s bucket.
- No validity flag (OD-W7-6) from etcd was raised in the chain. local-lvm max 83.93 %.
- **Restore verified (17:10:28Z):** entitlement cleared, trim 30, mode single, `everysec`, HPA hope-stt 2/2 and hope-api 1/1 (saved specs), both restarted, hope-api affinity restored to its saved spec.
- **Recordings:** deleted under the owner's standing rule after this commit; count and size in LAB-DRIFT.

Raw data: `E-2-raw/e2c/e2c.tgz`. It holds:
- per run: events, writers, gateways, redis before/after, valkey-main, cpu, driver, report, prom, tail, etcd, local-lvm, resources;
- `e2c-chain.log`;
- Loki: the 17:07 warning lines (`loki-0707.json`) and the STT log rate (`loki-stt-rate.json`);
- `valkey-latency-history.txt` and `valkey-config-latency-latest.txt`;
- `throttle.txt` (CFS ratios), `xadd-slow-ts.txt`, `stt-oom-kernel.txt`;
- the E-2c SILO prefixes.

## 11. Valkey ceiling on Profile M: E-2d on sha-e8ca4e26 (2026-11-26 07:49–08:51Z, L-LAB)

### 11.1 Summary
- **On Profile M at `limits.cpu: 1`, Valkey hits the same ceiling as E-2c on S.** The bound is still the primary's CPU limit, not replication or durability.
  - At 300 streams the primary's main thread held 0.79 core and was throttled in 26 % of periods (E-2c on S: 0.80 core, 27 %).
  - Client XADD p99 was 1.9 s; slow XADDs (over 50 ms) were 25 % (S: 2.2 s, 24 %).
- **Durability=replica costs little on the server.**
  - Server-side WAITAOF p99 was 10–19 µs; every wait was met (0 unmet).
  - Replica lag stayed at 1 s or less; the largest gap was 18 MB.
  - Each replica used 0.34–0.43 core on its own pod.
  - The gateway's durability-wait p99 of about 1 s is queueing on the busy primary, not waiting for replicas.
- **`limits.cpu: 2` removes the throttling and most of the tail at 300 streams.**
  - Throttling fell from 26 % to 0–1 %.
  - Client XADD p99 fell from 1.93 s to 0.53 s, and slow XADDs (over 50 ms) from 25 % to 14 %.
  - EOU→final p95 fell from 2.0 s to 1.5 s.
- **The next bound is the single main thread.** At 2 cores it ran at 0.90–0.91 core (median) at 300 and 400 streams.
  - That makes io-threads the next lever. **It was not measured:** step C did not run in part 1. Part 2 (§11.7) measured it: io-threads 4 at 2 cores is worse (throttled 72–74 %, p99 ≥ 2.5 s at 400), so keep io-threads 1.

- **Part 2 (§11.7), after a test-key flush:** clean B-400 at 2 cores holds (p99 0.93 s, 0 lost, 53 % of maxmemory, main thread 0.88 core). Recommended M setting: limits.cpu 2, io-threads 1.
- **The matrix stopped in B-g3-400 on the memory stop rule** (primary `used_memory` at 80 % of `maxmemory` 512 MiB, 433 MB). Most of the gap to A-400 was carry-over:
  - B-400 started at 207 MB, against 104 MB for A-400.
  - The keys left by the earlier runs' closed sessions were still live (TTL about 15 h).
  - Growth inside the run was similar: +207 MB in B, +230 MB in A.
- **STT memory crossed the 5 GiB check at 400 streams** in both runs: 5.02 GiB (A) and 5.17 GiB (B), late in the run. There was no OOM at the raised 6 GiB limit. At 300 streams it stayed at 4.0–4.6 GiB.

### 11.2 Setup
- **Build** sha-e8ca4e26, Profile M after E-11:
  - Valkey: `hope-valkey` ×3, Valkey 9.1.3, Sentinel, 2 replicas, `min-replicas-to-write 1`, AOF `everysec` on all three, `maxmemory` 512 MiB, `noeviction`, `auto-aof-rewrite-min-size` 64 MB.
  - Durability: `sttStreaming.audioDurabilityLevel=replica`, so every ack waits on WAITAOF 1 1.
- **Chain:** `w7/e2d/e2dchain.sh` with `e2d-run.sh`, `e2d-clean.sh`, `e2d-failwatch.sh` and `e2d-silo-clean.sh` (deployment 4a775c4). It is derived from E-2c's chain, with these differences:
  - Every Valkey call goes to the primary that Sentinel names.
  - A sampler reads all three Valkey pods about every 5 s: main-thread CPU, `used_memory`, and the primary's replica offsets and lag.
  - `CONFIG RESETSTAT` runs on the primary at load start, so `INFO latencystats` gives server-side XADD and WAITAOF percentiles for the run.
  - Prometheus adds cAdvisor throttle and CPU per Valkey pod, STT working-set memory and OOM events.
- **Same as E-2c:**
  - 3 gateways (HPA 3/3, required anti-affinity) in mode `single`;
  - hope-stt ×3 on the synthetic engine;
  - entitlement 600, trim 10;
  - `stt-concurrency` driver, STAGGER 450 ms, 360 s per session.
- **Changed for E-2d:** hope-stt `limits.memory` 4 → **6 GiB** (a raised limit, not a 4th pod), to avoid E-2c's STT OOM.
- **Steps:**
  - A: baseline, `limits.cpu 1`, io-threads 1;
  - B: `limits.cpu 2` (StatefulSet rollout);
  - C: cpu 2 plus io-threads 4 by `CONFIG SET`. **Not run.**
- **Stop rules:**
  - local-lvm gate 86.5 % before each run (start 83.88 %, max 85.89 % before a run, 86.21 % after the restore);
  - primary `used_memory` at 80 % or more kills the driver.
- **Comparison note:** E-2c is the S reference: standalone Valkey 8.1.10 with durability none. This run is M with replica durability, so the two are not like for like (orchestrator).

### 11.3 Results
| Run | Started / completed | Client XADD p50 / p95 / p99 ms | > 10 / 25 / 50 ms | Server XADD p50 / p99 / p99.9 µs | Durability wait p50 / p99 ms (met / unmet) | Server WAITAOF p99 µs | Create p50 / p95 ms | EOU→final p50 / p95 ms |
|---|---|---|---|---|---|---|---|---|
| A-g3-300 | 300 / 300 | 2.4 / 854 / 1 925 | 34.1 / 28.8 / 25.0 % | 8 / 54 / 184 | 139 / 988 (4 607 / 0) | 10 | 524 / 2 292 | 815 / 2 005 |
| A-g3-400 | 400 / 400 | 8.0 / 1 888 / 2 401 | 47.1 / 39.2 / 33.8 % | 7 / 53 / 205 | 127 / 1 234 (5 092 / 0) | 15 | 933 / 4 261 | 1 450 / 3 641 |
| B-g3-300 | 300 / 300 | 2.3 / 218 / 532 | 25.6 / 18.6 / 14.2 % | 9 / 70 / 259 | 124 / 948 (5 276 / 0) | 18 | 302 / 2 058 | 781 / 1 543 |
| B-g3-400 | 400 / 0 (driver stopped, stop rule) | 4.2 / 677 / 2 114 * | 38.7 / 29.6 / 23.1 % * | 8 / 58 / 210 | 133 / 970 (3 450 / 0) | 19 | 946 / 3 557 | 1 273 / 2 901 |

| Run | Primary: main thread median / max 20 s (core) | Primary throttled | Replicas: CPU (core), throttled | Replica lag max (median) | Primary `used_memory` start → max MB | STT max GiB | Frames lost / ingest dropped |
|---|---|---|---|---|---|---|---|
| A-g3-300 | 0.79 / 0.83 (hope-valkey-0) | 25.6 % | 0.36, 0.34; 9.5 %, 9.1 % | 9.7 MB (0.7 MB), ≤ 1 s | ~55 → 230 | 4.02 / 4.13 / 4.06 | 0 / 0 |
| A-g3-400 | 0.77 / 0.84 | 29.1 % | 0.39, 0.37; 11.7 %, 11.6 % | 18.4 MB (0.7 MB), ≤ 1 s | 104 → 335 | **5.02** / 4.48 / 4.75 | 0 / 0 |
| B-g3-300 | 0.91 / 0.97 (hope-valkey-1) | 1.1 % | 0.39, 0.37; 0 %, 0 % | 9.7 MB (0.7 MB), ≤ 1 s | ~141 → 325 | 4.56 / 4.06 / 4.10 | 0 / 0 |
| B-g3-400 | 0.90 / 0.95 | 1.7 % | 0.43, 0.41; 0 %, 0 % | 8.1 MB (0.8 MB), ≤ 1 s | 207 → 433 (STOP 80 %) | **5.17** / 5.03 / 4.66 | 0 counted; 540 357 frames not sent (driver stopped) |

\* Whole window up to the stop (08:45:12Z, about +390 s of load). Every session in the completed runs closed 1000, with every frame accepted.

- **Gateways:** throttled 1.8–3.6 % per pod; 1 writer per pod in every run (`stt_gateway_audio_writer_connections` = 1).
- **Per-pod tail is identical within each run** (A-300: 1.922 / 1.923 / 1.932 s), as in E-2c: the shared server, not a gateway, sets it.
- **AOF rewrites** on the primary during each run: 51 (A-300), 44, 36, 25. This is still the 64 MB `min-size` churn §10.5-4 flags.
- **Recordings (standing rule):** each run's synthetic recordings were deleted after the run. They held 9.5 GiB / 3 871 objects (A-300), 13 GiB / 4 438, 9.5 GiB / 3 764 and 8.9 GiB / 3 551, all on silo-ha (medisk), not local-lvm. LAB-DRIFT has the counts.

**Failovers (side data, not E-6).** Each StatefulSet change rolled pods 2 → 1 → 0, with no load running:
| Change | Patch → primary move | Rollout | Primary | `/health` failures | Redis-related log lines in 125 s (hope-api / hope-stt) |
|---|---|---|---|---|---|
| B: cpu 1 → 2 | 08:19:52 → 08:20:57 (65 s, when the old primary's pod restarted) | 75 s | hope-valkey-0 → 1 | 1 timeout (08:20:56) | 269 / 1 |
| Restore: cpu 2 → 1 | 08:46:46 → 08:47:19 (33 s) | 76 s | hope-valkey-1 → 2 | 0 | 205 / 0 |

The watcher's other non-200s were 429s: it called `/health` every second and hit the gateway's own rate limit. They are a measurement artefact, not failover impact. The log-line counts are reconnect and error lines; they were not classified further.

### 11.4 Analysis
1. **M at 1 core equals S at 1 core.**
   - Main thread 0.79 vs 0.80 core, throttling 26 vs 27 %, client XADD p99 1.9 vs 2.2 s, slow XADDs (over 50 ms) 25 vs 24 % (E-2c g3-300).
   - Feeding two replicas and answering WAITAOF adds nothing visible to the primary's bound. The primary spends about 2.6 millicores per stream, as on S.
2. **The CPU limit was the cause of E-2c's tail.**
   - With 2 cores the throttling is gone (26 % → 1 %) and the client tail drops by 72 % at 300.
   - Server-side XADD stays at p99 54–70 µs in every run, so the remaining client tail is queueing behind a busy event loop.
3. **At 2 cores the main thread is the next bound:** 0.90–0.91 core median, 0.95–0.97 max over 20 s, at both 300 and 400.
   - Pushing more streams per primary needs io-threads (step C, not measured) or a shard split (OD-9).
4. **Durability=replica is cheap at this scale.**
   - The replicas kept up (lag ≤ 1 s, median gap 0.7 MB), and server WAITAOF p99 stayed at 10–19 µs.
   - The gateway's durability-wait p99 of about 1 s tracks the primary's queueing (it is the same in A and B), not replication.
   - No ack missed its durability target.
5. **Memory is still the hard stop at 400 streams with 512 MiB.**
   - Growth in each 400 run is +207 to +230 MB (about 0.55 MB per stream on top of what is already there).
   - Closed-session keys with long TTLs carried between runs, and E-2d's clean step (audio streams with a TTL only) freed only 60–71 keys.
   - After the restore the primary still holds 223 MB in 22 704 keys (avg TTL about 14.6 h). §10.5-3's sizing (at least 1 GB for 300 streams at trim 30 with a 30 s outage) stands. In addition, budget for what closed sessions leave behind until their TTL ends.
6. **STT is close to its own bound at 400 synthetic streams:** about 133 per pod, rising past 5 GiB late in the run.
   - So at 400 the Valkey reading is valid only up to about +350 s. STT memory crossed 5 GiB at about +419 s in A-400 (cpu.txt).

### 11.5 Findings → guide
1. **Profile M Valkey:** set `limits.cpu` to at least 2 on the primary (or remove the limit and keep the request). At 1 core it throttles from about 300 streams, exactly as S did.
2. **Durability=replica can stay on.** At 300–400 streams it costs no measurable primary CPU, replicas keep up within 1 s, and no ack missed.
3. **Plan the next step at the main thread:**
   - about 0.9 core at 300–400 streams with 2 cores;
   - io-threads 2–4 is the next lever to measure (E-2d step C, still open);
   - then a shard split (OD-9).
4. **maxmemory:** 512 MiB is not enough for 400 streams once closed-session keys accumulate. Use §10.5-3's formula plus a carry-over allowance, and review the TTLs of closed-session keys (about 15 h seen; that belongs to a separate ticket).
5. **Alerts:** Valkey CFS throttling over 10 % (§10.5-2) applies to the primary; replicas ran at 9–12 % at 1 core with no client impact.
6. **Failover side data:** a StatefulSet rollout moves the primary once (when the old primary's pod restarts), 33–65 s after the patch, with one 2 s health-probe timeout. Measure the client impact under load in E-6, not here.

### 11.6 Caveats
- **Step C (io-threads 4) was not run:** the stop rule ended the matrix in B-g3-400. B-g3-400 ran to about +390 s of 540, so its quantiles cover the ramp and the plateau up to the stop.
- **Synthetic STT** (by design); at 400 its memory passed 5 GiB late in both runs.
- **Carry-over:** each run started with the memory left by the earlier ones (closed-session keys, TTL about 15 h). That affected B-400 the most (start 207 MB).
- **Primary placement changed with step B:** hope-valkey-0 on lab-cpu-2 in A, hope-valkey-1 on lab-cpu-1 in B. lab-cpu-1 also carried a gateway in B. The host was still overcommitted.
- The p99 values are histogram interpolations; server-side percentiles come from `INFO latencystats` after `CONFIG RESETSTAT`, so they cover the whole run, including the ramp.
- **Restore verified (08:50:59Z, re-read 08:53Z):**
  - io-threads 1 and `limits.cpu 1` on all three Valkey pods; primary now hope-valkey-2 (third failover);
  - hope-stt `limits.memory` 4Gi and HPA 2/2; hope-api HPA 1/1 and its saved affinity;
  - entitlement cleared; trim 30.
- local-lvm went 83.88 → 86.21 % across E-2d.

Raw data: `E-2-raw/e2d/e2d.tgz`. Per run: `events.log`, `prom.txt`, `valkey-main.txt` (per-pod main-thread CPU and memory, replication offsets), `redis-before/after.txt` (INFO incl. latencystats), `cpu.txt`, `report.json`, `driver.txt`, `gateways.txt`, `tail.txt`, `resources/`; plus `e2d-chain.log`, which includes the failover watcher output.

### 11.7 Part 2: clean B-400 and io-threads 4 (2026-11-26 09:03–10:21Z)

**Summary.** With the carry-over keys flushed, 2 cores hold 400 streams: XADD p99 0.93 s, throttling 1.6 %, 0 frames lost, but the primary's main thread is at 0.88 core (0.94 peak), so 400 is close to the ceiling. Adding io-threads 4 under the same 2-core limit makes things worse: the primary is throttled 72–74 %, XADD p99 rises to 0.97 s at 300 and to the 2.5 s histogram cap at 400, and create p95 rises to 4.6 s. Server-side command latency does not change, so the extra delay is CPU-quota stalls. Recommended M setting: limits.cpu 2, io-threads 1. STT passed 5 GiB once, in C-400 at +539 s (one pod, 5,121 MiB); no OOM under the 6Gi limit.

**Setup.** Same as §11.2 (sha-e8ca4e26, Profile M, 3 gateways, STT ×3 synthetic at limits.memory 6Gi, entitlement 600, stagger 450 ms, 360 s of audio per stream, durability=replica). Before part 2, the test keys of E-2c and E-2d part 1 were flushed (09:02:36Z: 13,380 keys, 199.9 MB; primary 224 → 34 MB). Chain `w7/e2d/e2dchain2.sh`, runs `e2d-<step>-g3-<n>-r2`.

**Procedure.**
1. Attempt 1 (09:03–09:11Z) stopped before any run: the step-B rollout took local-lvm from 86.17 % to ≥ 86.5 %, the gate ended the matrix and the trap restored. Cause: thin allocation from the rollouts; the lab guests held ~48 GB freed but untrimmed. Log: `E-2-raw/e2d/e2d2-chain.attempt1.log`.
2. With the user's word ("Yes, trim and re-run"), the guests were trimmed (87.28 → 84.66 %). `fstrim -av` also reached `/data-medisk` on the external medisk storage; that is a deviation, logged in LAB-DRIFT.
3. Attempt 2 (09:30Z): prep, step B (limits.cpu 2, rollout), then B-400; step C (`CONFIG SET io-threads 4` on all 3 pods, no restart), then C-300 and C-400. After each run: that run's closed synthetic sessions UNLINKed (`e2d-keyclean.sh`) and its recordings deleted (`e2d-silo-clean.sh`). Restore at the end.
4. The per-run trim added to the chain was a no-op (`fstrim` takes one mount point; it printed an error). Disk stayed under the gate anyway (85.41 → 85.78 %). Fixed afterwards; the final trim ran correctly.

**Results** (part 1 rows from §11.3 for comparison; primary pod unless stated).

| Run | cpu / io-threads | Main thread core (median / peak) | Primary throttled | Pod CPU | XADD p99 client | XADD p99 server | WAITAOF p99 server | Unmet | Replica lag | Create p95 | Lost | Peak used_memory / 512 MB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A-300 (pt 1) | 1 / 1 | 0.79 | 26 % | — | 1.93 s | — | 10–19 µs | 0 | ≤ 1 s | — | 0 | — |
| B-300 (pt 1) | 2 / 1 | 0.91 | 1 % | — | 0.53 s | — | 10–19 µs | 0 | ≤ 1 s | — | 0 | — |
| **B-400-r2** | 2 / 1 | 0.88 / 0.94 | 1.6 % | 0.91 | 0.93 s | 61 µs | 15 µs | 0 | ≤ 1 s (8.6 MB) | 3.54 s | 0 | 271 MB (53 %) |
| **C-300-r2** | 2 / 4 | 0.49 / 0.61 | 73.8 % | 1.82 | 0.97 s | 62 µs | 21 µs | 0 | ≤ 1 s (9.5 MB) | 2.23 s | 0 | 212 MB (41 %) |
| **C-400-r2** | 2 / 4 | 0.50 / 0.61 | 72.4 % | 1.81 | ≥ 2.5 s (cap) | 55 µs | 19 µs | 0 | ≤ 1 s (9.1 MB) | 4.61 s | 0 | 291 MB (57 %) |

Other per-run figures:

| Run | Sessions done / lost | Frames sent / planned | Client durability wait p50 / p99 | Replica throttled | EOU → final p95 | Share of XADD > 10 / 25 / 50 ms | STT working set max (3 pods) |
|---|---|---|---|---|---|---|---|
| B-400-r2 | 400 / 0 | 1.8 M / 1.8 M | 0.12 / 0.98 s | 0.0–0.1 % | 2.56 s | 0.36 / 0.25 / 0.19 | 4.57, 4.70, 4.73 GiB |
| C-300-r2 | 300 / 0 | 1.35 M / 1.35 M | 0.07 / 0.46 s | 6.0–6.3 % | 1.55 s | 0.67 / 0.56 / 0.38 | 4.23, 4.32, 4.46 GiB |
| C-400-r2 | 400 / 0 | 1.8 M / 1.8 M | 0.07 / 0.49 s | 7.3–8.5 % | 5.19 s | 0.73 / 0.64 / 0.50 | 4.86, 4.98, 5.00 GiB |

STT over 5 GiB (from the 17 s `cpu.txt` samples, threshold 5,120 MiB): B-400-r2 never (peak 4,840 MiB); C-300-r2 never (4,569 MiB); C-400-r2 once, pod hope-stt-…-22kn9 at 5,121 MiB, +539 s after load start (load ran 555 s).

Cleanup per run (standing rule):

| Run | Valkey test keys UNLINKed | Recordings deleted (hope-recordings-arcaai/2026/11/26/) |
|---|---|---|
| B-400-r2 | 400 sessions, 3,023 keys, 108.8 MB | 4,444 objects, 13 GiB |
| C-300-r2 | 300 sessions, 2,352 keys, 133.6 MB | 3,852 objects, 9.5 GiB |
| C-400-r2 | 400 sessions, 3,023 of 3,038 keys, 115.3 MB (15 expired between scan and unlink) | 4,368 objects, 13 GiB |

hope-audio/2026/11/26/ was empty each time. The primary stayed at 43–44 MB / dbsize ~8,760 after each cleanup.

**Failover side data (not E-6).**

| Event | Patch | Primary moves | Rollout | API health non-200 | hope-api Redis error/reconnect lines |
|---|---|---|---|---|---|
| Attempt 1 step B | 09:07:01 | 2 → 1 → 0 → 1 (09:07:03, 09:07:35, 09:08:06) | 76 s | 0 of 11 | 676 in 126 s |
| Attempt 1 restore | 09:08:46 | 1 → 2 (09:09:18) | 76 s | 0 of 11 | 193 |
| Attempt 2 step B | 09:31:46 | 2 → 0 → 1 (09:31:48, 09:32:49) | 77 s | 0 of 11 | 494 in 127 s |
| Attempt 2 restore | 10:15:49 | 1 → 2 (10:16:22) | 90 s | 0 of 12 | 204 in 140 s |

No Valkey restarts. OrderedReady rolls pods 2 → 1 → 0, so Sentinel can elect a pod that is restarted next; one rollout moved the primary three times.

**Analysis.**
- The part-1 B-400 p99 (2.11 s) and its memory stop were carry-over effects. Clean, B-400 holds with p99 under 1 s and memory at 53 % of maxmemory.
- At 400 streams on 2 cores without io-threads, the primary's main thread runs at 0.88 core (0.94 peak). Valkey's command path is single-threaded, so this is the next bound: roughly 400–430 streams per primary on M.
- io-threads 4 moves work off the main thread (0.88 → 0.50 core), but the I/O threads consume the rest of the 2-core quota (pod CPU 1.8) and CFS throttles the whole process 72–74 % of periods. Every throttled period stalls the main thread too, so client-side tails grow while server-measured command latency stays flat (XADD p99 55–62 µs in every run). io-threads also applied to the replicas, which went from ~0 % to 6–8 % throttled.
- WAITAOF stays cheap in every configuration (server p99 15–21 µs, 0 unmet, lag ≤ 1 s). Durability=replica is not the bottleneck. The lower client-side durability wait under io-threads 4 (p99 0.46–0.49 s vs 0.98 s) is not explained by these data.

**Findings → guide.**
1. Profile M Valkey: **limits.cpu 2, io-threads 1**. It holds 400 concurrent streams at XADD p99 0.93 s with 0 loss; plan for about 400 per primary.
2. **Do not enable io-threads under a CPU limit that leaves no core for them.** io-threads 4 at limits.cpu 2 is worse at both 300 and 400. Whether io-threads 4 helps at limits.cpu ≥ 5 was not tested.
3. Beyond about 400 streams, the next steps are horizontal (shard the session streams across primaries), not more threads.
4. STT on M at 400 streams needs more than 4Gi: the working set reaches 4.8–5.1 GiB. A 6Gi limit had no OOM.
5. Raising Valkey's CPU limit rolls the StatefulSet and can move the primary up to three times. Do it in a maintenance window, or roll the replicas first and fail over once.
6. Each Valkey rollout costs about 1 point of local-lvm in thin allocation. Trim the lab guests (`/` and `/data`, one `fstrim` per mount point) before gated runs.

**Caveats.**
- One run per cell; no repeats.
- C-400's client XADD p99 is at the histogram's top finite bucket (2.5 s), so the real value is ≥ 2.5 s.
- The load is synthetic STT (no ASR), so the STT working set reflects the synthetic path.
- The trim before attempt 2 also reached the guests' `/data-medisk` (external storage): free blocks only, no data changed. Logged as a deviation.
- Raw data: `E-2-raw/e2d/e2d2.tgz` (3 run folders + both chain logs), `E-2-raw/e2d/e2d2-chain.attempt1.log`.

## Scripts and how to reproduce

- Deployment folders: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e2/README.md (E-2, E-2b, E-2c) and hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e2d/README.md (E-2d, section 11).
- Entry scripts (pve-node1, root): one run `/root/e2-run.sh <run> <single|autopipeline|pool> <poolSize|-> <everysec|always> <n> [dur]` (env `STAGGER`, `GW`); E-2b `bash /root/e2chain4.sh`; E-2c `bash /root/e2chain5.sh`; E-2d `bash /root/e2d/e2dchain.sh` and `bash /root/e2d/e2dchain2.sh`.
- Tail shares: `e2-tail.sh <run>...`; table: `e2-summary.py <dir>`.
- Raw data: `E-2-raw/` (this directory; `e2b/`, `e2c/`, `e2d/`).
