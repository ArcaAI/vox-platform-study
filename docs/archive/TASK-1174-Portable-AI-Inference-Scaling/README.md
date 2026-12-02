# TASK-1174: Portable AI-inference scaling standard (any cloud or self-hosted Kubernetes)

| Field | Value |
|---|---|
| Status | **Review.** Built, reviewed, deployed to dev and load-tested there. The first scale signal failed the workload test (§8.9, E-3). **Signal v2** (latency plus engine queue, OD-14) is on deployment `main` (`701dd28`), live on dev since 2026-11-11 00:22 UTC, and passed a short workload test there (§8.11). Against the 1.0 s final-text bar adopted in TASK-1176 it is late: quiet up to a final-text p95 of 1.44 s (§8.14). **Signal v3** (the same rule reading final decodes only, OD-15) is built on a local deployment branch (`task-1174-signal-v3`, `786d90c`), not pushed or merged (§8.17). Not proven: the capacity alert reaching `firing` (the dev card overheats before the 10-minute wait ends), refusals at the lease cap, any running scaler, the production card. KEDA is not installed and no overlay includes the scaler. Full results report of the first test: [REPORT-2026-11-10-dev-deployment-and-workload-test.md](REPORT-2026-11-10-dev-deployment-and-workload-test.md). |
| Approval | 2026-11-10, Tap Huynh: **"Approve as recommended"**. OD-1 to OD-10 = the recommended answers to OQ-1 to OQ-10 in §6, unchanged. OD-11 build scope: **"All GPU-free work"** (signals, alerts, dashboards, the autoscaling component with CI guards, KEDA install manifests that no overlay includes, node-layer notes, the standard and runbook; knee measurements, routing and live proof reported NOT RUN). OD-12 merge target: `hope-v2` → local `dev-2.3`; `hope-v2-deployment` → new local branch `task-1174-inference-scaling`, **not** merged to `main` (the dev cluster syncs from `main`). OD-13: read-only Prometheus queries against the dev cluster through Grafana are allowed for AC-3. |
| Ticket number | **TASK-1174**, confirmed by the owner on 2026-11-10 ("Use TASK-1174"). Unused in `docs/implementation/`, `git log --all` and the listed worktrees at that time; `docs/archive/` could not be read in the drafting session. Re-scan for collisions before the first commit, because another session took TASK-1171 to TASK-1173 while this draft was written. |
| Type | infrastructure + docs |
| Tier | **Major.** Risk flags: infra/deploy, config tier (`vllm.pools` and replica ownership), metric contract shared with alerts and the gateway |
| Source | Owner request, 2026-11-10: review a reference diagram for scaling AI inference, decide what applies to HOPE, and "make sure we have best practices, which can be deployed to any cloud or self-hosted infra" |
| Scope decision | Owner, 2026-11-10: **"Standard + remaining tiers"**. This ticket defines the standard for every model-serving tier and every environment, and builds what TASK-1098 does not cover. TASK-1098 W3 keeps the speech-to-text scalers and follows this standard. |
| Builds on | TASK-1098 (scaling to 100+ streams; OD-7 install KEDA), TASK-1164 / TASK-1165 (vLLM pools, placement, reservation), TASK-1055 (model residency), TASK-854 / TASK-855 (any-cluster layering, models bucket), TASK-1150 (fallback order) |
| Reviewed at | `hope-v2` `dev-2.3` `e950ea31a`; `hope-v2-deployment` `main` `756e032`. Manifests and docs were read. **The live clusters were not queried.** |

## Summary

HOPE already has four of the five parts of the reference diagram: verified model publishing, a gateway with rate limits, pool-managed model servers with admission control, and full observability. The missing part is load-based autoscaling of model servers, and no document says how scaling must work outside the dev cluster.
This ticket writes that standard as four layers (shed load, scale pods, scale nodes, route by load), with a portable core and a thin per-environment adapter, then builds the missing pieces.
Main finding: on fixed, shared GPUs (dev, prod today) pod autoscaling adds nothing; it pays only where whole GPUs are free or can be bought on demand.
**Next step:** the end-to-end capacity investigation of the realtime transcription path on dev (separate session, started 2026-11-11); then the same workload test on the production card; follow-ups in §8.6, §8.10 and §8.11.

---

## 1. The reference diagram and the verdict

### 1.1 What the diagram shows

| Group | Blocks | Flow |
|---|---|---|
| Model preparation | Model Registry → Integrity Check → Model Store | weights are copied, verified, stored, then mounted into the model server |
| Serving and autoscaling | Chat UI → API Gateway (auth, routing, limits) → Model Server (KServe + vLLM, GPU inference); Rate-Limit Store (Redis token counters); Autoscaler (KEDA + HPA) | the gateway counts tokens and routes; the autoscaler queries load from the metrics store and changes the replica count |
| Observability | Metrics Store (Prometheus) scrapes the model server and the GPU Exporter (NVIDIA DCGM); Dashboard (Grafana) queries it; Alerting routes alerts | one metrics store feeds dashboards, alerts and the autoscaler |

### 1.2 Verdict per block

| Diagram block | HOPE today | Verdict |
|---|---|---|
| Registry → integrity check → store → mount | `hope-models-publish` verifies a sha256 per object against a committed manifest and publishes to the `hope-models` bucket (`hope-v2-deployment/deployment/k8s/out-of-band/hope-models-publish.yaml`). Pods mount it read-only at `/mnt/models-bucket` and run with `HF_HUB_OFFLINE=1`; an unpublished model is a named 503 `MODEL_NOT_PUBLISHED` (`apps/vllm/README.md` §Loading) | **Met**, stricter than the diagram |
| API gateway: auth, routing, limits | NestJS gateway; `TieredThrottlerGuard` runs before auth; tenant → SYSTEM model resolution | **Met** for request-rate limits (§2.4) |
| Rate-limit store (token counters) | Redis-backed request counters; separate provider capacity caps on concurrent streams | **Partly met**: no limit is counted in LLM tokens or audio seconds (§2.4) |
| Model server (KServe + vLLM) | `apps/vllm` pool shell on vLLM: continuous batching, VRAM-budget admission, pin / evict, drain. No KServe | **Met** without KServe |
| Autoscaler (KEDA on load) | Every HPA is CPU-based; GPU tiers are fixed at 1 replica; KEDA is not installed (§2.2) | **Gap**: the subject of this ticket |
| Metrics store, GPU exporter, dashboard, alerting | Prometheus, DCGM exporter plus a per-process GPU exporter, Grafana dashboards, Alertmanager, Loki, Tempo | **Met**, broader than the diagram |

### 1.3 Where the diagram is not best practice

| # | Weakness in the diagram | Why it matters | Covered in |
|---|---|---|---|
| D-1 | The scale signal is unnamed ("queries load") | CPU and GPU utilisation are poor signals; the choice of signal is most of the design | BP-1 to BP-4 |
| D-2 | Cold start is ignored | A GPU replica needs minutes to become ready, so a reactive scaler cannot absorb a burst | BP-9 to BP-13 |
| D-3 | No node layer | More pods need more GPUs; with none free the new pod stays Pending | BP-6 to BP-8 |
| D-4 | No load shedding or priority | When demand exceeds what can be scaled, the system must refuse cleanly and protect live traffic over batch | BP-14 to BP-17 |
| D-5 | Plain routing from gateway to replicas | Round-robin ignores queue depth; one replica saturates while another idles | BP-18, BP-19 |
| D-6 | One model, one server | No multi-model residency, no provider fallback, no pools | already in HOPE (TASK-1055, 1150, 1164, 1165) |
| D-7 | Chat-only units (tokens) | HOPE's main load is streaming speech-to-text; the fair unit is concurrent streams or audio seconds | BP-17, OQ-9 |
| D-8 | No tenancy or PHI rules | Metrics and limits must not leak or mix tenants | BP-27, BP-28 |
| D-9 | KServe is assumed | It adds a controller and (in serverless mode) Knative for features HOPE already has in its own shell | §4.5 |
| D-10 | Nothing about scale-down or rollout safety | Removing a replica mid-request is a user-visible failure | BP-20 to BP-22 |

---

## 2. Current state evaluation (2026-11-10)

Paths starting with `deployment/` or `eks/` are in the `hope-v2-deployment` repo; all others are in `hope-v2`.

### 2.1 Model-serving tiers

| Workload | Replicas | GPU request | GPU selection | Rollout (unavailable / surge) | Startup budget | Grace | PDB | Autoscaler |
|---|---|---|---|---|---|---|---|---|
| `hope-stt` (live STT) | 1 | `nvidia.com/gpu: 1` | `runtimeClassName: nvidia` | 0 / 1 | 900 s | 120 s | yes | HPA 1–1 |
| `hope-stt-worker` (batch STT) | 1 | 1 | `runtimeClassName: nvidia` | 0 / 1 | 300 s | 60 s | yes | HPA 1–1, CPU 75 % |
| `hope-lmstudio` (LLM) | 1 | 4 (time-slice units) | `runtimeClassName: nvidia` | 1 / 0 | 900 s | 180 s | yes | HPA 1–1, CPU 90 % |
| `hope-vllm` (text generation) | **0** | 1 | `runtimeClassName: nvidia` | 0 / 1 | 360 s | 600 s | yes | none |
| `hope-vllm-<pool>-gpu<n>` (generated, e.g. `asr-gpu0`) | 1 per instance | **none** (card pinned by `CUDA_VISIBLE_DEVICES`) | `nodeSelector nvidia.com/gpu.present` | 1 / 0 | 600 s (+15 s `minReadySeconds`) | 600 s | yes | none |
| `hope-text`, `hope-nlp`, `hope-guardrail`, `hope-tts`, `hope-harness`, `hope-harness-worker` | 1 | none found in base | n/a | 0 / 1 (most) | about 150 s | not read | yes | CPU HPAs: text 1–1, nlp 1–1, guardrail 1–3, tts 1–3, harness 1–3, harness-worker 1–2 |

Evidence: `deployment/k8s/base/{stt,stt-worker,lmstudio,vllm,text,nlp,guardrail,tts-v2,harness,harness-worker}.yaml`, `deployment/k8s/vllm-pool/deployment.yaml:33-80`, `deployment/k8s/components/vllm-instance/kustomization.yaml:57-143`.

- Whether `hope-nlp`, `hope-guardrail` and `hope-tts` use a GPU by another route was **not confirmed**; W0 must settle it per environment.
- vLLM instances are **generated** by the gateway placement service (TASK-1165), one Deployment per (pool, card): `deployment/k8s/overlays/dev/vllm/asr-gpu0/kustomization.yaml`.
- Each pool has one ClusterIP Service selected by `vllm.hope/pool: <pool>` (`deployment/k8s/base/vllm-services.yaml:18-30`). The name `hope-vllm-asr` is load-bearing: the SYSTEM `AiProviderConnection` points at it. A new pool needs its Service added by hand.
- `maxSurge: 0` on GPU pools is deliberate: a surge pod cannot schedule on a fully allocated card.

### 2.2 Autoscaling today

| Object | Where | Metric | Min / max |
|---|---|---|---|
| HPA `hope-api` | `deployment/k8s/base/api.yaml:223-231` | CPU 75 % | 1 / 3 |
| HPA `hope-api` (prod) | `deployment/k8s/overlays/prod/hpa.yaml:10-18` | CPU 70 % | 2 / 5 |
| HPAs on other tiers | base files listed in §2.1 | CPU | see §2.1 |
| HPAs for EKS | `eks/components/scale-30-users/hpa.yaml` (included by `eks/overlays/aws-prod/kustomization.yaml:55`) | CPU 60–70 % | 2–8 |
| Cluster Autoscaler | `eks/cluster/addons/cluster-autoscaler.values.yaml:20-30` (EKS templates only) | Pending pods | node groups in `eks/cluster/cluster-aws-prod.eksctl.yaml` |

- No KEDA `ScaledObject`, no prometheus-adapter, no VPA and no Karpenter exist in either repo.
- No autoscaler reads a load signal. `TASK-1098` §3.5 lists this as bottleneck B7.
- The EKS design states it outright: "GPU tiers scale by commit, not by HPA", and adds that an autoscaler "on an unverified per-pod figure only automates the error" (`docs/aws-eks/11-capacity-and-scaling.md` §7.5). **Measure first** is therefore already house policy.
- Whether the `eks/` tree is deployed anywhere is **unknown** from the repo; its README calls it a template set.

### 2.3 Load signals that already exist

| Service | Metric | Type | Meaning | Fit as a scale signal |
|---|---|---|---|---|
| vllm | `hope_vllm_inflight{model}` | gauge | leases held on an engine (decoding) | good, once divided by the cap |
| vllm | `hope_vllm_queue_depth{model}` | gauge | requests waiting **for their engine to be loaded** (`apps/vllm/src/hope_vllm/core/metrics.py:64-66`) | **misleading name**: it is not the decode queue; do not scale on it alone |
| vllm | `hope_vllm_rejections_total{reason}` | counter | 429 `engine_saturated`, 503 `engine_capacity` | lagging; alert only |
| vllm | `hope_vllm_request_seconds`, `hope_vllm_asr_rtf` | histogram | latency, real-time factor | secondary signal |
| vllm (native) | `vllm:num_requests_waiting`, `vllm:num_requests_running`, `vllm:kv_cache_usage_perc` | gauge | engine queue, batch, KV cache | best primary signal for text engines. The README says native series are exported and alert `VllmKvCacheFull` already reads `vllm:kv_cache_usage_perc`, but **presence for the ASR engines was not verified live** |
| stt | `STREAMING_SESSIONS_ACTIVE`, `stt_worker_queue_depth{queue="stt_batch"}`, `ASR_BATCH_QUEUE_DEPTH`, `WORKER_JOBS_IN_PROGRESS` | gauge | live sessions, batch backlog | good (owned by TASK-1098 W3) |
| text | `ACTIVE_GENERATIONS`, `CONCURRENT_REQUESTS`, `QUEUE_SIZE`; `TTFT_SECONDS`, `QUEUE_WAIT_TIME` | gauge; histogram | generation load and waiting | good |
| guardrail | `GUARDRAIL_INFLIGHT`, `GUARDRAIL_QUEUE_DEPTH` | gauge | admission gate | good |
| nlp | `NLP_INFERENCE_QUEUE_DEPTH`, `NLP_INFERENCE_QUEUE_WAIT_SECONDS` | gauge; histogram | inference queue | good |
| tts | `TTS_ACTIVE_STREAMS` | gauge | live synth streams | good |
| harness | step duration histogram only; no Temporal backlog gauge found in the worker | | needs the Temporal scaler or an exported backlog |
| api | no load gauge found in `apps/api/src/observability/metrics.ts` | | CPU HPA stays |

- There are **no recording rules** in `deployment/k8s/base/prometheus/`; every consumer would have to repeat raw PromQL.
- The cap that `hope_vllm_inflight` must be compared against (`maxNumSeqs × inflightFactor`, `apps/vllm/src/hope_vllm/engine/pool.py:627-631`) is **not exported**, so a saturation ratio cannot be computed in Prometheus today.

### 2.4 Admission, limits and load shedding (already present)

| Layer | Behaviour | Evidence |
|---|---|---|
| Gateway rate limit | Counts **HTTP requests per window**. Tiers default / strict 10 / heavy 20 / relaxed 300 per 60 s. Buckets per tenant and per principal, IP fallback. Redis storage. 429 + `Retry-After` | `apps/api/src/modules/throttle/rate-limit-config.service.ts:12-23`, `tiered-throttler.guard.ts:34,113-139,504-530`, `throttle.module.ts:41-69` |
| Provider capacity | `maxConcurrentStreams` checked at streaming session open (429); `requestsPerMinute` at batch create; tenant → platform, null = unlimited | `packages/applications/src/services/provider-capacity/provider-capacity.service.ts:85-152`, `services/entitlements/provider-quotas.ts:17-117` |
| vLLM engine cap | lease beyond `maxNumSeqs × inflightFactor` → 429 `engine_saturated` + `Retry-After` | `apps/vllm/src/hope_vllm/engine/pool.py:627-631` |
| vLLM VRAM budget | evict idle LRU engine, else 503 `engine_capacity`; too big for the pool → 503 `VRAM_BUDGET_EXCEEDED` | `apps/vllm/README.md` §Pools and admission |
| vLLM drain | SIGTERM → 503 `draining` + `Retry-After`, in-flight decodes finish | `apps/vllm/README.md` §Drain |
| STT → vLLM client | retries 429 and transient 503 twice, honours `Retry-After` (0.5 s default, 2 s ceiling), then fails over | `apps/stt/src/stt/streaming/vllm_asr.py:51-53,88-94` |
| Guardrail gate | in-process concurrency gate, 503 + `Retry-After` after `max_wait_s` | `apps/guardrail/src/guardrail/core/concurrency.py:17-103` |
| Local STT | `max_concurrent_streams` from the execution profile | `apps/stt/src/stt/streaming/_runtime.py:200-261` |

