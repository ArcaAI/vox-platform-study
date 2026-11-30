# TASK-1174 — Dev deployment and workload test report

| Field | Value |
|---|---|
| Ticket | TASK-1174, Portable AI-inference scaling standard ([README](README.md)) |
| Date of the work | 2026-11-10 (all times below are UTC; local time was UTC+11) |
| Environment | dev cluster only: namespace `hope-v2-dev` on k3s node `dell`, Argo CD application `hope-v2-dev` |
| Covers | review, build and review rounds in brief; the dev deployment; the live checks; the simulated-workload test. State as of 15:06 UTC |
| Does not cover | the signal change decided after the test (owner decision OD-14, "latency plus engine queue"), which was in progress in another session when this report was written |
| Evidence files | [`evidence/`](evidence/) (counts and timings only, no transcript text, no credentials) |

## 1. Summary

- **Deployed and working on dev:** five recording rules, three alerts, a nine-panel "Scaling" dashboard row, and the new vLLM gauge `hope_vllm_inflight_limit`. All were checked live.
- **Workload test ran on both paths:** a direct ladder on the vLLM speech pool up to 125 concurrent streams, and realtime sessions through the public gateway up to 16 concurrent sessions. No request failed and no session was lost.
- **Verdict: not ready to drive autoscaling or to alert on overload.** The saturation ratio (in-flight ÷ lease cap) stayed near zero until the service was already too slow, so the capacity alert built on it would stay silent in a real overload (finding E-3).
- **Capacity measured on the dev card:** the pool keeps up to between 64 and 96 bench streams (about 78 seconds of audio decoded per second), but only about 8 live sessions, because one live session sends about one engine request per second.
- **Not proven:** the capacity alert firing (the hold was stopped after 4 minutes because GPU 0 reached 92 °C), refusals at the lease cap, anything about the scaler (KEDA is not installed), and anything on production hardware.

## 2. What was under test

| Part | Where | Version on dev |
|---|---|---|
| Gauge `hope_vllm_inflight_limit{model}` | `apps/vllm/src/hope_vllm/core/metrics.py`, `engine/pool.py` | image `dev-bd13c996` (hope-v2 `dev-2.3` at `bd13c9967`) |
| Recording rules and alerts | `deployment/k8s/base/prometheus/inference.rules.yml` (deployment repo) | deployment `main` at `faa91af`, then promote commit `511addc` |
| Dashboard "Scaling" row | `deployment/k8s/base/dashboards/vllm.json` | same |
| Autoscaling component, KEDA install files, CI guard | `deployment/k8s/components/{inference-autoscaling,keda}`, `scripts/check-autoscaling.py` | in the repo; **not included by any overlay and not installed** |
| Standard and runbook | `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md` (deployment repo) | in the repo |

Series produced by the rules, labelled `{namespace, service, pod}`: `hope:inference_replica_saturation:ratio`, `hope:inference_replica_active:sum`, `hope:inference_replica_waiting:sum`; per service `hope:inference_service_saturation:avg` and `hope:inference_service_replicas:count`. Alerts: `InferenceAtCapacityCeiling` (saturation average above 0.9 for 15 minutes and no room to add replicas), `InferenceScalerFallback`, `InferenceGpuPodPending`.

## 3. Environment

| Item | Value |
|---|---|
| GPUs | 2× RTX 2000 Ada 16 GB, time-sliced. The vLLM pool is on GPU 0, which LM Studio also uses |
| Pool under test | `hope-vllm-asr-gpu0`, one replica, pod `hope-vllm-asr-gpu0-7d68856ddf-hm867` |
| Model | `arcaai-whisper-large-ml-en-vllm`, pinned, resident; `maxNumSeqs` 64, lease cap 128 (64 × factor 2) |
| Speech agent on that model | `realtime-transcription-vllm`, published in the Global playground tenant. The UAT tenant's two speech agents (`realtime-transcription`, `uat-realtime-scribe`) use the whisper.cpp model |
| Prior traffic | the vLLM pool had served no request in the previous 7 days |
| Baseline at 14:39 | saturation 0, in-flight 0, limit 128, engine queue 0, both GPUs at 0 % and about 43–46 °C, no speech sessions |
| Test audio | `TASK-1118 .../testdata/audio`: synthetic encounters voiced with macOS system speech, 16 kHz mono; no patient data |

## 4. Timeline

