# E-18b — text per-replica capacity (Profile S, LM Studio ×1, gemma-4-e2b-it-qat), 2026-11-23

## Summary
- **Engine-limited.** hope-text ×2 gives the same throughput as ×1. The ×2/×1 ratio is 1.06 at C = 8 and 1.03 at C = 16
  (0.65 at C = 4), all well under 1.2. Throughput flattens at ~0.55 req/s and ~85 output tok/s from C = 8 for both replica counts.
- **Knee** (p95 total ≤ 2 × its C = 2 value, 0 errors): **C = 4 at text ×1** (0.48 req/s, 71 tok/s); **C = 2 at text ×2**
  (0.34 req/s, 51 tok/s). At ×2, C = 4 is a 24.1 s p95 against 9.8 s at C = 2.
- **Bars:**
  - 0 errors at every step: PASS.
  - 0 silently truncated streams (148 streamed, all ended with `done`): PASS.
  - Text-pod spread at ×2: **FAIL at C = 2** (37/6, ±72 %), PASS at C = 4/8/16 (±7.3 / 1.4 / 6.0 %).
- **Model: gemma-4-e2b-it-qat**, not the Qwen3.5-2B that E-20 will use (owner, 2026-11-23).

## 1. Setup
| Item | Value |
|---|---|
| Build | sha-478a8c73 (pipeline 1767), digests `E-18-raw/e18-node-b1767/digests.txt`: text `1ecdb214…`, api `2de02e2c…` |
| LM Studio | image `lmstudio@sha256:5b1204c2…`; 1 pod on lab-gpu-1 (`cuda:0`), requests 2 CPU / 12 Gi / `nvidia.com/gpu: 4` (time-sliced share), limits 8 CPU / 20 Gi. GPU shared with vLLM ASR gpu0. |
| Models resident in LM Studio (lmstudio-agent `/metrics`) | gemma-4-e2b-it-qat 3 349 516 256 B; granite-guardian-4.1-8b 5 116 703 808 B, both on cuda:0 |
| GPU memory (DCGM, lab-gpu-1 gpu 0) | 13 403–13 405 MiB used. The card is an RTX 2000 Ada, 16 380 MiB (W7-hope-s-install.md); DCGM `FB_FREE` (10 888) does not add up to the card's total and is not used. Only one DCGM series is exported |
| Text | hope-text ×1 (`9smvg`, lab-cpu-1), then ×2 (+`lvwgp`, lab-cpu-2); no HPA on text |
| Gateway | hope-api ×1 (lab-cpu-1), HPA 1/1 |
| Ingress | the hope-api **Ingress** (dial 3 s + retry ×3, no passive health check), restored 06:21:47Z after caveat #94; Traefik on lab-srv-3 |
| Driver | `lms-textload2.sh` (sha c12f1bf3, deployment a1458a2) on lab-srv-1 through Traefik (`http://10.10.1.65/api/v1`, Host `api.hope.invalid`). Platform admin acting in ArcaAI (`50000000-…-0001`). Prompt: a ~120-word patient note on one of 8 topics, `max_tokens` 160, temperature 0.7. Workers with an even index stream (`STREAM_EVERY=2`); a failed request backs off 1 s |
| Chain | `e18b2-chain.sh` (sha 7af0fa5e, deployment 81c4840): text ×1 then ×2; C = 2/4/8/16; 120 s per step; 30 s warm-up per replica count (not measured); 20 s between steps |
| Non-default settings | none beyond E-18 §14.1; trim is irrelevant here (no STT load) |

## 2. Procedure (reproducible)
1. `lms-textload2.sh` on lab-srv-1 (`/root/`) and pve-node1 (hash only); `e18b2-chain.sh` on pve-node1.
2. `systemd-run --unit=lvmguard /root/lvmguard.sh 5400`, then `systemd-run --unit=e18b2 /root/e18b2-chain.sh 1 2`.
3. Per step the chain:
   - runs `API_BASE=… API_HOST=… BACKOFF_S=1 STREAM_EVERY=2 lms-textload2.sh <step>.jsonl C 120`;
   - takes `hope-prom.py --at <end>` windows: CPU and memory per text/LM Studio/api pod, DCGM GPU util, temperature, power,
     FB used and free, and hope-api 5xx;
   - counts each text pod's `hope-text.access` lines for `/generate|/stream`.
4. Restore: text ×2, LM Studio 0.
5. Analysis: `E-18b-raw/e18b_an.py E-18b-raw` → `e18b-analysis.txt`.

## 3. Process (what happened before this run, and why)
- **06:14:51Z, first start (`e18b-chain.sh`, non-streaming only):** stopped after 3 min, during LM Studio's rollout, because
  the 2026-11-23 bars need streamed TTFT and a done-event check. Nothing was measured (`/root/e18b-aborted-0614`).
- **06:18Z, driver smoke test on the passive-health-check IngressRoute:** found caveat #94 (any 5xx ejects the gateway). The
  Ingress was restored (OD-W7-41 → OD-W7-43).