Gaps: no limit is denominated in LLM tokens or audio seconds at the gateway; the capacity guards are per process, not fleet-wide (TASK-1098 B3, fixed in its W1).

### 2.5 Routing between callers and replicas

| Caller | Target | Balancing today |
|---|---|---|
| STT → vLLM ASR | `http://hope-vllm-asr:8867/v1` from the connection row | new HTTP client per request, so each request is spread by the Service; **not load-aware** |
| Gateway → NLP / guardrail | `NLP_URL`, `GUARDRAIL_URL` | keep-alive agent (`apps/api/src/common/gateway-http-agent.ts:73`, 32 free sockets): each socket stays on one pod, so new replicas receive traffic only as sockets recycle |
| Text → LLM engines | `baseUrl` from the connection row | client cached per (provider, base URL, credential); same keep-alive effect |

No client or proxy picks the least-loaded replica. Each vLLM replica does publish its in-flight count to Redis every 10 s (`vllm:residency:<pool>:<pod>`, TTL 30 s), which is the data a load-aware picker would need.

### 2.6 Model distribution and cold start

- Weights reach a pod through an **s3fs FUSE native sidecar** that mounts the `hope-models` bucket into an `emptyDir`; the sidecar is `privileged: true` (`deployment/k8s/vllm-pool/deployment.yaml:115-208`, same pattern in `base/stt.yaml` and `base/tts-v2.yaml`). An init container waits up to 60 s for the mount.
- Consequence for portability: any node in any cloud can serve a model if it reaches S3-compatible storage **and the cluster allows a privileged, FUSE-capable container**.
- Measured cold start: a vLLM ASR replica was resident 98.5 s after start on `dell` GPU0, including first JIT (TASK-1164). Probe budgets allow 300–900 s. Image pulls ran at about 57 KB/s on a node without the registry mirror (TASK-1098 §9.3).

### 2.7 Things that tie the manifests to one environment

| Hazard | Where | Applies to | Elsewhere |
|---|---|---|---|
| Privileged s3fs sidecar, bidirectional mount propagation | `vllm-pool/deployment.yaml:141,208`; `base/stt.yaml:106-173`; `base/tts-v2.yaml:97-164` | every environment | blocked on clusters that enforce the restricted pod security standard |
| Card pinned by `CUDA_VISIBLE_DEVICES`, no GPU request | `components/vllm-instance/kustomization.yaml:57-76` | k3s single node | EKS patch re-adds the request (`eks/overlays/aws-dev/patches/gpu-nodegroup-vllm-asr.yaml:12-14`) |
| GPU time-slicing (4 units per card, applied by hand) | `base/gpu-time-slicing.yaml:7,29-30` | k3s | none on EKS; a unit is not capacity |
| `runtimeClassName: nvidia` | `base/stt.yaml:32`, `base/vllm.yaml:35`, `base/lmstudio.yaml:36` | k3s | removed or redefined on EKS |
| `local-path` storage class; data tier on one node | `out-of-band/minio-bootstrap.yaml:414`; TASK-1098 §9.3 | k3s | `gp3` on EKS |
| Node-local hub cache (`hostPath`) | `base/nlp.yaml:285` | dev | empty on a new node |
| `cloudflared` tunnel as front door | `base/cloudflared.yaml` | k3s | ALB ingress on EKS |
| Pool Service added by hand | `base/vllm-services.yaml:14-16` | every environment | a new pool is not fully declarative |
| Base HPAs pinned 1–1 on GPU tiers | §2.1 | every environment | must be removed where a load-based scaler takes the same target |

`docs/deploying-to-any-kubernetes.md` (TASK-854) already sets the layering rule this ticket follows: *"If two environments could reasonably disagree about it, it does not live in `base/`."*

Note: TASK-1098 §9.3 says the model cache is node-local at `/mnt/data/models-cache`, while `docs/deploying-to-any-kubernetes.md:51,287-292` says TASK-855 replaced it with the bucket mount. W0 must confirm which is true per workload.

### 2.8 Environments and their GPU reality

| Environment | GPUs | Sharing | Can pod autoscaling add capacity? |
|---|---|---|---|
| dev k3s (`dell`) | 2× RTX 2000 Ada 16 GB | time-sliced ×4, fully subscribed | **No.** A time-slice shares one card's compute and has no memory isolation (TASK-1098 §9.2) |
| prod | 1× RTX A6000 48 GB | whole card | **No.** More throughput comes from more slots in one pod |
| EKS templates | `g5.2xlarge` groups: STT up to 8 nodes, LLM 2–3; taint `nvidia.com/gpu=true:NoSchedule`; no time-slicing | one pod per GPU node | **Yes**, with the node layer |
| Next GPU box (TASK-1098 OD-8) | to be decided | to be decided | **Yes**, up to its free whole GPUs |
| orbstack, staging, standalone | local or none | n/a | no |

Benchmark and quantisation results do not transfer between GPU models (hub memory `gpu-estate-dev-vs-prod`).

### 2.9 Capacity numbers measured so far

| Source | Result | Hardware |
|---|---|---|
| TASK-1164 AC-2 | vLLM Whisper fp16, `maxNumSeqs` 64, 6 GiB: **52.4 audio-seconds per second at 64 concurrent**, peak 6068 MiB | `dell` GPU0, RTX 2000 Ada |
| TASK-1098 §11 | whisper.cpp p95 end-of-utterance to final: 0.7 s at 1 stream, 10.4 s at 8, 80.1 s at 12, 128 s at 16; of 32 requested, 20 started and 12 were refused 503 | dev cluster |
| TASK-1130 F-19 | one LM Studio model: median 13.0 s at 1 call, 52.1 s at 8; time to first token 0.9 s → 5.8 s | not stated |
| TASK-1130 F-36 | 4 of 10 long summaries failed at 4× concurrency; all passed alone | not stated |

No per-replica knee has been measured for vLLM text, TTS, NLP or guardrail.

### 2.10 Decisions already made that bind this ticket

| Decision | Rule |
|---|---|
| TASK-1098 OD-7 | Install KEDA through the deployment repo; Git is the only write path |
| TASK-1098 OD-5 | Over capacity: refuse with 429 + `Retry-After`; batch jobs queue, they are not refused |
| TASK-1098 OD-3 | No pod holds state another pod cannot pick up |
| TASK-1098 OD-4 | Per-tenant caps are governed settings, tenant → SYSTEM |
| TASK-1098 OD-6, hub memory `no-model-load-without-approval` | No model load or unload without owner approval, naming the model |
| TASK-1098 §9, OD-8 | GPU capacity, not pod count, is the ceiling; `maxReplicaCount` = free GPU units; never over-pack a card |
| TASK-1164 OD-2 | Load / pin / unload is declarative through `vllm.pools`; a call aimed at one replica lands on a random pod |
| TASK-1165 OD-1 to OD-4 | Placement is written to Git by the gateway through a merge request; one Deployment per (pool, card), card by physical index; headroom 1 GiB per card |
| TASK-1150 OD-6, OD-16 | Live paths use fewer retries and a few-second budget; one retry layer |
| `docs/aws-eks` D7, §7.5, §7.6 | Managed node groups first; GPU tiers scale by commit until per-pod numbers are measured; Karpenter when GPU cost matters |
| `00-project-context.md` | No hardcoded configuration; tenant → SYSTEM; `X-Tenant-Id` on internal calls |

---

## 3. Best practices

Status: **Met** (HOPE does it), **Partial**, **Gap**. Sources are listed in §9; statements marked *(general)* are established practice not tied to one source.

### A. Scale signal and pod autoscaling

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-1 | Scale on a **leading load signal from the model server**: queue depth first, latency second, memory backstop third. Never on CPU or GPU utilisation | A batching server sits near 100 % GPU across a wide range of load, so utilisation cannot tell "busy" from "overloaded" (AWS, GKE guidance) | **Gap**: every HPA is CPU |
| BP-2 | Express the signal **per replica** as a saturation ratio (in-flight ÷ cap), so one threshold works on any card and any replica count | Raw counts depend on the card and the model | **Gap**: the cap is not exported (§2.3) |
| BP-3 | Set the threshold from a **load test of one replica**: find the knee, target 60–80 % of it. Start queue-depth targets low (3–5 waiting requests) and raise them | An untested threshold automates a guess (GKE; AWS; `docs/aws-eks` §7.5) | **Partial**: knees known for ASR only |
| BP-4 | Define signals once as **Prometheus recording rules**, and let dashboards, alerts and the scaler read the same series | One definition; no drift between what pages and what scales | **Gap**: no recording rules |
| BP-5 | Give the scaler a **safe fallback**: if the metrics store is unreachable, hold the last or a fixed replica count, and alert | A broken scrape must not scale a GPU tier to its minimum *(general; KEDA `fallback`)* | **Gap** |

### B. Capacity ceiling and the node layer

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-6 | Treat autoscaling as **two stages**: pods first, then nodes. Pending GPU pods trigger node provisioning | Without free GPUs a new pod only waits (AWS) | **Partial**: Cluster Autoscaler exists in EKS templates only |
| BP-7 | Cap replicas at **whole free GPUs**. Do not count time-slice units as capacity and do not autoscale onto a shared card | A time-slice adds no compute and no memory isolation (TASK-1098 §9.2) | **Met** as a rule; not enforced by a check |
| BP-8 | When the ceiling is reached, **say so**: alert "at maximum and still saturated" | On fixed hardware the remedy is a purchase or a placement change, not a scaler | **Gap** |

### C. Cold start and model distribution

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-9 | Keep a **warm minimum of one replica** per live-path pool; no scale-to-zero on live paths | Cold start is 100–900 s (§2.6); a clinician cannot wait for it | **Met** (pins, fixed replicas) |
| BP-10 | Keep **headroom**: scale before saturation, sized so the spare capacity covers the ramp during one cold start | Reactive scaling arrives minutes late | **Gap** |
| BP-11 | **Pre-scale on a schedule** where load is predictable (clinic hours) | Consultation load is diurnal; a cron trigger removes the morning cold start *(general; KEDA cron scaler)* | **Gap** |
| BP-12 | Shorten cold start: verified weights read from local or near storage, images pre-pulled or mirrored, engine build cached | Each minute saved is headroom not needed | **Partial**: bucket mount and offline mode are in place; no image pre-pull; registry mirror is per node by hand |
| BP-13 | Gate traffic on **real readiness**: a replica is Ready only when its pinned model is resident | Otherwise the first requests after scale-up fail | **Met** (`/health/startup` stays 503 until pins are resident) |

### D. Admission, shedding and priority

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-14 | **Admission control at the model server**: bounded in-flight work; refuse beyond it with 429 + `Retry-After` | Queues that grow without bound turn overload into timeouts for everyone | **Met** |
| BP-15 | **Fleet-wide and per-tenant limits**, not per-process ones | A per-pod guard multiplies when pods multiply; one tenant must not starve the rest | **Partial**: TASK-1098 W1 |
| BP-16 | **Separate live from batch**: batch queues and may be pre-empted; live is refused fast or served | Different latency budgets need different treatment | **Partial**: batch queue exists; priority classes exist only in EKS templates (`eks/out-of-band/priorityclasses.yaml`) |
| BP-17 | Limit in the **unit the resource is spent in**: concurrent streams or audio seconds for speech, tokens for LLM | A request count hides a 60-minute stream behind one request | **Partial**: stream caps exist; no token or audio-second budget (OQ-9) |

### E. Routing

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-18 | Make sure **new replicas receive traffic**: avoid long-lived connections that stay on old pods | Scaling out does nothing if callers keep their sockets | **Partial**: fine for STT → vLLM; keep-alive agents elsewhere (§2.5) |
| BP-19 | At two or more replicas, prefer **load-aware routing** (least in-flight, or an endpoint picker reading queue depth and cache state) over round-robin | Request cost varies widely; even spreading is not even load | **Gap**, irrelevant at one replica (OQ-6) |

### F. Rollout, scale-down and disruption

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-20 | **Scale up fast, scale down slowly**: no stabilisation on the way up; a window of several minutes and one replica at a time on the way down | A replica costs minutes to bring back (GKE: default scale-down window 5 minutes) | **Gap** (nothing scales) |
| BP-21 | **Drain before exit**: stop taking work, finish in-flight work, grace period longer than the longest request | Scale-down must not cut a decode | **Met** for vLLM (600 s grace, drain); check per tier |
| BP-22 | **PodDisruptionBudgets** and node-autoscaler protection for pods with in-flight work | Node consolidation is another kind of scale-down | **Met** for PDBs; node side not configured |
| BP-23 | **One owner for `replicas`**: where a scaler owns it, GitOps must not write it | Otherwise Argo and the scaler undo each other on every sync | **Gap** (OQ-4, §4.3) |

### G. Observability

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-24 | Alert on **saturation, rejection, scaler health, and pods Pending on GPU** | These are the four ways scaling fails | **Partial**: `VllmSaturated`, `VllmAdmissionRejected`, `VllmKvCacheFull`, `VllmAsrSlow` exist; scaler and Pending alerts do not |
| BP-25 | Record **time-to-ready** for each scale-up and keep it on a dashboard | It is the number that sizes headroom | **Partial**: `model_load_seconds` exists; no end-to-end figure |
| BP-26 | **Never reuse a metric name with a new meaning** | A reused name once corrupted gateway logic (hub memory `metric-name-semantics-collide`) | rule to follow |

### H. Security, tenancy and PHI

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-27 | **No tenant and no content in metric labels**; scaling decisions are fleet-level | Cardinality and PHI | **Met** (`apps/vllm/README.md` §Metrics) |
| BP-28 | The scaler gets **least privilege**: read metrics, scale named targets; network policy allows only that | It is a new controller with write access to workloads | to build |
| BP-29 | HOPE scales **only its own engines**. A tenant's self-hosted endpoint is the tenant's to scale; HOPE only fails over along the TASK-1150 order | Ownership and egress rules | **Met** by design |

### I. Portability

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-30 | **Portable core, thin adapter**: everything that is not node provisioning, storage class, ingress or identity is identical in every environment | The rule in `docs/deploying-to-any-kubernetes.md` §1 | **Partial**: true for workloads; no scaling layer yet |
| BP-31 | Use **open, vendor-neutral parts**: Prometheus, KEDA, NVIDIA GPU Operator or device plugin, DCGM exporter, Kustomize, Argo CD, S3-compatible storage | Each runs on any conformant Kubernetes | **Met** for all but KEDA |
| BP-32 | Request GPUs through the **Kubernetes resource API** wherever a scheduler or node autoscaler must see them | A card pinned by environment variable is invisible to both | **Partial**: pinned on k3s by design (TASK-1165 OD-3) |
| BP-33 | Validate every overlay by **rendering it in CI** with assertions | A scaling component that silently changes an overlay it was not meant for is a production incident | **Met** as a pattern (`docs/deploying-to-any-kubernetes.md` §5) |

### J. Cost

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-34 | In the cloud, let empty GPU nodes be **removed after a delay**, and consider interruptible capacity for batch only | Idle GPUs are the largest line item; live PHI paths should not ride interruptible nodes *(general)* | EKS templates: scale-down after 10 min; GPU groups do not scale to zero |
| BP-35 | **Fill a card before adding one**: raise slots and batch size in one replica up to the knee | Throughput per card comes from batching, not pod count (TASK-1098 §9.2) | **Met** as a rule |

### K. Verification

| # | Practice | Why | HOPE status |
|---|---|---|---|
| BP-36 | **Load-test per card model**, then test scale-up, scale-down and replica loss under load | Results do not transfer between GPUs; the failure cases are where users get hurt | **Partial**: TASK-1098 W0 and W4 cover STT |

---

## 4. Target design

### 4.1 Four layers

```
Layer 4  Route by load        least-loaded replica            only when a pool has 2+ replicas
Layer 3  Scale nodes          environment adapter              only where GPUs can be added on demand
Layer 2  Scale pods           KEDA + Prometheus, per pool      only where whole GPUs are free
Layer 1  Protect and observe  admission, 429/503, metrics,     ALWAYS, every environment
                              alerts, drain, verified weights
```

Layer 1 is the standard everywhere, including a single-GPU box. Layers 2 to 4 are switched on per environment by the overlay.

### 4.2 Portable core and environment adapter

