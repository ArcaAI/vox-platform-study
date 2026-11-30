# E-1: per-hop latency with real ASR on the vLLM pool, two GPUs (lab, 2026-11-21)

> **2026-11-22: §9 (STT ×2) and §10 (E-1c, cap 64).** Two GPUs top out at about 21 requests/s (10.6/s per GPU) whatever the cap. Raising the cap moves the queue into vLLM: tail latency improves, throughput does not.

## 1. Summary
- **Measured capacity: about 64 concurrent streams** for this estate (one gateway pod, **one STT replica**, one vLLM instance on each of two RTX 2000 Ada 16 GB). At 64, no session is lost and the EOU→final delay is p50 1.7 s and p95 2.7 s. Between 64 and 100 streams the delay jumps (p95 44 s at 100, 93 s at 130), still with 0 sessions lost.
- **Load split between the two vLLM pods: within 4 % at every load.** For example 1986 / 1973 requests at 64 streams and 2895 / 2872 at 130. That is well inside the OD-W7-23 target of ±20 %. One Service spans both pods, with no session affinity, and keep-alive does not pin traffic to one pod.
- **The knee belongs to the single STT replica, not to the GPUs.**
  - STT CPU sits at 1.0 core p95 from 64 streams on (its limit is 4 cores, so this is one saturated event loop).
  - STT's decode time, p50 4.4–6.5 s, is far longer than vLLM's own request time, p50 1.0–1.3 s, at 100 and above.
  - Average GPU use stays at 52–83 %. KV cache never goes above 16 %.
  - So **per-GPU capacity is at least 32 streams**, and the GPU limit itself was not reached.
- **#53 (late duplicate finals) did not show up on the real engine at 16–64 streams.** The last final arrives p95 0.25–1.9 s after the audio ends (the synthetic engine gave ~268 s). The fault looks specific to the synthetic engine, but see §7.
- **Next:** find the true per-GPU capacity with STT ×2 once W8 lands (OD-W7-22), or with a higher STT→vLLM concurrency cap. vLLM failover and LM Studio ×2 (OD-W7-23) follow in this GPU window.

## 2. Setup
- **Profile S + GPU:**
  - Servers lab-srv-1..3. CPU workers lab-cpu-1..4. GPU workers lab-gpu-1/2 (VM 624/625, one RTX 2000 Ada 16 GB each, driver 595.91.07, taint `nvidia.com/gpu=present:NoSchedule`). Load generator lab-load (630).
  - Valkey `hope-redis-0` on lab-cpu-2 (512 MB, `noeviction`, AOF everysec). Single writer.
  - Gateway: `hope-api` api `sha256:e3bc3289…` (W2d), with its HPA pinned to 1 pod for each run.
- **STT:** `hope-stt` ×1 on its **real** engine (no `STT_SYNTHETIC_ASR`, checked before each run: `synthetic-env-count 0`). stt-ml-runtime `cd48b06d…`, stt-worker `df0373b8…`. CPU request 500m, limit 4. `OMP/MKL_NUM_THREADS 2`. The STT→vLLM client cap is `max_concurrent 32`, from the connection row.
- **vLLM:**
  - `hope-vllm-asr-gpu0` on lab-gpu-1 and `hope-vllm-asr-gpu1` on lab-gpu-2, behind one Service, `hope-vllm-asr` (selector `vllm.hope/pool=asr`, sessionAffinity None). Image `sha256:2d98af97…`.
  - Model row `lab-whisper-large-v3-turbo-vllm`: the public base openai/whisper-large-v3-turbo @ 41f01f3f, from the cached copy on the read-only virtiofs share (OD-W7-16a). vramGiB 5, maxNumSeqs 64, pinned on pool `asr`. Loaded via `local_path_hit` with 0 Hub requests. Each GPU uses 5061 MiB.
  - Startup probe `/api/v1/health/startup`, 60 × 10 s.
- **Agent:** `lab-realtime-transcription-vllm` (ArcaAI tenant) v2, decoding `languageMode en`, `codeSwitching false`. v1's ML/EN code-switch settings made the English base model run away to the token cap.
- **Audio:** 8 speech files, about 79 s each, made by the lab's own TTS (`w7/make-speech-audio.py`). The text is invented clinical-style dialogue, with no recordings and no PHI. Sentences are joined by 0.6–1.4 s pauses, which give real end-of-utterance points.
- **LM Studio at 0.** Entitlement and throttle as in E-2.

