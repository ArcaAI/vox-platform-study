# W8 acceptance on Profile S (lab): A1/A3/K3/R3 done, build 1754 `sha-3e4ed6f2` (W9 + W8 A6 + W2g), 2026-11-22

## 0. Summary
- **A1 and A3 pass** on build 1754. With STT ×3 and N=100 real-engine sessions:
  - spread is 34 / 34 / 32 sessions per pod (+2 / +2 / −4 %);
  - 0 of 3282 consumer samples show two active consumers on one session;
  - 0 duplicate finals, 0 close-1013s, 0 resumes, 0 client errors;
  - 0 Valkey OOM errors, and Redis peaked at 207 MB.
- **The first pass's A3 churn is gone.** It had 1395 close-1013s and 48 duplicate finals, with Redis at its 512 MB cap. This confirms that churn was Redis pressure (#75/#76), not W8 forwarding.
- **W2g is confirmed.** A finished session's audio stream expires in ≤ 114 s (max PTTL 100 168 ms after A1, 113 653 ms after A3), against the ≤ ~170 s target. It was 1 h before the fix.
- **W9 is partly confirmed.** The STT working set falls by about half within 120 s of the end of a run, but it is not back to baseline:
  - A1 (×1): 729 Mi before, 2284 Mi at the end, 1231 Mi at +120 s;
  - A3 (×3): ~460 Mi before, ~970 Mi at the end, 608–677 Mi at +120 s.