| Concern | Portable core (same everywhere) | Environment adapter (overlay) |
|---|---|---|
| Load signals | recording rules `hope:inference_*` in base | none |
| Pod scaling | Kustomize component `inference-autoscaling` (KEDA `ScaledObject` per opted-in target) | which targets opt in; min, max, thresholds, schedule |
| Replica ceiling | rule: max ≤ whole free GPUs | the number, per pool |
| GPU allocation | `nvidia.com/gpu` request where a scheduler must see the GPU | k3s pinned instances keep `CUDA_VISIBLE_DEVICES` (TASK-1165) |
| Node scaling | none | Cluster Autoscaler or Karpenter (AWS), node-pool autoscaler (AKS, GKE), none (fixed self-hosted) |
| Weights | verified publish + read-only bucket mount | S3 endpoint, credentials, whether privileged sidecars are allowed |
| Front door, storage class, identity | none | per environment (already so since TASK-854) |

### 4.3 Environment matrix

| Environment | Layer 1 | Layer 2 | Layer 3 | Layer 4 |
|---|---|---|---|---|
| dev k3s (shared, time-sliced cards) | on | **off** for GPU tiers; placement stays console-driven (TASK-1165) | none | off |
| prod, one A6000 | on | **off** for GPU tiers; tune slots in one pod | none | off |
| Self-hosted with spare whole GPUs | on | on, max = spare GPUs | none; at-ceiling alert | when 2+ replicas |
| AWS EKS | on | on | Cluster Autoscaler now (D7); Karpenter later (§7.6) | when 2+ replicas |
| Azure AKS, Google GKE | on | on | managed node-pool autoscaler | when 2+ replicas |
| orbstack, standalone | on | off | none | off |

CPU-only tiers (`hope-api`, harness, and NLP or guardrail where they run on CPU) keep their CPU HPAs; a queue-depth trigger may be added to them in any environment because CPU nodes have no GPU ceiling.

### 4.4 Signal per tier

| Tier | Primary signal | Secondary | Backstop | Min | Owner |
|---|---|---|---|---|---|
| vLLM ASR pool | in-flight ÷ cap per replica | p95 `hope_vllm_request_seconds`, `hope_vllm_asr_rtf` | rejections | 1 | this ticket |
| vLLM text (`hope-vllm`, 0 replicas today) | `vllm:num_requests_waiting` per replica | time to first token p95 | `vllm:kv_cache_usage_perc` | 1 when enabled | this ticket |
| LM Studio | text `QUEUE_SIZE` / `ACTIVE_GENERATIONS` | `TTFT_SECONDS` p95 | GPU memory headroom | 1 | this ticket; stays "by commit" until measured |
| TTS | `TTS_ACTIVE_STREAMS` per replica | synth latency | none | 1 | this ticket |
| NLP, guardrail | queue-depth gauges | queue wait p95 | CPU | 1 | this ticket |
| Live STT (`hope-stt`) | fleet session gauge | end-of-utterance latency | none | 1 | **TASK-1098 W3** |
| Batch STT worker | Temporal backlog per pool | job wait | none | 1 | **TASK-1098 W3** |
| Harness worker | Temporal backlog | activity latency | CPU | 1 | this ticket (CPU, low risk) |
| `hope-text` | not scaled: one process by constraint (`docs/aws-eks` §7.1) | | | 1 | out of scope |

Thresholds, cooldowns and maxima are **not chosen in this draft**. They come from W0 and live in the overlay.

### 4.5 Design choices and what was rejected

| Choice | Decision | Reason |
|---|---|---|
| Pod scaler | **KEDA with the Prometheus scaler** | Already decided (TASK-1098 OD-7); portable; reads the same recording rules; supports fallback and cron triggers. KEDA 2.20 was the newest release seen on 2026-11-10; pin at install and check the Kubernetes version it supports |
| prometheus-adapter | rejected | Second way to do the same thing; no fallback or schedule |
| KServe | **not adopted** | It would replace the pool shell that carries tenant resolution, VRAM admission, pin / evict and the residency heartbeat, and its serverless mode needs Knative. HOPE needs only the scaler, which KEDA gives without it |
| Separate AI gateway (Envoy AI Gateway and similar) | **not adopted** | The NestJS gateway already does auth, tenancy, rate limits and provider fallback |
| Gateway API Inference Extension | **spike only** (OQ-6) | `InferencePool` is v1, but the project's stated focus is large language models on OpenAI-style chat endpoints; HOPE's first multi-replica pool is ASR behind its own shell and metrics. Needs a Gateway API implementation in the cluster |
| Scale-to-zero | **no** on live paths (OQ-5) | Cold start of minutes |
| Replica ownership for generated vLLM instances | **open** (OQ-4) | One Deployment per (pool, card) with a pinned card cannot be scaled by raising `replicas` |
| Node autoscaler on AWS | Cluster Autoscaler stays (OQ-7) | Existing decision D7 |
| GPU sharing | whole GPUs for scaled pools | Time-slices are not capacity. Dynamic Resource Allocation is stable in Kubernetes 1.34 but needs a vendor driver; revisit later (OQ-10) |

### 4.6 Rules the build must follow

1. A scaled target has **exactly one** autoscaler. The base CPU HPA for that target is removed in the same overlay.
2. Argo CD **ignores `spec.replicas`** on scaled targets, and their manifests do not set it.
3. `maxReplicaCount` is declared next to the pool's whole free GPU count; a CI check fails the build when it is larger.
4. A scaler is never attached to a target on a time-sliced or pinned card.
5. Scale-down removes one replica at a time, after a stabilisation window longer than the measured time-to-ready.
6. Every scaler has a `fallback` and a paired alert.
7. A change to a Prometheus rule file, the scrape config or a dashboard **recreates Prometheus and rolls Grafana** in every environment that syncs it (the files are hashed `configMapGenerator` output; there is no manual reload, and a rule file Prometheus rejects is a crash-looping pod, which is why the `prometheus-config` CI job exists). A placeholder image digest wedges the whole Argo sync. *(Corrected 2026-11-10: the draft said a manual reload was needed, which was true until the TASK-1005 fix.)*
8. Autoscaling changes **replica count only**. Which model a pool loads stays with `vllm.pools` and the owner's approval (OQ-1).

---

## 5. Requirement analysis

### 5.1 Acceptance criteria

| # | Given | When | Then |
|---|---|---|---|
| AC-1 | the deployment repo | the standard is merged | `docs/inference-scaling.md` holds §3 and §4 of this ticket as the living standard, linked from `docs/deploying-to-any-kubernetes.md` §3.3 and `docs/aws-eks/11-capacity-and-scaling.md` §7.5 |
| AC-2 | a vLLM replica serving requests | Prometheus scrapes it | the engine cap is exported under a **new** metric name, and a recording rule gives saturation per replica and per pool as a ratio between 0 and 1 |
| AC-3 | the native `vllm:*` series | checked on a running ASR engine and a text engine | presence of `vllm:num_requests_waiting` and `vllm:num_requests_running` is recorded as fact for each; where absent, the ratio from AC-2 is the primary signal |
| AC-4 | recording rules for every tier in §4.4 owned by this ticket | `promtool test rules` runs | each rule has a test with a known input and expected output |
| AC-5 | the `inference-autoscaling` component | each overlay is rendered | overlays that did not opt in render no `ScaledObject` and no `keda.sh` resource, and differ from before **only** by the Layer 1 changes of W1 (rules ConfigMap, dashboard ConfigMap and the hash-suffix rollouts they cause); an opted-in overlay renders one `ScaledObject` per named target, no CPU HPA on that target, and no `spec.replicas` |
| AC-6 | a pool with `maxReplicaCount` above its declared whole free GPUs, or a scaler aimed at a pinned or time-sliced instance | CI runs | the build fails with a message naming the pool |
| AC-7 | an environment with two or more whole free GPUs and one replica at its measured knee | load rises past the threshold | a second replica is requested at once, takes traffic only after it is Ready, and time-to-ready is recorded; refusals during the wait are 429 or 503 with `Retry-After`, never a timeout |
| AC-8 | two replicas under falling load | the scaler removes one | no in-flight request fails; the removed replica drains; removal waits for the stabilisation window |
| AC-9 | a scaled target | Argo CD syncs | the replica count set by the scaler is not reverted, and the app stays Synced |
| AC-10 | Prometheus unreachable from the scaler | the outage lasts longer than the fallback threshold | replicas hold at the fallback count and an alert fires |
| AC-11 | a pool at its maximum and still saturated for the alert window | on any environment | alert `InferenceAtCapacityCeiling` fires with the pool name and a runbook link |
| AC-12 | a GPU pod Pending longer than the node-provision budget | on an environment with a node layer | an alert fires; on AWS the node group grows and the pod schedules |
| AC-13 | a pool with two or more replicas under mixed load | traffic is measured for a fixed period | the per-replica in-flight spread is recorded; the routing decision (keep the Service, or build load-aware picking) is written into this README |
| AC-14 | the gateway keep-alive agent and the text client cache | a tier scales from one to two replicas | the new replica receives a fair share of new requests within a stated time, or the client is changed so it does |
| AC-15 | the scaler's service account and network policy | reviewed | it can read metrics and scale only the named targets; nothing else |
| AC-16 | the runbook | an operator follows it | they can enable scaling for a pool in a new environment, read the dashboard, and turn scaling off |

### 5.2 Out of scope

- The speech-to-text scalers, fleet admission counters and Redis session state (TASK-1098 W1 to W3).
- Pool placement, reservation and GPU inventory (TASK-1165).
- Token or audio-second budgets at the gateway (OQ-9).
- Replacing the s3fs sidecar (OQ-8).
- Scaling the data tier (Postgres, Redis, MinIO, Temporal, Vault).
- Any model load, unload or download; any new model.
- Provisioning a cluster on a new cloud. The standard says what such a cluster needs; standing it up is its own ticket.
- Bare-metal node provisioning (Cluster API and similar).

### 5.3 Assumptions

- A1: KEDA is installed once per cluster. Whichever of TASK-1098 W3 and this ticket's W2 lands first installs it; the other reuses it.
- A2: Prometheus stays the single metrics store in every environment.
- A3: Scaled pools run one replica per whole GPU.
- A4: The dev cluster stays fully subscribed, so AC-7, AC-8 and AC-13 cannot be proven on it (OQ-2).
- A5: Model-load time stays in the 100–900 s range, so live pools keep a warm minimum of one.

---

## 6. Open questions (owner) and recommended answers

| # | Question | Recommended answer |
|---|---|---|
| OQ-1 | A scale-up starts a replica that loads the pool's pinned model. Does the "no model load without approval" rule allow that? | Treat enabling a scaler for a pool as a **standing approval** for that pool's pinned models, bounded by its maximum, recorded in the overlay with date and approver. Dev stays manual |
| OQ-2 | Where is live autoscaling proven, given dev and prod have no spare whole GPU? | Build and render-test everywhere now; prove AC-7, AC-8, AC-13 on the first environment with two whole free GPUs (the OD-8 GPU box or an EKS environment). Until then only Layer 1 work ships to dev and prod |
| OQ-3 | Which ticket installs KEDA? | TASK-1098 W3 as planned; this ticket supplies the shared component and rules. If this ticket's W2 is ready first, it installs and TASK-1098 reuses |
| OQ-4 | Generated vLLM instances are one Deployment per (pool, card). How do they scale? | On fixed self-hosted cards: **not by a scaler**; placement stays console-driven and the at-ceiling alert recommends a change. Where GPUs are requested through the resource API (cloud, or a box of unshared GPUs): the placement service writes **one** Deployment per pool without `replicas`, and the scaler owns the count. Needs a small change in TASK-1165's generator |
| OQ-5 | Scale-to-zero? | No for live pools. Allow later for batch-only or off-hours pools, by schedule |
| OQ-6 | Load-aware routing: build it, adopt Gateway API Inference Extension, or keep the Service? | Measure first (AC-13). If the spread is poor, the smallest fix is a least-in-flight choice using the Redis residency heartbeat. Run the Inference Extension as a time-boxed spike for text generation only |
| OQ-7 | Node autoscaler on AWS | Keep Cluster Autoscaler (D7). Revisit Karpenter when GPU cost is the main line item (§7.6) |
| OQ-8 | The privileged s3fs sidecar blocks clusters that forbid privileged pods | Keep it; state the requirement in the standard. Open a follow-up to compare a CSI object-storage driver, a ReadOnlyMany volume, and OCI image volumes once a target cluster forbids privileged pods |
| OQ-9 | Token or audio-second budgets at the gateway | Out of scope here. Stream caps already exist; file a follow-up if a tenant-fairness problem is measured |
| OQ-10 | Dynamic Resource Allocation instead of the device plugin and time-slicing | Not now. Revisit when the cluster Kubernetes version and the NVIDIA driver both support it in production |

---

## 7. Implementation plan

No code or manifest is written before owner approval. Waves W1 to W5 each wait for an explicit go.

### W0: Measure (no production code)

1. Confirm per workload and per environment which tiers use a GPU and how weights arrive (§2.1, §2.7 notes).
2. Confirm on a running engine which native `vllm:*` series exist (AC-3).
3. Per tier in §4.4 owned here, find the single-replica knee on each target card; reuse TASK-1098 W0 tooling and its 70–80 % admission rule. **Each model load needs the owner's approval, naming the model.** All GPU experiments go through `ssh gpu` under the hub rule `gpu-experiments-via-ssh-gpu`.
4. Measure time-to-ready end to end: schedule, image pull, mount, engine build, pin resident.
5. Output: a table of knee, target threshold, time-to-ready and headroom per tier and card, appended to this README.

### W1: Signals (`hope-v2` `apps/vllm`; deployment repo `base/prometheus`, `base/dashboards`)

1. Export the engine cap under a new metric name; add tests.
2. Add recording rules `hope:inference_*` with `promtool` tests.
3. Add alerts: at-ceiling, scaler fallback, GPU pod Pending. Add dashboard panels for saturation and time-to-ready.
4. Ships to every environment: it is Layer 1.

### W2: Pod autoscaling (deployment repo)

1. KEDA install through Argo, pinned (shared with TASK-1098 W3; OQ-3).
2. Component `deployment/k8s/components/inference-autoscaling`: `ScaledObject` template, fallback, scale-down behaviour, optional cron trigger.
3. Remove the base CPU HPA and `spec.replicas` for opted-in targets; Argo `ignoreDifferences` on replicas.
4. CI guards for AC-5 and AC-6; scaler RBAC and network policy (AC-15).
5. If OQ-4 is accepted: the generator change for cloud-shaped pools (coordinated with TASK-1165).

### W3: Node layer adapters

1. AWS: check Cluster Autoscaler settings against GPU groups (scale-down delay, protection of pods with in-flight work, Pending-pod budget). No Karpenter.
2. Write the adapter requirements for AKS, GKE and fixed self-hosted into the standard. No build for clusters that do not exist.

### W4: Routing

1. Measure the spread (AC-13) and the keep-alive effect (AC-14).
2. Decide and record. Build only if the measurement calls for it.
3. Optional spike: Gateway API Inference Extension for text generation.

### W5: Verify and document

1. Load test: ramp past one replica, hold, ramp down. Kill a replica under load. Scale down under load.
2. Publish `docs/inference-scaling.md` and the runbook; cross-link (AC-1, AC-16).
3. Update this README with results; move lessons to hub memory.

### Contracts (frozen 2026-11-10, before lanes)

| # | Contract | Value |
|---|---|---|
| C-1 | New vLLM gauge | `hope_vllm_inflight_limit{model}`: the lease cap of a resident engine, `(maxNumSeqs or default) × inflightFactor`, the same value `engine/pool.py` compares `inflight` against. Set when the engine is resident, removed when it is unloaded. `hope_vllm_inflight` and `hope_vllm_queue_depth` keep their names and meanings |
| C-2 | Recording rules | File `deployment/k8s/base/prometheus/inference.rules.yml`. Series, all labelled `{service, pod}` using the labels the scrape already attaches: `hope:inference_replica_saturation:ratio` (active ÷ cap, only where a cap is exported), `hope:inference_replica_active:sum` (work in progress), `hope:inference_replica_waiting:sum` (work waiting). Per service: `hope:inference_service_saturation:avg{service}`, `hope:inference_service_replicas:count{service}` |
| C-3 | Alerts | Same file. `InferenceAtCapacityCeiling`, `InferenceScalerFallback`, `InferenceGpuPodPending`. Severity `ticket`. Numbers are provisional until W0 and say so in the annotation |
| C-4 | Rule tests | New file `deployment/k8s/base/prometheus/inference-rules.test.yml`. `alert-rules.test.yml` and `platform.rules.yml` are not edited |
| C-5 | Autoscaling component | `deployment/k8s/components/inference-autoscaling/`, consumed per target the way `components/vllm-instance` is. Examples that CI renders: `examples/gpu-pool/` and `examples/cpu-tier/` inside it |
| C-6 | ScaledObject marks | label `scaling.hope/managed: "true"`; annotation `scaling.hope/gpu: "true"\|"false"`; for GPU targets annotation `scaling.hope/whole-free-gpus: "<int>"`. `spec.fallback` is always set. The scaler query reads only C-2 series |
| C-7 | CI guard | `scripts/check-autoscaling.py <rendered.yaml>…`, wired as job `autoscaling` in `.gitlab-ci.yml`. Fails when: `maxReplicaCount` > `whole-free-gpus`; a GPU target has no `nvidia.com/gpu` limit or sets `CUDA_VISIBLE_DEVICES`; an HPA not owned by KEDA targets the same workload; the target sets `spec.replicas`; `spec.fallback` is missing; a rendered overlay that carries no `scaling.hope/managed` object contains a `keda.sh` resource |
| C-8 | KEDA install | New files only, under `deployment/k8s/components/keda/`, following the repo's existing add-on pattern, version pinned. **No overlay and no Argo Application references it** |
| C-9 | Standard and runbook | `docs/inference-scaling.md` and `docs/inference-scaling-runbook.md` in the deployment repo |