| Time (UTC) | Event |
|---|---|
| 13:24 | Deployment branch fast-forwarded onto `main` (`9244370` → `faa91af`); `dev-2.3` pushed (`6294a19e2` → `9c8e8db0f`, 82 commits) |
| 13:26–13:27 | Argo syncs `faa91af`; Prometheus recreated, Grafana rolled |
| 13:25 | hope-v2 pipeline #1658 fails `lint-python` (other session's harness and stt files) |
| 13:32 | Lint fix `bd13c9967` pushed; pipeline #1659 starts |
| 14:16 | `promote(dev): dev-bd13c996` lands on deployment `main` (`511addc`) |
| 14:20–14:24 | Argo syncs the new images; model pods replaced |
| 14:26 | New gauge confirmed on dev (128) |
| 14:38 | Bench copied into the speech pod; smoke run (1 stream, 3 of 3 OK) |
| 14:39:47–14:45:12 | Direct ladder: 8, 32, 64, 96 streams |
| 14:45:12–14:48:50 | Direct hold at 125 streams; stopped by the operator (GPU 0 at 91–92 °C) |
| 14:50 | Gateway smoke run (1 session, 30 s) |
| 14:51–15:02 | Gateway sweep: 1, 4, 8, 16 sessions × 150 s |
| 15:03–15:06 | Recovery confirmed; test files removed from the pod; temporary cluster access file deleted |

## 5. Verification before deployment

| Check | Result |
|---|---|
| vLLM suite on merged `dev-2.3` (`007eadad1`) | 495 passed; lint and typecheck clean. The format check fails on `apps/vllm/scripts/bench_correctness.py`, a file this ticket did not touch |
| Deployment branch | Prometheus config and both rule files valid; rule tests pass (73 existing rules, 8 new); CI guard tests pass on 60 fixtures; guard passes on all six overlays and three examples; dashboards check passes (130 panels) |
| Render comparison | dev, staging, prod, standalone, aws-dev, aws-prod differ from before only by the rules and dashboards ConfigMaps and the Prometheus and Grafana Deployments; no KEDA resource in any overlay |
| Reviews | five read-only reviews (two lenses, a verification round, and one on the reworked gauge), two fix rounds. Details: README §8.4 |
| Pipelines on the deployment repo | #1656 (branch) and #1657 (`main`) passed |

Earlier the same day the vLLM suite failed 3 of 5 runs in `test_bench_concurrency.py` while the workstation was under heavy load. That file passed 12 of 12 runs alone and does not import the changed code; it was recorded as a timing flake.

## 6. Deployment results

### 6.1 Pushes and pipelines

| Repo | Push | Pipeline | Result |
|---|---|---|---|
| `hope-v2-deployment` | `task-1174-inference-scaling` → `main`, `faa91af` | #1657 | passed (96 s) |
| `hope-v2` | `dev-2.3` → `9c8e8db0f` | #1658 | **failed** at `lint-python` (ruff findings in harness and stt files from TASK-1169 and TASK-1171). The job stops the build and promote stages |
| `hope-v2` | `dev-2.3` → `bd13c9967` (lint fix by the session that owns those files; all seven Python services re-checked locally first) | #1659 | images built and promoted to dev. **The pipeline then ended failed:** the only failed job is `github-backup` in the notify stage (`job_execution_timeout` at 900 s), after the deploy. The rollout was not affected |

The second push carried the other session's TASK-1166 to TASK-1175 work as well. That session confirmed in writing that its side was gated, closed by the owner, and needed no migration or seed.

### 6.2 Checks on the cluster

| Check | Result |
|---|---|
| Argo after `faa91af` | Synced, Healthy; only Prometheus and Grafana changed |
| Prometheus | rule groups `inference_load` (5 rules) and `inference_scaling` (3 rules) loaded; 0 evaluation failures; 26 scrape jobs; no target down |
| Recording rules before the new image | vLLM instance: saturation 0 (idle branch), active 0, waiting 0. Text, NLP and guardrail series present |
| Dashboard `hope-vllm` | "Scaling" row with nine panels |
| Argo after `511addc` | Synced, Healthy at 14:24:49. api, harness, harness-worker, stt, stt-worker, tts, nlp, guardrail, text, LM Studio and the vLLM pod replaced; no unavailable replicas, no restarts, no pending pods |
| New gauge | `hope_vllm_inflight_limit` = 128; in-flight 0; saturation 0 from the real division; the model was resident about two minutes after the pod started |
| New alerts | none pending or firing after the rollout |

### 6.3 Observations during the deployment