- **A6:** 0 "Failed to recover session", 0 `STT_SESSION_UNRECOVERABLE` and 0 error lines in A1/A3. The failure runs are the real A6 test (§5.3).
- **K3 (busiest STT pod force-killed at +47 s) and R3 (deleted gracefully at +47 s) pass on data:** 0 of 125 011 / 125 022 acked frames lost, 0 duplicates, 0 duplicate finals, 0 close-1013s, 0 resumes. 34 and 33 sessions were recovered (#71), and the replacement pod was Ready in 22 s / 26 s.
- **Spread after the failure:**
  - **R3 passes:** 33 / 33 / 34, the new pod taking all 33 recovered sessions.
  - **K3 does not:** 50 / 34 / 16 (+50 % / +2 % / −52 %). A survivor claimed 17 of the 34 orphans before the new pod took 16, and nothing rebalances afterwards (F-W8-8).
- **A6:** 0 "Failed to recover", 0 `STT_SESSION_UNRECOVERABLE`. The one error line per failure run is `stt.stream.finalize_audio_backlog_timeout` on a single session (F-W8-9).
- **Valkey `errorstat_ERR` (#79) is not from scripts.**
  - Under load it rises 19–26/s at N=100 and 4.1/s at N=20; at idle it is 0.
  - In K3 it rose +9 670, in R3 +9 933, and in the N=20 capture +934, while **no command's `failed_calls` or `rejected_calls` moved**: `evalsha` and `eval` stayed at +0, and only `xgroup|create` showed +34 BUSYGROUP.
  - The errors are therefore rejected before any command is matched (most likely "unknown command" replies, which have no `cmdstat`). The session-state store's EVALSHA path is not failing (F-W8-4).

## 1. Setup
| Item | Value |
|---|---|
| Build | pipeline 1754, `sha-3e4ed6f2`. api `d50b024c…`, stt-ml-runtime `4c074d3b…`, stt-worker `00cc6644…` (0 replicas), vllm `d4c20733…`. Every digest is in `W8-raw/b1754-sha-3e4ed6f2/<run>/setup.txt` |
| Deployment | `task-1184-lab` `be3f275` (overlays pinned to 1754) plus the local merge `e389eb0` of `task-1184-w8c` (POD_IP on hope-stt) |
| Topology | Profile S: 3 servers, 4 CPU workers, 2 GPU workers. Valkey `hope-redis-0` on lab-cpu-2; hope-api ×1 on lab-cpu-2. STT on lab-cpu-1/2/4 (A3); A1 on lab-cpu-4. vLLM ASR ×2 (gpu0 on lab-gpu-1, gpu1 on lab-gpu-2). LM Studio at 0 |
| Valkey | 8.1.10, `maxmemory` 512 MB `noeviction`, pod limit 768Mi / 1 CPU, AOF `everysec`, no RDB save, io-threads 1, `latency-monitor-threshold` 0, slowlog > 10 ms, length 128 |
| STT | 4 CPU / 4Gi limit, `OMP_NUM_THREADS=2`, `MALLOC_ARENA_MAX=2` (W9, image env). HPA pinned to R..R |
| Settings (SYSTEM tier) | `stt.streaming.audioTrimIntervalS` 30 (A1/A3) or 0 (K3/R3, for the verifier); `stt.streaming.maxConcurrent` 300; `sttStreaming.audioWriter.mode` single, pool 4; `audioDurabilityLevel` local. `placementMode` p2c and `ownerRouting` true are descriptor defaults (no rows) |
| Load | N=100 sessions, agent `lab-realtime-transcription-vllm`, `speech/speech-0.wav`, probe `e4-probe-w2d.mjs --log-finals` (W2d SDK). A1/A3: 200 s audio with trimming on. K3/R3: 100 s audio with trimming off, kill at +45 s. Hold 240 s |
| Scripts (sha256) | A1/A3: `w8-acc.sh` `e5eaf50f…`, `e4-run.sh` `711f475e…`, `w8-setup.sh` `fd474ca4…`, `quiet.sh` `4dcd94f9…`, `w8-sampler.sh` `2f8c8ecc…`. K3/R3: `w8-acc.sh` `ccc4609a…` (deployment `f24509b`). #79: `err79.sh` `552a15bb…` (deployment `af773b1`) |
| Start state | Redis 64.5 MB (A1) and 66.6 MB (A3) used; 0 `session_claimed` on every STT pod; local-lvm 84.9 % |

## 2. Method
`/root/w8-acc.sh` runs on pve-node1 as a systemd unit. Each run does the following, in order:
1. Set trim, then scale STT to R with a restart.
2. Wait until settled: R ready pods and R live addrs. From K3 on, an addrs entry counts only if its `stt:worker:<id>` key is live (caveat #78).
3. Run the `quiet.sh` local-lvm gate (< 88 %).
4. Wait for Redis < 200 MB.
5. Record the start line (memory, claims), `setup.txt`, the STT working set and the 10 s idle Redis baseline (`w8-idle.sh`).
6. Start the sampler (`w8-sampler.sh` on lab-srv-2: M/W/C every 10 s, L/S/K/P every 60 s).
7. Run `e4-run.sh` (probe, then verify).
8. Stop the sampler, then record the STT working set at the end and at +120 s.
9. Collect STT log counts (full logs in `lab-srv-1:/root/w8-logs/<run>/`), per-hop Prometheus quantiles over the probe window (`prom.txt`), and the max audio PTTL after the run.

UTC timeline:

| Run | Start line | Probe | Verify | Done |
|---|---|---|---|---|
| A1 | 03:55:39 | 03:55:41 | 03:59:41–04:01:21 | 04:02:00 |
| A3 | 04:23:42 | 04:23:43 | 04:27:43–04:29:06 | 04:29:47 |
| K3 | 04:52:32 | 04:52:33; force kill 04:53:20; 3/3 Ready 04:53:42 | 04:54:53–04:57:02 | 04:57:38 |
| R3 | 05:04:26 | 05:04:27; graceful delete 05:05:14; 3/3 Ready 05:05:40 | 05:06:47–05:08:59 | 05:09:35 |
| #79 capture (`err79.sh`, N=20, 120 s, STT ×1) | 05:13:38 | 05:15:06 | | 05:18:52; ERR79-DONE 05:19:27 |

Analysis: `python3 w8-analyse.py /root/e4 w8-a1 w8-a3 w8-k3 w8-r3` (deployment `w7/w8-analyse.py`).

## 3. Raw data
- `W8-raw/b1754-sha-3e4ed6f2/`:
  - `w8-a1/` and `w8-a3/`, each with `setup.txt`, `events.log`, `idle-baseline.txt`, `sampler.log`, `probe.json` (finals per session), `verify.json`, `verify.err`, `prom.txt`, `stt-logcounts.txt`, `stt-memory.txt`, `etcd.txt`, `local-lvm.txt`, and `resources/` (Prometheus + Proxmox rrd, `table.md`);
  - `w8-k3/` and `w8-r3/`, the same files plus `redis-errors.txt` (errorstats and per-command failed/rejected calls before and after);
  - `w8-err79/`: the #79 capture (`err79.log`, `redis-{idle0,idle1,before,after}.txt`, `logs-grep.txt`, `latency-latest.txt`, `slowlog.json`);
  - `w8-acc-A1A3.log` and `w8-acc-K3R3.log` (the chain logs);
  - `slowlog-after-A3.json` and `slowlog-after-K3.json`.
- `W8-raw/sha-c2f6c579/`: the first passes on the previous W8 image (invalid, §8).
- Full STT and gateway logs, not in git: `lab-srv-1:/root/w8-logs/w8-a1/`, `w8-a3/`, `w8-k3/`, `w8-r3/`, `w8-err79/`.

## 4. Metrics
### 4.1 Per hop (Prometheus, over the probe window, p50 / p95 / p99)
| Hop | A1 (STT ×1) | A3 (STT ×3) |
|---|---|---|
| gateway audio XADD | 0.6 / 5.7 / 23.8 ms | 0.6 / 14.1 / 40.9 ms |
| STT stream clock lag | 81 / 250 / 473 ms | 26 / 59 / 390 ms |
| STT inference latency | 4.92 / 9.48 / 9.90 s | 3.44 / 4.84 / 4.97 s |
| gateway relay lag | 5.1 / 9.7 / 27.7 ms | 5.2 / 9.9 / 62.3 ms |
| gateway commit latency | 15 / 15 / 15 s (top bucket) | 6.7 / 15 / 15 s |
| vLLM e2e, gpu0 / gpu1 | p50 1.11 / 1.05 s; p95 2.18 / 2.15 s; p99 3.04 / 2.52 s | p50 0.89 / 1.59 s; p95 2.26 / 3.07 s; p99 3.55 / 4.61 s |
| Client EOU → final (probe) | p50 23.0 s, p95 61.2 s; 3924 of 4785 finals later than 10 s | p50 6.2 s, p95 27.5 s; 1490 of 4704 later than 10 s |
| Audio ingest dropped | 0 | 0 |

### 4.2 Redis
| Metric | A1 | A3 |
|---|---|---|
| Idle baseline before the run (10 s) | 761 ops/s; HGETALL 631/s, SCAN 65.6/s; net out 5.2 MB/s; 192 clients, 14 blocked; 6307 retained session hashes | 1354 ops/s; HGETALL 1169/s, SCAN 113/s; net out 9.6 MB/s; 201 clients, 14 blocked; 6407 session hashes |
| Used memory (36 / 34 samples, 10 s) | 65 → 300 MB (Prometheus max 313 MB) | 67 → 207 MB (Prometheus max 219 MB) |
| Fragmentation | 1.07–1.45 | 1.11–1.59 |
| ops/s median / max | 8124 / 9672 | 11 449 / 13 878 |
| Net in / out, max | 4.9 / 21.3 MB/s | 5.5 / 26.5 MB/s |
| Clients / blocked, max | 515 / 314 | 521 / 314 |
| OOM errors / rejected connections | +0 / +0 | +0 / +0 |
| `errorstat_ERR` | +7115 (18.9/s) | +9564 (26.4/s) |
| AOF delayed fsync | +0 | +0 |
| Slowlog (> 10 ms) in window | 24 entries, max 30.0 ms (xreadgroup 8, eval 7, evalsha 6) | 56 entries, max 35.5 ms (eval 17, xadd 13, xreadgroup 12) |
| LATENCY latest | NOT CAPTURED: `latency-monitor-threshold` is 0 (monitor off) | same |
| Audio streams after the run | 100, max PTTL 100 168 ms | 100, max PTTL 113 653 ms |
| Stream length / PTTL during the run (P, every 60 s) | in `sampler.log` | in `sampler.log` |

### 4.3 Per pod and host (`resources/table.md`)
| Item | A1 | A3 |
|---|---|---|
| STT CPU avg / p95 (cores) | 0.68 / 1.02 | 0.46–0.51 / 0.66–0.73 per pod |
| STT working set max | 2.24 GiB | 0.93–0.99 GiB |
| STT working set before / end / +120 s | 729 / 2284 / 1231 Mi | 453–468 / 944–1003 / 608–677 Mi |
| sessions_active max (Prometheus) | 100 | 34 / 34 / 32 |
| Consumers: samples / ≥ 2 active / ≥ 2 registered | 3472 / 0 / 0 | 3282 / 0 / 0 |
| Valkey CPU avg / p95, working set | 0.34 / 0.69 cores, 0.33 GiB | 0.47 / 0.63 cores, 0.23 GiB |
| hope-api CPU avg / p95 | 0.31 / 0.51 cores | 0.33 / 0.52 cores |
| GPU util avg / max, temperature max | gpu-1 69 / 100 %, gpu-2 33 / 100 %; 92 °C | 59 / 100 %, 61 / 100 %; **92 °C** |
| Busiest node (CPU p95) | lab-srv-1 17 % | lab-cpu-2 22 % (Valkey + api + an STT pod) |
| etcd WAL fsync p99 | 13–14 ms | 13 ms |
| local-lvm | 84.9 % | 84.9 % |
| Runner (VM 411) disk write p95 | ~0 MB/s | ~0 MB/s |

## 5. Results against acceptance
### 5.1 A1, STT ×1 (control)
| Criterion | Result |
|---|---|
| One consumer per session | **Pass**: 0 of 3472 samples |
| No churn | **Pass**: 0 resumes, 0 errors, 0 close-1013s, 0 duplicate finals |
| Latency | ×1 is far over the E-1 knee (~64 streams), hence EOU lag p50 23 s. A control only |

### 5.2 A3, STT ×3
| Criterion | Result |
|---|---|
| Never two consumers per session | **Pass**: 0 of 3282 samples with ≥ 2 active consumers, 0 with ≥ 2 registered |
| Spread within ±20 % | **Pass**: 34 / 34 / 32 (+2 / +2 / −4 %), sampler and Prometheus agree |
| No duplicate finals (#53) | **Pass**: 0 in 4704 finals |
| No 1013 churn | **Pass**: 0 close-1013s, 0 resumes, 0 errors, `fleet_skipped` +0 |
| W2g audio PTTL ≤ ~170 s | **Pass**: 113.7 s |
| W9 working set back near baseline | **Partial**: ~half released at +120 s, not at baseline. A longer tail is not measured, because the next run restarts STT |
| A6 no recovery churn | **Pass (no failure in this run)**: 0 "Failed to recover", 0 `STT_SESSION_UNRECOVERABLE` |

### 5.3 K3 (force kill) and R3 (graceful delete), STT ×3, N=100, 100 s, trimming off
| Criterion | K3 | R3 |
|---|---|---|
| 0 acked lost | **Pass**: 125 011 acked, 0 missing, 0 duplicates (99 gaps are unacked tail frames) | **Pass**: 125 022 acked, 0 missing, 0 duplicates |
| Sessions resume, not abandoned (#71) | **Pass**: 34 recovered (new pod 16, survivors 17 + 1); 0 client resumes or errors; 0 close-1013 | **Pass**: 33 recovered, all on the new pod |
| No duplicate finals (#53) | **Pass**: 0 in 2404 | **Pass**: 0 in 2406 |
| Never two consumers per session | **Pass**: 0 of 2765 samples with ≥ 2 active. 732 samples show ≥ 2 registered: the dead consumer stays in the group | **Pass**: 0 of 2762 active; 720 registered |
| Spread within ±20 % | Before the kill 33 / 33 / 34. **After: 50 / 34 / 16, fail** | Before 33 / 33 / 34, **after 33 / 33 / 34, pass** |
| A6 | 0 Failed-to-recover, 0 UNRECOVERABLE; 1 `finalize_audio_backlog_timeout` | same |
| Redis | 64 → 464 MB (Prometheus max, of 512); OOM +0 | 65 → 465 MB; OOM +0 |
| W2g audio PTTL after | 138 s | 124 s |
| STT working set before / end / +120 s | 429–455 / 610–873 / 569–672 Mi | 414–452 / 696–778 / 611–636 Mi |

Per hop, p50 / p95 / p99:

| Hop | K3 | R3 |
|---|---|---|
| audio XADD | 0.6 / 12.1 / 33.2 ms | 0.6 / 15.7 / 42.8 ms |
| stream clock lag | 27 / 82 / 409 ms | 27 / 73 / 392 ms |
| inference latency | 2.58 / 7.27 / 9.45 s | 3.42 / 4.86 / 4.98 s |
| relay lag | 5.1 / 9.7 / 34 ms | 5.2 / 9.9 / 54 ms |
| commit latency | 4.2 / ≥ 15 / ≥ 15 s | 6.6 / ≥ 15 / ≥ 15 s |
| client EOU → final p50 / p95 | 4.1 / 29.5 s | 6.4 / 18.2 s |

Slowlog in the K3 window: 67 entries over 10 ms, max 39.9 ms (`xrange` 35: recovery replays the stream).

### 5.4 #79 capture (`err79.sh`, N=20, 120 s, STT ×1)
- `latency-monitor-threshold` set to 10 ms, and kept on from now on. `LATENCY LATEST`: aof-write 14 ms, command 11 ms.
- Deltas:
  - idle 30 s: ERR +0;
  - load window (226 s): ERR +934, with every command's `failed_calls` / `rejected_calls` at +0. Calls: evalsha +15 146, eval +33 254, xadd +32 308, xack +31 245, xreadgroup +41 271, xautoclaim +492.
  - K3 and R3, from `redis-errors.txt`: ERR +9 670 and +9 933, scripts +0, BUSYGROUP +34.
- Logs: 0 "Session-state write failed", 0 ReplyError, 0 `user_script` in the gateway; 0 ResponseError or `user_script` in STT.
- **Caveat:** `LOG_LEVEL=debug` on hope-api did not take effect. The window's gateway log has 0 debug lines, because the API's level comes from the `logLevel` GlobalSetting after boot (`platform-knobs.binder.ts`), not the env. The 0 above is therefore not evidence by itself. With evalsha failed +0, though, that path has nothing to log. The env override was removed and checked (0 `LOG_LEVEL` entries). Verify: 30 002 acked, 0 missing.

## 6. Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-W8-1 | The first pass's A3 churn (1395 × 1013, 48 duplicate finals) does not occur on 1754 with Redis starting at 66 MB | Redis full (#75) from 1 h audio TTLs (#76), fixed by W2g | Size Valkey for the retained window, not only the live set. With W2g, a finished stream costs ≤ ~2 min |
| F-W8-2 | P2C spreads N=100 to within ±4 % over 3 pods | W8 placement | Holds at this scale. Check again at ×6 on Profile M |
| F-W8-3 | Idle Redis load grows with retained sessions × STT pods: 631 HGETALL/s at ×1, 1169/s at ×3, with 6.3–6.4 k retained session hashes | Idle sweep reads every 24 h-retained session hash (#77) | The A7 build fixes this with the sweep index. Until then, idle Redis cost scales with history × fleet |
| F-W8-4 | Under load, `errorstat_ERR` grows with load (19–26/s at N=100, 4.1/s at N=20; 0 at idle) while no command's failed or rejected count moves | Replies rejected before any command is matched, most likely "unknown command" from one client. The scripts are not failing (+0). The cumulative 242 k evalsha failures are history (first pass, Redis full) | Find the client: the code owner checks which client sends a command Valkey 8.1 does not know. Error replies that no `cmdstat` attributes stay invisible to per-command alerting |
| F-W8-5 | EOU → final p95 is 27.5 s at N=100 even with STT ×3, while vLLM e2e p95 is 2–3 s and GPUs hit 100 % at 92 °C | ASR capacity: 2 GPUs are at the E-1 knee at N≈64. Queueing is in STT inference (p95 4.8 s per call) | N=100 on 2 GPUs is over capacity. W8 correctness holds, but latency does not. GPU thermals need watching |
| F-W8-6 | The W9 working set halves in 120 s but does not return to baseline | glibc arenas capped at 2; the rest is unknown | Measure a 10 min tail before calling W9 done |
| F-W8-8 | After a force kill, a survivor claimed half the orphans (50 / 34 / 16). After a graceful delete, the new pod got all 33 (33 / 33 / 34) | Orphan recovery claims first-come by whichever pod sweeps first, not by P2C load. A force kill leaves orphans while the replacement is still starting (Ready at +22 s). Hypothesis from the claim counts, not traced in code | Recovery placement should use the same load-aware choice as admission, or rebalance. Otherwise one pod failure can push a survivor to +50 % |
| F-W8-9 | One session per failure run logs `finalize_audio_backlog_timeout` (65 s, backlog of 240 s between tail and consumed) | not analysed | Check that session's finals in `probe.json` |
| F-W8-7 | A dead pod's addrs entry stays (#78) and made the old settled check wait 10 min | No prune of dead workers' addrs | Not routed to (live heartbeat required). The A7 build adds the HDEL |

## 7. Caveats
- Trimming is on in A1/A3, so the verifier's "missing" counts (173 713 / 205 452) are meaningless by design. The 0-acked-lost check is K3/R3's job.
- `unfinished` reads 100 in `w8-analyse.py` because the stored `probe.json` was fetched during the probe's hold, before finalize (caveat #84). The complete copies (`probe-final.json`) show 0 unfinished and the same duplicate counts. It is not a failure.
- LATENCY was not captured (monitor off, threshold 0). The slowlog is a 128-entry ring, read once after A3; window counts come from its timestamps.
- The OrbStack container (the `pve` tunnel) restarted around 04:00 UTC during A1. The run lives on pve-node1 and lab-srv-2, and the sampler has no gaps (36 samples over 377 s).
- `stt.stream.session_claimed` counts are 0 on every pod, including under load. That log line is not emitted at the current level, so claims come from the start line and Prometheus only.
- Gateway commit latency sits in its top bucket (15 s), so its quantiles only show "≥ 15 s".
- One gateway pod (hope-api ×1). Multi-gateway forwarding is not tested on Profile S.
- **#80 does not affect these results.** The A8 address prune that empties `{stt:admission}:addrs` arrived in build 1755. On 1754 the addrs hash held every live worker, plus the #78 stale field, throughout A3/K3/R3.
- In K3/R3, Prometheus `stt_streaming_sessions_active` shows 0 for the replacement pod over the probe window, while its worker hash and logs show 16 / 33 recovered sessions. The new pod's first scrape or the gauge's recovery path lags. The spread for K3/R3 comes from the worker hash (sampler).
- K3/R3 ran with trimming off, so Redis reached 464 MB of 512 (91 %). N=100 × 100 s is close to the cap; a longer run would hit #75.
- K3/R3 stopped the busiest pod at +47 s, not +45 s (scheduling).

## 8. Implication for the guide
- Owner routing plus P2C works at 3 STT pods and N=100. The production guide can state one consumer per session, ±5 % spread, and no duplicate finals, with Valkey kept below `maxmemory`.
- Redis memory guidance: about 32 KB/s per untrimmed stream, plus ≤ ~2 min of retention after close (W2g). Keep `maxmemory` headroom for retained streams, or W8 behaves like the first pass (1013 churn).
- A pod failure loses no acked audio and recovers every session (K3/R3). After a hard kill, though, recovery can leave a survivor at +50 % (F-W8-8). The guide should say to size each STT pod for 1.5× its share until recovery placement is load-aware.
- Turn on `latency-monitor-threshold`, for example 10 ms, in the platform Valkey config, so that LATENCY is observable.
- First passes on `sha-c2f6c579` (invalid): orphan re-claims (#74) and a full Redis (#75/#76). The raw data is in `W8-raw/sha-c2f6c579/`, and the account is in this file's git history (`041d7457d`).

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/w8/README.md` (files, steps, runs, known script bugs).
- Entry script (pve-node1, as a systemd unit): `systemd-run --unit w8acc /root/w8-acc.sh [A1 A3 K3 R3]`; analysis: `python3 w7/w8/w8-analyse.py /root/e4 w8-a1 w8-a3 w8-k3 w8-r3`.
- Shared helpers: `w7/e4/e4-run.sh`, `w7/hope-prom.py`, `w7/quiet.sh`, `w7/err79.sh` (#79 capture).
- Raw data: `W8-raw/b1754-sha-3e4ed6f2/` (valid runs), `W8-raw/sha-c2f6c579/` (first passes, invalid).