Changes to the contracts made during the build (2026-11-10):

| # | Change | Why |
|---|---|---|
| C-2 | Series also carry `namespace` | kube-state-metrics joins must be namespace-safe; the scrape attaches it |
| C-3 | `InferenceGpuPodPending` waits 20m; `InferenceScalerFallback` has a second branch (a KEDA HPA exists in a scraped namespace but has no input series) | node provisioning may take 15 min on AWS; KEDA's own metrics are not scraped until its install step |
| C-5 | The Component is at `components/inference-autoscaling/component/`; a third example `examples/suffixed-pool/`; a per-target Role in `component/rbac.yaml` | Kustomize refuses a component whose folder contains its consumer; name references under a suffix; AC-15 |
| C-8 | `components/keda/` holds `values.yaml`, `install/` (hand-written RBAC, two admission policies, network policies, Prometheus discovery), `example-env/`, `platform-rbac/`, `platform-ingress/`, `prometheus-scrape-job.yml`; KEDA 2.21.0 pinned by chart sha256 and image digests; KEDA's admission webhook disabled | AC-15 could not be met with the chart's own roles |
| C-10a | GPU ScaledObject must carry `scaling.hope/model-load-approval: "<YYYY-MM-DD> <approver>"` | makes OD-1 (standing approval) checkable |
| C-10b | Triggers: `prometheus` (at least one) and `cron` only; no `authenticationRef`; in-cluster `http://` server address; query exactly `sum(<replica series>{service="<target>",namespace="<ns>"})` | closes an exfiltration path and empty-query scalers |
| C-10c | `ScaledObject` is the only object of any `keda.sh` API group a render may contain | same |
| C-10d | The CPU example is a generic workload, not a HOPE tier | no HOPE CPU tier is scraped per replica today |

**Signal v2 (owner decision OD-14, 2026-11-10: "Yes, change it"; frozen before the second lane run).** The dev workload test (§8.9, E-3) showed that in-flight ÷ lease cap is not an early signal. The scale and alert signal becomes **latency plus engine queue**; the ratio stays as a backstop.

| # | Contract | Value |
|---|---|---|
| C-11a | New recording rule | `hope:inference_replica_latency_p95:seconds{namespace, service, pod}`: p95 of `hope_vllm_request_seconds` for `kind="asr"` over a 2-minute rate window, per vLLM replica. A replica that is scraped and has had no request in the window reads **0**, not "no data" (same reason as the idle-replica rule for saturation). A replica that is not scraped produces no sample. Only vLLM ASR for now; no other tier exports a comparable histogram to this rule set |
| C-11b | `InferenceAtCapacityCeiling` | Fires when a service is **overloaded** and **cannot add replicas** (unchanged second half). Overloaded = any of: replica latency p95 above 1 s (provisional product bar for one ASR window; measured 0.3 s healthy, 1.0 s at the live knee, above 2.5 s overloaded on the dev card); mean engine queue over 5 minutes of 1 or more (`hope:inference_replica_waiting:sum`); saturation average above 0.9 (backstop). `for: 10m`. The description names which clause fired where PromQL allows it, and says the numbers are provisional |
| C-11c | Scaler template | Two `prometheus` triggers. Queue: `sum(hope:inference_replica_waiting:sum{service="<target>",namespace="<ns>"})`, `metricType: AverageValue`. Latency: `max(hope:inference_replica_latency_p95:seconds{service="<target>",namespace="<ns>"})`, `metricType: Value`. Thresholds stay consumer-set placeholders from a load test. A saturation trigger is optional and never the only one |
| C-11d | Guard | Allowed query forms: `sum(<S>{…})` with `<S>` one of the saturation, active or waiting series and `metricType: AverageValue`; `max(<L>{…})` or `avg(<L>{…})` with `<L>` the latency series and `metricType: Value`. Matcher rules unchanged (equality only, `service` = target, non-empty `namespace`). **A ScaledObject whose prometheus triggers are saturation only is a violation**: at least one trigger must read the waiting or the latency series |
| C-11e | Dashboard | One more panel in the "Scaling" row, titled "Request latency p95 (scale signal)", reading the C-11a series with a line at 1 s; the "Replica saturation" description says it is a backstop |

### Lanes (run of 2026-11-10)

One writer per file. Lanes run only the test files they create or change; the orchestrator runs the close gates once after the merge. No lane pushes, installs packages, touches a cluster, loads a model or edits another lane's files.

| Lane | Repo, branch | Owns | Agent, model, effort | Why this tier |
|---|---|---|---|---|
| V | `hope-v2`, worktree off `dev-2.3` | `apps/vllm/src/hope_vllm/core/metrics.py`, `engine/pool.py`, one new unit test file, `apps/vllm/README.md` §Metrics | `hope-lane`, sonnet, medium | one package, one gauge, exact contract |
| R | deployment, `task-1174-lane-rules` | `base/prometheus/inference.rules.yml`, `base/prometheus/inference-rules.test.yml`, the rules entry in `base/kustomization.yaml` | `hope-lane-deep`, opus, medium | PromQL that pages people and later drives a scaler; needs judgement on joins and absent series |
| D | deployment, `task-1174-lane-dash` | `base/dashboards/vllm.json` | `hope-lane`, sonnet, low | mechanical panels on frozen series names |
| K | deployment, `task-1174-lane-scaler` | `components/inference-autoscaling/**`, `components/keda/**` | `hope-lane-deep`, opus, medium | Kustomize component design, replica ownership, RBAC and network policy |
| C | deployment, `task-1174-lane-ci` | `scripts/check-autoscaling.py`, its fixtures and tests, `.gitlab-ci.yml` | `hope-lane`, sonnet, medium | script against a frozen contract with fixture tests |
| N | deployment, `task-1174-lane-docs` | `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md`, cross-links in `docs/deploying-to-any-kubernetes.md` and `docs/aws-eks/11-capacity-and-scaling.md` | `hope-lane`, sonnet, medium | writing from §3 and §4 of this README; W3.1 review of the Cluster Autoscaler values is read-only |
| S | both repos, read-only | nothing | `hope-scout` | settles the §2.1 / §2.7 notes (GPU use and weights per tier) and the AC-14 keep-alive question |
| Orchestrator | both | this README, merges, AC-3 live read, close gates | | |
| Review | merged result, read-only | nothing | `hope-reviewer` ×2, opus, high: correctness lens; security and tenancy lens | the verdict stage is not downshifted |

Merge order in the deployment repo: R, D, K, C, N into `task-1174-inference-scaling` (base `origin/main`). Files are disjoint, so the order only fixes the log.

Coordination with the session running TASK-1171, 1172, 1173 and 1175 (worktrees `.claude/worktrees/task-117*`): its lanes are in `apps/stt`, `apps/api`, `packages/applications`, `packages/py-env`, `packages/vox-node`, `apps/admin-console`. TASK-1174 touches none of those, runs no install, DB or infra command, and does not stash or switch branches in the primary checkout. The ownership list was sent to that session on 2026-11-10.

### Test list (one per acceptance criterion, lowest layer that proves it)

| AC | Test | Layer |
|---|---|---|
| AC-2 | unit test for the new gauge in `apps/vllm` tests; `promtool` rule test | unit |
| AC-3 | recorded scrape from a running engine | evidence |
| AC-4, AC-10, AC-11, AC-12 | `deployment/k8s/base/prometheus/alert-rules.test.yml` | rule test |
| AC-5, AC-6, AC-9 | deployment-repo CI: render each overlay, diff and assert | CI |
| AC-7, AC-8, AC-13, AC-14 | load test on an environment with two whole free GPUs | live (OQ-2) |
| AC-15 | rendered RBAC and NetworkPolicy assertion | CI |
| AC-1, AC-16 | review; an operator dry-run of the runbook | manual |

### Test-impact map (existing tests and checks that will change)

| Existing item | Why it is affected |
|---|---|
| `deployment/k8s/base/prometheus/alert-rules.test.yml` | new rules and alerts |
| Alert `ExpectedTargetCountMismatch` (`platform.rules.yml:19`) | KEDA pods and extra replicas change scrape target counts; check whether expected counts are fixed numbers |
| Alerts `VllmPoolDown`, `VLLMDown` (`platform.rules.yml:1016,1067`) | they compare `up` with `replicas > 0`; behaviour when a scaler owns replicas must be re-checked |
| Deployment-repo CI jobs, including the `s3fs-argv` assertion and the render checks in `docs/deploying-to-any-kubernetes.md` §5 | new component; byte-identical guarantee for non-opted overlays |
| Base HPAs on `lmstudio`, `tts`, `nlp`, `guardrail`, `harness-worker` | removed where a `ScaledObject` takes the target |
| `eks/components/scale-30-users/hpa.yaml` | same conflict on EKS |
| `apps/vllm` metrics tests; `apps/vllm/README.md` §Metrics | new gauge; clarify what `hope_vllm_queue_depth` means |
| `tests/contracts/vllm-residency-heartbeat.v2.fixture.json` | only if W4 adds a field for routing; otherwise untouched |
| Dashboards `vllm.json`, `gpu.json`, `model-residency.json` | new panels |
| TASK-1165 placement generator and its tests | only if OQ-4 is accepted |

### Gates

- Stage ②: `pnpm vllm:test`, `vllm:lint`, `vllm:typecheck` for W1.
- Stage ③: affected-package turbo run in `hope-v2`; all deployment-repo CI jobs; `kustomize build` of every overlay.
- Risk-flag gates: infra/deploy (render checks, Argo sync on dev for Layer 1 only); metric contract (BP-26).
- Live proof (AC-7, 8, 13, 14) is reported **NOT RUN** until an environment with spare whole GPUs exists.

### Risks

| Risk | Mitigation |
|---|---|
| A threshold chosen without measurement | W0 first; no scaler is enabled without a W0 row |
| Scaler and Argo fight over replicas | rule 2 in §4.6; AC-9 |
| Scale-up on a shared card starves a neighbour | rules 3 and 4; AC-6 |
| Scale-down cuts live work | rule 5; drain; AC-8 |
| Metrics outage scales a GPU tier down | fallback; AC-10 |
| Two tickets install KEDA differently | A1; OQ-3 |
| Cold start longer than headroom covers | schedule trigger; warm minimum; time-to-ready on the dashboard |
| Cloud GPU capacity unavailable when needed | Pending alert (AC-12); several instance types in the node group |

---

## 8. Implementation summary (2026-11-10)

### 8.1 What was built

**`hope-v2`, local `dev-2.3`** (merges `a4e364571`, `007eadad1`; follow-up `1443d9f8b`). Not pushed.

| File | Change |
|---|---|
| `apps/vllm/src/hope_vllm/core/metrics.py` | new gauge `hope_vllm_inflight_limit{model}` (C-1) |
| `apps/vllm/src/hope_vllm/engine/pool.py` | `_lease_cap` is the one cap helper for the saturation check and the gauge; the limit is the summed cap of a model's engines that can accept a lease or still hold one; published on lifecycle transitions only |
| `apps/vllm/src/hope_vllm/tests/unit/test_inflight_limit_metric_task1174.py` | 16 tests, including intermediate states (forced unload, re-warm swap, drain timeout, LRU release, factor change, close) |
| `apps/vllm/README.md` §Metrics | the gauge; `hope_vllm_queue_depth` is requests waiting for an engine LOAD |

**`hope-v2-deployment`, local branch `task-1174-inference-scaling`** (`faa91af`; 29 commits ahead of `origin/main` `9244370`; 101 files, +7028 lines, mostly test fixtures). Checked out in the worktree `hope-v2-deployment-task-1174`. Not pushed, **not merged to `main`**, and no overlay or Argo Application includes any of the scaler parts.

| Path | What |
|---|---|
| `deployment/k8s/base/prometheus/inference.rules.yml`, `inference-rules.test.yml` | 5 recording rules and 3 alerts (8 rules), with promtool tests |
| `deployment/k8s/base/kustomization.yaml` | the rules file added to the hashed rules ConfigMap |
| `deployment/k8s/base/dashboards/vllm.json` | "Scaling" row, 9 panels |
| `deployment/k8s/components/inference-autoscaling/` | the per-target Component (`component/`), three examples, `render.test.sh` (98 assertions) |
| `deployment/k8s/components/keda/` | install values, hand-written RBAC, two admission policies, network policies, scrape snippet, `render.test.sh` (22 assertions) |
| `scripts/check-autoscaling.py`, `scripts/tests/` | the CI guard, 60 fixtures (10 pass, 50 fail) |
| `.gitlab-ci.yml` | `render` also renders the three examples; new job `autoscaling`; `prometheus-config` checks the new rule files |
| `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md` | the living standard and the runbook; two cross-links |

### 8.2 Acceptance criteria

| AC | Status | Evidence or reason |
|---|---|---|
| AC-1 | MET | `docs/inference-scaling.md` in the deployment branch, linked from `deploying-to-any-kubernetes.md` §3.3 and `aws-eks/11-capacity-and-scaling.md` §7.5 |
| AC-2 | MET, confirmed live on dev (§8.8) | gauge + `hope:inference_replica_saturation:ratio`. The ratio is an aggregate per model and can read above 1 for a moment in two real over-cap states: a warm-up lease, and a lowered `inflightFactor` while leases are held |
| AC-3 | MET for ASR | read-only query of the dev Prometheus: `vllm:num_requests_waiting`, `vllm:num_requests_running`, `vllm:kv_cache_usage_perc`, `vllm:num_requests_waiting_by_reason`, `vllm:request_queue_time_seconds_*`, `vllm:num_preemptions_total` exist for `hope-vllm-asr-gpu0`. The text engine (`hope-vllm`) runs 0 replicas, so it was not checked |
| AC-4 | PARTLY | every rule has promtool tests. Harness has no rule (it exports no backlog gauge). Text, TTS, NLP and guardrail have active / waiting only, and not per replica (§8.5 F-2) |
| AC-5 | MET, confirmed live on dev (§8.8) | before/after render of dev, staging, prod, standalone, aws-dev, aws-prod: only the rules and dashboards ConfigMaps (new hash names) and the Prometheus and Grafana Deployments differ; no `keda.sh` object in any overlay |
| AC-6 | MET, with stated limits | guard rules in `docs/inference-scaling.md` §6.2; every reviewer probe is rejected. It cannot see device-plugin time-slicing without a resource rename, `envFrom` pins, or other rendered files |
| AC-7 | **NOT RUN** | needs two whole free GPUs |
| AC-8 | **NOT RUN** | same |
| AC-9 | PARTLY | scaled targets render without `spec.replicas`; the existing Argo Applications already ignore `/spec/replicas` on Deployments. Not exercised against Argo |
| AC-10 | PARTLY | `InferenceScalerFallback` tested for both causes. The `keda_*` half needs the scrape step of the KEDA install, and KEDA's metric label names are unverified (its docs list none). The fallback hold itself was not run |
| AC-11 | MET | rule tests: fires with no scaler or at maximum, silent below maximum |
| AC-12 | PARTLY | alert tested (silent at 16m, fires at 25m). Node-group growth on AWS not run |
| AC-13 | **NOT RUN** | needs a pool with two replicas |
| AC-14 | **NOT RUN** | finding from code reading in §8.5 F-4; no client was changed |
| AC-15 | MET in the renders, unproven live | §8.4; decided by the first install |
| AC-16 | PARTLY | runbook written and checked against the built files; no operator dry-run |

### 8.3 Gate evidence (stage ③, run once per repo after the last merge)

`hope-v2` on `007eadad1`:

```
pnpm vllm:test        ============================= 495 passed in 14.49s =============================
pnpm vllm:lint        All checks passed!
pnpm vllm:typecheck   Success: no issues found in 36 source files
pnpm vllm:format:check  would reformat apps/vllm/scripts/bench_correctness.py   (1 file; NOT touched by this ticket, last changed by TASK-1165 14157d44f)
```