| # | Observation | Assessment |
|---|---|---|
| L-1 | Two residency admission rejections (`insufficient_memory`) were counted between 13:24 and 13:27, the minute Prometheus was recreated. `ResidencyAdmissionRejections` fired and cleared by itself. The counter had moved once in the previous 12 hours | probably caused by the Prometheus restart; **cause not proven** |
| L-2 | After the image rollout `LivePathModelNotLoaded` went from 4 instances to 6 (added: `blaze999/Medical-NER`, `fastino/GLiNER2-Guardrails-PII-Multi`), and one more rejection was counted | the same 4 → 6 → 4 pattern followed the promotion of 2026-11-09 and took about an hour. **At 15:06 it was still 6 firing**, about 45 minutes after the rollout |
| L-3 | `tts_active_streams` and `text_queue_size` are not exported on dev, so TTS has no series and text has no waiting series in the new rules | gauges that appear only after first use, or different names |
| L-4 | The "Time to ready" panel query matches its series but reads NaN unless an engine load falls inside the rate window | empty between loads |
| L-5 | One red validate job in the hope-v2 pipeline blocks every image build and the promote | cost a second push and about 8 minutes |
| L-6 | Each `promote(dev)` commit adds 850 to 980 lines of repeated comment blocks to `overlays/dev/kustomization.yaml` (83,516 lines now) | existing behaviour of `promote.sh` |
| L-7 | Pipeline #1659 is red because `github-backup` timed out | unrelated to the change; someone should look at that job |
| L-8 | `DataDiskPredictedFull` was pending on dev at 15:06 | not investigated; first seen after the rollout and the test |

## 7. Workload test

### 7.1 Scope, method and access

The owner chose: both paths; the full saturation run including the alert; the agent may manage credentials for the dev cluster ("production is another cluster with more privacy"); the gateway run uses an agent on the vLLM model.

| Path | Tool | How it ran | Credentials |
|---|---|---|---|
| Direct pool | `apps/vllm/scripts/bench_concurrency.py`: N streams, each posting one 7-second window every 7 seconds, one request at a time per stream | inside the dev `hope-stt` pod, the one workload the network policy lets call `hope-vllm-asr:8867` | the pod's own internal token, read from its environment; it never left the cluster |
| Gateway end to end | `pnpm load:stt-concurrency`: realtime sessions over WebSocket through `https://api-dev.taphuynh.dev`, audio replayed at real time with the vox-node SDK | from the workstation | the dev super-admin session the UAT scripts already use, in the Global tenant; passed through the environment, never printed |

Cluster access for copying the bench and one recording into the pod used a temporary kubeconfig built from the existing Rancher connection. It was kept in the session's private scratch folder and deleted after the test.

### 7.2 Direct pool: results

| Streams | Requests OK | Latency p50 / p95 / p99 | Commit p99 | Audio decoded per second | Final lag | Keeps up |
|---|---|---|---|---|---|---|
| 1 (smoke) | 3 / 3 | 180 / 262 / 269 ms | 277 ms | 1.5 s | 0.005 s | yes |
| 8 | 72 / 72 | 164 / 191 / 240 ms | 243 ms | 8.1 s | 0.002 s | yes |
| 32 | 288 / 288 | 164 / 177 / 194 ms | 195 ms | 32.0 s | 0.002 s | yes |
| 64 | 576 / 576 | 336 / 355 / 446 ms | 447 ms | 63.9 s | 0.002 s | yes |
| 96 | 864 / 864 | 8,279 / 8,954 / 9,089 ms | 16,340 ms | 78.1 s | 8.7 s | **no** |
| 125 (hold) | not reported; stopped at 3 min 38 s | vLLM p99 about 15 s | — | about 77 s (11.0 requests/s) | — | no |

"Commit" is the time from the audio existing to the response, so it includes backlog; the bench's pass bar is 15 s.

What the cluster showed at each stage:

| Time | Stage | In-flight | Engine running | Engine waiting | Saturation ratio | GPU 0 temperature |
|---|---|---|---|---|---|---|
| 14:42:00 | 32 streams | 1 | 0 | 0 | 0.008 | 64 °C |
| 14:42:45 | 64 streams | 3 | 2 | 0 | — | 65 °C |
| 14:43:30 | 64 streams | 2 | 2 | 0 | 0.023 | 65 °C |
| 14:44:15 | 96 streams, ramping | 62 | 23 | 37 | 0.148 | 85 °C |
| 14:45:00 | 96 streams | 96 | 25 | 66 | 0.75 | 88 °C |
| 14:46:30 | 125 streams | 125 | 28 | 97 | 0.977 | 86 °C |
| 14:47:15 | 125 streams | 125 | 29 | 95 | 0.969 | 91 °C |
| 14:48:30 | 125 streams | 125 | 26 | 97 | 0.977 | 92 °C |
| 14:49:30 | stopped | 0 | 0 | 0 | 0.977 (last sample) | 91 °C |
| 14:50:00 | stopped | 0 | 0 | 0 | 0 | 71 °C |

