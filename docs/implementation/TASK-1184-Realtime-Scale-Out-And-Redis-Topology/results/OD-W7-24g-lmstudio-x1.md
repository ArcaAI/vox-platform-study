# OD-W7-24g / OD-W7-23 (LM Studio tier, ×1): capacity and pod-restart failover, sharing lab-gpu-1 with vLLM ASR (lab, 2026-11-21)

## 1. Summary
- **Capacity (32 real-ASR streams on the same GPU):**
  - Throughput saturates at **8–12 concurrent generations: about 0.4 requests/s and 60 output tokens/s** (160-token answers).
  - At 16, p95 latency rises to 55 s with no gain, matching `LMS_PARALLEL 8`.
  - Alone on the GPU, LM Studio does **0.83 requests/s at 8** (p50 9.7 s) and 39 tokens/s per request at 1.
- **Cost of sharing the GPU:**
  - Time-slicing with ASR roughly halves LM Studio: −57 % throughput at 8, ×2.7 per-request time at 1.
  - It doubles the co-located vLLM's p95: gpu0 1.6 → 2.6–3.7 s, while gpu1 (control, own GPU) stays at 1.7–1.8 s.
  - STT decode p95 overall barely moves at 32 streams (2.4 → 2.5–2.8 s). ASR lost nothing in either failover run.