After the wording follow-up `1443d9f8b`: the two affected test files `26 passed`; ruff, black and mypy clean on `core/metrics.py`.

Earlier the same day, on the first merge and with the machine under load from another session's gate (load average 18 to 45), `pnpm vllm:test` failed in 3 of 5 runs, each time in `test_bench_concurrency.py` (wall-clock tests with 10 ms windows). That file passed 12 of 12 runs alone and does not import the changed code. Recorded as a timing flake under load, not a regression; the last run above was at load 4.

`hope-v2-deployment` on the merged fix rounds (`794d470`, then docs-only `faa91af`):

```
kubectl kustomize   dev staging prod standalone aws-dev aws-prod + 3 examples + keda/example-env   render rc=0
promtool check config --syntax-only prometheus.yml      SUCCESS
promtool check rules platform.rules.yml inference.rules.yml   SUCCESS: 73 rules found / SUCCESS: 8 rules found
promtool test rules alert-rules.test.yml inference-rules.test.yml   SUCCESS / SUCCESS
python3 -m unittest scripts/tests/test_check_autoscaling.py   Ran 5 tests ... OK   (60 fixtures as subtests)
check-autoscaling.py --forbid-gpu-scaling dev.yaml <all renders>   rc=0
check-dashboards.py   ✓ 9 dashboard(s), 130 panel(s): JSON valid, uids unique, wired, datasources known, no PHI labels
inference-autoscaling/examples/render.test.sh   all assertions passed
keda/render.test.sh   all assertions passed
reviewer probes (17 files) and evasion fixture   every one rejected (rc=1)
```

The deployment branch was pushed on 2026-11-11 (owner: "Yes, push branch") as `origin/task-1174-inference-scaling` at `faa91af`; `main` is unchanged at `9244370`. GitLab pipeline #1656 **passed** on it in 43 s: `render` and all 15 `validate` jobs, including the new `autoscaling` job and the extended `prometheus-config`; no failed job.

NOT RUN: the `orbstack` overlay render (fails before and after for missing local files, and is not in the CI overlay list); the other `check-*.py` CI jobs (their inputs are unchanged except the two ConfigMaps).

### 8.4 Reviews

Five read-only reviews at opus / high. Round 1 (two lenses on the deployment branch) found AC-15 and AC-10 not met; round 2 verified the fixes and found a further set; a last review covered the reworked vLLM gauge.

| Finding | Severity | Outcome |
|---|---|---|
| Stock KEDA roles: read every platform Secret, create Jobs, scale anything | High | chart roles off; hand-written RBAC; per-target Role; HPA admission policy (`apps/v1` Deployment, target the operator may patch) |
| Operator could rewrite KEDA's webhook and APIService (Secret writes sent off-cluster) | High | webhook disabled; APIService updates limited to the certificate bundle by a second admission policy |
| Egress to any host on 443; guard ignored trigger auth and server address | High | egress to a control-plane CIDR the environment supplies; guard rules C-10b, C-10c |
| Guard evasions (self-declared GPU flag, init-container limit, `or vector(0)`, namespace shadowing, other `nvidia.com/*` resources, foreign role bindings) | Medium | all closed; limits documented |
| `InferenceScalerFallback` could never fire; false alerts on idle pools; false alerts for other teams' KEDA scalers | Medium | second branch; idle replica reads 0; scoped to scraped namespaces |
| Model-load approval not enforced | Medium | required annotation; GPU scalers forbidden on the dev render |
| Scale target not renamed under a `nameSuffix`; examples that could never scale | Medium | name reference; examples corrected; `app` label follows the suffix |
| Gauge: ratio above 1 during forced drains; limit overstated; config parsed twice per lease | Medium / Low | reworked (lane V3): 16 tests, one parse per lease |
| Example address ranges were the real dev API server and LAN; docs told the reader to add `keda` as an Argo destination; docs said a manual reload was needed | Low to Medium | documentation ranges; step removed; rollout section rewritten |

Left open by the last reviews (accepted, see §8.6): `_accepting` counts an engine as able to take leases in two states where `_acquire` would refuse (`evict` listed but not yet applied; the pool no longer accepts the kind). In both the engine holds no leases, so the limit reads high and nothing alerts falsely.

### 8.5 Findings made during the build

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| F-1 | On dev the Prometheus `service` label of a vLLM pool is the per-card instance (`hope-vllm-asr-gpu0`), not the pool; there is no pool label | live read, 2026-11-10 | rules aggregate per instance on k3s; a scaler is named after the workload as Prometheus labels it |
| F-2 | `hope-text`, `hope-tts`, `hope-nlp`, `hope-guardrail` are scraped through their Service by static jobs: one random replica per scrape, no `namespace`, no per-replica `pod` | `base/prometheus/prometheus.yml`; live `up` shows one target each | **these tiers cannot be scaled on load until they move to per-pod scraping**; §4.4 overstated what this ticket could deliver for them |
| F-3 | The bucket mount is the current way weights arrive for STT, STT worker, NLP, TTS, vLLM pools and LM Studio. `hope-nlp`, `hope-guardrail`, `hope-tts`, `hope-text` request no GPU in base | scout S; `base/nlp.yaml:285-292` | TASK-1098 §9.3 ("model cache is node-local") is stale; §2.7 hazard "node-local hub cache" is a comment, not a mount |
| F-4 | When a tier gains a replica, only the STT → vLLM client rebalances at once (new connection per attempt, `vllm_asr.py:227`). The gateway's keep-alive agent keeps busy sockets on the old pod (idle timeout 5 s, no max age); the NLP → text client never rotates; guardrail keep-alive expires after 30 s idle | scout S | AC-14 needs a client change for those callers before their tiers scale; not built here |
| F-5 | A change to rule files or dashboards recreates Prometheus (strategy Recreate) and rolls Grafana; dev and staging auto-sync, prod does not | `base/kustomization.yaml:70-92`; lane N | merging the deployment branch to `main` does this once; the hub note that said "manual reload" was corrected |
| F-6 | `ExpectedTargetCountMismatch` counts scrape JOBS (`< 25`), so more replicas or KEDA pods do not trip it; a new scrape job does, and the KEDA scrape step raises the count by one | `platform.rules.yml:19-53` | in the runbook |
| F-7 | AWS Cluster Autoscaler review: provision time 15 min; scale-down 10 min; no `safe-to-evict` annotation anywhere; `max-graceful-termination-sec` unset against a 600 s vLLM grace period; scaler maximum must not exceed node-group `maxSize` (STT 8, LLM 3) | `docs/inference-scaling.md` §8.1, F-1 to F-12 | recommendations only; `eks/` not edited |
| F-8 | KEDA 2.21.0 supports Kubernetes 1.34 to 1.36; the dev k3s version was not read | `components/keda/README.md` | check before any install |
| F-9 | The Argo AppProjects do not whitelist `keda.sh/ScaledObject` | lane K | an install step; do not add `keda` as a destination |

### 8.6 Not done, and follow-ups

| Item | Why | Where it goes |
|---|---|---|
| W0 knee measurements per tier and card; thresholds | needs model loads on a GPU (owner approval per model) | before any scaler is enabled |
| Live scale-up, scale-down, replica loss, routing spread (AC-7, 8, 13, 14) | no environment with two whole free GPUs | the OD-8 GPU box or an EKS environment |
| First KEDA install with the reduced roles, admission policies and CIDR network rules | nothing may be installed in this ticket's scope (OD-11) | owner-approved change per environment |
| Per-pod scraping for text, TTS, NLP, guardrail; a backlog gauge for the harness worker | F-2; no gauge | new ticket |
| Connection rotation in the gateway agent and the NLP → text client | F-4 | new ticket, with TASK-1098 W1 |
| Generator change so a cloud-shaped vLLM pool is one Deployment without `replicas` (OD-4) | touches TASK-1165's placement service | with TASK-1165 |
| `_accepting` vs `_acquire` in the `evict`-pending and kind-no-longer-accepted states | limit reads high, no false alert | small follow-up in `apps/vllm` |
| `apps/vllm/scripts/bench_correctness.py` is not black-formatted; `test_bench_concurrency.py` is timing-sensitive under load | not this ticket's files | TASK-1165 owner |
| The two `render.test.sh` scripts are not in CI (the CI image has no `kubectl` / `yq`) | CI runs the guard on the rendered examples instead | deployment repo |
| TASK-1098 §9.3 stale line about the model cache | F-3 | TASK-1098 README |

**Owner actions:** review this section; decide when `task-1174-inference-scaling` may be pushed and merged to deployment `main` (F-5: it restarts Prometheus and rolls Grafana on dev and staging at sync); push `dev-2.3` when ready.

### 8.7 Multi-agent record

| Stage | Agents | Tier | Note |
|---|---|---|---|
| Inventory before the draft | 3 × `hope-scout` | cheap | read-only |
| Build | V (`hope-lane`, sonnet / medium), R and K (`hope-lane-deep`, opus / medium), D (sonnet / low), C and N (sonnet / medium), S (`hope-scout`) | per stage | one worktree per writer; disjoint files |
| Review | 2 × `hope-reviewer`, opus / high (correctness; security and tenancy) | deciding stage, not downshifted | |
| Fix round 1 | K, C, R, D, N resumed | unchanged | |
| Verification | 2 × `hope-reviewer`, opus / high | | |
| Fix round 2 | K, C, R resumed; **V3 escalated from sonnet to `hope-lane-deep`, opus / medium** | escalation on evidence | two sonnet attempts at the gauge missed lifecycle edge cases the reviewer then found |
| Final review of V3 | `hope-reviewer`, opus / high | | verdict: safe to keep, with wording follow-ups (applied) |

- **Stale-base incident.** The first lane V worktree, created by the agent tool's own isolation, branched from `5aeb64cca` (2026-10-23), 1,251 commits behind `dev-2.3`. Its merge conflicted in `pool.py`; the merge was aborted at once and the lane redone on the current tip. Later worktrees were created by the orchestrator from `dev-2.3` and the lane had to prove its merge-base first.
- **Other session.** The session running TASK-1171, 1172, 1173 and 1175 confirmed in writing that none of its lanes touched `apps/vllm`, the vLLM contract fixtures or the deployment repo, and that it only merges with `--no-ff`. No collision occurred; every TASK-1174 merge into `dev-2.3` re-checked HEAD and status first.
- **Worktrees.** All lane worktrees and branches were removed after their merge was confirmed (ancestor check). One worktree remains on purpose: `hope-v2-deployment-task-1174`, which holds the unmerged deployment branch. The integration branch has no upstream, so it cannot push to `main`.
- Lanes ran only their own test files; the gates in §8.3 ran once per repo after the last merge.

### 8.8 Dev deployment and live test (2026-11-10, owner: "make sure, you push and test the deployed dev cluster")

**What was pushed**