During the hold, GPU 0 was at 100 % utilisation, `InferenceAtCapacityCeiling` was pending, and `GPUTemperatureHigh` (above 85 °C for 10 minutes) was pending.

### 7.3 Gateway end to end: results

| Sessions | Started | Not started | Lost | Close codes | Connect p50 / p95 | End of speech → final, p50 / p95 | End of audio → last final, p50 / p95 | Error frames | Driver lag p95 |
|---|---|---|---|---|---|---|---|---|---|
| 1 (smoke, 30 s) | 1 | 0 | 0 | 1000 ×1 | 258 / 258 ms | 263 / 860 ms | 225 / 225 ms | none | 2 ms |
| 1 | 1 | 0 | 0 | 1000 ×1 | 250 / 250 ms | 231 / 404 ms | 218 / 218 ms | none | 1 ms |
| 4 | 4 | 0 | 0 | 1000 ×4 | 202 / 302 ms | 330 / 649 ms | 434 / 628 ms | none | 1 ms |
| 8 | 8 | 0 | 0 | 1000 ×8 | 229 / 446 ms | 698 / 1,644 ms | 667 / 1,326 ms | none | 1 ms |
| 16 | 16 | 0 | 0 | 1000 ×16 | 231 / 885 ms | 1,803 / 7,616 ms | 1,860 / 4,069 ms | none | 1 ms |

The client send buffer never grew beyond one frame (2,560 bytes), so the gateway read audio as fast as it arrived.

What the cluster showed during the sweep:

| Sessions | vLLM requests per second | vLLM request p95 | In-flight (1-minute max) | Engine waiting (max) | Saturation ratio (max) | GPU 0 utilisation | GPU 0 temperature | Speech pod CPU |
|---|---|---|---|---|---|---|---|---|
| 1 | 1.1–1.7 | 0.24–0.30 s | 0 | 0 | 0 | below 75 % | 67–71 °C | 0.03–0.11 cores |
| 4 | 6.8 | 0.47 s | 4 | 0 | 0.008 | 87 % | 85 °C | 0.11 cores |
| 8 | 10.1 | 0.97–0.99 s | 8 | 0 | 0.06 | 99 % | 87 °C | 0.21 cores |
| 16 | 11.3 | 2.5–4.2 s | 17–18 | 6 | 0.13 | 100 % | 92 °C | 0.34 cores |

### 7.4 Recovery and totals

- Within about a minute of each run ending: in-flight 0, engine queue 0, saturation 0, speech sessions 0.
- `InferenceAtCapacityCeiling` cleared after the direct run; `GPUTemperatureHigh` cleared as the card cooled. GPU 0 was at 76 °C at 15:02, 60 °C at 15:04 and 52 °C at 15:06.
- No target down and no container restart during the test.
- Over the test window the pool answered about 8,350 requests with status 200 and about 401 with status 499 (client closed). No 429 and no 503 were recorded.

### 7.5 What was stopped or not run

| Item | Why |
|---|---|
| The 22-minute hold at 125 streams | stopped after 3 min 38 s: GPU 0 had reached 91–92 °C and a hold needs the card at 100 % throughout. The alert needs 15 minutes above 0.9, so it did not fire |
| 160 streams (past the lease cap) | chained after the hold, so it never started |
| Any test of the scaler | KEDA is not installed and no overlay includes the scaler, by decision |
| Console screens of the other tickets deployed with the same push | left to the session that owns them |

