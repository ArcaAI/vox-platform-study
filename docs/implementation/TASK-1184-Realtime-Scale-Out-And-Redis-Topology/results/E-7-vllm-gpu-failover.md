# E-7 (GPU) and OD-W7-23: vLLM ASR failover under real-ASR load (lab, 2026-11-21)

> **2026-11-25, E-7 CPU half on sha-6dee185f: §12. PASS.** A CPU node (lab-cpu-4: gateway #2, STT #2, tts #1, qdrant-0, mlflow) is powered off under 48 live sessions. All 24 sessions on it resume on the first attempt, 0 acked frames lost, 0 duplicate finals. Resume p50 / p95 / max 14.6 / 22.0 / 31.2 s. **Engine: SYNTHETIC ASR** (`STT_SYNTHETIC_ASR`, the lab default restored after E-9; vLLM 0 requests). The STT→vLLM path under node loss is not covered by this run (§12.6).

> **2026-11-22 on build 1760 (W8 D3b): §11.** 12 finals lost, all ConnectTimeout after 5 connects inside the stale-endpoint window; 9/9 ReadTimeout retries recovered; 0 WriteTimeout occurred (D3b path not exercised). Acceptance met.
> **2026-11-22 on build 1757 (W8 D3): §10.** 14 finals lost (11 ConnectTimeout after 5 connects: the coin flip; 3 WriteTimeout, not retried by D3); ReadTimeout fixed.
> **2026-11-22 repeat on build 1756 (W8 D2): §9.** 53 finals still lost on a GPU node loss (38 ConnectTimeout after three attempts, 15 ReadTimeout in flight); EOU→final p95 55 → 26 s.

## 1. Summary
- **A vLLM pod that is killed is a non-event. A GPU node that disappears loses speech.** Both runs used 48 real-ASR streams, below the E-1 knee, and lost no sessions.
- **Pod kill** (`kubectl delete pod` of `hope-vllm-asr-gpu0` at +90 s):
  - **0 failed inferences** and no STT errors or retries.
  - EOU→final p50/p95 2.0 / 4.1 s for the whole run (E-1 at 32–64 streams: 1.0–1.7 / 2.1–2.7 s).
  - The dead endpoint goes not-ready within 6 s. The replacement is Ready **96 s** after the kill (about 85 s of model load, gated by the startup probe).
  - During the outage gpu1 carries everything: 10.8 requests/s, against 18.4/s for two pods. STT decode p95 rises to 4.9 s.
  - After recovery the spread is 1308 / 1215 requests (+7 %, inside ±20 %).
- **GPU node loss** (`qm stop` lab-gpu-1 at +90 s, `qm start` 60 s later):
  - **64 utterances dropped:** 55 ConnectTimeout and 9 ReadTimeout from the STT vLLM client, between +29 and +68 s.
  - EOU→final p50/p95 **26 / 55 s** for the run.
  - Kubernetes kept the dead pod's endpoint `ready:true` for **48 s** (node-monitor grace). New connections went to a dead IP and waited out the 30 s timeout, and there is **no retry and no fallback engine** (agent `fallbacks: []`). `session_manager.py:4637` then drops the utterance.
  - gpu0 was back and Ready at **+165 s** (105 s after `qm start`). The pod restarted in place with a new IP; the virtiofs share remounted.
- **Fix (prod-relevant, caveat #67):** in the STT vLLM client:
  - a short connect timeout (about 2 s) separate from the 30 s read timeout;
  - one retry of a failed final on a new connection, which kube-proxy routes to a live pod;
  - optionally a passive outlier check.
  - Agent fallback (`fallbacks`) is the second line of defence.
  - Faster node failure detection (`node-monitor-grace-period`) only narrows the window.

## 2. Setup
As in E-1 (`E-1-real-asr-vllm.md` §2): STT ×1 on the real engine, vLLM `hope-vllm-asr-gpu0` on lab-gpu-1 and `-gpu1` on lab-gpu-2 behind one Service, one gateway pod, LM Studio at 0, TTS speech. The STT→vLLM client used `timeout_s 30`, `max_concurrent 32` (per process), `reserved_for_finals 0` (log `stt.vllm.model_bound`).

## 3. Method
`w7/e1-failover.sh <run> 48 300 90` runs 48 streams for 300 s, with the failure at load-start+90 s:
- `e1-fo-pod`: `MODE=pod TARGET=gpu0`, i.e. `kubectl delete pod -l app=hope-vllm-asr-gpu0 --wait=false`.
- `e7-gpu-vm`: `MODE=vm VMID=624 DOWN_S=60`, i.e. `qm stop 624`, then `qm start 624` 60 s later. VMID 624 is in the approved lab range.

Instrumentation:
- **Watcher on lab-srv-2:** endpoints of Service `hope-vllm-asr` every 5 s. It runs off lab-srv-1 because of #58.
- **Per-pod vLLM request counts and p95** in three windows: before the failure, failure → both endpoints ready, ready → end.
- **STT log** for the run window, kept as `stt-<run>.log.gz`.
- Driver report, etcd, local-lvm, resources (after the window).
- Gates passed for both runs: quiet host, and local-lvm 86.1 % < 88 % (gate added by caveat #64).

## 4. Results

| | pod kill (`e1-fo-pod`) | GPU node loss (`e7-gpu-vm`) |
|---|---|---|
| sessions started / lost / aborted | 48 / 0 / 0 | 48 / 0 / 0 |
| EOU→final p50 / p95 (whole run) | 2.0 / 4.1 s | **26.4 / 55.4 s** |
| end of audio → last final p50 / p95 | 0.62 / 1.69 s | 0.89 / 6.05 s |
| STT inference failures (utterances dropped) | **0** | **64** (55 ConnectTimeout, 9 ReadTimeout; 15:04:50–15:05:29 UTC) |
| dead endpoint still `ready:true` after failure | ≤ 6 s | **48 s** |
| replacement Ready after failure | 96 s | 165 s (105 s after `qm start`) |
| vLLM requests before (90 s): gpu0 / gpu1 | 854 / 800 | 847 / 800 |
| during outage: gpu1 alone | 1038 in 96 s (10.8/s), p95 4.8 s | (outage longer than the watcher's estimate, see §7) |
| after recovery: gpu0 / gpu1 | 1308 / 1215 in 137 s (+7 %) | 672 / 2034 in 228 s (gpu0 back for the last ~63 s only) |
| STT decode p95: before / outage / after | 2.46 / 4.86 / 2.89 s | 2.44 / – / 4.87 s |
| truncation flags | 0 | 0 |

**Endpoint timeline, GPU node loss** (t = 0 at `qm stop`, 15:04:21 UTC):

| t | endpoints |
|---|---|
| −89 s | 10.42.9.20 ready, 10.42.4.26 ready |
| +48 s | 10.42.4.26 → not ready |
| +101 s | 10.42.4.26 removed |
| +107 s | 10.42.4.27 (same pod, new sandbox) not ready |
| +165 s | 10.42.4.27 ready |

## 5. Raw data
- `E-7-raw/e1-fo-pod/` and `E-7-raw/e7-gpu-vm/`: `events.log`, `watch.txt`, `driver.txt`, `report.json`, `prom.txt` (windows), `stt-<run>.log.gz`, `etcd.txt`, `local-lvm.txt`, `resources/`.
- Script: deployment repo `w7/e1-failover.sh` (sha 8b2361393047, deployment commit 09af1c0).

## 6. Observations
1. **A graceful pod deletion is handled correctly by the platform.** SIGTERM marks the endpoint not-ready at once. In-flight requests complete, new ones go to the surviving pod, and nothing reaches the client. The startup probe keeps the replacement out of the Service until its pin is resident, so no request ever lands on a pod that is still loading.
2. **A hard node loss is not handled.** For about 48 s the Service still routes new connections to the dead pod IP. The STT vLLM client gives each request one attempt with a 30 s timeout (ConnectTimeout has no separate, shorter budget) and no retry. With no fallback engine on the agent (`fallbacks: []`), `EngineSwitchController` cannot switch, so `session_manager.py:4637` logs `Background inference failed` and **drops the utterance**. The session continues, but that speech is missing from the transcript. A 30 s stall per failed request also delays every later final of that session, which explains the 26 / 55 s EOU→final.
3. **One GPU serves 48 streams, slowly.** During the pod outage gpu1 alone did 10.8 requests/s (GPU avg 91 %), with STT decode p95 4.9 s. That is enough to keep 48 sessions alive, with finals arriving late. Size N+1: two GPUs carry ~64 streams with margin, one GPU carries ~30.
4. **Spread after recovery** is within ±20 % (+7 %) as soon as both endpoints are ready. No session stickiness had to drain.

## 7. Caveats
- **The `recovery_s` printed by the script for the VM case (6 s) is wrong.** The script counts two ready endpoints, and the dead one stayed `ready:true` for 48 s. §4 uses the watcher timeline. Fixed in deployment `w7/e1-failover.sh` (back = two ready endpoints after a not-ready sample); replayed on both runs it gives 6 s / 96 s and 48 s / 165 s, matching §4.
- **One run per failure mode,** at one load (48 streams). The 64 drops depend on how many requests were in flight or started during the 48 s window.
- **SILO was full during both runs** (caveat #65): STT's recording uploads failed in both, as in E-1. They are freed now.
- **The `pods=` column of the watcher is empty** (an awk quoting bug); the endpoints column carries the timeline.
- **Resources NOT CAPTURED:** VM 200 (8 series), which is stopped while its GPUs are lent. Everything else was captured.

## 8. Recommendation, decisions, state
- **Guide (OD-W7-23, vLLM ASR tier: failover):**
  - pod failure: covered;
  - node failure: needs the STT client fix below;
  - capacity: N+1 GPUs (one GPU ≈ 30 streams at degraded latency).
- **Fix for the STT vLLM client (`apps/stt`, prod):**
  1. `httpx.Timeout(connect≈2 s, read=timeout_s)`.
  2. One retry of a failed **final** on a fresh connection, without counting it as an engine failure until the retry also fails.
  3. Then the agent fallback chain.
  - This is caveat #67, proposed to the orchestrator as a W-lane item; the platform agent seed may also want a fallback.
- **State:** lab-gpu-1 back (Ready, vLLM gpu0 1/1, 5150 MiB, virtiofs mounted). HPA 1–3. SILO test recordings deleted (owner-approved).

## Resources (OD-W7-17)
Prometheus every 15 s. The full tables are in `E-7-raw/<run>/resources/table.md`.

| run | GPU util avg/max % (gpu-1, gpu-2) | GPU mem MiB | GPU power avg/max W (gpu-1, gpu-2) | STT CPU avg/p95 cores | vLLM CPU p95 (gpu0 / gpu1) | gateway CPU p95 | Redis CPU p95 | lab-cpu-2 CPU p95 % |
|---|---|---|---|---|---|---|---|---|
| e1-fo-pod | 59/100, 91/100 | 5061 | 45/70, 64/70 | 0.84/0.96 | 1.02 → 1.18 (new pod) / 1.01 | 0.31 | 0.23 | 16.6 |
| e7-gpu-vm | 46/100, 77/100 | 5149 / 5061 | 40/64, 58/70 | 0.80/0.94 | 0.96 / 0.86 | 0.33 | 0.24 | 16.9 |

Disk and memory: no node wrote more than 8 MB/s. STT working set rose to 3.26 GiB, against 1.64 GiB in E-1 n64; that is recorded, not explained. Hypervisor rrd was captured for every lab VM.

## 9. E-7 repeat on build 1756 (W8 D2: 2 s connect timeout, one free connect retry), 2026-11-22

### 9.0 Summary
- **Still not 0. 53 final utterances were lost (64 before D2)**: 38 ConnectTimeout after all three attempts hit the dead pod, and 15 ReadTimeout on requests in flight at the stop. Sessions lost 0.
- **EOU→final p50 / p95 3.0 / 25.9 s** (26.4 / 55.4 s before D2); end of audio → last final p95 1.7 s (6.0 s).
- **All 53 are finals.** `Background inference failed` comes from the utterance queue (`session_manager.py:5629` in 1756), which carries finals only; no result is recorded, so each is a missing transcript segment.
- **The failures sit exactly in the window where the dead endpoint is still `ready:true`** (+9.4 s to +46.2 s; endpoint not-ready at +39..45 s). After that: 0 failures, although connect retries continued (all recovered).
- **The connect-failure rate fits kube-proxy's random pick.** Each attempt is a new connection to the ClusterIP, and kube-proxy picks one of two endpoints at random, so all three attempts land on the dead pod with p = 1/8. Measured: 13.1 % of finals in the window failed (50 of 383; 9 % from ConnectTimeout alone).

### 9.1 Setup
| Item | Value |
|---|---|
| Build | 1756 `sha-19ddcb0e` (contains D2 `80fbdc93b`: `_CONNECT_TIMEOUT_S = 2.0`, one free connect retry, then the agent's live retry budget). stt-worker at 1755, not exercised |
| STT → vLLM client | `base_url http://hope-vllm-asr:8867/v1` (ClusterIP), `timeout_s 30` (read), connect 2 s, `max_concurrent 32` (connection, fleet-wide), `reserved_for_finals 0`. Agent live retry budget: max 1 retry. The budget is not logged; it is below 30.5 s, since no ReadTimeout was retried |
| Topology | STT ×1 (HPA pinned 1/1) on lab-cpu-2; vLLM gpu0 on lab-gpu-1 (VM 624), gpu1 on lab-gpu-2 behind Service `hope-vllm-asr`; LM Studio 0; agent `fallbacks: []` |
| Load | N=48, 300 s, stagger 450 ms, `lab-realtime-transcription-vllm`, `speech/` (8 files), driver `/opt/loadgen` sweep |
| Failure | `qm stop 624` at load-start+90 s, `qm start` 60 s later |
| Valkey | 45 MB at start (no key deletion, `E1_CLEAN=0`), `latency-monitor-threshold` 10 ms |
| Scripts | deployment `w7/e7r-chain.sh` sha256 `5b524516…7f87607`, `w7/e1-failover.sh` sha256 `7a889410…7314816` (deployment `ca44a5f`); analysis `E-7-raw/e7r-gpu-vm-b1756/an.py`, `phases.py` |
| Host | local-lvm 86.46 % before (gate 88 %), 86.45 % after |

### 9.2 Method and timeline (UTC; t = 0 at `qm stop`, 10:50:44)
| t | Event |
|---|---|
| −90 s | load start, 10:49:14 |
| 0 | `qm stop 624` |
| +9.4 s | first `Background inference failed` (ConnectTimeout) |
| +29.0..+31.1 s | the 15 ReadTimeouts. Requests started between −1.0 and +1.1 s, i.e. in flight on the VM at the stop or sent on an existing keep-alive connection to it |
| +39..+45 s | endpoint 10.42.4.59 `ready:true` → `false` (watcher samples +39 true, +45 false; `NodeNotReady` event 10:51:28 = +44 s) |
| +46.2 s | last failure. Its chain started before the endpoint left the slice |
| +62 s | `qm start 624` (started +78 s) |
| +96 s | kubelet `NodeReady` 10:52:20; pod sandbox recreated |
| +101 s | 10.42.4.59 removed from the slice |
| +106 s | 10.42.4.61 (same pod, new sandbox) added, not ready (startup probe 503 until model load) |
| +163 s | 10.42.4.61 ready (recovery 163 s; 165 s before D2) |
| +234 s | load end |

After the run, the script counted STT log events, checked lab-gpu-1 with `nvidia-smi`, and checked that vLLM gpu0 was Ready.

### 9.3 Raw data
- `E-7-raw/e7r-gpu-vm-b1756/`: `events.log`, `watch.txt` (EndpointSlice every 5 s), `driver.txt`, `report.json`, `prom.txt` (per-pod windows), `stt-counts.txt`, `latency-latest.txt`, `etcd.txt`, `local-lvm.txt`, `resources/`.
- STT log `stt-e7r-gpu-vm.log.gz`, also on lab-srv-1 `/root/w8-logs/e7r-gpu-vm/` and lab-srv-2 `/root/stt-fo-e7r-gpu-vm.log.gz`.
- `failure-breakdown.txt` (`an.py`) and `phases.txt` (`phases.py`).

### 9.4 Metrics
**Failures (all finals)**

| Cause | n | Attempts before failing |
|---|---|---|
| ConnectTimeout: the connect retry and the budget retry also hit the dead pod | 38 | 3 connects of 2 s each (+0.5 s backoff), about 6.5 s. Every chain shows ≥ 1 `stt.vllm.connect_retry` and ≥ 1 `stt.vllm.retry` |
| ReadTimeout: in flight at the stop | 15 | 1 (30 s read, budget exhausted, no retry) |
| Other (ConnectError, 5xx) | 0 | |
| `stt.vllm.retry_budget_exhausted` | 0 | the transport path does not log it |

**Per 10 s after the stop:**

| Window | ConnectTimeout failures | ReadTimeout failures |
|---|---|---|
| +0..10 | 1 | 0 |
| +10..20 | 5 | 0 |
| +20..30 | 12 | 6 |
| +30..40 | 11 | 9 |
| +40..50 | 9 | 0 |

**Retry events:**
- `stt.vllm.connect_retry` 228: 207 in +0..+50 s, 14 in +50..+80 s, 7 at +130..+140 s (6 ConnectTimeout, 1 ConnectError).
- `stt.vllm.retry` 97 (attempt 1 only, all ConnectTimeout).
- Only the failure chains' retries can be tied to finals. The rest, all recovered, are finals or partials; the event carries no decode kind (NOT CAPTURED).

**STT final decodes per phase** (`inference_ms`, which excludes queue wait):

| Phase | Finals ok | Failed | inference_ms p50 / p95 / p99 |
|---|---|---|---|
| before the stop | 892 | 0 | 1.6 / 2.5 / 2.8 s |
| stop → endpoint not-ready (+45 s) | 333 | 50 (13.1 %) | 1.7 / 5.8 / 6.7 s |
| one GPU (+45 → +163 s) | 1304 | 3 (0.2 %) | 4.2 / 5.0 / 7.2 s |
| after recovery | 825 | 0 | 1.8 / 3.0 / 3.7 s |

**Driver:**
- Sessions 48 started, 0 lost, 0 aborted; close 1000 ×48; finals 3354.
- EOU→final p50 / p95 / max 3.0 / 25.9 / 36.6 s (whole run). Partial latency p95 1.8 s. Connect p95 15 ms.
- **EOU→final inside the failure window: NOT CAPTURED.** The driver keeps per-session aggregates only. The STT `inference_ms` per phase above is the proxy.
- **Dropped utterances in the driver: NOT CAPTURED directly** (no reference utterance list).
  - Cross-check: all 37 sessions with an STT failure are in the driver report.
  - Final counts per audio group fall short of the group maximum by 72 in total. The no-fault spread is ±1–3 per session (E-1 n32/n64), so this is consistent with ≥ 53 lost finals.
  - Within each group the sessions with more failures have fewer finals (group 0: 3 failures → 61 against 63–64).

**vLLM per pod** (`prom.txt`):

| Window | gpu0 requests | gpu1 requests | p95 gpu0 / gpu1 |
|---|---|---|---|
| before (90 s) | 857 | 810 | 2.24 / 2.37 s |
| outage (163 s) | — | 1690 (10.4/s) | — / 4.80 s |
| after (71 s) | 682 | 648 | 2.23 / 3.88 s |

STT inference p95 (Prometheus) 2.45 / 5.67 / 3.80 s.

**Redis:** LATENCY LATEST max: command 46 ms, aof-write 35 ms, fork 30 ms, fast-command 49 ms. Untouched by the GPU loss.

**Host and GPU:**
- etcd WAL fsync p99 14 ms, no leader changes.
- STT CPU p95 1.02 cores, working set 2.28 GiB.
- lab-gpu-2 util avg 89 %, **temperature max 92 °C**. lab-gpu-1 84 °C.
- After the run: lab-gpu-1 back, `nvidia-smi` RTX 2000 Ada, 595.91.07, 5150 MiB; vLLM gpu0 1/1; node Ready.

### 9.5 Results against acceptance
| Check | Result |
|---|---|
| 0 dropped utterances on a GPU node loss | **Fail**: 53 finals (64 before D2) |
| Sessions survive | Pass: 48 / 0 lost |
| Failures limited to the stale-endpoint window | Yes: +9.4..+46.2 s; 3 of 53 after +45 s, in chains started before |
| GPU node and vLLM back | Pass: Ready at +163 s |

### 9.6 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E7r-1 | D2 removes most of the stall (EOU→final p95 55 → 26 s, failure window +29..68 → +9..46 s) but not the loss: 38 finals fail all three connects | each retry is a fresh ClusterIP connection; kube-proxy picks the dead endpoint with p = ½ until it leaves the slice (+39..45 s), so p(fail) = 1/8 per final that needs a new connection (measured in the window: 9 % of finals from ConnectTimeout, 13.1 % with ReadTimeout) | blind retries through a ClusterIP do not avoid a dead endpoint; the client needs endpoint awareness (or many cheap attempts) |
| F-E7r-2 | 15 finals in flight at the stop wait the full 30 s read timeout and are not retried | read timeout 30 s ≫ decode p99 2.8 s; the live retry budget is spent by then | the read timeout for a final should follow its expected decode time, with the retry still inside the budget |
| F-E7r-3 | the dead endpoint stays `ready:true` 39–45 s after a hard node loss (48 s before) | node-monitor grace period (k3s default) | node-failure detection bounds the exposure window; tuning it only narrows the window |
| F-E7r-4 | connect timeouts also occur at +50..80 s and +130..140 s, after the endpoint is out of the slice; all recovered by the free retry | not explained (kube-proxy sync lag or the node rejoining is plausible; not measured) | — |

### 9.7 Caveats
- One run, at one load (48 streams), STT ×1. With STT ×2 or more pooled connections the in-flight count at the stop changes.
- The retry budget value is not logged; "max 1 retry, < 30.5 s" is inferred from the events.
- The chain's own log save failed (`$P` had a trailing space, `ambiguous redirect`). The STT log was saved afterwards from the same pod (no restart, `--since-time 10:46`), and `e1-failover.sh` had kept a copy on lab-srv-2. Fixed in deployment `w7/e7r-chain.sh` (`4c44d78`).
- VM 200 resources NOT CAPTURED (its GPUs are lent to the lab).

### 9.8 Implication for the guide
- GPU node loss is still a transcript-loss event on 1756: about 1 in 8 finals during the ~45 s stale-endpoint window, plus every final in flight.
- Options for the fix, for the orchestrator to choose:
  - **(a) client-side endpoint selection** over a headless Service, ejecting an IP on a connect failure. This removes the ConnectTimeout class.
  - **(b) more and shorter connect attempts.** In-cluster RTT is < 1 ms, so a 0.3–0.5 s connect with 4–5 attempts gives p(fail) ≤ 1/32 within the same 2 s.
  - **(c) a per-final read timeout derived from audio length**, with the retry kept inside the budget. This covers the in-flight class.
  - **(d) an agent fallback engine** as the second line.
  - Tuning node-monitor grace only narrows the window.
- Capacity: one GPU at the fleet cap of 32 runs at decode p50 4.2 s for 48 streams, and the backlog explains most of the 25.9 s EOU→final p95. N+1 sizing (one GPU ≈ 30 streams) stands.

## 10. E-7 on build 1757 (W8 D3, OD-W7-33), 2026-11-22 13:00–13:10 UTC

### 10.0 Summary
- **14 finals lost (53 on 1756, 64 before D2), above the predicted band of 0–9.** All 14 fall inside the stale-endpoint window (+12.2..+51.0 s; endpoint not-ready at +55 s). Sessions lost 0. Orchestrator verdict: the ConnectTimeout class works as designed (expected ≈ 11–16 at 5 attempts); WriteTimeout is taken as D3b (same single free retry as ReadTimeout), with a short E-7 repeat after E-18; endpoint-aware selection stays the follow-up (hub `task-1184-fu-vllm-endpoint-aware-client`).
- **11 ConnectTimeout: the coin flip, but with 5 attempts, not 6.** Every chain is `cr1 cr2 cr3 cr4 FAIL`, about 2 s apart.
  - **No budget retry ran in the whole run** (`stt.vllm.retry` 0). The governed live budget `inference.retry.live` (maxRetries 1, totalBudgetMs 8000, per the orchestrator's code read) is exceeded by 5 connects × 2 s = 10 s, so the budget retry can never follow the free connects. By design: the client does not overrun the budget (fix (b) rejected). So p(fail) = 1/32 per final that needs new connections, not the 1/64 predicted.
  - Recomputed for this run (465 finals in a 55 s window, ~73 % needing a fresh connection): ≈ 11 expected, 11 observed.
- **3 WriteTimeout, not retried: a D3 gap.** These are in-flight uploads on pooled connections to the dead pod (+31.0..+31.2 s), the same class as ReadTimeout. D3 retries ReadTimeout only.
- **ReadTimeout fixed:** 0 ReadTimeout failures (15 on 1756). 7 `read_timeout_retry`: 6 recovered (final after 30.6–36.1 s), 1 failed after its 4 free connects also timed out.
- EOU→final p50 / p95 5.0 / 35.2 s (1756: 3.0 / 25.9 s); recovery 210 s (163 s); dead endpoint `ready:true` 50–55 s (39–45 s).

### 10.1 Setup
As §9.1, except:
- **Build 1757 `sha-625f77eb`** (cicd `625f77ebb`): D3 = up to `MAX_CONNECT_RETRIES` 4 free connect retries per request (counter shared across the request), plus one free ReadTimeout retry for finals, plus the SDK seq dedup.
- Deployed by `w7/deploy-build.sh sha-625f77eb` at 12:53–12:58 UTC. Every running imageID matches the registry digest, stt-worker included (`0ddabf09…`, 1755 pin dropped). Pinned in deployment `cd79261`.
- Scripts: `w7/e7r-chain.sh` sha256 `a6a5307f…d3ee` (deployment `32e05ed`: `read_timeout_retry` and retry=N counts); `w7/e1-failover.sh` unchanged.
- Host: local-lvm 87.29 % after the deploy. `w7/lvmguard.sh` fstrimmed to 86.39 % at 12:59, before the run; 86.34 % at the start gate.
- Valkey 21 MB at the start.

### 10.2 Method and timeline (t = 0 at `qm stop 624`, 13:02:58 UTC)
| t | Event |
|---|---|
| −90 s | load start 13:01:28 (48 × 300 s, STT ×1) |
| 0 | `qm stop 624` |
| +4.2 s | first connect retry chain that fails (`cr1`) |
| +12.2 s | first failure (ConnectTimeout) |
| +28.6..+31.2 s | 7 `read_timeout_retry`, 3 WriteTimeout failures |
| +51.0 s | last failure |
| +50..+55 s | 10.42.4.69 `ready:true` → `false` (samples +50 true, +55 false) |
| +62 s | `qm start 624` (started +80 s) |
| +101 s | old IP removed; +137 s new IP 10.42.4.81 not ready |
| +210 s | 10.42.4.81 ready |
| +236 s | load end |

### 10.3 Raw data
- `E-7-raw/e7d3-gpu-vm-b1757/`: `events.log`, `watch.txt`, `driver.txt`, `report.json`, `prom.txt`, `stt-counts.txt`, `latency-latest.txt`, `etcd.txt`, `local-lvm.txt`, `resources/`, `stt-e7d3-gpu-vm.log.gz` (also lab-srv-1 `/root/w8-logs/e7d3-gpu-vm/`).
- Analysis: `chains.txt` (each failure's retry chain), `d3-breakdown.txt` (`an_d3.py`), `phases.txt` (`phases.py`).

### 10.4 Metrics
**Failures (all finals):**

| Cause | n | Chain |
|---|---|---|
| ConnectTimeout after 4 free connect retries | 11 | `cr1..cr4` at ~2 s intervals, then fail; no budget retry |
| ConnectTimeout after a ReadTimeout retry | (1 of the 11) | `RTR@+28.6 cr1..cr4 FAIL@+39.5` |
| WriteTimeout (in flight, never retried) | 3 | fail at +31.0..+31.2 s, no retry events |
| ReadTimeout | 0 | |

**Connect retries:**
- Events by `retry=N`: 347 / 124 / 54 / 32. That is 347 chains (finals and partials), 124 reached retry 2, 54 retry 3, 32 retry 4.
- Per-step continuation 0.36 / 0.44 / 0.59 against ½ for independent new connections. The first step is below ½, plausibly because a retry can take an idle pooled connection to the live pod (not measured); the deeper steps are ≈ ½.
- 32 chains at retry 4 × ½ ≈ 16 expected to fail. 11 of them are finals; partial failures are not logged.
- ConnectError 8, all recovered.

**Finals per phase** (STT `inference_ms`):

| Phase | ok | failed | p50 / p95 / p99 |
|---|---|---|---|
| before the stop | 874 | 0 | 1.8 / 3.0 / 6.4 s |
| stop → not-ready (+55 s) | 465 | 14 (2.9 %) | 2.0 / 9.2 / 30.6 s |
| one GPU (+55 → +210 s) | 1727 | 0 | 4.1 / 6.0 / 7.5 s |
| after recovery | 324 | 0 | 1.3 / 3.3 / 3.7 s |

**Driver:** 48 / 0 lost; finals 3390; EOU→final p50 / p95 / max 5.0 / 35.2 / 53.0 s; end of audio → last final p95 8.4 s. Windowed EOU→final: NOT CAPTURED (per-session aggregates only).

**vLLM:**

| Window | Requests gpu0 / gpu1 | p95 |
|---|---|---|
| before (90 s) | 680 / 681 | 2.26 / 2.28 s |
| outage | — / 2199 | gpu1 4.75 s |
| after | 213 / 267 | 1.56 / 4.49 s |

**Valkey** (LATENCY max, all since the latency monitor started):
- command 49 ms; fork 30 ms.
- aof-write max **397 ms**. By `LATENCY HISTORY`, the stalls ≥ 100 ms were at 12:56:09 (155 ms) and 12:57:08 (397 ms), i.e. during the deploy's image prune and fstrim, **before the run**. None in the run window.

**GPU:** lab-gpu-2 util avg 86 %, temperature max 91 °C. After the run: lab-gpu-1 back (`nvidia-smi` 5150 MiB), vLLM gpu0 1/1, node Ready.

### 10.5 Results against the orchestrator's acceptance
| Check | Result |
|---|---|
| ReadTimeout failures ≈ 0 | **Pass**: 0 (6 of 7 retries recovered; 1 failed at connect) |
| ConnectTimeout within the predicted band (≈ 4, 0–9), retry=N consistent with p = ½ | **Out of band: 11.** The prediction assumed a budget retry that never runs. With 5 attempts it is ≈ 11, and the deeper retry steps are ≈ ½ |
| Failures confined to the stale-endpoint window | **Pass**: +12.2..+51.0 s, window +55 s |
| New | 3 WriteTimeout, not covered by D3 |

### 10.6 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E7d3-1 | 11 finals fail after 5 connects | the free connects use up the live budget (2 s each), so no budget retry follows; through a ClusterIP each connect picks the dead pod with p ≈ ½ | blind retries leave ~1/32 per exposed final; only endpoint awareness (skip the IP after a connect timeout) reaches 0 |
| F-E7d3-2 | 3 in-flight finals fail with WriteTimeout, never retried | D3's free retry covers ReadTimeout only; an upload on a pooled connection to a dead pod times out on write | treat every in-flight transport timeout (read **and** write) of a final as retryable |
| F-E7d3-3 | ReadTimeout class fixed (15 → 0) | D3 read-timeout retry | — |

### 10.7 Caveats
- One run. The window was 55 s here and 45 s on 1756 (node-monitor timing), so the exposure differs: 479 against 383 finals.
- Partial-decode failures are not logged, so the chain statistics mix finals and partials.
- "A pooled live connection lowers the first-step rate" is a hypothesis.
- The deploy-time AOF stalls (397 ms) happened before the run; local-lvm was 87.3 % after the deploy.

### 10.8 Implication for the guide
D3 closes the ReadTimeout class and cuts the loss on a GPU node failure from 53 to 14. The residual is the ClusterIP coin flip (≈ 1/32 per exposed final) plus the uncovered WriteTimeout.

Options:
- **(a)** retry WriteTimeout like ReadTimeout;
- **(b)** keep one budgeted retry after the free connects;
- **(c)** endpoint-aware selection, which reaches 0.

The owner accepted a ~3 % residual of exposed finals: here 2.9 % of the window's finals.

## 11. E-7 D3b repeat on build 1760 (cicd c1a0c3b07), 2026-11-22 17:51–18:02 UTC

### 11.0 Summary
- **12 finals lost (14 on 1757, 53 on 1756, 64 before D2): all ConnectTimeout after 5 connects, all inside the stale-endpoint window.** Sessions lost 0 of 48.
- **0 ReadTimeout or WriteTimeout finals left unrecovered.** 9 `read_timeout_retry` (all `transport_error: ReadTimeout`), 9 recovered (final 30.8–35.7 s after the original request).
- **WriteTimeout: 0 occurrences in the whole STT log, so D3b's new retry path was NOT EXERCISED.** The acceptance holds, but this run does not prove the WriteTimeout fix (1757 had 3, all at +31.0..+31.2 s).
- The ConnectTimeout chains follow p = ½ per attempt closely: 237 chains, 116 / 65 / 31 reach retry 2 / 3 / 4 (0.49 / 0.27 / 0.13 against 0.50 / 0.25 / 0.125). No budget retry ran (`stt.vllm.retry` 0), as on 1757.
- 12 lost of 475 finals in the window [stop, not-ready + 10 s] = 2.5 % (owner's accepted residual ~3 %).

### 11.1 Setup
As §10.1, except:
- **Build 1760 `sha-c1a0c3b0`** (cicd `c1a0c3b07`, built by pipeline 1760, synced by pipeline 1762's lab-image-sync job 34649): D3 plus D3b, the same single free retry as ReadTimeout for WriteTimeout on finals.
- Deployed by `w7/deploy-build.sh sha-c1a0c3b0` 17:44–17:49 UTC. Every running imageID matches the registry digest (api `af89819d`, stt-ml-runtime `f9688c5f`, vllm `c02bbf2c`). Pinned in deployment `b731832`.
- Scripts unchanged from §10 (`w7/e7r-chain.sh` sha256 `a6a5307f…`). `w7/lvmguard.sh` ran alongside (2400 s); it never triggered.
- Host: local-lvm 86.61 % at the start gate, 86.65 % after the run. Valkey 16 MB at the start.

### 11.2 Method and timeline (t = 0 at `qm stop 624`, 17:54:25 UTC)
| t | Event |
|---|---|
| −90 s | load start 17:52:55 (48 × 300 s, STT ×1) |
| 0 | `qm stop 624` |
| +5.7 s | first connect-retry chain that fails (`cr1`) |
| +14.3 s | first failure (ConnectTimeout) |
| +30.4..+31.7 s | 9 `read_timeout_retry`, all recovered |
| +45..+50 s | 10.42.4.83 `ready:true` → `false` (samples +45 true, +50 false) |
| +51.9 s | last failure (its chain started at +42.3 s, before not-ready) |
| +62 s | `qm start 624` (started +78 s) |
| +102 s | old IP removed; +112 s new IP 10.42.4.85 not ready |
| +179 s | 10.42.4.85 ready |
| +236 s | load end |

### 11.3 Raw data
- `E-7-raw/e7d3b-gpu-vm-b1760/`: `events.log`, `watch.txt`, `driver.txt`, `report.json`, `prom.txt`, `stt-counts.txt`, `latency-latest.txt`, `etcd.txt`, `local-lvm.txt`, `resources/`, `stt-e7d3b-gpu-vm.log.gz` (STT pod log from 17:51:00Z, 6124 lines).
- SILO cleanup (standing rule): `hope-recordings-arcaai/2026/11/22/streams/` = exactly this run's 48 sessions (`silo-list-before.txt` matched against `report.json`), 687 objects, **1.1 GiB freed** via `w7/silo-clean.sh` at 18:05 UTC (`silo-clean.log`; /data 24G used / 32G free, MinIO purges its trash asynchronously). No `hope-audio` prefix for the day.
- Analysis: `chains.txt` (each failure's retry chain), `d3-breakdown.txt` (`an_d3.py <log> 1795370065 1795370115`), `phases.txt` (`phases.py`, windows +50 / +179 s).

### 11.4 Metrics
**Failures (all finals):**

| Cause | n | Chain |
|---|---|---|
| ConnectTimeout after 4 free connect retries | 12 | `cr1..cr4` at ~2–2.5 s intervals, then fail; no budget retry |
| ReadTimeout | 0 | 9 retried, 9 recovered |
| WriteTimeout | 0 | none occurred |

Failure times +14.3, +18.6, +19.8, +23.2, +26.1, +26.3, +28.1, +28.3, +33.9, +44.8, +51.0, +51.9 s. The two after the +50 s sample started their chains at +38.0/+41.3 and +42.3 s.

**Connect retries:** events by `retry=N` 237 / 116 / 65 / 31; 31 chains at retry 4 × ½ ≈ 15.5 expected to fail, 12 of them finals (partial failures are not logged). ConnectError 0.

**Finals per phase** (STT `inference_ms`):

| Phase | ok | failed | p50 / p95 / p99 |
|---|---|---|---|
| before the stop | 868 | 0 | 1.8 / 3.2 / 5.9 s |
| stop → not-ready (+50 s) | 416 | 10 (2.3 %) | 2.1 / 9.6 / 34.2 s |
| one GPU (+50 → +179 s) | 1428 | 2 (0.1 %) | 4.2 / 4.9 / 7.4 s |
| after recovery | 680 | 0 | 1.7 / 3.1 / 4.5 s |

**Driver:** 48 started / 48 completed / 0 lost / 0 aborted, close 1000 × 48; finals 3392; EOU→final p50 / p95 / max 4.5 / 28.9 / 50.4 s; end of audio → last final p50 / p95 0.6 / 2.0 s; 180000 / 180000 frames; driver lag p95 0.7 ms. Windowed EOU→final: NOT CAPTURED (per-session aggregates only).

**vLLM:**

| Window | Requests gpu0 / gpu1 | p95 |
|---|---|---|
| before (90 s) | 666 / 687 | 1.97 / 2.47 s |
| outage (179 s) | — / 1859 | gpu1 4.79 s |
| after (57 s) | 559 / 493 | 1.83 / 3.81 s |

STT inference p95 by window 3.7 / 7.1 / 3.6 s.

**Valkey** (LATENCY latest / max): command 19 / 49 ms; fork 20 / 49 ms; fast-command 13 / 50 ms; aof-write max 397 ms at 17:49:28 (the deploy's post-prune, before the run; latest 10 ms).

**etcd** (6 min): WAL fsync p99 13.6–14.3 ms, backend commit p99 12.9–13.2 ms, 0 leader changes.

**GPU:** lab-gpu-2 util avg / max 72 / 100 %, power 59 / 70 W, temperature max 92 °C; lab-gpu-1 13 / 91 % (down 60 s). After the run: lab-gpu-1 back (`nvidia-smi` 5150 MiB), vLLM gpu0 1/1, node Ready.

### 11.5 Results against the orchestrator's acceptance
| Check | Result |
|---|---|
| 0 Read/WriteTimeout finals unrecovered | **Pass**: 0 (9/9 ReadTimeout retries recovered; WriteTimeout did not occur, so the D3b path is untested) |
| ConnectTimeout failures ≈ 5–20 | **Pass**: 12 |
| Every failure inside the stale-endpoint window | **Pass**: +14.3..+51.9 s; endpoint not-ready between +45 and +50 s; the last two chains started before it |

### 11.6 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E7d3b-1 | 12 finals fail after 5 connects (2.5 % of the window) | ClusterIP picks the dead endpoint with p ≈ ½ per connect while it stays ready 45–50 s; the free connects use up the 8 s live budget | the blind-retry floor is ≈ 1/32 per exposed final; endpoint-aware selection is the only way to 0 (hub `task-1184-fu-vllm-endpoint-aware-client`) |
| F-E7d3b-2 | ReadTimeout class stays fixed (9/9 recovered) | D3 free retry | — |

### 11.7 Caveats
- **D3b not exercised:** no WriteTimeout in this run. Whether an upload stalls on write or on read depends on how far the request got when the node died; a run with WriteTimeouts is needed to prove D3b (unit tests are the only evidence).
- One run; the window was 50 s here (55 s on 1757, 45 s on 1756).
- Partial-decode failures are not logged, so chain statistics mix finals and partials.
- Endpoint readiness is sampled every 5 s, so "not-ready at +50 s" means between +45 and +50 s.

### 11.8 Implication for the guide
With D3 + D3b the GPU-node-loss residual is the ClusterIP coin flip alone: 12 finals (2.5 % of the 50 s window, 0.35 % of the run), 0 sessions. That is inside the owner's accepted ~3 %. Reaching 0 needs endpoint-aware selection; D3b's WriteTimeout retry still needs a run that produces WriteTimeouts.


## 12. E-7 CPU half: CPU node power-off under live sessions, build sha-6dee185f (2026-11-25 08:37–08:59Z)

### 12.1 Setup
- **Build:** sha-6dee185f (dev-2.3 73d00307c tree), with api, stt and stt-worker pinned as in E-17 §T-R. Traefik IngressRoute `hope-api` with the WS-upgrade-only passive health check (OD-W7-43, E-18 §17) is still live.
- **Chain:** `/root/e7c-chain.sh` (sha256 4232f922…) = `e18n4-chain.sh` (2bec0212, E-18 §17) with two changes:
  - the watcher `e7-watch.sh` on lab-srv-2 also lists nlp, tts, qdrant, mlflow and stt-batch-temporal, with their endpoints (E-18 §7 left nlp#2 / tts#2 recovery NOT CAPTURED);
  - LM Studio is restored to `LMS_END=1`, its state before the run, instead of 0.
- **Command:** `systemd-run --unit=e7cpu --setenv=TAG=-e7cpu --setenv=PROBE=e4-probe-e9.mjs --setenv=LMS=1 --setenv=LMS_END=1 /root/e7c-chain.sh node`.
- **Probe:** `e4-probe-e9.mjs` (sha f01082af…, vox-node from dev-2.3 99abcb13c, as E-19/E-8/E-10), `--log-finals`.
- **Engine: synthetic ASR.** hope-stt carried `STT_SYNTHETIC_ASR` (realtime_factor 0.1, jitter 30 ms), which the E-9 STT chains restore after each real-ASR run (LAB-DRIFT 2026-11-24/25). The chain does not remove it, and `setup.txt` records it. vLLM served **0** requests in the run (`prom.txt`). Found after the run (09:04Z) and corrected here.
- **Load:** N = 48 × 180 s of `speech-0.wav` plus a 240 s hold, agent `lab-realtime-transcription-vllm` (served by the synthetic engine). Trim is 0 during the run, so the verifier can read every frame. Text load C = 2 through Traefik runs alongside.
- **Topology during the run:**
  - hope-api ×2 and hope-stt ×2, pinned one each to lab-cpu-2 and lab-cpu-4 (`/root/e18/pin.json`).
  - vLLM ×2 on the GPU nodes.
  - On lab-cpu-4, also: tts #1, qdrant-0 (×1), mlflow (×1), alloy, longhorn, node-exporter.
  - nlp ×2 runs on lab-cpu-2/3, so it is not on the stopped node.
- **Disk:** local-lvm 83.12 % at start, `lvmguard` on (it fstrimmed at 87.01 % at 09:05Z, after the run, to 85.64 %).
- **Raw:** `E-7-raw/e7-cpu-b6dee185f.tgz`: events, probe/verify JSON, `e18n-closes.txt`, watch, Traefik access log (0 `ticket=`), gateway per-pod scrape, Prometheus, STT counts, text load, script hashes.

### 12.2 Procedure (UTC)
| Time | Step |
|---|---|
| 08:39:14 | pin api / STT ×2 (cpu-2, cpu-4); LM Studio 1 |
| 08:40:00 | trim 0 served by the gateway; STT restarted and applied |
| 08:44:00 | probe start (48 sessions), gateway scraper, text load |
| 08:45:34.7 (= t0) | `qm stop 623` (lab-cpu-4); stopped at +2.5 s |
| +62.6 s | `qm start 623` |
| +93.5 s | lab-cpu-4 Ready |
| +121.5 … +226.7 s | verify, sessions holding |
| 08:53:48 → 08:58:54 | trim 30 restored, LM Studio 1, unpinned (api 1/1, STT 2/2) |

### 12.3 Results
| Criterion | Result |
|---|---|
| Sessions on the stopped gateway | 24 of 48. All got the SDK ack-stall close **4504 at +10.8 s**. All 24 resumed with **1 connect attempt each**: 0 × 4408, 0 pre-open failures, 0 SDK errors |
| Resume (stop → ready) | p50 **14.6** / p95 **22.0** / max **31.2** s (E-18 §17 on 1767: 14.6 / 22.1 / 28.1). 4504 → ready p50 3.8 / p95 11.2 s |
| Audio | **acked_missing 0** / 108 053; sent 108 053 = present; 0 gaps; first seq 1 in all 48; 15 Redis duplicate seqs (replay overlap) |
| Finals | **0 duplicate finals**; all 48 sessions finished |
| STT | the surviving STT pod claimed **24** sessions and recovered 24, with 0 `STT_SESSION_UNRECOVERABLE` and 0 `Background inference failed`. vLLM retries and `serving_spec_unavailable`: 0, **but vLLM served no requests (synthetic engine)**, so E-18's stale-endpoint burst could not occur. Ack-lag WARN 0 / 0 |
| Valkey | peak 343 MB of 512 |
| Text load (C = 2, LM Studio) | 31 requests: 29 ok, 1 client timeout, 1 × 504; p50 6.6 / p95 26.6 s |

**Per-service recovery** (watcher every 5 s, t = 0 at `qm stop`; rows only on change; no sample between −94 and +49 s):

| Service on lab-cpu-4 | Endpoint gone | Back (ready / endpoint) | Down |
|---|---|---|---|
| hope-api #2 | by +56 (2 at +49) | +113 | ≤ 113 s (sessions had already moved at +11..31 s) |
| hope-stt #2 | by +56 | +120 | ≤ 120 s (sessions claimed by the survivor) |
| **tts #1 of 2** | by +56 | **+113** | tts 1/2 from ≤ +56 to +113 s; the second replica served |
| **qdrant-0 (×1)** | by +56 | **+105** | **no qdrant for about 105 s** (single replica, Profile S) |
| mlflow (×1) | by +49 | +134 | about 134 s |
| nlp ×2 | not on the node | 2/2 throughout | 0 |
| node | NotReady seen at +49 | Ready +93.5 | |

### 12.4 Analysis
- **The CPU-node failover path holds on this build.** It matches E-18 §17 (the OD-W7-43 production set):
  - the SDK ack-stall close at +10.8 s, with one reconnect per session;
  - Traefik's WS-route passive check sends every reconnect to the live gateway;
  - the surviving STT claims every orphaned session;
  - the ready-gated replay loses nothing.

  The resume distribution comes from Traefik's 3 s dial steps: 11.4, 14.5, 17.5, 21.9 s, plus one at 31.2 s.
- The one 31.2 s resume (a 20.4 s gap after its 4504) is above the 25 s bar used in E-18 §17, but p95 is under it. With n = 24, p95 is the second-worst session, so the bar is sensitive to one straggler.
- **Endpoint staleness:** Kubernetes kept the dead node's endpoints for up to about 50–56 s (node-monitor grace).
  - Two-replica services (api, stt, tts) ride on their peer: client-side for WS, and kube-proxy for in-cluster calls (E-7 GPU, §11).
  - Single-replica services on the node (qdrant, mlflow) are simply down for about 105–134 s. In Profile S, qdrant-0 is a single point of failure for anything that reads vectors (RAG/memory). Not exercised by this load.
- `nlp#2/tts#2 recovery` (E-18 §7, NOT CAPTURED) is now captured for tts: back 19.5 s after the node is Ready. nlp had no pod on the node in this placement.

### 12.5 Findings → guide
1. **Node loss with live sessions: PASS on sha-6dee185f.** 0 loss, 0 duplicates, p95 22 s. Keep the E-18 §16 production set (SDK ack-stall 10 s, paced replay, ready gate, 60 s ring, connect timeout 10 s; gateway pre-handshake buffer; Traefik 3 s dial, retry, WS-only passive health check).
2. **Spread single-replica stateful services away from the realtime nodes**, or give them a replica (qdrant). A node loss takes them out for ≥ 105 s while Kubernetes waits out the grace period and the node reboot.
3. **Side finding: realtime punctuation stands down under load.** At load start (08:44:04, before the stop), the lab-cpu-2 STT pod logged 47 × "Cadence-Fast punctuation unavailable; publishing raw final text" (`reason: timeout`, `timeout_s: 0.4`), then `stt.streaming.punctuation.stood_down`. With 24 sessions per pod on a 4-vCPU node the 0.4 s punctuation budget is exceeded and finals go out unpunctuated. Size the budget, or the CPU per STT pod. The other pod's log was lost with the node.

### 12.6 Caveats
- **Synthetic ASR (the main caveat).** The session failover path (SDK, Traefik, gateway, STT claim, Redis replay) does not depend on the engine, so it is measured. The STT→vLLM path during a node loss (E-18 §6: `serving_spec_unavailable` ConnectTimeout through the dead gateway's ClusterIP endpoint) is **not** covered. A repeat on real ASR (remove `STT_SYNTHETIC_ASR` for the run, as E-9 does) would close it. The punctuation finding (§12.5 #3) is independent of the engine: Cadence-Fast runs on the STT CPU.
- One run (n = 24 frozen sessions). Placement follows `pin.json`; no qdrant- or mlflow-dependent load was running.
- The force-stop is `qm stop` (a hard power-off). The node came back at +62.6 s by design, so the "never comes back" case is not covered here.
- The watcher's first post-stop sample is at +49 s (5 s cadence, printed on change). Exact endpoint-removal times are "≤ +56 s".
- **Restore verified 09:00Z:** hope-api 1/1 (HPA 1/1), hope-stt 2/2, LM Studio 1, `stt.streaming.audioTrimIntervalS` 30, pins removed.
- Session recordings of this run remain in SILO, pending the owner's word on cleanup.

## 13. E-7 CPU half repeat on REAL ASR, build sha-6dee185f (2026-11-25 12:55–14:37Z, orchestrator)

### 13.1 Setup
- **Same as §12** (chain `/root/e7c-chain.sh`, N = 48 × 180 s + 240 s hold, `qm stop 623` at +92 s, back after 60 s, text load C = 2, pin api/STT to lab-cpu-2/4), with two changes:
  - **Real ASR:** run under `realasr-wrap.sh e7r2` (removes `STT_SYNTHETIC_ASR`, re-adds it on EXIT, checks the vLLM request count).
  - **Trim apply check** (deployment 06e0656): polls every STT pod for up to 180 s for its `stt.control_plane.applied audioTrimIntervalS` line, records the seconds per pod, keeps the logs of a pod that never applies, and restores trim 30 + unpin on that failure.
- **First attempt e7r (12:55–13:08Z): aborted before load.** With the old fixed 20 s check, pod w92k6 (lab-cpu-4) had no applied line, so the chain exited before any load ran (vLLM +0). The lab was restored by hand (`e7/e7r-restore.sh`, LAB-DRIFT 13:11–13:18Z). §13.4 explains it: lab-cpu-4 logged soft lockups at 12:56–13:08Z.
- **Run e7r2:** command `systemd-run --unit=e7r2 --setenv=TAG=-e7cpu-real2 … realasr-wrap.sh e7r2 /root/e7c-chain.sh node`; the run directory is `e18-nodee7r2`, because the wrapper's own TAG variable overrode the env.

### 13.2 Procedure (UTC; t = 0 at the `kill-1` log line, 14:22:16.3)
| t (s) | Step |
|---|---|
| −11 min | pinned api/STT ×2 to lab-cpu-2/4 (14:15:51); LM Studio 1 |
| −9.3 min | trim 0 served; STT restarted; **applied after 4 s (l2mq7, lab-cpu-2) and 9 s (w2s24, lab-cpu-4)** |
| −92 | probe started (48 sessions), gateway scraper, text load |
| **≈ −18** | **lab-cpu-4 stops responding on its own** (§13.4): last finals of its sessions −18…−24 s, gateway 5xmml scrape gone at −16, STT w2s24 heartbeat TTL 6 (normal 12) at −14, gateway not ready at −10 |
| −7.8 | the 24 sessions on gateway 5xmml get SDK ack-stall close 4504 and reconnect to ns49g (live 24 → 35 at −5) |
| ≈ −3 | STT l2mq7 claims w2s24's 24 sessions (worker l2mq7 active = 48 at −3) |
| 0 / +0.8 | `kill-1` logged / `qm stop 623` task starts |
| +2.8 | the other 24 sessions (on ns49g) get 4504 (their acks stalled from about −7 s, during the claim) |
| +5.8 | `VM 623 qmp command 'quit' failed - got timeout`: QEMU itself no longer answered |
| +6.6 | every remaining socket ends 1006 (the clients' close handshakes time out); all 48 reopen through Traefik to ns49g at +7/+8 |
| +12.2 / +72.9 / +98.8 | VM off / `qm start` / lab-cpu-4 Ready |
| +121 … +221 | verify, sessions holding; probe done +345 |
| 14:31–14:35:53 | trim 30, LM Studio 1, unpinned; 14:37:15 synthetic engine restored |

### 13.3 Results
| Criterion | Result |
|---|---|
| Engine | **ENGINE-CHECK PASS:** vLLM `request_success_total` 288 952 → 291 883 (+2 931) |
| Sessions | **48/48 finished**, all affected (24 on the hung gateway, 24 through the STT claim). 54 × 4504 ACK_STALL, 5 × 4408 CONNECT_TIMEOUT, 54 × 1006; 53 resumes in 107 connect attempts (43 sessions resumed once, 5 twice) |
| Resume (from t = 0 to the last resume) | p50 **7.4** / p95 **7.6** / max **8.1** s. Measured from the hang (≈ −18 s), about 25 s. Not comparable with §12's 22 s, which counted from a clean power-off |
| Audio | **acked_missing 0** / 108 050; sent = present = 108 050; 0 gaps; first seq 1 in all 48; 62 Redis duplicate seqs (replay overlap); unacked at end 0 |
| Finals | 2 142 finals, **0 duplicates** |
| STT → vLLM (E-18 §6) | across all STT pods in the window (lab Loki): `serving_spec_unavailable` **0**, `stt.vllm.connect_retry` **3** (each retry 1, then served), `read_timeout_retry` 0, `Background inference failed` 0, `STT_SESSION_UNRECOVERABLE` 0; `session_claimed` 24 and `Session recovered` 24 on l2mq7. **E-18's stale-endpoint burst did not occur** |
| Punctuation | the survivor logged 48 × "Cadence-Fast punctuation unavailable" and `stood_down` (as §12.5 #3, now at 48 sessions on one pod) |
| Valkey | peak 345 MB of 512; ops/s fell from about 5 500 to 617 during the claim (−14 … −3 s) |
| Text load (C = 2) | 16 requests: 14 ok, 2 client timeouts; p50 11.5 / p95 14.0 s |
| etcd | WAL fsync p99 14 ms; 1 leader change in the 9 min window |
| Disk | local-lvm 83.66 % at the end |
| Restore | trim 30, unpinned (api 1/1, STT 2/2), LM Studio 1, `STT_SYNTHETIC_ASR` back (14:37:15Z) |

### 13.4 Analysis: lab-cpu-4 hung before it was powered off
- **Evidence:**
  - The guest kernel journal of boot −1 (08:46:55–14:21:15Z, the boot after §12's power-cycle) holds **78 `watchdog: BUG: soft lockup` lines, CPU stuck 22–54 s**, in runc (14), k3s-agent (8), gpu-operator (7), containerd (6), s3fs (5), longhorn (5) and iptables (5).
  - They come in bursts: 09:17–09:20, 09:24–09:28 and 09:32–09:36 (**the W9 loads, when the STT pod there was restarted 3 times by liveness**), and 12:56–13:08 (**the aborted e7r trim restart**).
  - The boot before (−2, 11-23 → 11-25 08:45) has 39 more (e.g. 11-24 14:44Z). The other CPU nodes: lab-cpu-2 has 0 since 08:00; lab-cpu-1/3 keep no persistent journal.
  - The guest journal ends at 14:21:15Z, 61 s before the kill: unflushed lines were lost with the hard power-off.
- So at about −18 s the node stalled under load again, the same way. This time QEMU stopped answering QMP too (+5.8 s), so `qm stop` needed 12 s.
- **Not explained by load:** lab-cpu-4 was 12–18 % busy (load1 1.5, PSI cpu/io ≈ 0) in the last samples. The hypervisor's 1-minute view shows the VM at 18 % CPU, 11.2 GiB of 12 GiB, 12 MB/s writes. Its VM config matches lab-cpu-3 (8 cores, 12 GiB, `cpu: host`, numa 1, virtio on local-lvm with an iothread).
  - Candidates: host-side vCPU stalls (2-socket NUMA host, 96 threads, host load 11–15) or guest-side, e.g. memory near its 12 GiB. **Cause unknown.**
- **What the run proves anyway:** a CPU node that hangs (rather than powers off cleanly) under 48 real-ASR sessions is survived end to end:
  - SDK ack-stall → reconnect to the live gateway through Traefik;
  - the STT lease expires → the survivor claims all 24 orphans;
  - ready-gated replay: 0 lost audio, 0 duplicate finals;
  - STT → vLLM keeps serving with 3 single retries and no `serving_spec_unavailable`.
- A hang is the harder case: the dead node's pods still look Running to Kubernetes, and only the application timeouts (ack stall, lease TTL) detect it.

### 13.5 Findings → guide
1. **E-7 CPU half on real ASR: PASS** (sha-6dee185f): 0 lost, 0 duplicates, resume ≤ 8.1 s after the scripted stop (about 25 s after the real hang), STT → vLLM path clean. This closes §12.6's main caveat.
2. **Application-level timeouts are the real failover detectors** (SDK ack-stall 10 s, STT lease TTL ~12 s). Kubernetes saw nothing until the node was off. Keep them, and keep them shorter than node-monitor grace.
3. **Lab defect (not product): lab-cpu-4 has soft lockups of up to 54 s under load**, since at least 2026-11-24. It explains W9's liveness restarts and the e7r abort; it is the probable cause of e9g3's lease loss (no soft-lockup line at 13:32, but journal lines can be lost); and here it caused a hang 18 s before the scripted stop.
   - Treat results that put realtime pods on lab-cpu-4 with this in mind.
   - Before the next node experiment: investigate the host side (vCPU steal, NUMA) or move lab-cpu-4's role. That needs the owner's word: host/VM changes are outside the lab VMID rule's qm/pvesm-on-new-VMIDs scope.
4. **No STT defect from the trim check:** with polling, both pods applied in 4 s and 9 s. The 13:08 failure coincides with the 12:56–13:08 soft-lockup burst on lab-cpu-4, where the non-applying pod ran.

### 13.6 Caveats
- t = 0 is the scripted stop; the real failure began about 18 s earlier, so the resume numbers are not comparable with §12. The kill tested a hang plus a power-off, not a clean power-off.
- The hung node's STT/gateway logs after about 14:21Z are lost (power-off); Loki holds what alloy shipped before.
- One run. The `connect_retry` lines are counted, not timed.
- **Recordings:** deleted under the owner's standing rule; count and size in LAB-DRIFT.

Raw data: `E-7-raw/e7-cpu-real-6dee185f.tgz` (`e18-nodee7r2/`: events, probe/verify JSON, watch, sampler, gateway scrape, Prometheus/resources, STT counts, Traefik access log, text load; `realasr-e7r2.log`; `e7c-chain.sh`).

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e7/README.md` (files, steps, runs, deviations); the GPU driver is `w7/e1/e1-failover.sh`.
- GPU node loss: `MODE=vm VMID=624 DOWN_S=60 /root/e1-failover.sh e7-gpu-vm 48 300 90`; repeat on a new build: `/root/e7r-chain.sh <run-name>`.
- CPU half: `systemd-run --unit=e7cpu --setenv=TAG=-e7cpu --setenv=PROBE=e4-probe-e9.mjs --setenv=LMS=1 --setenv=LMS_END=1 /root/e7c-chain.sh node` (real ASR: wrap with `realasr-wrap.sh e7r2`).
- Watcher: `e7-watch.sh <out> <s>` on lab-srv-2. Restore after an abort: `e7r-restore.sh`.
- Raw data: `E-7-raw/` (`e1-fo-pod`, `e7-gpu-vm`, `e7r-gpu-vm-b1756`, `e7d3-gpu-vm-b1757`, `e7d3b-gpu-vm-b1760`, `e7-cpu-b6dee185f.tgz`, `e7-cpu-real-6dee185f.tgz`).