| Repo | Push | Pipeline | Result |
|---|---|---|---|
| `hope-v2-deployment` | `task-1174-inference-scaling` fast-forwarded onto `main`, `9244370` → `faa91af`, 13:24 UTC | #1657 | passed (96 s) |
| `hope-v2` | `dev-2.3`, `6294a19e2` → `9c8e8db0f`, 13:24 UTC (82 commits: TASK-1174 plus the other session's TASK-1166 to 1175, which it confirmed gated and closed) | #1658 | **failed**: `lint-python` red on harness and stt files from TASK-1169 / TASK-1171. The job stops the build and promote stages |
| `hope-v2` | `dev-2.3` → `bd13c9967` (the other session's lint fix; re-verified locally for all seven Python services before pushing), 13:32 UTC | #1659 | `lint-python` passed; images built and promoted as `dev-bd13c996` (deployment `main` `511addc`, 14:16 UTC). The pipeline then ended **failed** on one job only, `github-backup` (notify stage, after the deploy): `job_execution_timeout` at 900 s. Build and `promote-dev` succeeded, so the rollout was unaffected |

Only one Argo application exists (`hope-v2-dev`), so nothing but the dev cluster was affected.

**Checks on the dev cluster** (read-only, through Argo CD and the dev Prometheus / Grafana)

| Check | Result |
|---|---|
| Argo sync of `faa91af` | Synced, Healthy, 13:26:03 to 13:27:02 UTC. Only Prometheus and Grafana changed, as the render diff predicted (AC-5) |
| Prometheus after the recreate | up; rule groups `inference_load` (5 rules) and `inference_scaling` (3 rules) loaded; 0 evaluation failures; 26 scrape jobs; no target down |
| Recording rules, before the new image | vLLM ASR instance: saturation 0 (idle branch), active 0, waiting 0. Text, NLP, guardrail series present |
| Dashboard `hope-vllm` | "Scaling" row present with its nine panels |
| Argo sync of the promoted images (`511addc`) | Synced, Healthy, finished 14:24:49 UTC; api, harness, harness-worker, stt, stt-worker, tts, nlp, guardrail, text, LM Studio and the vLLM ASR pod replaced; no unavailable replicas, no restarts, no pending pods afterwards |
| New gauge (AC-2, live) | `hope_vllm_inflight_limit{model="arcaai-whisper-large-ml-en-vllm"}` = **128** (64 × 2) on pod `hope-vllm-asr-gpu0-7d68856ddf-hm867`; `hope_vllm_inflight` = 0; `hope:inference_replica_saturation:ratio` = 0, now from the real division; the model was resident about two minutes after the pod started |
| The three new alerts | loaded, none pending or firing; GPU pods pending = 0 |

**Not tested on dev:** the ratio under load (no ASR traffic occurred; a load test needs the internal service token, which this session does not handle); anything about the scaler or KEDA (not installed, by decision); the other session's console screens.

**Observed during the deploy**

| # | Observation | Assessment |
|---|---|---|
| L-1 | The gateway counted two residency admission rejections (`insufficient_memory`) between 13:24 and 13:27 UTC, the minute in which Prometheus was recreated; `ResidencyAdmissionRejections` fired and cleared by itself about ten minutes later. The counter had moved once in the previous 12 hours | Probably caused by the Prometheus restart; the cause was **not** proven. Worth a look by the residency owner: a rule or dashboard change now restarts Prometheus, and that appears to disturb admission |
| L-2 | After the image rollout `LivePathModelNotLoaded` went from 4 instances to 6 (added: nlp `blaze999/Medical-NER`, `fastino/GLiNER2-Guardrails-PII-Multi`), and one more `insufficient_memory` rejection was counted | The same 4 → 6 → 4 pattern followed the promotion of 2026-11-09 and settled in about an hour. The 4 were firing before today. Not re-checked after settling |
| L-3 | `tts_active_streams` and `text_queue_size` are not exported on dev (targets are up), so TTS has no series and text has no waiting series in the new rules | gauges that only appear after first use, or different names; follow-up with F-2 |
| L-4 | The "Time to ready" panel's query matches the series but reads NaN unless an engine load falls inside the rate window | expected for an event-driven histogram; the panel is empty between loads |
| L-5 | The hope-v2 pipeline is stage-gated: one red validate job (here `lint-python`) blocks every image build and the promote | cost 8 minutes and a second push |
| L-6 | Each `promote(dev)` commit adds about 850 to 980 lines of repeated comment blocks to `overlays/dev/kustomization.yaml` (now 83,516 lines) | existing quirk of `promote.sh`, seen on the three promotions before today's |

**State left behind:** `hope-v2` `dev-2.3` has local docs-only commits after `bd13c9967` (this section). They are **not pushed on purpose**: every push to `dev-2.3` rebuilds the images and rolls the model pods on dev again.

### 8.9 Workload test on dev (2026-11-10, owner: "run e2e tests by simulating the workload ... ensure the solution is ready for production")

**Scope agreed with the owner:** both paths; the full saturation run including the alert; credentials for dev may be managed by the agent ("since it's dev cluster, you are allowed to manage credentials"); the gateway run uses an agent on the vLLM model.

**Method**

| Path | Tool | How it ran |
|---|---|---|
| Direct pool | `apps/vllm/scripts/bench_concurrency.py` (7 s windows, 7 s hop, one request per stream per hop) | inside the dev `hope-stt` pod, which is allowed to call `hope-vllm-asr:8867`; the internal token was read from that pod's environment and never left the cluster |
| Gateway end to end | `pnpm load:stt-concurrency` (realtime sessions over the public dev gateway, vox-node SDK) | from the workstation; dev super-admin session in the Global tenant, agent `realtime-transcription-vllm` (the only published speech agent on the vLLM model; the UAT tenant's two speech agents use whisper.cpp) |

Audio: `TASK-1118 .../testdata/audio`, synthetic encounters voiced with macOS system speech, no patient data. Baseline before the run: saturation 0, limit 128, both GPUs idle, no speech sessions. Raw results: `evidence/2026-11-10-*.{json,md}` (counts and timings only).

**Direct pool** (14:39 to 14:49 UTC)

| Streams | Requests OK | Latency p50 / p99 | Audio decoded per second | Keeps up | In-flight | Engine waiting | Saturation ratio |
|---|---|---|---|---|---|---|---|
| 8 | 72 / 72 | 164 / 240 ms | 8.1 s | yes | 1 to 3 | 0 | about 0.01 |
| 32 | 288 / 288 | 164 / 194 ms | 32.0 s | yes | 2 to 3 | 0 | about 0.02 |
| 64 | 576 / 576 | 336 / 446 ms | 63.9 s | yes | 2 to 3 | 0 | about 0.02 |
| 96 | 864 / 864 | 8.3 / 9.1 s (commit p99 16.3 s) | 78.1 s | **no** (8.7 s behind) | 96 | 37 to 66 | 0.75 |
| 125 (hold, stopped after 4 min) | not reported (stopped) | vLLM p99 about 15 s | about 77 s | no | 125 | about 97 | 0.977 |

The 160-stream phase (refusals at the cap) did not run.

**Gateway end to end** (14:51 to 15:02 UTC, 150 s per session)

| Sessions | Started / lost | End of speech → final, p50 / p95 | vLLM requests per second | vLLM request p95 | GPU 0 | Saturation ratio (max) |
|---|---|---|---|---|---|---|
| 1 | 1 / 0 | 231 / 404 ms | 1.1 to 1.7 | 0.3 s | below 75 % | 0 |
| 4 | 4 / 0 | 330 / 649 ms | 6.8 | 0.47 s | 87 % | 0.01 |
| 8 | 8 / 0 | 698 / 1,644 ms | 10.1 | 1.0 s | 99 % | 0.06 |
| 16 | 16 / 0 | 1,803 / 7,616 ms | 11.3 | 2.5 to 4.2 s | 100 % | 0.13 |

All 29 sessions of the sweep closed cleanly (close code 1000), no error frames, no gaps, driver lag p95 1 to 2 ms.

**Findings**

| # | Finding | Consequence |
|---|---|---|
| E-1 | **The signal chain works live.** Gauge, recording rules, engine queue, dashboard series and the alert's pending state all followed the load; `InferenceAtCapacityCeiling` went pending at 0.977 and cleared after the load stopped; in-flight, queue and saturation were back at 0 within about a minute | Layer 1 mechanics are sound |
| E-2 | **Capacity of this card (RTX 2000 Ada, shared with LM Studio).** Direct: the knee is between 64 and 96 streams, about 78 audio-seconds per second. Live path: GPU 0 is at 99 to 100 % from 8 sessions, and at 16 sessions the p95 from end of speech to final text is 7.6 s | a first W0 row for vLLM ASR on dev (§7 W0); does not transfer to the production A6000 |
| E-3 | **The saturation ratio is not an early signal.** It read about 0.02 at a healthy 64 direct streams, 0.75 at 96 streams where users already wait 9 to 16 s, and at most 0.13 on the live path while the GPU was at 100 % and p95 was 7.6 s. The lease cap (128 = `maxNumSeqs` 64 × factor 2) sits far above the knee, and on the live path the backlog forms in the speech service, not in the engine | **`InferenceAtCapacityCeiling` at 0.9 would stay silent in every realistic overload, and a scaler on this ratio would react too late. Before any scaler is enabled the signal must change** (see Recommendations) |
| E-4 | The engine's own queue is a clean signal for direct load (0 up to 64 streams, 37 to 66 at 96, about 97 at 125) but weak on the live path (at most 6 at 16 sessions) | use it together with latency, not alone |
| E-5 | **A live session costs about 0.7 to 1.3 engine requests per second**, five to nine times a 7-second-window stream, because the speech service sends overlapping partial decodes | size capacity in live sessions, not in bench streams; about 8 live sessions per card of this type |
| E-6 | **GPU 0 ran at 91 to 92 °C** under full load in both paths (43 °C idle); `GPUTemperatureHigh` went pending twice. The 22-minute hold was stopped after 4 minutes for this reason | the alert **firing** is not proven live (rule tests and the live pending state only); the dev node has little thermal headroom |
| E-7 | No refusal (429 / 503) and no failed request in either path; about 404 requests ended with status 499 (client closed): the 125 in flight when the hold was stopped, and partial decodes the speech service superseded | refusal behaviour at the cap is still unproven |
| E-8 | The UAT tenant cannot reach the vLLM model: its speech agents use whisper.cpp, and the pool had served no request in the previous 7 days | the vLLM path has had no real use on dev yet |

**Recommendations before production**

1. Replace the scale and alert signal. Candidates measured here: vLLM request latency p95 (0.3 s healthy, 1.0 s at the live knee, above 2.5 s overloaded), ASR real-time factor, engine queue above zero for a sustained period, and end-of-speech-to-final latency from the speech service. Keep the lease-cap ratio as a backstop only, or lower the cap towards the knee.
2. Re-run this test after that change, and run it on the production card (A6000): the numbers above are for the dev card only.
3. Decide the live-session admission limit from E-2 and E-5 (about 6 to 8 per card of this type) together with TASK-1098 W0.4.
4. Look at cooling or a power cap on the dev GPU node before any long saturation test.

**Readiness verdict.** Observability and load shedding (Layer 1) work on dev. The solution is **not ready** to drive autoscaling or to page on overload: the chosen signal misses the overload it is meant to catch (E-3), the scaler itself has never run, and nothing was measured on production hardware.

**Left on dev:** 30 short realtime sessions (29 in the sweep, 1 smoke run) of synthetic audio in the Global playground tenant. The test files were removed from the pod, the temporary cluster access file was deleted, and no setting, model or workload was changed.

### 8.10 Signal v2: latency plus engine queue (2026-11-10, OD-14)

**What changed** (deployment repo, local branch `task-1174-signal`, `701dd28`, 18 commits ahead of `origin/main` `511addc`; worktree `hope-v2-deployment-task-1174`). Nothing in `hope-v2` code changed.

| Part | Change |
|---|---|
| `base/prometheus/inference.rules.yml` (9 rules) | new `hope:inference_replica_latency_p95:seconds`; a scraped vLLM replica with no engine built yet now reads active 0, waiting 0 and latency 0 instead of "no data"; `InferenceAtCapacityCeiling` = overloaded (latency p95 above 1 s, or engine queue averaging 1 or more over 5 minutes, or saturation above 0.9) and cannot add replicas, `for: 10m`, one alert per service, with a description that shows which clause is true |
| `components/inference-autoscaling` | two triggers: engine queue (`sum`, `AverageValue`) and replica latency (`max`, `Value`); saturation only as a commented backstop; fallback kept (KEDA 2.21 supports it with `Value` triggers) |
| `scripts/check-autoscaling.py` | accepts exactly those two forms; refuses a scaler that reads only saturation and / or active; refuses `avg()` over latency (70+ fixtures) |
| `base/dashboards/vllm.json` | "Request latency p95 (scale signal)" first in the Scaling row (ten panels); saturation described as a backstop |
| `docs/inference-scaling.md`, runbook | signal table and reasons, measured dev capacity, guard and alert sections, a workload-test procedure |

**Backtest of the new expressions against the dev test data of §8.9** (ad-hoc queries on the dev Prometheus over 14:41 to 15:04 UTC)

| State | Latency p95 | Engine queue, 5-min mean | Saturation (v1) | v2 says overloaded |
|---|---|---|---|---|
| Direct, 8 to 64 streams, healthy | 0.24 to 0.49 s | 0 to 0.05 | up to 0.02 | no |
| Direct, 96 then 125 streams | 9.7 to 14.7 s | 12 to 80 | 0.75 to 0.98 | yes, from the first minute |
| Live, 1 to 4 sessions | 0.24 to 0.48 s | 0 to 0.05 | 0 | no |
| Live, 8 sessions (GPU 99 %) | 0.80 to 0.99 s | 0.05 to 0.15 | up to 0.06 | no (just under the bar) |
| Live, 16 sessions | 1.8 to 4.2 s | 1.2 to 2.0 | up to 0.13 | yes |

After the load stopped, latency was back at 0.3 s within a minute; the 5-minute queue mean took about five minutes to drain.

**Checks on the final branch** (run once after the last merge)

```
kubectl kustomize   6 overlays + 3 examples + keda/example-env          render rc=0
promtool check rules platform.rules.yml inference.rules.yml              SUCCESS: 73 rules found / SUCCESS: 9 rules found
promtool test rules alert-rules.test.yml inference-rules.test.yml        SUCCESS / SUCCESS
python3 -m unittest scripts/tests/test_check_autoscaling.py              OK
check-autoscaling.py --forbid-gpu-scaling dev.yaml <all renders>         rc=0
check-dashboards.py                                                      ✓ 9 dashboard(s), 131 panel(s)
inference-autoscaling/examples/render.test.sh, keda/render.test.sh       all assertions passed
```

NOT RUN: the GitLab pipeline (not pushed), any live check of v2 (not deployed).

**Review** (one read-only review, opus / high; verdict "safe to merge to main, with follow-ups")

| Finding | Outcome |
|---|---|
| Medium: the engine-queue rule had no idle-zero branch, so a replica still loading its model gave the scaler "no data" and a healthy pool would have gone to fallback | fixed (`e530ae9`), with tests that feed no `vllm:*` series at all |
| Medium: the latency trigger can oscillate near the limit (the HPA assumes latency is proportional to load; it is not) | **documented, not built**: see below |
| Low: the guard allowed `avg()` over latency, which a newly started replica (reading 0) drags down | fixed: `max()` only (`9e57def`) |
| Low: the alert lingers about five minutes after recovery; the queue and saturation clauses now also cover the text pool `hope-vllm` | stated in the alert description and the runbook |
| Sound: the latency rule on real buckets (0.48 / 0.94 / 14.4 s for healthy / limit / overload, 0 when idle, no stray values); the alert true for both measured overloads and false for the healthy and at-the-limit states; `for` does not reset when the cause switches; KEDA fallback with `Value` | |

**Open after signal v2**

| Item | Detail |
|---|---|
| Latency-trigger oscillation | With a 1.0 s threshold, 9 to 10 live sessions on one replica read about 1.2 s (scale to 2); over two replicas latency falls to about 0.5 s (desired 1), so after the 900 s scale-down window the pool returns to 1 and repeats, each cycle costing a GPU cold start. Recommended, to settle with the first live scaling test: a load-proportional trigger (requests per second per replica against a target at 70 to 80 % of the measured limit) for steady state, with queue and latency as safety nets. Written up in the component README |
| Alert coverage | `hope-text`, `hope-tts`, `hope-nlp`, `hope-guardrail` are excluded from `InferenceAtCapacityCeiling` (no namespace label on their series) |
| Thresholds | the 1 s latency bar is a provisional product bar from one card; live 8 sessions sit at 0.99 s, a thin margin. Example trigger thresholds are illustrative |
| Not proven | v2 live on dev; the alert firing live; refusals at the cap; anything about a running scaler; the production card |
| Seen on dev, cause unknown | `DataDiskPredictedFull` pending and `LivePathModelNotLoaded` still at 6 about 45 minutes after the rollout (reported by the fork session) |

### 8.11 Signal v2 on dev: deployment and short workload test (2026-11-11, owner: "resume please, but do not schedule anything, do it now")

**Deployment**

| Step | Result |
|---|---|
| Push | `task-1174-signal` fast-forwarded onto deployment `main` (`511addc` → `701dd28`), 00:20:27 UTC. GitLab only |
| Pipeline | #1661 passed (43 s), including `prometheus-config`, `dashboards`, `autoscaling`, `render` |
| Argo | applied about 00:22:27 UTC. New rules ConfigMap `prometheus-alert-rules-f25tddhdc8`; Prometheus recreated and Grafana rolled, both Ready by 00:24:46; `hope-db-migrate` ran to Completed. No model pod restarted (`hope-vllm-asr-gpu0`, `hope-stt` unchanged) |
| Rules live | group `inference_load`: 6 recording rules, all `ok`, including `hope:inference_replica_latency_p95:seconds`. `InferenceAtCapacityCeiling` loaded with the v2 expression, `for` 600 s. 76 alert rules in total |
| Dashboard live | "HOPE — vLLM Inference": panel 110 "Request latency p95 (scale signal)" present |
| Idle reading | latency 0, engine queue 0, saturation 0 for `hope-vllm-asr-gpu0` (the idle-zero branches work on the real series) |

**D-1. Residency admission rejections again within a minute of the sync.** `residency_admission_rejections_total{reason="insufficient_memory"}` on the gateway went from 1 to 6 at about 00:23 UTC, and `ResidencyAdmissionRejections` fired, then cleared by itself. This is the second sync in a row where that happened (the first: §8.8). Each sync restarts Prometheus and also runs the `hope-db-migrate` job; which of the two triggers the gateway's admission attempts is not established. Nothing was loaded or unloaded. It belongs to the gateway's model residency feature, not to this ticket.

**Short workload test** (same tools, model, agent and audio as §8.9; synthetic audio only; no setting, model or workload changed)

A sampler read the live signals from dev Prometheus every 15 s and stopped the load whenever GPU 0 read 88 °C or more twice in a row.

Direct pool, `bench_concurrency.py`, 63 s per step:

| Streams | Requests OK | Latency p50 / p99 | Audio decoded per second | Keeps up | Latency signal (p95) | Engine queue | Saturation ratio | Signal says overloaded |
|---|---|---|---|---|---|---|---|---|
| 8 | 72 / 72 | 0.16 / 0.25 s | 8.1 | yes | 0.24 s | 0 | 0 | no |
| 32 | 288 / 288 | 0.16 / 0.19 s | 32.0 | yes | 0.24 s | 0 | 0.01 | no |
| 64 | 576 / 576 | 0.33 / 0.45 s | 63.9 | yes | 0.46 to 0.48 s | 0 | 0.02 | no |
| 96 | 864 / 864 | 8.3 / 9.1 s | 78.3 | **no** | 2.0 rising to 9.7 s | 9 rising to 69 | 0.27 to 0.75 | **yes**: alert `pending` within about 40 s |

Live path, `pnpm load:stt-concurrency`, agent `realtime-transcription-vllm`:

| Sessions | Started / lost | End of speech to final p50 / p95 | Latency signal (p95) | Engine queue | Saturation ratio (max) | GPU 0 | Signal says overloaded |
|---|---|---|---|---|---|---|---|
| 1 (100 s) | 1 / 0 | 0.22 / 0.31 s | 0.25 to 0.42 s | 0 | 0.01 | up to 50 % | no |
| 4 (100 s) | 4 / 0 | 0.33 / 0.53 s | 0.24 to 0.47 s | 0 | 0.02 | 93 to 100 % | no |
| 8 (100 s) | 8 / 0 | 0.65 / 1.18 s | 0.86 to 0.99 s | 0 | 0.03 | 100 %, 88 to 90 °C | no, just under the 1 s bar |
| 16 (75 s) | 16 / 0 | 1.75 / 8.0 s | 1.8 to 2.9 s | 2 | 0.15 | 100 %, 81 °C | **yes**: alert `pending` within about 45 s |

All 29 live sessions closed cleanly (close code 1000). No request was refused (`hope_vllm_rejections_total` did not move).

**Findings**

| # | Finding |
|---|---|
| V-1 | **Signal v2 behaves live as the backtest predicted.** It stays quiet on every healthy step and turns on within one minute on both overloaded steps, on both paths. At 16 live sessions the old ratio read 0.15, so signal v1 would have stayed silent while users waited 8 s |
| V-2 | **The capacity alert went `pending` on both overloads and cleared by itself.** It cleared about 5 minutes after the direct overload ended (the 5-minute queue average) and about 2 minutes 20 seconds after the live one (the 2-minute latency window). It did **not** reach `firing`: that needs 10 minutes of overload, and this card passes 88 °C in under two minutes of full load |
| V-3 | **Eight live sessions is the limit of this card, and the margin is thin.** The latency signal read 0.86 to 0.99 s and users waited 1.2 s at p95. A ninth session would cross the 1 s bar. Same result as §8.9 |
| V-4 | **Temperature limits testing on dev.** The guard stopped the sweep after the 8-session step (88 then 90 °C). The 16-session step was run alone, from a cooled card, for 75 s. The direct ladder ended at 89 °C |
| V-5 | The live path uses the GPU far less efficiently than the direct bench: 100 % GPU at 4 to 8 sessions against 64 direct streams. This is the subject of the capacity investigation that follows |

**Not run or not proven:** the alert in `firing` state; refusals at the lease cap; the 160-stream step; any scaler (KEDA is not installed); the production card.

**Left on dev:** 29 short realtime sessions in the Global tenant from the test user. Test files removed from the STT pod; the temporary kubeconfig deleted. Dev idle afterwards (in-flight 0, GPU 0 cooling from 55 °C); the only firing alert is the earlier `LivePathModelNotLoaded` (6 models).

Evidence (counts and timings only): `evidence/2026-11-11-v2-vllm-direct-ladder.json`, `evidence/2026-11-11-v2-gateway-sweep-1-4-8.{md,json}`, `evidence/2026-11-11-v2-gateway-16.{md,json}`, `evidence/2026-11-11-v2-signal-samples.log`.

### 8.12 Is the vLLM path built for whisper.cpp? Code check and encoder-batching spike (2026-11-11)

Owner: "make sure our vllm solution is not built for whisper.cpp as whisper.cpp cannot handle batch inference", then "Yes, run spike" to the question "Run a spike with a second copy of arcaai-whisper-large-ml-en-vllm on GPU 0 to measure batching?".

**Code check**

| Question | Finding | Where |
|---|---|---|
| Does the pool use whisper.cpp anywhere? | No. Every request goes to vLLM's `AsyncLLM.generate`, concurrently | `apps/vllm/src/hope_vllm/engine/vllm_backend.py:245-287, 364-394` |
| Does the speech service serialise vLLM requests the way it must for whisper.cpp? | No. The vLLM adapter is its own asynchronous client; the per-model lock of whisper.cpp is not on this path. Long audio is sent as concurrent windows; each session has its own worker | `apps/stt/src/stt/streaming/vllm_asr.py:96-108, 333-390`; `session_manager.py:4150-4215`; lock: `whisper_cpp_asr.py:134-143` |
| What is reused from whisper.cpp? | One stateless helper that picks a quiet frame to cut long audio | `vllm_asr.py:296-310` |
| What was inherited from the whisper.cpp design? | The agent's parameters, copied verbatim (500 ms partials, 7 s window), and the streaming strategy that re-decodes the open utterance for every partial. whisper.cpp also pays a fixed encoder pass per request, but about half of vLLM's (`audioCtx` 768 against 1500 positions), so the same strategy costs roughly twice as much per request on vLLM *(corrected 2026-11-11 after the TASK-1176 session's check; the first wording said a short request is cheap on whisper.cpp)*. A session can also fall back to whisper.cpp although the agent declares no fallback: the TASK-1150 platform task default adds it | `packages/database/src/prisma/db_main/seed/25-agents.ts:633, 1356-1359`; `apps/stt/src/stt/streaming/whisper_cpp_asr.py:423-429`; TASK-1176 §3, §3.1 |
| Does the engine batch? | The 4-layer decoder: yes, up to `maxNumSeqs` 64. The 32-layer encoder: **one audio per scheduler step**. The pool never sets `max_num_batched_tokens`, vLLM's default for an in-process engine is 2048, the per-step encoder budget equals it, and one Whisper audio counts 1500 | `vllm_backend.py:335-357`; vLLM 0.33.0 `config/scheduler.py:306-307`, `v1/core/encoder_cache_manager.py:373`, `v1/core/sched/scheduler.py:2154-2199`, `model_executor/models/whisper.py:714-715` |

vLLM states the last point itself at start: "Encoder cache will be initialized with a budget of 2048 tokens, and profiled with 1 audio items of the maximum feature size".

**Spike: does lifting the encoder budget raise throughput?** A standalone vLLM 0.33.0 process on the GPU host (`ssh gpu`, GPU 0 only, existing environment `~/hope-vllm-033`), the same checkpoint the pool serves (fp16, read-only from the models cache), engine arguments as the pool builds them, with `max_num_batched_tokens` left at the default or set. Closed loop: N requests always in flight, 7 s synthetic windows at random offsets, 25 s per step (first 5 s discarded), card cooled to 58 °C before each step. The dev pool stayed loaded and idle beside it.

Requests completed per second:

| Requests in flight | Budget 2048 (1 audio per step, today) | 6000 (4 per step) | 24000 (16 per step) | 96000 (64 per step) |
|---|---|---|---|---|
| 1 | 5.95 | 5.85 | 5.9 | not run |
| 4 | 9.65 | 9.5 | 9.6 | not run |
| 16 | 11.2 | 11.25 | 11.25 | 11.2 |
| 64 | 11.45 | 12.0 | 12.75 | 12.1 |

Latency was the same in every column (p50 0.17 s at 1 in flight, 0.41 s at 4, 1.4 s at 16, 5.6 to 5.8 s at 64).

| # | Finding |
|---|---|
| B-1 | **The encoder limit is real but it is not what holds this card back.** Letting 4, 16 or 64 audios be encoded together changes nothing up to 16 requests in flight and adds at most 11 % at 64, which is within the spread between runs. The card does about 11 to 12 requests per second either way |
| B-2 | **So the capacity figure in TASK-1176 stands**: the limit is the card's compute per request, and the levers are fewer requests per session, a cheaper request (shorter encoder context) or a second card. Setting `max_num_batched_tokens` on dev would buy nothing and costs memory (the 64-audio budget needed 9.5 GiB instead of 6.5 GiB to start) |
| B-3 | **Not answered for the production card.** A larger card may gain from batched encoding where this 70 W card does not; the same four-column run there would tell. Until then the pool's sizing should not assume either way |
| B-4 | The spike reproduces dev: 11.2 to 11.45 requests per second at the default budget, against 11 to 12 measured on the dev pool |

**Left on the GPU host:** nothing. The spike directory is removed, no spike process remains, GPU 0 holds only the dev pool's engine again (5,090 MiB). The compile-cache files the runs wrote under `~/.cache/vllm` were deleted (the folder is 279 MB; it was 280 MB before, so about 1 MB of older regenerable cache entries that the runs had rewritten went with them). The first attempt at budget 96000 did not start (not enough memory for the decoder cache at 6.5 GiB) and was repeated at 9.5 GiB.

Evidence: `evidence/2026-11-11-encoder-batch-spike-budget-{0,6000,24000,96000}.json`, script `evidence/2026-11-11-encoder-batch-spike.py`.

### 8.13 Facts from TASK-1176 that change this ticket's assumptions (2026-11-11)

| # | Fact | Effect on this ticket |
|---|---|---|
| F-1 | The speech service already caps its own in-flight requests to the pool at 32 per process (`AiProviderConnection(stt, vllm).maxConcurrent`, seed `17-ai-provider-connection.ts:593`; confirmed on dev by the TASK-1176 session) | From one speech-service process the saturation ratio cannot pass 32 / 128 = 0.25, so the saturation backstop of `InferenceAtCapacityCeiling` (above 0.9) and a refusal at the lease cap cannot occur on the live path on dev. Only the direct bench reaches them. "Refusals at the cap not proven" (§8.9, §8.11) will stay unproven through the gateway |
| F-2 | GPU 0 was not shared with LM Studio during the tests (LM Studio's models are on GPU 1) | §8.9 assumed it was; the capacity readings are of the pool alone. Since 2026-11-11 GPU 0 also holds an NLP model (2.3 GiB), idle so far; who loaded it is not established. **Corrected in §8.15 R-2: it is not idle** |
| F-3 | TASK-1176's first wave (merged locally, not pushed) adds `hope_vllm_decode_requests_total`, `hope_vllm_decode_request_seconds{model,decode}` and `hope_vllm_audio_seconds_total` on the pool, and `stt_streaming_partials_skipped_total{pool,reason}` and `stt_vllm_slot_wait_seconds{pool,decode}` in the speech service; `decode` is `partial`, `final` or `batch`. No existing series changed | The rules and dashboard of this ticket keep working unchanged after that push |
| F-4 | With that wave, once 32 are in flight in one process a partial is skipped instead of waiting. Later lanes (design only today) add finals priority in the engine and a reserve of slots for finals | Signal v2 reads the latency of all requests and the engine queue. It turns on long before 32 in flight today (16 sessions: 17 to 19 in flight, latency 1.8 to 2.9 s). But **before** the limit is changed, a reserve is set, or engine priority is switched on in any environment, the signal must change: read final latency against the final-text bar (1.0 s, owner 2026-11-11) and partial latency or the skipped-partial rate against the refresh bar, and leave batch out. That is a follow-up of this ticket in the deployment repo |
| F-5 | The dev overlay sets `LOG_LEVEL=debug` for every service | A deployment-repo change for a later push: `STT_LOG_LEVEL=info` on dev (TASK-1176 D-11) |

### 8.14 Signal v2 read against TASK-1176's load proof (2026-11-11)

TASK-1176 ran 20 live steps of 100 s and two heat holds on dev between 05:40 and 08:39 UTC (its README §17). This ticket ran no load; the table reads signal v2 from dev Prometheus for the same windows, against the owner's bar for that ticket (final text p95 at most 1.0 s). Final text is the load driver's figure from TASK-1176 §17.3, counted runs only. The latency rule is the highest of the one-a-minute samples in the step.

| Partial interval | Sessions | Final text p95 | Bar | Latency rule (alert above 1.0 s) | Capacity alert |
|---|---|---|---|---|---|
| 500 ms | 8 | 1.42, 1.44 s | missed | 0.98, 0.99 s | quiet |
| 500 ms | 10 | 2.35, 2.10 s | missed | 1.87, 1.79 s | `pending` |
| 500 ms | 11 | 2.55, 2.50 s | missed | 1.94, 1.93 s | `pending` |
| 500 ms | 12 | 3.26, 2.30 s | missed | 2.27, 1.95 s | `pending` |
| 1000 ms | 8 | 0.92, 0.94 s | met | 0.89, 0.88 s | quiet |
| 1000 ms | 9 (one run) | 1.36 s | missed | 0.99 s | quiet in the step |
| 1000 ms | 10 | 1.18, 1.24 s | missed | 0.98, 1.00 s | quiet, apart from single samples |
| 1000 ms | 11 | 2.18, 1.47 s | missed | 1.59, 1.57 s | `pending` |
| 1000 ms | 12 | 2.12, 1.79 s | missed | 1.83, 1.81 s | `pending` |
| 1000 ms, hold | 4 (10 min) | 0.61 s | met | 0.45 s | quiet |
| 1000 ms, hold | 6 (stopped by the heat guard after 4 min) | 0.61 s | met | 0.60 s | quiet |

| # | Finding | Effect on this ticket |
|---|---|---|
| P-1 | **Signal v2 is later than the owner's bar.** It stayed quiet in three kinds of step that missed the bar (final text p95 1.18 to 1.44 s) and turned on only from about 1.5 s. It was never on when the bar was met | The rule reads the pool's request time over all requests. The user's wait for final text also contains the time the speech service spends before and after that request. Signal v3 (§8.13 F-4) must read the final decode on its own, and its threshold must be set from a measurement on dev after TASK-1176's series are deployed, not copied from the 1.0 s bar |
| P-2 | The engine queue was above zero in 11 of the one-a-minute samples (at most 5); its 5-minute mean, the alert's term, peaked at 0.8 against a threshold of 1 | On the live path the latency term carries the signal; the queue term adds nothing below about 16 sessions |
| P-3 | The alert was `pending` for single samples at 07:09, 07:38, 07:41 and 08:16 UTC, at the edge of a step or between steps | Not examined. The TASK-1176 session sent no traffic at 07:09 or 07:41 (its steps ended at 07:06:23 and 07:38:35), so each sample falls in the minutes after a step. A step that has just ended leaves few requests in the 2-minute window, so one slow request can move the p95; to check when v3 is built |
| P-4 | The heat guard stopped the 6-session hold while the latency rule read 0.47 to 0.60 s | Heat is a separate limit on the dev card and no part of the scaling signal sees it. Sustained capacity on dev (4 to 6 sessions) is below the latency capacity (8) |
| P-5 | The alert never reached `firing` | Expected: steps last 100 s against `for: 10m` |

Capacity on dev after TASK-1176's change of the playground agent to 1000 ms: 8 live sessions at the bar (7.5 pool requests per second); the pool's ceiling under the live mix is 10.2 to 10.6 requests per second, against 11 to 12 in the direct bench.

Evidence: `evidence/2026-11-11-p1-proof-signal-v2-readings.txt` (the three series, one sample a minute); step times from TASK-1176 `evidence/2026-11-11-p1-e3-stage-readings.json`.

Correction from TASK-1176 (2026-11-11, after this table was written): the first run of the 500 ms step at 10 sessions (final text 2.35 s, rule 1.87 s) overlapped NLP and guardrail work on GPU 0. Its second run (2.10 s, 1.79 s) and every other row are clean, so no finding above changes.

### 8.15 After the push of `dev-2.3` (2026-11-11)

`dev-2.3` was pushed at about 10:33 UTC as `58cb7023e` by the TASK-1177 session on the owner's instruction in that session; it carries this ticket's docs, both TASK-1176 waves and TASK-1177. Pipeline #1662 promoted it to dev at 11:15:53 UTC (deployment `4d653f6`: 16 image digests and comment lines, no rule or dashboard change). Checked from this ticket's side at 11:26 UTC, read-only:

| Check | Result |
|---|---|
| Recording rules of this ticket | All present on the new pool pod (`hope-vllm-asr-gpu0-846f4fc9f7-ktwz6`) with the same names and labels as before; all read 0 on the idle pool |
| `hope_vllm_inflight_limit` | 128 |
| `InferenceAtCapacityCeiling` | Not pending, not firing |
| Prometheus and Grafana | Not restarted by this push (both up 11.1 h, since the signal v2 sync at 00:22 UTC); dashboard `hope-vllm` present |
| Restarts | 0 on the new pool, speech-service, worker, NLP, text, guardrail and TTS pods. The gateway pod had not rolled yet at 11:26 |
| TASK-1176's new series | Only `stt_streaming_stream_clock_lag_seconds` exists so far. The pool's `decode` series appear with the first request and are **not verified here**; the TASK-1176 session verifies them under load |
| Other alerts | `LivePathModelNotLoaded` 4 firing and 1 pending on `hope-api` (6 were firing earlier on 2026-11-11, before the push; not from this ticket); no GPU alert |

GPU 0 during the rollout (`evidence/2026-11-11-push-rollout-gpu0-per-process.txt`, one sample every 30 s):

| UTC | GPU 0 used | Processes |
|---|---|---|
| 11:16:55 to 11:22:29 | 14,063 MiB | NLP 8,962, old pool engine 5,090 |
| 11:22:59 | 8,970 MiB | NLP 8,962 (old pool engine gone) |
| 11:23:29 | 4 MiB | none |
| 11:24:30 | 5,054 MiB | new pool engine 5,046 |
| 11:25:31 | 6,739 MiB | new pool engine 5,046, new NLP 1,682 |

| # | Finding | Effect on this ticket |
|---|---|---|
| R-1 | The rollout did not run GPU 0 out of memory: the old pool engine and the old NLP process were both gone before either new one loaded. The highest reading was the 14,063 MiB from before the rollout | The pool's `maxSurge: 0` does what it is meant to. The NLP deployment has `maxSurge: 1` in the base manifest, yet its old process left the card before the new one loaded; why was not examined |
| R-2 | **F-2 of §8.13 is wrong in one part: the NLP model on GPU 0 is not idle.** TASK-1176 found that workflow runs on dev (guardrail screens, medical validations) use it in bursts, and that its process's GPU memory grows with use and is not returned: 2,308 MiB in the morning, 8,962 MiB by 11:19 UTC, 1,682 MiB after the restart. Who runs the workflows is not established | On dev the pool shares GPU 0's compute and memory with the guard model whenever workflows run. A capacity figure for the pool holds only while that process is quiet, and a long-lived NLP pod can take the memory a pool reload needs. Neither is visible to the scaling signal. For the standard: a card that serves two services needs a memory bound per process, or one service per card |

### 8.16 Final-decode latency against signal v2, and a threshold for signal v3 (2026-11-11)

After the rollout the TASK-1176 session ran its verification steps on dev (playground agent at 1000 ms, 100 s each) and named two clean windows; this ticket ran no load. Read from dev Prometheus over 2-minute windows, the way a rule would read them. In both clean windows the NLP and guardrail services did no work.

| Step (UTC) | Sessions | Final text p95, load driver | Bar (1.0 s) | Final-decode p95, pool | Finals slower than 1.0 s | Signal v2 rule, in the step |
|---|---|---|---|---|---|---|
| 11:52:52 to 11:54:35 | 8 | 0.86 s | met | 0.70 to 0.82 s | 0 to 3.2 % | 0.86 to 0.91 s |
| 11:46:06 to 11:47:50 | 10 | 1.42 s | missed | 1.12 to 1.24 s | 5.9 to 9.8 % | 1.14 s in the first sample, then 0.98 to 0.99 s |
| 11:39:50 to 11:41:33, not counted | ran as 6 | 0.59 s | met | 0.47 to 0.66 s | 0 to 0.8 % | 0.46 to 0.50 s |
| 11:33:21 to 11:35:04, not counted (late audio) | 10 | 4.7 s | - | 1.21 to 1.35 s | 8.2 to 16.7 % | 1.30 s in the first sample, then 0.98 to 1.12 s |
| 11:27:19 to 11:29:03, not counted (late audio) | 8 | 8.6 s | - | 0.83 to 0.96 s | 1.3 to 3.7 % | 0.82 to 0.94 s |

The driver's figures and the step times are the TASK-1176 session's; the three Prometheus columns are this ticket's own reading (`evidence/2026-11-11-post-push-final-decode-vs-v2.txt`). That session's reading of the pool's final-decode p95 over the last 80 s of the clean windows is 0.86 s at 8 sessions and 1.19 s at 10.

| # | Finding |
|---|---|
| T-1 | **The final-decode reading separates the two cells; signal v2 does not.** Between 8 and 10 sessions the final-decode p95 moves from at most 0.82 s to at least 1.12 s. Signal v2 moves from 0.91 s to 0.98 s: in the step that misses the bar it is above its threshold for the first sample only (1.14 s) and then sits just under it |
| T-2 | **Why v2 sits just under 1.0 s.** It reads all requests from a histogram whose buckets jump from 0.5 to 1.0 s. A p95 anywhere in that bucket is placed by straight-line interpolation, so the reading is pushed towards 1.0 s and cannot pass it until more than 5 % of all requests are slower than 1.0 s. Partials are the majority of requests and are faster than finals, so that happens late. The new histogram has 0.75 and 1.5 s boundaries and counts finals alone |
| T-3 | **1.0 s on the final-decode p95 is a usable threshold on dev, by measurement.** It is on at 10 sessions (bar missed) and off at 8 (bar met). It equals "more than 5 % of finals slower than 1.0 s", which the histogram answers exactly at a bucket boundary. §8.14 P-1 said the threshold could not be copied from the 1.0 s bar; the measurement shows the same number works, because the pool's final decode is most of the user's wait (0 to 0.2 s below the driver's figure in these two cells) |
| T-4 | After each 10-session step ended, v2 rose to 1.38 and 1.47 s for one sample, while the final-decode reading did not rise. This is the likely source of the single `pending` samples of §8.14 P-3; not examined further |
| T-5 | In the two late-audio steps the pool readings are normal for their session count while the user's wait is 4.7 and 8.6 s. Late audio arises before the gateway and no pool signal sees it; `stt_streaming_stream_clock_lag_seconds` does |

Limits of this evidence: two clean cells, one 100 s run each, one card, one agent setting. 9 sessions (bar missed before the push, 1.36 s) was not measured with the new series, so where the reading crosses 1.0 s between 8 and 10 sessions is not known. No threshold is derived for partials: no partial was skipped and the limit of 32 in flight was never approached.

Proposal for signal v3, **not built, not approved**: replace the all-request latency term for the speech pool by the final-decode p95 over 2 minutes above 1.0 s, with `batch` left out; keep the engine-queue and saturation terms; add no partial term until there is a measurement for it. It is a deployment-repo change (rule, rule tests, alert wording, dashboard panel), and merging it restarts Prometheus and rolls Grafana.

### 8.17 Signal v3: final-decode latency (OD-15, 2026-11-11)

**Approval.** OD-15, owner, 2026-11-11: "Yes, build locally" to the proposal of §8.16. Scope of the approval: build on a local branch of the deployment repo; no push, no merge to `main`, no change on dev.

Tier: Standard by size (one rules file and its tests), Major by flag (infra and deploy). Built inline by one writer on branch `task-1174-signal-v3`, cut from deployment `main` (`4d653f6`).

**Contract C-12** (amends C-11a and C-11b; everything else of C-11 stands)

| # | Contract |
|---|---|
| C-12a | `hope:inference_replica_latency_p95:seconds{namespace, service, pod}` keeps its name and labels. For a vLLM pool replica it is the p95 of `hope_vllm_decode_request_seconds{decode="final"}` over a 2-minute rate window. `partial` and `batch` never contribute |
| C-12b | A replica that exports no `hope_vllm_decode_request_seconds` series at all (an image from before TASK-1176) keeps the C-11a source, `hope_vllm_request_seconds{kind="asr"}`. A replica that exports the decode series but had no final in the window reads 0, as an idle replica does |
| C-12c | `InferenceAtCapacityCeiling` keeps its expression and its 1 s threshold; only the wording of clause (a) changes. The scaler query, the CI guard and the render test are untouched, because the series name is |
| C-12d | The pool labels a request `final` when the caller sends no `X-Hope-Decode-Kind` header (`openai_transcriptions.py::_decode_kind`). A speech-service image from before TASK-1176 in front of a new pool therefore reads as v2 did. So does any caller that is not the speech service: a direct bench (`bench_concurrency.py`) or a probe counts as final decodes unless it sends `X-Hope-Decode-Kind: batch`. Stated as a limit in the standard (deployment `7555f76`), not handled |

**Acceptance criteria and tests** (each test seen RED on the v2 rule first, except where marked)

| AC | Given / When / Then | Test |
|---|---|---|
| V3-1 | Finals with p95 1.375 s, partials all under 0.25 s, on one replica. The rule reads 1.375 | new recording-rule test, replica `aaa` |
| V3-2 | Finals with p95 under 0.5 s, batch requests of 5 to 7.5 s. The rule reads the finals' value | same test, replica `bbb` |
| V3-3 | Batch requests only, slow. The rule reads 0 | same test, replica `ccc` |
| V3-4 | No decode series at all (older image), ASR p95 1.95 s. The rule reads 1.95 | the existing C-11a test, unchanged and green before and after (characterisation) |
| V3-5 | Idle scraped replica reads 0; unscraped replica is absent | existing tests, unchanged |
| V3-6 | Raw series: finals above 1 s for 10 minutes, no HPA: the alert fires and its text names the final decode. Slow partials and batch with fast finals: silent | two new alert tests |
| V3-7 | Scaler query, CI guard fixtures and render test pass unchanged | existing gates |
| V3-8 | On dev data of §8.16 the full v3 expression reads above 1 s in the 10-session window and below it in the 8-session window | read-only query on dev Prometheus |

**Test-impact map.** `inference-rules.test.yml`: the eight alert tests that pin the description text change with the wording; the C-11a test is retitled as the older-image case; three tests are added. `alert-rules.test.yml`, `platform.rules.yml` (`VllmAsrSlow`), `check-autoscaling.py` and its fixtures, `render.test.sh`: not affected. Docs that state the source of the rule: `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md`, `components/inference-autoscaling/README.md`. Dashboard `vllm.json`, panel 110.

Gates for the branch: `promtool check rules` and `promtool test rules` for both rule files, `scripts/check-dashboards.py`, the autoscaling guard's own tests, and the render test where its tools are installed.

**Implementation summary (2026-11-11).** Built as commit `786d90c`, plus one docs commit (`7555f76`, the headerless-caller limit of C-12d), on the local branch `task-1174-signal-v3` of the deployment repo (worktree `hope-v2-deployment-task-1174`), on top of `main` `4d653f6`. **Not pushed, not merged, nothing changed on dev.**

| File (deployment repo) | Change |
|---|---|
| `deployment/k8s/base/prometheus/inference.rules.yml` | The recording rule has three branches: final-decode p95; the C-11a source for a replica with no decode series; 0 for a scraped idle replica. Alert expression and threshold unchanged; wording of clause (a) and its comment updated |
| `deployment/k8s/base/prometheus/inference-rules.test.yml` | Three tests added (V3-1 to V3-3 in one, V3-6 in two); eight pinned alert descriptions follow the wording; the C-11a test retitled as the older-image case, otherwise unchanged |
| `deployment/k8s/base/dashboards/vllm.json` | Panel 110: title "Final-decode latency p95 (scale signal)" and description; query unchanged |
| `docs/inference-scaling.md`, `docs/inference-scaling-runbook.md`, `components/inference-autoscaling/README.md` | Contract C-12, the reason for reading finals with the measured table, new open items and dev figures; alert meaning and panel name; trigger wording. Two statements that the dev card was shared with LM Studio corrected |

| AC | Result | Evidence |
|---|---|---|
| V3-1, V3-2, V3-3 | Met. RED on the v2 rule (read 1.0, 7.25 and 7.375 where 1.375, 0.475 and 0 were expected), green after | `evidence/2026-11-11-signal-v3-red-green-gates.txt` |
| V3-4, V3-5 | Met. The existing tests pass unchanged before and after | same |
| V3-6 | Met. RED on the v2 rule (the firing case stayed silent, the silent case fired), green after | same |
| V3-7 | Met. Guard tests 5 passed with 73 subtests; render test "all assertions passed"; the guard exits 0 on the rendered dev overlay | same |
| V3-8 | Met. On dev data the full expression reads 1.12 to 1.24 s through the 10-session window and 0.70 to 0.82 s through the 8-session window. On the older image's data it takes the fallback and reads 1.68 to 1.82 s where signal v2 recorded 1.67 to 1.81 s | same |

Gates run once on the branch: `promtool check config`, `promtool check rules` (73 and 9 rules), `promtool test rules` for both files (SUCCESS; 34 tests in the inference file), `check-dashboards.py` (9 dashboards, 131 panels), the guard's tests, the render test, and a render of the dev overlay (exit 0). **NOT RUN:** the deployment repo's CI pipeline, because the branch is not pushed. **No independent review** of this change was run.

What merging it to deployment `main` would do: the rule file and the dashboard are in hashed ConfigMaps, so Prometheus is recreated and Grafana rolls on dev (as with signal v2, §8.11); no application pod restarts. Still open after a merge: the alert reaching `firing` live, 9 sessions, a term for partials, the production card.

## 9. References

## 9. References

Internal

- `docs/implementation/TASK-1098-Platform-Scaling-100-Concurrent/README.md` §3.4, §5, §6 W3, §9, §10, §11
- `docs/implementation/TASK-1164-vLLM-ASR-Serving-Completion/README.md`, `TASK-1165-vLLM-GPU-Pools-Reservation-Upgrade/README.md`, `TASK-1130-Long-Generation-Channel-And-LLM-Capacity/README.md`, `TASK-1150-Tenant-Self-Hosted-Inference/README.md`
- `apps/vllm/README.md` (Pools and admission, Loading, Metrics, Drain, Limits)
- `hope-v2-deployment`: `docs/deploying-to-any-kubernetes.md`, `docs/aws-eks/11-capacity-and-scaling.md`, `docs/model-bucket-and-serving.md`, `docs/observability-alerting.md`, `docs/zero-downtime-deployments.md`

External (read 2026-11-10)

- AWS, "Autoscale AI model inference on GPUs with Amazon EKS": https://docs.aws.amazon.com/eks/latest/userguide/ml-inference-autoscaling.html
- Google Cloud, "Best practices for autoscaling LLM inference workloads with GPUs on GKE": https://docs.cloud.google.com/kubernetes-engine/docs/best-practices/machine-learning/inference/autoscaling
- vLLM, production metrics: https://docs.vllm.ai/en/latest/usage/metrics.html
- vLLM production stack, "Autoscaling with KEDA": https://docs.vllm.ai/projects/production-stack/en/latest/use_cases/autoscaling-keda.html
- Gateway API Inference Extension: https://gateway-api-inference-extension.sigs.k8s.io/
- Kubernetes blog, "Introducing Gateway API Inference Extension": https://kubernetes.io/blog/2025/06/05/introducing-gateway-api-inference-extension/
- KEDA 2.20.0 release notes: https://newreleases.io/project/github/kedacore/keda/release/v2.20.0
- Kubernetes v1.34 release (Dynamic Resource Allocation stable): https://kubernetes.io/blog/2025/08/27/kubernetes-v1-34-release

Not verified in this draft, to check before relying on them: the NVIDIA driver's support level for Dynamic Resource Allocation; the maturity of OCI image volumes for model weights; KEDA's supported Kubernetes versions against each cluster; the exact KEDA 2.20 release date.

## Change History

| Date | Change |
|---|---|
| 2026-11-10 | Draft created from the review of the reference diagram. Scope decision recorded ("Standard + remaining tiers"). Ticket number pending from the owner. |
| 2026-11-10 | Owner assigned **TASK-1174**; folder and title renamed from `TASK-TBD`. Still a draft: plan not yet approved, OQ-1 to OQ-10 open. |
| 2026-11-10 | Owner approval recorded (OD-1 to OD-13). Contracts C-1 to C-9 frozen, lanes V, R, D, K, C, N, S defined, AC-5 wording made exact. Status In Progress. |
| 2026-11-10 | Build, three review rounds and two fix rounds completed; merged to local `dev-2.3` (`007eadad1`, `1443d9f8b`) and to the local deployment branch `task-1174-inference-scaling` (`faa91af`). Contracts amended (C-2, C-3, C-5, C-8, C-10a to C-10d). Rule 7 of §4.6 corrected. Status Review. Live proof NOT RUN. |
| 2026-11-11 | Owner: "Yes, push branch". Deployment branch pushed as `origin/task-1174-inference-scaling` (`faa91af`); `main` untouched. Pipeline #1656 passed (16 jobs, 43 s). `dev-2.3` not pushed. |
| 2026-11-10 | Owner: "make sure, you push and test the deployed dev cluster". Deployment branch fast-forwarded onto `main` (`faa91af`) and synced to dev; `dev-2.3` pushed (`bd13c9967` after the other session's lint fix) and promoted to dev (`511addc`). Rules, alerts, dashboard and the gauge verified live; observations L-1 to L-6 recorded in §8.8. |
| 2026-11-10 | Workload test on dev (§8.9): direct ladder to 125 streams and gateway sweep to 16 sessions. Signal chain confirmed live; saturation ratio found unfit as an early signal (E-3); hold stopped at 4 min because GPU 0 reached 92 °C; alert firing and refusals at the cap not proven. Status: not ready as a scaling basis. |
| 2026-11-10 | Owner decision OD-14: change the scale and alert signal to latency plus engine queue ("Yes, change it"). Contract C-11a to C-11e frozen; second lane run started on deployment branch `task-1174-signal`. |
| 2026-11-10 | Signal v2 built on deployment branch `task-1174-signal` (`701dd28`): five lanes, one review, three fix lanes; backtested against the dev test data (§8.10). Not pushed, not deployed. §8.8 corrected (pipeline #1659 ended failed on `github-backup` only). Report by the fork session linked from the header. |
| 2026-11-11 | Owner: deploy signal v2 and test now. `task-1174-signal` fast-forwarded onto deployment `main` (`701dd28`), pipeline #1661 passed, synced to dev. Rules, alert and dashboard verified live. Short workload test (§8.11): signal v2 quiet on all healthy steps, on within a minute at 96 direct streams and 16 live sessions; alert reached `pending`, not `firing` (temperature limit). Residency admission rejections seen again at the sync (D-1). |
| 2026-11-11 | Owner asked whether the vLLM path is built for whisper.cpp. Code check: it is not; but the engine encodes one audio per step by vLLM's default budget. Owner-approved spike on the GPU host: lifting that budget gives no gain up to 16 requests in flight and at most 11 % at 64 (§8.12). TASK-1176's capacity figure stands. Host left as found. |
| 2026-11-11 | Facts from TASK-1176 recorded (§8.13): the speech service's own limit of 32 in flight makes the saturation backstop unreachable on the live path; the signal must change before any in-flight limit, reserve or engine priority is switched on. |
| 2026-11-11 | Signal v2 read from dev Prometheus for the windows of TASK-1176's load proof (§8.14). It never turned on while the 1.0 s final-text bar was met, but stayed quiet in steps that missed the bar by up to 0.44 s; it turns on from a final-text p95 of about 1.5 s. Signal v3 needs its own threshold, measured on dev. No load run by this ticket. |
| 2026-11-11 | `dev-2.3` pushed by the TASK-1177 session (`58cb7023e`) and promoted to dev at 11:15 UTC. Post-push check (§8.15): this ticket's rules, alert and dashboard read as before, in-flight limit 128, no restarts, no out-of-memory on GPU 0 during the rollout. The pool's new `decode` series are not verified here. §8.13 F-2 corrected: the NLP model on GPU 0 is used by workflow runs and its GPU memory grows until the pod restarts. |
| 2026-11-11 | Final-decode latency read in TASK-1176's two clean post-push windows (§8.16): 0.70 to 0.82 s at 8 sessions (bar met), 1.12 to 1.24 s at 10 (bar missed), where signal v2 read 0.86 to 0.91 and 0.98 to 0.99 s. Signal v3 proposed (final-decode p95 above 1.0 s); not built, awaiting the owner. |
| 2026-11-11 | Owner decision OD-15: "Yes, build locally". Signal v3 built on the local deployment branch `task-1174-signal-v3` (`786d90c`): contract C-12, three new rule tests seen RED then green, all local gates green, backtested on dev data for the new and the older image (§8.17). Not pushed, not merged; CI pipeline not run; no independent review. |