## 8. Findings

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| E-1 | **The signal chain works live.** The gauge, the recording rules, the engine queue, the dashboard series and the alert's pending state followed the load and returned to zero afterwards | §7.2 time table, §7.4 | the observability and load-shedding layer is mechanically sound |
| E-2 | **Capacity of the dev card.** Direct: the knee is between 64 and 96 streams, about 78 audio-seconds per second. Live: GPU 0 is at 99–100 % from 8 sessions; at 16 sessions the p95 from end of speech to final text is 7.6 s | §7.2, §7.3 | a first measured row for vLLM ASR on dev; it does not transfer to the production A6000 |
| E-3 | **The saturation ratio is not an early signal.** It read about 0.02 at a healthy 64 streams, 0.75 at 96 streams (users waiting 9–16 s), and at most 0.13 on the live path with the GPU at 100 % and p95 at 7.6 s | §7.2, §7.3 | `InferenceAtCapacityCeiling` at 0.9 would stay silent in every realistic overload, and a scaler on this ratio would react too late. **The signal must change before any scaler is enabled** |
| E-4 | The engine queue is clean under direct load (0 up to 64 streams, 37–66 at 96, about 97 at 125) and weak on the live path (at most 6 at 16 sessions) | §7.2, §7.3 | use it with latency, not alone |
| E-5 | **A live session costs about 0.7–1.3 engine requests per second**, five to nine times a bench stream, because the speech service sends overlapping partial decodes | 11.3 requests/s at 16 sessions against 2.3 for 16 bench streams | size capacity in live sessions; about 8 per card of this type |
| E-6 | **GPU 0 reached 91–92 °C** at full load on both paths (43 °C idle); `GPUTemperatureHigh` went pending twice | §7.2, §7.3 | the dev node has little thermal headroom; long saturation tests are unsafe as it stands |
| E-7 | No refusal and no failed request on either path; about 401 requests ended with status 499 | §7.4 | the 125 in flight when the hold was stopped account for part; the rest are probably partial decodes the speech service superseded (**not verified**). Refusal behaviour at the cap is still unproven |
| E-8 | The UAT tenant cannot reach the vLLM model, and the pool had no traffic for 7 days before the test | §3 | the vLLM path has had no real use on dev yet |
| E-9 | The engine ran at most 29 sequences at once although `maxNumSeqs` is 64, with about 97 waiting | §7.2 | **not explained.** Worth checking whether the engine's scheduler, token budget or time-slicing limits the batch |
| E-10 | On the live path the backlog forms in the speech service, not in the engine: latency rose to 7.6 s while the engine queue stayed at 6 or below | §7.3 | an engine-side signal alone under-reports live overload |

## 9. Acceptance criteria after the test

| AC | Status | Note |
|---|---|---|
| AC-1 standard published | met | deployment repo `docs/inference-scaling.md` |
| AC-2 gauge and saturation rule | met, confirmed live | the ratio is correct as arithmetic; E-3 says it is the wrong signal |
| AC-3 native `vllm:*` series | met for ASR | text engine runs 0 replicas, not checked |
| AC-4 rules per tier | partly | no harness rule; text, TTS, NLP, guardrail not per replica; TTS series absent (L-3) |
| AC-5 non-opted overlays unchanged | met, confirmed live | only Prometheus and Grafana changed |
| AC-6 CI guard | met, with stated limits | cannot see time-slicing without a resource rename, or `envFrom` pins |
| AC-7 scale-up, AC-8 scale-down | **not run** | need two whole free GPUs |
| AC-9 Argo does not fight the scaler | partly | renders only |
| AC-10 fallback alert | partly | rule tests only; KEDA not installed |
| AC-11 at-ceiling alert | **partly** | rule tests pass and the alert went pending live; firing not proven; E-3 questions its threshold |
| AC-12 pending GPU pod | partly | rule tests only |
| AC-13 routing spread, AC-14 new replica gets traffic | **not run** | need a pool with two replicas |
| AC-15 scaler privilege | met in renders | unproven until a first KEDA install |
| AC-16 runbook | partly | no operator dry-run |

## 10. Limits of this test

- One card type, one model, one replica. The production GPU is an A6000; nothing here transfers to it.
- GPU 0 is shared with LM Studio, so the numbers include whatever LM Studio did during the test (it was idle as far as the metrics show).
- The gateway run stopped at 16 sessions; the per-tenant caps and the speech service's capacity guard above about 20 sessions were not exercised.
- Synthetic English audio only. Accuracy was not measured: the driver keeps no transcript text.
- Each ladder step ran about one minute and each gateway step 150 seconds: enough to see the knee, not enough for long-run effects.
- The alert firing, refusals at the cap, and the scaler were not exercised (§7.5).

## 11. Recommendations