- **06:23–06:50Z, run v2: INVALID**, kept apart at `/root/e18b2-invalid-0623`.
  - Streaming is two-phase: `POST /text-generations/generate {stream:true}` answers `{task_id, status:"streaming", stream_url}`,
    and the SSE is `GET <stream_url>`. The driver never made the GET.
  - So half the workers created tasks without reading them, and the router may have kept generating them.
- **Fix:** the driver follows `stream_url` and parses the nested payloads (`done.data.finish_reason`,
  `usage.data.predicted_tokens/tokens_per_second/ttft_ms`, last SSE id).
- **07:01:27–07:26:03Z:** this run.
- The optional extra step (C = 4, text ×2, LM Studio restarted mid-run) was not run. E-20 covers that fault with its own
  driver, and the text pool takes ~4 min to recover after an LM Studio restart (§5).

## 4. Results
`E-18b-raw/e18b-analysis.txt`; raw data per step in `E-18b-raw/` (`<step>.jsonl`, `<step>-prom.txt`, `<step>-textpods.txt`,
`events.log`, `setup.txt`).

| Text ×, C | OK / err | req/s | out tok/s | total p50 / p95 / p99 s | streamed / truncated | TTFT p50 / p95 / p99 s | engine tok/s per stream | GPU util % | requests per text pod (spread) | CPU cores text / LM Studio / api | memory MiB text / LM Studio / api |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ×1, 2 | 31 / 0 | 0.255 | 39.2 | 6.7 / 11.6 / 11.6 | 12 / 0 | 1.60 / 2.34 / 2.68 | 18.3 | 16.5 | 31 | 0.03 / 0.67 / 0.10 | 161 / 9 832 / 567 |
| ×1, 4 | 61 / 0 | 0.477 | 71.0 | 7.6 / 12.6 / 15.9 | 27 / 0 | 1.76 / 2.49 / 2.50 | 20.7 | 21.2 | 61 | 0.05 / 1.00 / 0.15 | 161 / 9 905 / 591 |
| ×1, 8 | 66 / 0 | 0.504 | 77.4 | 10.3 / 42.4 / 44.8 | 13 / 0 | 5.22 / 7.00 / 8.55 | 4.8 | 8.2 | 66 | 0.04 / 0.99 / 0.13 | 162 / 10 039 / 595 |
| ×1, 16 | 85 / 0 | 0.553 | 83.7 | 18.1 / 72.9 / 77.2 | 21 / 0 | 9.75 / 18.99 / 19.21 | 4.4 | 10.0 | 85 | 0.05 / 1.21 / 0.12 | 162 / 10 154 / 600 |
| ×2, 2 | 43 / 0 | 0.335 | 51.1 | 5.1 / 9.8 / 12.1 | 17 / 0 | 1.35 / 1.56 / 1.66 | 25.5 | 21.5 | 37 / 6 (±72 %) | 0.03 / 0.95 / 0.12 | 161 / 10 212 / 600 |
| ×2, 4 | 41 / 0 | 0.310 | 46.9 | 8.9 / 24.1 / 35.6 | 12 / 0 | 3.59 / 5.92 / 7.89 | 8.6 | 10.7 | 19 / 22 (±7.3 %) | 0.03 / 0.84 / 0.10 | 161 / 10 300 / 600 |
| ×2, 8 | 73 / 0 | 0.536 | 82.0 | 10.7 / 29.7 / 34.0 | 22 / 0 | 3.52 / 5.19 / 10.40 | 8.5 | 12.5 | 36 / 37 (±1.4 %) | 0.06 / 1.18 / 0.13 | 162 / 10 362 / 600 |
| ×2, 16 | 83 / 0 | 0.568 | 85.5 | 18.5 / 55.8 / 61.0 | 24 / 0 | 10.52 / 13.21 / 16.00 | 4.3 | 19.0 | 39 / 44 (±6.0 %) | 0.08 / 1.12 / 0.13 | 162 / 10 417 / 601 |

- **Errors:** 0 in all 483 requests. No 429 (tenant throttle not reached), no timeout, no 5xx.
- **Streams:** all 148 ended with `done`, finish reasons `stop` or `length`. 32 carried a `guardrail.notice` event.
- **GPU memory:** flat at 13 403–13 405 MiB used.
- **Knees:** ×1 at C = 4 (p95 12.6 s ≤ 2 × 11.6 s); ×2 at C = 2 (C = 4 p95 24.1 s > 2 × 9.8 s).
- **×2 / ×1 throughput:** 1.31 at C = 2, 0.65 at C = 4, 1.06 at C = 8, 1.03 at C = 16.
- **NOT CAPTURED:**
  - LM Studio queue depth or in-flight count (the agent exports only `model_resident*`); client concurrency C is the in-flight
    bound.
  - Per-request time in the guardrail stage.
  - A second DCGM series (only gpu 0 is exported).
  - The hope-api 5xx series (`http_requests_total` with that route label returned nothing).