## 3. Method
- `w7/e1-run.sh <run> <n> 180 450`, chained by `/root/e1chain.sh` over N = 16, 32, 64, 100 and 130, with 30 s between runs. Each session streams 180 s of audio in real time, in 80 ms frames. Session starts are staggered 450 ms apart.
- **Before each run:** clean Redis (`e4clean`), pin the HPA to 1 pod, check the deployment state (STT 1/1, LM Studio 0/0, vLLM 1/1 ×2, no synthetic env), then pass the quiet-host gate `quiet.sh` (VM 411 CPU <150 % **and** disk writes <20 MB/s, three checks in a row).
- **Driver:** `stt-concurrency.mjs --audio-dir speech` on lab-load. It records EOU→final (from the end time of each final to its arrival) and end of audio→last final.
- **Per-hop numbers:** Prometheus quantiles over the run window, covering gateway XADD and commit, STT ingest lag (stream clock lag), STT decode (inference latency), and vLLM e2e by pod. vLLM request count, running/waiting, KV cache, tokens and admission rejections come from the same source. Also captured: STT truncation flags from the logs, etcd WAL fsync p99, and local-lvm.
- **Resources (OD-W7-17):** `resources-export.sh` ran after each window, never during it (#58). It exports Prometheus (node-exporter, cAdvisor, DCGM) and the Proxmox rrd for VMs 200, 400, 411, 610–630 and the host.
- `e1val` (4 streams) was the validation run before the sweep.

## 4. Results

### 4.1 Per hop
| N | started/lost | driver EOU→final p50/p95 ms | gateway commit p50/p95 ms | XADD p50/p95 ms | STT ingest lag p50/p95 ms | STT decode p50/p95 ms | vLLM e2e p50/p95 ms (gpu0 | gpu1) | vLLM req (gpu0/gpu1) | running/waiting max (gpu0/gpu1) | KV max % | gen tok/s | GPU util max % | STT CPU m med/max | truncation flags | etcd p99 ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| e1val | 4/0 | 152 / 236 | - / - | - / - | - / - | - / - | 150/285 | 150/285 | 91/83 | 0/0 | 0/0 | 0 | 29 | 18 | 328/360 | 0 | 13/13/11 |
| 16 | 16/0 | 265 / 668 | 335 / 904 | 1 / 1 | 26 / 49 | 242 / 730 | 209/509 | 221/647 | 1062/1060 | 6/1 | 3/0 | 6 | 117 | 99 | 557/636 | 0 | 11/12/13 |
| 32 | 32/0 | 1005 / 2094 | 1161 / 2522 | 1 / 1 | 26 / 50 | 813 / 2292 | 633/1490 | 930/1972 | 1652/1727 | 12/4 | 13/8 | 13 | 188 | 100 | 774/955 | 0 | 12/12/11 |
| 64 | 64/0 | 1738 / 2726 | 1858 / 2926 | 1 / 2 | 28 / 100 | 1553 / 3217 | 1071/2251 | 1420/2487 | 1986/1973 | 13/10 | 15/13 | 14 | 230 | 100 | 968/1135 | 0 | 13/12/12 |
| 100 | 100/0 | 17213 / 43663 | 15000 / 15000 | 1 / 4 | 77 / 245 | 4408 / 9364 | 1011/2326 | 1260/2436 | 2306/2335 | 13/11 | 15/12 | 14 | 248 | 100 | 1008/1048 | 0 | 13/12/12 |
| 130 | 130/0 | 51959 / 92502 | 15000 / 15000 | 1 / 7 | 93 / 356 | 6472 / 9647 | 998/2237 | 1209/2829 | 2895/2872 | 15/16 | 16/13 | 15 | 243 | 100 | 1006/1031 | 0 | 12/11/12 |

Notes on the table:
- **Gateway commit `15000 / 15000`** at 100 and above means the 15 s top bucket of the histogram, so the value is at least 15 s.
- **`started/lost`:** every session started, completed and closed with 1000. There were no aborted sessions, no error frames and no gaps.
- **Admission rejections and dropped counts** (`stt_streaming_inference_queue_dropped_total`, `stt_gateway_audio_ingest_dropped_total`) were 0 or absent in every run (raw `prom.txt`).

Driver view, end of audio → last final, p50 / p95: 16 → 125 / 249 ms · 32 → 190 / 1182 ms · 64 → 470 / 1861 ms · 100 → 27.4 / 39.5 s · 130 → 79.2 / 97.1 s.

### 4.2 Throughput
Total vLLM requests per second across both pods: 16 → 11.2 · 32 → 17.2 · 64 → 18.8 · 100 → 18.9 · 130 → 18.6 (request counts divided by the window). **Throughput is flat at about 18.8 requests/s from 64 streams up**, which is the saturation point.

### 4.3 Where the time goes at ≥100 streams
| N | STT decode p50 | vLLM e2e p50 (gpu0 / gpu1) | time inside STT before or around vLLM | STT CPU p95 | GPU util avg (gpu-1 / gpu-2) |
|---|---|---|---|---|---|
| 64 | 1.55 s | 1.07 / 1.42 s | ~0.3 s | 1.00 core | 73 / 76 % |
| 100 | 4.41 s | 1.01 / 1.26 s | ~3.3 s | 1.02 core | 52 / 76 % |
| 130 | 6.47 s | 1.00 / 1.21 s | ~5.4 s | 1.02 core | 77 / 83 % |

vLLM's own latency does not grow past 64 streams. The extra time is spent in STT: it queues behind its client cap or its saturated event loop before the request reaches vLLM. The GPUs reach 100 % in individual samples, but stay at 52–83 % on average.

## 5. Raw data
`E-1-raw/<run>/`, where run is `e1val` or `e1-n16`..`e1-n130`:
- `events.log`: state checks, quiet gate, truncation count;
- `driver.txt`, `report.json`;
- `prom.txt`: per-hop quantiles and vLLM series;
- `cpu.txt`: `kubectl top`, every 15 s;
- `etcd.txt`, `local-lvm.txt`;
- `resources/`: Prometheus and rrd CSVs, `summary.json`, `table.md`.

`prom.json` and `rrd.json` stay on pve-node1 under `/root/e1/`. Scripts are in the deployment repo `w7/`: `e1-run.sh` (sha bf60b55055de), `e1-summary.py`, `e1-model.sh`, `e1-agent.sh`, `make-speech-audio.py`.

## 6. Observations
1. **The STT replica is the limit, not the GPUs** (see §4.3).
   - STT CPU flattens at 1.0 core with a 4-core limit, which points to a single Python event loop.
   - The vLLM `running` maximum summed over both pods reaches 28–31, close to the STT client cap of 32. The cap and the loop are the two candidates, and this run does not separate them.
2. **The load split is even without session affinity.** Each STT decode is a separate HTTP request through the Service, and kube-proxy spreads them; one long-lived client connection does not pin to one pod. The split was 1062 / 1060 at 16 streams and within 1.5 % at every load.
3. **GPU memory is not a limit.** 5061 MiB is used on each 16 GB card, and the KV cache stays at or below 16 %. GPU power peaks at 69–70 W, the card's limit, in busy samples only.
4. **The rest of the path is healthy at every load.** Gateway XADD p95 ≤7 ms. etcd WAL fsync p99 11–13 ms. No truncation flags. lab-cpu-2, which hosts STT, the gateway and Redis, peaks at 22 % CPU.
5. **#53 on the real engine:** with 16–64 streams the EOU→final p95 is 0.67–2.7 s and the last final arrives p95 0.25–1.9 s after the end of audio. Those are on-time finals, not the ~268 s synthetic-engine outliers that made up 1 595 late finals in E-4 (#53).

## 7. Caveats
- **This capacity holds for STT ×1 only.** The GPU limit was not reached, and the one-replica rule (#61) prevents testing ×2 until W8.
- **The #53 check is indirect.** The driver does not log each final, so a small share of late duplicates (under 5 %, above p95) cannot be ruled out. A `--log-finals` probe run on the real engine would settle it, and is queued for the E-4 final.
- **Speech is TTS-made English.** Real clinical audio, with accents, crosstalk and noise, decodes differently. Whisper's work per request depends on the audio.
- `GPU util` is DCGM's busy-time percentage sampled every 15 s. 100 % in a sample does not mean the SMs are saturated.
- **Resources NOT CAPTURED:** VM 200 (8 of 110 rrd series in every run). Expected: VM 200 is stopped while its GPUs are lent to lab-gpu-1/2. Everything else was captured.
- The lab is a 2-GPU, 1-host estate. Dev's GPU sharing (time-slicing ts-4 with LM Studio) was not active: LM Studio was at 0.

### 7.1 Re-check with SILO working (caveat #65)
SILO had been full since 08:33 UTC, so the whole sweep ran with STT's recording uploads failing ("non-fatal"). After the owner-approved cleanup, `e1-n64-silo` repeated n64 with uploads working (0 upload failures, about 1 GB written).

| run | EOU→final p50/p95 | gateway commit p50/p95 | STT decode p50/p95 | vLLM e2e p50 (gpu0/gpu1) | vLLM req (gpu0/gpu1) | STT CPU avg/p95 |
|---|---|---|---|---|---|---|
| e1-n64 (uploads failing) | 1738 / 2726 ms | 1858 / 2926 ms | 1553 / 3217 ms | 1071 / 1420 ms | 1986 / 1973 | 0.81 / 1.00 |
| e1-n64-silo (uploads working) | 1739 / 2722 ms | 1845 / 2945 ms | 1529 / 2988 ms | 1164 / 1216 ms | 1986 / 1952 | 0.82 / 1.00 |

The two runs are the same within noise: **uploads do not move the E-1 result at the knee.** They run off STT's decode path. Raw data in `E-1-raw/e1-n64-silo/`.

## 8. Recommendation, decisions, state
- **Sizing for the guide's scaling section (OD-W7-23, vLLM ASR):**
  - One `hope-vllm-asr` Service over N pods, one pod per GPU, no session affinity. The spread was proven within ±4 %.
  - Plan for **about 30 concurrent streams per STT replica** (this run reached 64 with one replica and two GPUs, so the STT replica is the unit to scale first).
  - Per-GPU capacity is **≥32 streams** on an RTX 2000 Ada with whisper-large-v3-turbo, with the upper bound still open.
  - Readiness: the startup probe holds traffic until the pin is resident (about 85 s load, 600 s allowed).
- **Follow-ups:**
  1. E-1b with STT ×2 after W8, or with the STT→vLLM cap raised, to find the GPU's own knee.
  2. Find out whether STT's 1-core ceiling is the event loop or the cap of 32, by profiling or by running with the cap at 64.
- **ODs:** none new. Uses OD-W7-16a (model and share), 17 (resources), 22 (W8 before STT ×N) and 23 (scaling proof per tier).
- **State after the runs:** HPA back to 1–3. STT stays on the real engine and vLLM ×2 stays up for the failover test. Before the synthetic-engine experiments, STT goes back to synthetic (`stt-synthetic.yaml`).

## Resources (OD-W7-17)
Per-run summary. Prometheus every 15 s, Proxmox rrd every 60 s. The full tables are in `E-1-raw/<run>/resources/table.md`.

| N | GPU util avg/max % (gpu-1, gpu-2) | GPU mem MiB | GPU power max W | STT CPU avg/p95 cores | vLLM CPU p95 cores (gpu0/gpu1) | gateway CPU p95 | Redis CPU p95 | lab-cpu-2 CPU max % |
|---|---|---|---|---|---|---|---|---|
| 16 | 59/99, 44/96 | 5061 | 60/54 | 0.51/0.60 | 0.65/0.61 | 0.19 | 0.11 | 11.2 |
| 32 | 62/100, 83/100 | 5061 | 69/69 | 0.67/0.82 | 0.89/0.94 | 0.30 | 0.18 | 15.0 |
| 64 | 73/100, 76/100 | 5061 | 69/70 | 0.81/1.00 | 0.96/0.94 | 0.37 | 0.26 | 18.6 |
| 100 | 52/100, 76/100 | 5061 | 69/70 | 0.85/1.02 | 0.88/0.85 | 0.53 | 0.31 | 20.7 |
| 130 | 77/100, 83/100 | 5061 | 69/70 | 0.80/1.02 | 0.95/0.90 | 0.61 | 0.33 | 21.9 |

Disk and memory: no node wrote more than 8 MB/s. Node memory stayed under 8.4 GiB on every node, and PSI io p95 stayed under 0.02 (n64 table below).

### n64 (the knee) in full
**Nodes** (Prometheus, 15 s)

| node | CPU % avg / p95 / max | load1 max | mem used GiB max | PSI io p95 | busiest disk util % max | disk write MB/s max (sum) |
|---|---|---|---|---|---|---|
| lab-cpu-1 | 2.49 / 2.67 / 2.71 | 0.37 | 6.39 | 0.000205 | 0.178 | 0.161 |
| lab-cpu-2 | 15.3 / 18.4 / 18.6 | 2.42 | 8.39 | 0.00168 | 1.69 | 7.79 |
| lab-cpu-3 | 4.55 / 5.09 / 5.09 | 1.06 | 3.02 | 0.00186 | 8.82 | 0.94 |
| lab-cpu-4 | 2.29 / 2.42 / 2.43 | 0.13 | 3.65 | 0.000194 | 0.127 | 0.0413 |
| lab-gpu-1 | 6.99 / 9.76 / 10 | 1.05 | 4.16 | 0.000238 | 0.176 | 0.04 |
| lab-gpu-2 | 6.78 / 9.52 / 9.98 | 0.95 | 4.16 | 0.00019 | 0.187 | 0.0426 |
| lab-srv-1 | 7.56 / 7.9 / 8.44 | 0.42 | 2.28 | 0.0148 | 5.71 | 0.288 |
| lab-srv-2 | 5.23 / 5.62 / 5.65 | 0.31 | 1.69 | 0.0161 | 6.04 | 0.271 |
| lab-srv-3 | 5.6 / 6.6 / 6.7 | 0.32 | 1.74 | 0.0137 | 5.11 | 0.291 |

**Key pods** (cAdvisor)

| pod | node | CPU cores avg / p95 / max | working set GiB max |
|---|---|---|---|
| hope-stt-7b796966c8-nn5xd | lab-cpu-2 | 0.813 / 1 / 1.03 | 1.64 |
| hope-vllm-asr-gpu0-5b88896cc8-qsl8x | lab-gpu-1 | 0.676 / 0.962 / 1.04 | 4.67 |
| hope-vllm-asr-gpu1-bd9cdbd65-x79nj | lab-gpu-2 | 0.648 / 0.943 / 1.03 | 4.37 |
| hope-api-6d6d85658f-rf6qp | lab-cpu-2 | 0.289 / 0.375 / 0.401 | 0.749 |
| hope-redis-0 | lab-cpu-2 | 0.205 / 0.263 / 0.269 | 0.157 |
| hope-postgres-0 | lab-cpu-3 | 0.0298 / 0.0471 / 0.0493 | 0.381 |
| hope-silo-0 | lab-cpu-2 | 0.034 / 0.0425 / 0.0764 | 0.887 |
| hope-guardrail-7f67f9b9c4-zcvc9 | lab-cpu-3 | 0.00689 / 0.00848 / 0.00854 | 0.0829 |
| hope-redis-exporter-66dc65ddc-hc5gd | lab-cpu-3 | 0.00624 / 0.00665 / 0.00768 | 0.00884 |
| hope-guardrail-7f67f9b9c4-tfcl8 | lab-cpu-3 | 0.00617 / 0.00652 / 0.00656 | 0.0842 |
| hope-harness-worker-75f56946d8-hqww2 | lab-cpu-1 | 0.00551 / 0.00627 / 0.00676 | 0.106 |
| hope-harness-worker-75f56946d8-pgz4r | lab-cpu-4 | 0.00466 / 0.00511 / 0.00535 | 0.107 |
| hope-nlp-cbd897c7-gkvjq | lab-cpu-1 | 0.0037 / 0.00442 / 0.00462 | 3.1 |
| hope-nlp-cbd897c7-mfgc6 | lab-cpu-2 | 0.00347 / 0.00431 / 0.00498 | 2.39 |
| hope-tts-7b5c8cb846-fd5hf | lab-cpu-1 | 0.00338 / 0.00413 / 0.00451 | 1.62 |
| hope-tts-7b5c8cb846-hm2c2 | lab-cpu-2 | 0.00279 / 0.00358 / 0.00362 | 0.0697 |
| hope-text-75bbfd779d-pw755 | lab-cpu-1 | 0.0027 / 0.00345 / 0.00351 | 0.152 |
| hope-harness-7ccc6d598c-jvjb7 | lab-cpu-1 | 0.00252 / 0.00296 / 0.00298 | 0.0953 |
| hope-harness-7ccc6d598c-cx69p | lab-cpu-3 | 0.0024 / 0.00295 / 0.00313 | 0.0984 |
| hope-text-75bbfd779d-m5zkp | lab-cpu-4 | 0.00233 / 0.00275 / 0.00283 | 0.149 |
| hope-postgres-exporter-5fd657bc5d-kwhnb | lab-cpu-3 | 0.00182 / 0.00207 / 0.00208 | 0.00991 |
| hope-postgres-archive-check-29921180-5glg7 | lab-cpu-3 | 0.000495 / 0.0011 / 0.0011 | 0.00394 |

**GPUs** (DCGM)

| GPU | util % avg / max | FB used MiB max | power W avg / max | temp °C max |
|---|---|---|---|---|
| lab-gpu-1/0/nvidia0 | 73.3 / 100 | 5,061 | 57.5 / 69.2 | 92 |
| lab-gpu-2/0/nvidia0 | 76.4 / 100 | 5,061 | 60.1 / 69.8 | 92 |

**Hypervisor** (Proxmox rrd, hour timeframe)

| VM | CPU % avg / p95 / max | disk write MB/s p95 | disk read MB/s p95 | mem GiB max |
|---|---|---|---|---|
| 610 lab-srv-1 | 7.78 / 8.26 / 8.26 | 0.272 | 0 | 4.06 |
| 611 lab-srv-2 | 4.87 / 5.14 / 5.14 | 0.265 | 0 | 3.57 |
| 612 lab-srv-3 | 6.32 / 7.43 / 7.43 | 0.277 | 0 | 3.79 |
| 620 lab-cpu-1 | 2.88 / 3.11 / 3.11 | 0.141 | 0.00171 | 24.5 |
| 621 lab-cpu-2 | 14.7 / 19.8 / 19.8 | 6.31 | 0.0041 | 22.9 |
| 622 lab-cpu-3 | 5.26 / 5.58 / 5.58 | 0.604 | 0.00225 | 11.7 |
| 623 lab-cpu-4 | 2.81 / 2.9 / 2.9 | 0.0364 | 0 | 12 |
| 624 lab-gpu-1 | 6.34 / 10.4 / 10.4 | 0.0388 | 0.00229 | 0.317 |
| 625 lab-gpu-2 | 6.41 / 10.3 / 10.3 | 0.0392 | 0.000492 | 0.33 |
| 630 lab-load | 4.3 / 7.08 / 7.08 | 0.0261 | 0 | 8.12 |
| 400 master | 9.6 / 10 / 10 | 0.534 | 0 | 13.3 |
| 411 gitlab-runner | 0.196 / 0.353 / 0.353 | 0.00509 | 0.00171 | 12.3 |
| 200 ubuntu-live-gpu | NOT CAPTURED | | | |

| host | CPU % avg / p95 / max | iowait % p95 | load max | mem avail GiB min |
|---|---|---|---|---|
| pve-node1 | 7.34 / 9.42 / 9.42 | 0.213 | 9.66 | 50.1 |

**Top consumers** (input to the bottleneck call, not the call itself): pod hope-stt-7b796966c8-nn5xd CPU p95 1 cores; node lab-cpu-2 CPU p95 18.4 %; VM 621 lab-cpu-2 CPU p95 19.8 %

## 9. E-1b: STT ×2 on build 1756 (W8 routing, A7–A9), 2026-11-22 10:21–10:43 UTC

### 9.1 Summary
- **A second STT replica removes the STT-side knee but not the throughput ceiling.**
  - Above E-1's knee, EOU → final roughly halves: n100 p50 7.1 s / p95 23.9 s against 17.2 / 43.7 s at ×1; n130 35.3 / 75.6 s against 52.0 / 92.5 s.
  - STT decode drops from 4.4 / 9.4 s to 1.1 / 2.4 s at n100.
  - But vLLM requests per run do not grow (n100: 2350 / 2339 against 2306 / 2335 at ×1), so the estate still serves about the same audio per second.
- **Cause: STT's vLLM concurrency cap is fleet-wide.** `effective_cap()` divides the connection's `max_concurrent` (32, `max_concurrent_source: connection`) by the live STT workers (`vllm_asr.py:207-212` @ 19ddcb0e0). So ×2 gives 16 per pod and the fleet total stays 32. The GPUs were not the limit at 32 in flight (avg util 76–87 %, max 100 %, KV ≤ 16 %).
  - **E-1b therefore measures the configured cap, not per-GPU capacity.** Finding true GPU capacity needs the connection's `maxConcurrent` raised (a lab config change: OD below).
- **W8 placement holds at scale:** spread 31.9 / 31.9 (n64), 49.8 / 49.6 (n100), 64.4 / 64.7 (n130), all within ±1 %. addrs = 2 in 209 of 209 samples. 0 sessions lost.
- **At n64 ×2 matches ×1** (1.75 / 2.83 s against 1.74 / 2.73 s): the knee is still ~64 streams for the fleet at cap 32.
- **New at n130:**
  - 43 × `stt.stream.tail_wait_timeout` (65 s; 12 + 31): those sessions' last audio was not decoded before finalize.
  - Valkey ran close to its limits: `used_memory` peaked at **438 MB of the 512 MB `maxmemory`** (RSS 453 MB, container 450 MB of 768 Mi). One AOF rewrite ran (10:37:45–55, 3 s, copy-on-write 33.7 MB, AOF 314 MB), plus forks at 10:39:32 and 10:40:06 (10–12 ms). Command latency stayed ≤ 46 ms (LATENCY max; 19 events over 10 ms). An earlier reading of "590 ms" was the events' **sum**: Valkey 8.1's `LATENCY LATEST` columns are latest, max, sum, count.
- **Punctuation:** 0 % effective under load.
  - Every session fell back (`Cadence-Fast punctuation unavailable`, reason timeout, 0.4 s): 64/64, 100/100, 130/130.
  - It stood down (3 timeouts in a row) in 57 / 64, 99 / 100 and 130 / 130 sessions.
  - Pod wznnw had Cadence warm since 10:16, so this is capacity, not cold start.
  - **Punctuation call duration: NOT CAPTURED** (no metric, because `streaming_punctuation_fallback` is undefined; "Punctuation applied" is debug-only). The orchestrator decided against a debug run, since it would perturb the latencies measured.

### 9.2 Setup
| Item | Value |
|---|---|
| Build | 1756 `sha-19ddcb0e` (api `e28986a7…`, stt `8ddc4268…`, vllm `5a782ee6…`); hope-stt `HF_MODULES_CACHE=/tmp/hf-modules`, Cadence-Fast in `hope-models` (#82) |
| Topology | as §2 but **hope-stt ×2** (HPA 2/2): pods b86lz on lab-cpu-4 and wznnw on lab-cpu-2 (the Valkey and hope-api node). hope-api ×1, vLLM ×2, LM Studio 0 |
| STT → vLLM cap | connection `max_concurrent` 32, split by live STT workers, so **16 per pod** |
| Settings | trim 30 (no verifier); `latency-monitor-threshold` 10 ms re-applied before each run |
| Load | E-1's driver unchanged: `e1-run.sh <run> <N> 180 450` (stt-concurrency driver, 8 speech files, 180 s real time, 450 ms stagger). **No Redis key deletion** (`E1_CLEAN=0`, owner rule); each run waits for Redis < 200 MB (40 / 122 / 165 MB at the start) |
| Scripts | `w7/e1b-chain.sh`, `w7/e1-run.sh` (deployment `1a0e683`), `w7/e1-summary.py` |
| Host | local-lvm 86.4 %; etcd WAL fsync p99 13–15 ms |

### 9.3 Method
`e1b-chain.sh` sets STT ×2 and waits for addrs = 2. Then for N = 64, 100, 130: wait for Redis < 200 MB, re-apply the latency monitor, start the worker-hash/addrs sampler (5 s), run `e1-run.sh`, then collect STT log counts (punctuation, Redis errors, error lines) and LATENCY LATEST. UTC: n64 10:21:37–10:27, n100 10:27:56–10:35, n130 10:35:41–10:42:51.

### 9.4 Raw data
`E-1-raw/e1b-b1756/e1b-n{64,100,130}/`: `events.log`, `driver.txt`, `report.json`, `prom.txt`, `cpu.txt`, `addrs-spread.txt`, `latency-latest.txt`, `etcd.txt`, `local-lvm.txt`, `resources/`. Also `summary.md` and `e1b-chain.log`. STT logs: `lab-srv-1:/root/w8-logs/e1b-n*/`.

### 9.5 Results (E-1 ×1 rows from §4 for comparison)
| N | STT | started / lost | EOU → final p50 / p95 ms | gateway commit p50 / p95 ms | STT ingest lag p50 / p95 ms | STT decode p50 / p95 ms | vLLM e2e p50 / p95 ms (gpu0 · gpu1) | vLLM req gpu0 / gpu1 | STT CPU m med / max |
|---|---|---|---|---|---|---|---|---|---|
| 64 | ×1 | 64 / 0 | 1738 / 2726 | 1858 / 2926 | 28 / 100 | 1553 / 3217 | 1071/2251 · 1420/2487 | 1986 / 1973 | 968 / 1135 |
| 64 | **×2** | 64 / 0 | 1751 / 2833 | 1879 / 2985 | 26 / 49 | 894 / 3515 | 1087/2282 · 1493/3315 | 2065 / 2013 | 780 / 1533 |
| 100 | ×1 | 100 / 0 | 17213 / 43663 | ≥ 15000 | 77 / 245 | 4408 / 9364 | 1011/2326 · 1260/2436 | 2306 / 2335 | 1008 / 1048 |
| 100 | **×2** | 100 / 0 | **7101 / 23865** | 7294 / ≥ 15000 | 26 / 49 | **1092 / 2359** | 1033/2396 · 1648/3712 | 2350 / 2339 | 721 / 1455 |
| 130 | ×1 | 130 / 0 | 51959 / 92502 | ≥ 15000 | 93 / 356 | 6472 / 9647 | 998/2237 · 1209/2829 | 2895 / 2872 | 1006 / 1031 |
| 130 | **×2** | 130 / 0 | 35257 / 75557 | ≥ 15000 | 27 / 82 | 1998 / 4700 | 1007/2439 · 1568/3681 | 2824 / 2967 | 836 / 1449 |

| N (×2) | Spread (worker hash, steady) | addrs = 2 | GPU util avg / max, temp max | STT CPU p95 per pod (cores) | Valkey LATENCY max | Punctuation fallback / stood down | Error lines |
|---|---|---|---|---|---|---|---|
| 64 | 31.9 / 31.9 | 66 / 66 | 77 / 100 %, 87 / 100 %; 92 °C | 1.04 / 1.04 | max: command 15 ms, fast-command 49 ms | 64 / 57 | 0 |
| 100 | 49.8 / 49.6 | 70 / 70 | 76 / 100 %, 87 / 100 %; 94 °C | 1.22 / 1.16 | max: command 44 ms (8 events), fast-command 49 ms, aof-write 35 ms | 100 / 99 | 0 |
| 130 | 64.4 / 64.7 | 73 / 73 | 83 / 100 %, 76 / 100 %; 93 °C | 1.38 / 1.21 | max: command 46 ms (19 events), fast-command 49 ms, aof-write 35 ms, fork 12 ms; **used_memory 438 / 512 MB** | 130 / 130 | 43 × `tail_wait_timeout` |

### 9.6 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E1b-1 | STT ×2 halves EOU → final above the knee but does not raise throughput (vLLM requests flat) | `effective_cap = max_concurrent // live STT workers`: the connection's 32 is a fleet-wide cap | Adding STT replicas does not add ASR capacity. Size `maxConcurrent` on the vLLM connection to the GPU pool (and raise it with GPUs), then add STT pods for CPU |
| F-E1b-2 | W8 P2C spread within ±1 % at 64–130 streams on 2 pods; addrs correct throughout | W8 + A8b | Placement is not a limit at Profile S scale |
| F-E1b-3 | Cadence punctuation never meets 0.4 s under load, even warm; 57–100 % of sessions stand it down | CPU punctuation beside a decoder at ~1 core per pod | Cadence needs its own CPU budget (or GPU), a realistic timeout, preload at boot, and a metric. Today, under load, clinicians get Whisper's punctuation only |
| F-E1b-4 | 43 tail-wait timeouts at n130 | the decode backlog exceeds the 65 s finalize budget beyond the cap | Past the knee, session tails are truncated, a quality loss with no error to the client |
| F-E1b-5 | At n130 Valkey reached **438 MB of its 512 MB maxmemory** (86 %) with trimming on, and rewrote its AOF under load. The rewrite took 3 s with 33.7 MB copy-on-write, and forks took 10–12 ms. Command latency stayed ≤ 46 ms. No OOM; RSS 453 MB, container 450 MB of 768 Mi | `auto-aof-rewrite-percentage 100`, min size 64 MB. The AOF (314 MB) grows with every XADD/XTRIM far faster than the dataset, so rewrites recur under load (31 since the last restart). Memory is the live streams (130 × untrimmed tail ≤ 30 s) plus results retained 1 h | Size `maxmemory` for N × (trim window) plus retained results, with headroom for a fork's copy-on-write (here 34 MB; it grows with write rate × rewrite time). At 130 streams per Valkey the 512 MB pod is at its edge. Consider `auto-aof-rewrite-min-size` sized to the expected AOF |
| F-E1b-6 | `stt.vllm.live_worker_count_failed` (TimeoutError) at n64 | the 1 s `wait_for` on a Redis ZCOUNT times out while STT's event loop is saturated; Redis showed no slow command then (slowlog empty ±30 s, LATENCY max 15 ms); the cached count goes stale | Minor: the per-pod cap split runs on a stale count under load |

### 9.7 Caveats
- wznnw shares lab-cpu-2 with Valkey and hope-api.
- Trimming on (no AC-3 here).
- The driver is E-1's `stt-concurrency`, not the W2d probe, so no finals-by-seq count.
- E-1 ×1 rows are from 2026-11-21 (build W2d `e3bc3289…`, no Cadence loaded): STT CPU then had no punctuation load.
- 180 s runs; n130's 43 tail timeouts may be undercounted, because the log window is the run window + 30 s.
- Punctuation call duration NOT CAPTURED (decision: no debug run).

### 9.8 Implication for the guide and next step
- The STT tier scales horizontally for CPU, but ASR throughput is set by the vLLM connection's fleet-wide `maxConcurrent`. Plan that number per GPU pool, not per STT pod.
- **OD needed (orchestrator/owner):** to measure per-GPU capacity, raise the lab vLLM connection's `maxConcurrent` (32 → 64, or per-process) and repeat n100/n130 at STT ×2. That is a lab DB configuration change.

## 10. E-1c: STT ×2 with the vLLM connection cap at 64, 2026-11-22 11:00–11:15 UTC

### 10.1 Summary
- **The two GPUs are the throughput limit, at about 21 requests/s (about 10.6/s per GPU).** Doubling the fleet-wide cap from 32 to 64 left vLLM throughput flat:
  - n100: 21.2 against 20.7 requests/s (+2.6 %);
  - n130: 21.3 against 19.8 requests/s (+7.6 %);
  - generated tokens/s 275–278 against 260–270.
  - The extra concurrency queued inside vLLM instead: waiting max 44 / 37 against 9–15, and gpu1 e2e p50 3.4–3.5 s against 1.6 s.
  - The GPUs ran at their 70 W power limit (max 69.5–69.9 W) and 92–93 °C. KV cache max 15–16 %, so memory was not the limit.
  - The per-GPU figure matches E-7, where one GPU alone carried 10.4–10.8 requests/s.
- **No step to 96.** The condition ("n130 still not GPU-bound at 64") is not met: n130 is GPU-bound at 64. A step to 96 would only lengthen vLLM's queue, at temperatures already 92–93 °C.
- **Latency still improves somewhat:**
  - n100 EOU → final p50 / p95 5.3 / 17.7 s, against 7.1 / 23.9 s at cap 32;
  - n130 29.8 / 63.4 s, against 35.3 / 75.6 s;
  - tail-wait timeouts at n130: 5, against 43.
  - The reason is that vLLM's continuous batching takes the queue, where STT's per-pod slot of 16 used to.
  - STT decode p95 rises (8.8–9.1 s against 2.4–4.7 s), because it now includes vLLM queue time.
- **Reverted:** cap 32 restored at 12:14:36 (row `_version` 3) and confirmed served by STT at 12:16:04.
- 0 sessions lost; spread ±0 %; addrs = 2 in every sample (70 and 73).
- Punctuation is still 100 % fallback under load (n100 100 / 100; n130 103 / 130 fallback warnings and 122 / 130 stood down).

### 10.2 Setup
| Item | Value |
|---|---|
| Build | 1756 `sha-19ddcb0e`, as §9 |
| Topology | hope-stt ×2 (HPA 2/2): fzjqb on lab-cpu-4, wznnw on lab-cpu-2 (with Valkey and hope-api); vLLM gpu0 on lab-gpu-1 and gpu1 on lab-gpu-2; LM Studio 0 |
| **Non-default setting (experiment-only, orchestrator-approved)** | lab SYSTEM vLLM connection `core."AiProviderConnection"` `87000000-…00c5` (`http://hope-vllm-asr:8867/v1`), `maxConcurrent` **32 → 64**, so **32 per STT pod**. Before: 32, `_version` 1, updatedAt 2026-11-21 01:53:25. Set: 64, `_version` 2, 10:58:41 UTC |
| How it was set and gated | `w7/vllm-cap.sh <cap>` updates the row (`_version`+1, `updatedAt` now()). It then runs 1-session probes (`e4-probe-edc.mjs`) until a fresh session's `stt.vllm.model_bound` line shows the cap: 64 seen at 11:00:12, i.e. the #83 lesson (served value, not the DB write) |
| Load | as §9: `e1-run.sh <run> <N> 180 450`, N = 100, 130; no Redis key deletion (Redis 45 / 197 MB at the start); `latency-monitor-threshold` 10 ms |
| Scripts (sha256 prefix) | `vllm-cap.sh` `cc64e5355fbe`, `e1b-chain.sh` `098f26e4a4fe` (`PREFIX=e1c-c64`), `e1-run.sh` `f2314663c345`; deployment `6601e53` |
| Host | local-lvm 86.42–86.44 %; etcd WAL fsync p99 12–13 ms |

### 10.3 Method
`systemd-run --unit=e1c` on pve-node1, after E-7r, ran:
1. `vllm-cap.sh 64`, then `PREFIX=e1c-c64 e1b-chain.sh 100 130`. Per N, as §9.3: STT ×2, addrs = 2, Redis < 200 MB, latency monitor, spread sampler, run, then STT log counts and LATENCY LATEST.
2. n100 load 11:02:00–11:05:47; n130 11:09:12–11:13:52.
3. Revert: `vllm-cap.sh 32` at 12:14:33–12:16:04. The gap 11:15–12:13 was a tunnel outage on the workstation, with the lab idle.

### 10.4 Raw data
- `E-1-raw/e1c-b1756/`:
  - `e1c-cap.log`, `e1c-revert.log`, `e1c-c64-chain.log`, `summary.md`;
  - `e1c-c64-n{100,130}/`: `events.log`, `driver.txt`, `report.json`, `prom.txt`, `cpu.txt`, `addrs-spread.txt`, `latency-latest.txt`, `etcd.txt`, `local-lvm.txt`, `resources/`.
- STT logs: `lab-srv-1:/root/w8-logs/e1c-c64-n*/`.

### 10.5 Metrics (cap 32 rows from §9)
| N | cap | EOU → final p50 / p95 / max s | end of audio → last final p50 / p95 s | STT decode p50 / p95 s | vLLM e2e p50 / p95 s gpu0 · gpu1 | vLLM requests gpu0 / gpu1 | **requests/s** | running / waiting max gpu0 / gpu1 | KV max % | gen tok/s | tail-wait timeouts |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 100 | 32 | 7.1 / 23.9 / 39.4 | 9.8 / 22.9 | 1.09 / 2.36 | 1.03/2.40 · 1.65/3.71 | 2350 / 2339 | 20.7 | 16/11 · 16/9 | 15 | 270 | 0 |
| 100 | **64** | **5.3 / 17.7** / 37.7 | 6.1 / 19.7 | 2.93 / 8.83 | 1.81/4.54 · 3.44/7.89 | 2377 / 2435 | **21.2** | 15/21 · 16/44 | 15 | 275 | 0 |
| 130 | 32 | 35.3 / 75.6 / 104.4 | 59.4 / 77.3 | 2.00 / 4.70 | 1.01/2.44 · 1.57/3.68 | 2824 / 2967 | 19.8 | 15/9 · 14/15 | 14 | 260 | 43 |
| 130 | **64** | **29.8 / 63.4** / 86.2 | 50.0 / 64.3 | 3.31 / 9.09 | 1.85/4.48 · 3.52/4.92 | 2946 / 3026 | **21.3** | 17/17 · 16/37 | 16 | 278 | **5** |

| N, cap 64 | GPU util avg / max (gpu-1, gpu-2) | power avg / max W | temp max °C | vLLM CPU p95 | STT CPU p95 per pod (cores) | Valkey LATENCY max (events > 10 ms) | gateway commit p50 / p95 | spread | punctuation fallback / stood down |
|---|---|---|---|---|---|---|---|---|---|
| 100 | 76 / 100, 81 / 100 % | 55 / 69.5, 58 / 69.8 | 92, 93 | 1.07, 1.15 | 1.26, 1.11 | command 46 ms (22), aof-write 35, fork 30, fast-command 49 | 5.5 / ≥ 15 s | 49.7 / 49.7 | 100 / 100 |
| 130 | 74 / 100, 90 / 100 % | 58 / 68.8, 63 / 69.9 | 92, 92 | 0.97, 1.17 | 1.40, 1.39 | command 49 ms (30), aof-write 37, fork 30 | ≥ 15 / ≥ 15 s | 64.7 / 64.4 | 103 / 122 |

- Sessions: 100 / 0 lost and 130 / 0 lost.
- Finals: 4293 and 5550 (cap 32: 4285 and 5500).
- STT error lines: 0 at n100. At n130, 5, all `stt.stream.tail_wait_timeout` (1 + 4).
- `Background inference failed` 0; `live_worker_count_failed` 0.
- Redis: XADD p95 4 / 12 ms; Valkey CPU p95 0.49 / 0.60 cores.
- **`used_memory` peak for E-1c: NOT CAPTURED.** `used_memory_peak` dates from before E-1b's n130 (438 MB), and the chain records used_memory only at the start gate.

### 10.6 Results against the orchestrator's checks
| Check | Result |
|---|---|
| Served value matches before running | Pass: `model_bound` 64 at 11:00:12, before n100 at 11:00:51 |
| n100 / n130 at cap 64, STT ×2 | done, 0 lost |
| GPU-bound at 64? | **Yes.** Requests/s +2.6 % / +7.6 % for 2× the in-flight requests; vLLM waiting 37–44; power at the 70 W limit |
| Step to 96 | **Not run.** The condition was not met (already GPU-bound); temperature 92–93 °C |
| Restore 32 and record | Pass: `_version` 3 at 12:14:36, `model_bound` 32 at 12:16:04 |

### 10.7 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E1c-1 | Profile S's two RTX 2000 Ada GPUs serve about **21 requests/s (10.6/s per GPU, ~140 generated tokens/s each)** of mixed partial and final Whisper-turbo decodes, whatever the cap | compute- and power-bound (70 W limit, 92–93 °C); KV ≤ 16 % | Size the ASR pool from requests/s per GPU, measured on the target GPU. At 180 s real-time speech, 2 such GPUs keep up below ~64 streams |
| F-E1c-2 | Raising the cap past the GPU limit moves the queue into vLLM. That improves tail latency (n130 p95 −16 %, tail-wait timeouts 43 → 5) without adding throughput | vLLM continuous batching and fair scheduling beat STT's per-pod slot queue | Set `maxConcurrent` to about the GPUs' batch sweet spot (here ~32 per GPU), not lower; it is a latency lever, not a capacity one |
| F-E1c-3 | STT `inference_latency` includes vLLM queue time once the cap exceeds the GPU limit (p95 8.8 s), so it no longer measures decode time | metric definition | Alert on vLLM `num_requests_waiting` and e2e latency, not only on STT's inference latency |

### 10.8 Caveats
- One run per N, 180 s; temperature 92–93 °C, the same as at cap 32, so thermal throttling at the power limit is plausible on both settings. Clock throttling: NOT CAPTURED (no DCGM clock series).
- Requests mix partials and finals. With the higher cap, fewer partials are skipped (partial count 267 / 244 against 221 / 214), so a little of the added requests/s is partials.
- wznnw shares lab-cpu-2 with Valkey and hope-api.
- The driver is `stt-concurrency`, not the W2d probe, so there is no wire or after-SDK duplicate count here.

### 10.9 Implication for the guide
- ASR capacity per GPU (Profile S, RTX 2000 Ada, Whisper large-v3-turbo) is about 10.6 decode requests/s. Two GPUs keep 64 real-time streams inside about 3 s EOU → final p95 (§9). Above that, latency grows without bound.
- `maxConcurrent` on the connection is fleet-wide. Set it near GPUs × ~32, adjust it for tail latency, and add GPUs, not STT pods or cap, for throughput.

## Scripts and how to reproduce

- Deployment folder: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e1/README.md.
- Entry scripts (pve-node1, root): sweep `/root/e1chain.sh` (N = 16 32 64 100 130, each `e1-run.sh e1-n$n $n 180 450`); E-1b `/root/e1b-chain.sh 64 100 130`; E-1c `/root/vllm-cap.sh 64 <log>` then `PREFIX=e1c-c64 /root/e1b-chain.sh 100 130`, revert `/root/vllm-cap.sh 32 <log>`.
- One-time setup on lab-srv-1: `e1-model.sh create`, `e1-agent.sh create` and `english`; summary table with `e1-summary.py <dir> <run>...`.
- Raw data: `E-1-raw/` (this directory).