1. **Change the scale and alert signal** from the lease-cap ratio to latency plus engine queue. vLLM request latency p95 separated the states cleanly: 0.3 s healthy, about 1.0 s at the live knee, above 2.5 s overloaded. Keep the ratio as a backstop, or lower the lease cap towards the knee. *(Decided by the owner after the test as OD-14; in progress in another session.)*
2. **Re-run this test after the change**, including the alert firing and the 160-stream step, once the thermal question is settled.
3. **Run it on the production card** before any scaler is enabled.
4. **Set the live-session admission limit** from E-2 and E-5 (about 6 to 8 per card of this type), together with TASK-1098 W0.4.
5. **Look at cooling or a power cap** on the dev GPU node.
6. **Give the UAT tenant an agent on the vLLM model**, or accept that the vLLM path stays unused there.
7. **Find out why the engine batches at most 29 sequences** (E-9).
8. **Follow up the deployment observations:** residency rejections when Prometheus restarts (L-1), the six unloaded live-path models (L-2), the missing TTS and text series (L-3), the `github-backup` timeout (L-7), `DataDiskPredictedFull` (L-8).

## 12. State left behind

| Where | State |
|---|---|
| Dev cluster | idle at 15:06: in-flight 0, limit 128, GPU 0 at 52 °C. `LivePathModelNotLoaded` 6 firing, `DataDiskPredictedFull` pending. 30 short sessions of synthetic audio remain in the Global playground tenant (29 from the sweep, 1 smoke). No setting, model or workload was changed by the test |
| Speech pod | the test folder `/tmp/t1174` was removed; no load generator left running |
| Workstation | the temporary kubeconfig was deleted |
| `hope-v2` `dev-2.3` | docs-only commits after `bd13c9967` are local and **not pushed on purpose**: every push rebuilds the images and restarts the dev model pods |
| `hope-v2-deployment` | `main` at `511addc`. The worktree `hope-v2-deployment-task-1174` still exists on branch `task-1174-inference-scaling`, which is merged into `main` |

## 13. Evidence and how to repeat the test

| File | Content |
|---|---|
| [`evidence/2026-11-10-vllm-direct-ladder.json`](evidence/2026-11-10-vllm-direct-ladder.json) | bench output for 8, 32, 64, 96 streams |
| [`evidence/2026-11-10-gateway-sweep.md`](evidence/2026-11-10-gateway-sweep.md), [`.json`](evidence/2026-11-10-gateway-sweep.json) | gateway driver report for 1, 4, 8, 16 sessions |
| Pipelines | deployment #1656, #1657; hope-v2 #1658, #1659 |
| Dashboards | Grafana `hope-vllm` ("Scaling" row) and the GPU dashboard, 2026-11-10 13:20 to 15:10 UTC |

Direct pool, run inside the `hope-stt` pod after copying in the bench and a 16 kHz mono WAV:

```bash
VLLM_BENCH_TOKEN="$INTERNAL_ACCESS_TOKEN" python3 bench_concurrency.py \
  --base-url http://hope-vllm-asr:8867 --tenant-id 50000000-0000-0000-0000-000000000000 \
  --model arcaai-whisper-large-ml-en-vllm --wav audio.wav --language en --no-warm \
  --window-s 7 --hop-s 7 --timeout-s 180 --ladder 8,32,64,96 --duration-s 63 --pause-s 10 --output ladder.json
```

Gateway path, from the repo root with the SDK built (`pnpm exec turbo run build --filter=@arcaai/vox-node`) and one credential exported as the driver's `--help` describes:

```bash
HOPE_API_URL=https://api-dev.taphuynh.dev HOPE_TENANT_ID=50000000-0000-0000-0000-000000000000 \
HOPE_STT_AGENT_SLUG=realtime-transcription-vllm pnpm load:stt-concurrency \
  --audio-dir docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/audio \
  --sweep 1,4,8,16 --duration-s 150 --stagger-ms 250 --cooldown-s 20
```

Watch GPU 0 temperature during any run; this test stopped at 92 °C.

## 14. Corrections made along the way

| What was wrong | Correction |
|---|---|
| The first vLLM lane was built on a base 1,251 commits behind `dev-2.3`; its merge conflicted | merge aborted at once; lane redone on the current tip. The hub already had a note warning of this, which had not been opened |
| The ticket said Prometheus rule changes need a manual reload | out of date: a rule or dashboard change recreates Prometheus and rolls Grafana. Ticket, docs and hub note corrected |
| The plan implied text, TTS, NLP and guardrail could be scaled on the new signals | they are scraped through their Service, not per replica; recorded as an open item |
| The saturation ratio was designed as the scale and alert signal | the workload test showed it is not an early signal (E-3); signal change decided as OD-14 |
| An earlier status message said pipeline #1659's later jobs were running with none failed | the pipeline ended failed on `github-backup` after the deploy (L-7) |