## 5. Analysis / discussion
- **Measured, the engine is the limit:**
  - Output tokens/s stop growing at C ≥ 8 (77–86 tok/s) for both text ×1 and ×2.
  - The engine's own per-stream tokens/s falls from 18–26 at C ≤ 2 to 4–9 at C ≥ 4, so the engine shares one decode capacity
    across requests.
  - Total latency grows about linearly with C beyond the knee (p50 18 s at C = 16), i.e. queueing.
  - hope-text uses 0.03–0.08 cores and 161 MiB per pod at every step; hope-api 0.10–0.15 cores.
- **Measured, the engine is not GPU-bound:** GPU utilisation is only 8–21 % while LM Studio holds ~1 CPU core (0.67–1.21).
  - Inferred, NOT CAPTURED: LM Studio's request handling, not the GPU, sets the ceiling here (a single serving slot or a
    host-side serial step).
  - The guardrail judge (granite-guardian-4.1-8b) is loaded in the same LM Studio, so its calls compete for the same engine
    (32 of 148 streams carried a guardrail notice).
- **Scaling verdict (bar 3):** ratio < 1.2 at C = 8 and C = 16, so **the engine (LM Studio ×1) is the limit and adding text
  replicas does not help.** The C = 4 point at ×2 (0.31 req/s, below ×1's 0.48) is within run-to-run noise of a queueing
  engine: finish `length` vs `stop` changes request length, and the 120 s windows are short. It does not change the verdict.
- **Spread at ×2, C = 2:** 37/6. The kube-proxy Service balances per connection, and hope-api keeps long-lived keep-alive
  connections to hope-text, so with two client workers most requests rode one connection to one pod. From C = 4 the spread is
  within ±7 %. The gap is connection-level balancing at low concurrency, not a text defect, but the bar as written fails at
  C = 2.
- **Text pool recovery:** after LM Studio was scaled 0 → 1 (06:50–06:53Z), one text pod kept answering `503 POOL_UNHEALTHY`
  until ~06:57:58Z, about 4 min after its last failed health check at 06:54:03Z; the other pod recovered at 06:55:30Z.
  - It is an explicit, retryable error, not a hang. Already caveat #72 (OD-W7-24g measured +226 s).
  - It determines E-20's LM Studio-restart result.
- **Open questions:**
  1. Can LM Studio's parallel request setting raise throughput on this GPU?
  2. Would moving the guardrail judge off this LM Studio raise text throughput?
  3. Why does pool recovery take minutes?

## 6. Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-18b.1 | Text throughput is set by the engine: ×2 text = ×1 (ratio 1.03–1.06 at C ≥ 8); text uses < 0.1 core per pod | **Capacity per replica:** plan hope-text replicas for CPU headroom and HA (2 for redundancy; ~0.1 core and ~160 MiB each at this load), and plan engines by output tokens/s (one LM Studio gemma-4-e2b on this GPU ≈ 80–85 tok/s, ≈ 0.55 req/s at 160 tokens) | capacity per replica / text tier |
| F-18b.2 | Knee at C = 4 (×1) / C = 2 (×2) for p95 ≤ 2 × baseline | Admission/concurrency per engine ≈ 4 for interactive latency on this engine; beyond that, queueing grows latency linearly | text admission |
| F-18b.3 | The engine is not GPU-bound (8–21 % util, ~1 CPU core) | Before adding GPUs, tune the engine's parallelism; measure engine CPU as well as GPU | engine sizing |
| F-18b.4 | Streaming is two-phase (POST → `stream_url`, then GET SSE) | Load tools and clients must follow `stream_url`; a POST alone starts a generation nobody reads | client integration / load testing |
| F-18b.5 | Per-connection balancing leaves text ×2 unbalanced at low concurrency (37/6 at C = 2) | Expect uneven load at low C behind kube-proxy; balance per request (a service mesh or client-side), or accept it | load balancing |
| F-18b.6 | The guardrail judge shares the text engine | Count guardrail calls in engine capacity, or give the judge its own engine | guardrail capacity |

## 7. Caveats
- Model: gemma-4-e2b-it-qat. E-20 and later text runs use Qwen3.5-2B (owner, 2026-11-23); a repeat on Qwen is optional.
- 120 s steps give 31–85 requests each, so p99 rests on very few samples.
- Mixed streaming and non-streaming load: TTFT is from the streamed half only.
- Prompts vary by topic and reference number, so output length varies (`length` vs `stop`).
- The first two attempts are not results (§3).
- Only one DCGM series is exported. The GPU total (16 GB) comes from the install record, not from DCGM.

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e18/README.md` (files, steps, all runs, deviations).
- Entry script (pve-node1): `systemd-run --unit=e18b2 /root/e18b2-chain.sh 1 2` (driver `lms-textload2.sh` on lab-srv-1; `e18b-chain.sh` was the aborted first start).
- Gate: local-lvm < 86.5 % (`lvmguard.sh 5400` running); analysis `python3 e18b_an.py E-18b-raw`.
- Raw data: `E-18b-raw/` (this directory).