- **Cold start:** LM Studio is Ready in **99 s** (gemma-4-e2b and granite-guardian loaded, 6.8 GB VRAM).
  - This needed the GPU-node disk fix first (containerd `discard_unpacked_layers`, caveat #68).
  - lab-gpu-1 holds vLLM plus LM Studio at 84 % disk; that is the margin left.
- **Pod-restart failover** (8 concurrent, `kubectl delete pod` at t = 0):
  - 7 of 8 in-flight requests complete (graceful, preStop 10 s); 1 returns 502.
  - **Text generation is down until +118 s** (cold start). That is expected for a singleton with no fallback model.
  - **Recovery is uneven.** One hope-text replica routes again from +115 s. The other answers `503 POOL_UNHEALTHY` until **+226 s**, so the tier runs at half capacity for ~110 s after LM Studio is back (caveat #72).
- **For the guide:**
  - LM Studio ×1 is a single point of failure for text, with ~2 min of downtime per restart and up to ~4 min to full capacity.
  - Size it at ≤8 concurrent generations per instance.
  - Sharing a GPU with ASR halves its throughput, so keep the time-sliced GPU for low text load or give LM Studio its own GPU.

## 2. Setup
- lab-gpu-1 (RTX 2000 Ada 16 GB) runs vLLM `hope-vllm-asr-gpu0` (5.1 GB) and LM Studio ×1 (`hope-lmstudio`, 4 of the node's 4 ts-4 units, gemma-4-e2b-it-qat Q4_0 at 65 536 context and 8 parallel, plus granite-guardian-4.1-8b). That is 13.4 GB VRAM in use.
- lab-gpu-2 runs vLLM `-gpu1` alone.
- STT ×1 on the real engine. One gateway pod. hope-text ×2.
- Text path: driver → `POST /api/v1/text-generations/generate` (platform admin acting in ArcaAI) → hope-text → Service `hope-lmstudio:1234`. Provider `lm-studio`, model `gemma-4-e2b-it-qat`, `max_tokens 160`, temperature 0.7.
- Lab overlay changes before the run (caveat #68):
  - containerd `discard_unpacked_layers` on both GPU nodes;
  - vLLM ephemeral-storage 1Gi request / 4Gi limit;
  - no LM Studio limit (#69).

## 3. Method
- `w7/lms-x1-run.sh` runs the ASR side and the text side together:
  - ASR via `e1-run.sh` at 32 streams for the whole run (it does its own clean, HPA pin, state check, quiet gate, prom and resources).
  - Text via `w7/lms-textload.sh` steps, as a systemd unit on lab-srv-1.
- Runs:
  - `lmsx1`: capacity steps C = 1, 2, 4, 8, 12, 16 at 90 s each. Its failover phase is **discarded**: the driver retried errors with no backoff, made 97 k requests and hit the 150/min tenant throttle.
  - `lmsfo`: failover rerun with a 1 s backoff. Still over the throttle; partly usable.
  - **`lmsfo2`: the valid failover run.** 5 s backoff (≤96 requests/min), C = 8 for 420 s, pod deleted at +60 s.
  - `base`: C = 1 and 8 for 75 s each with no ASR load.
- Per step: vLLM e2e p95 by instance, DCGM GPU util by node, and STT decode p95, all from Prometheus.

## 4. Results

### 4.1 Capacity, with 32 ASR streams sharing the GPU (`lmsx1`)
| C | ok / err | latency p50 / p95 s | req/s | output tok/s | tok/s per request | vLLM e2e p95 gpu0 (shared) / gpu1 (control) | STT decode p95 |
|---|---|---|---|---|---|---|---|
| idle (before) | – | – | – | – | – | 1.62 / 1.80 s | 2.26 s |
| 1 | 9 / 0 | 10.5 / 11.6 | 0.10 | 14 | 14.2 | 2.59 / 1.74 s | 2.43 s |
| 2 | 17 / 0 | 11.9 / 13.5 | 0.17 | 25 | 12.9 | 3.24 / 1.68 s | 2.47 s |
| 4 | 26 / 0 | 14.0 / 22.0 | 0.25 | 39 | 11.1 | 3.15 / 1.66 s | 2.47 s |
| 8 | 37 / 0 | 21.3 / 25.9 | 0.36 | 55 | 7.3 | 3.73 / 1.71 s | 2.80 s |
| 12 | 47 / 0 | 24.2 / 35.5 | 0.42 | 62 | 6.0 | 3.70 / 1.77 s | 2.59 s |
| 16 | 48 / 0 | 35.2 / 54.9 | 0.38 | 58 | 4.3 | 3.24 / 1.85 s | 2.47 s |

**Without ASR (`base`):** C = 1: 19 / 0 ok, p50 4.1 s, p95 4.5 s (39 tok/s per request). C = 8: 62 / 0 ok, p50 9.7 s, p95 14.5 s, **0.83 req/s**.

ASR side of `lmsx1`: 32 sessions × 1008 s. **25 were lost when STT was OOMKilled** at its 4 Gi limit at the end of the run (caveat #70); recovery then failed at boot (caveat #71). That is an STT finding, unrelated to LM Studio, and the runs after it used shorter sessions.

### 4.2 Pod-restart failover (`lmsfo2`, C = 8, t = 0 at `kubectl delete pod`)
| t (20 s buckets) | outcome |
|---|---|
| −60 … 0 s | 19 ok |
| 0 … +20 s | 7 ok (in flight, drained), 3 × 502 |
| +20 … +100 s | 502 (`TEXT service unavailable`, connection refused) and 503 `POOL_UNHEALTHY` |
| +118 s | first success (new pod Ready, cold start ~99 s) |
| +120 … +226 s | **3–4 ok per 20 s** (normal ≈ 9) mixed with 503 `POOL_UNHEALTHY` |
| ≥ +240 s | 8–10 ok per 20 s: fully recovered |

- **Per hope-text replica** (from their logs):
  - `m5zkp`: health-check failures +22 … +103 s, errors stop at +115 s, serving from +129 s.
  - `pw755`: health-check failures +14 … +99 s, yet `503 POOL_UNHEALTHY` until **+226 s**.
- **Why:** the pool-health record (`PoolHealthTracker`, per process) is written only by `GET /api/v1/health` (`apps/text/src/text/api/endpoints/health.py:137`). `/generate` refuses while the last record says unhealthy (`services/pool_router.py:42`). A replica's "down" mark clears only when a `/health` call happens to reach that replica.
- **ASR during the LM Studio failover:** 32 / 32 sessions, 0 lost, EOU→final p50 / p95 1.1 / 2.3 s (`lmsfo`). No impact.

## 5. Raw data
`LMS-raw/`:
- `lmsx1/` (c*.jsonl, steps.txt), `lmsfo/`, `lmsfo2/` (fo.jsonl, steps.txt), `base/`;
- the ASR halves `lmsx1-asr/`, `lmsfo-asr/`, `lmsfo2-asr/`, in `e1-run.sh` format with `resources/`.

Scripts are in the deployment repo `w7/`: `lms-x1-run.sh` (sha f4edae4070ba), `lms-textload.sh` (sha fd40b832).

## 6. Observations
1. **The knee is LM Studio's parallel setting, not the GPU.** Throughput stops growing between 8 and 12 concurrent requests. Above that, requests queue: C = 16 has the same req/s and twice the latency.
2. **Time-slicing is a zero-sum split of one GPU.** LM Studio at load roughly doubles vLLM gpu0's p95, while gpu1 on its own GPU is unaffected. STT's overall decode p95 hardly moves at 32 streams, because gpu1 and the queue absorb it. Near the ASR knee (64 streams) this would cost ASR capacity.
3. **The text tier has no failover target with ×1.** It is down for the full cold start (~100–120 s). hope-text fails fast with `503 POOL_UNHEALTHY` rather than queueing into a dead engine, which is good, but recovery depends on a per-replica health record (#72).
4. **In-flight requests survive a graceful pod delete** (7/8, preStop 10 s). The one 502 was a request that reached the pod just as it stopped.

## 7. Caveats
- One run per condition. TTS-free invented prompts, 160-token answers. Real clinical generations are longer, so tok/s per request is the more portable number.
- The `lmsx1` failover phase and most of `lmsfo` are invalid (driver hot loop against the tenant throttle). Only `lmsfo2` is used for §4.2.
- STT memory and OOM (#70) affected the `lmsx1` ASR side, not the text measurements.
- Resources: captured for all ASR halves (`*/resources/`). VM 200 NOT CAPTURED (stopped, GPUs lent). lab-gpu-1 GPU util averaged 69–99 %, VRAM 13.4 GB, power up to 69 W.

## 8. Recommendation, decisions, state
- **Guide (LM Studio tier):**
  - one instance serves ≤8 concurrent generations, ~0.8 req/s alone or ~0.4 req/s when time-sliced with ASR;
  - a restart costs ~2 min of text downtime (no fallback model) and up to ~4 min to full capacity;
  - give LM Studio its own GPU when text load matters, or keep the time-sliced layout for light use.
- **Fix (prod, caveat #72):** hope-text should refresh pool health on its own schedule in every replica (a background probe every few seconds), or re-check on a POOL_UNHEALTHY refusal, instead of depending on `/health` traffic reaching each replica.
- **State:** LM Studio ×1 running on lab-gpu-1 (ready for the next experiments or to scale back to 0). vLLM ×2 Ready. lab-gpu-1 disk 84 %. STT restarted once (#70).

## Resources (OD-W7-17)
| run | lab-gpu-1 GPU util avg/max % | VRAM MiB (gpu-1) | GPU power avg/max W | LM Studio CPU avg/p95 cores | vLLM gpu0 / gpu1 CPU p95 | STT CPU avg/p95 | STT working set GiB max |
|---|---|---|---|---|---|---|---|
| lmsx1 (+ASR) | 69 / 100 | 13 395 | 51 / 69 | 1.02 / 1.25 and 0.57 / 1.81 (two pods, restart) | 0.77 / 0.76 | 0.75 / 0.86 | 3.48 (OOM at 4 Gi, #70) |
| lmsfo2 (+ASR) | 99 / 100 | 13 405 | 68 / 69 | 1.15 / 2.18 and 0.48 / 1.22 | 0.76 / 0.78 | 0.78 / 0.86 | 1.69 |

The full tables are in `LMS-raw/<run>-asr/resources/table.md`.

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/lms/README.md`.
- Entry script (pve-node1): `/root/lms-x1-run.sh <run> [ASR_N=32]` (env `STEPS STEP_S FO_C FO_S FO_AT`); text driver `lms-textload.sh <out.jsonl> <concurrency> <duration-s> [max-tokens]` on lab-srv-1.
- ASR half: `w7/e1/e1-run.sh`. Raw data: `LMS-raw/`.
