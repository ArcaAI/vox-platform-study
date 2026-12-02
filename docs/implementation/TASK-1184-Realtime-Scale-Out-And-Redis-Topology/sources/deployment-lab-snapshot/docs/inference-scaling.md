# Scaling AI inference on any Kubernetes

## Summary

- Covers how HOPE model servers are protected, observed and (optionally) scaled on any Kubernetes. Layer 1 (admission, metrics, alerts) is always on. Layers 2 to 4 (KEDA pod scaling, node scaling, load-aware routing) are **optional** and **off in every running environment today**: KEDA is not installed on dev or anywhere else.
- Applies to: dev k3s (`hope-v2-dev`, 8 time-sliced GPU units), prod (one large card), EKS templates, and any new cluster. Section 0 lists what a new cluster must install; section 8 lists the per-environment adapter.
- Status: **Last verified: 2026-11-19 against deployment repo 99a847d (+ live dev snapshot).** Standard written 2026-11-10 (TASK-1174; signal v2, OD-14). Measurements (section 6.5) and best-practice status (section 5) were not re-run on 2026-11-19.
- Start with section 0, then the operator steps in [`inference-scaling-runbook.md`](inference-scaling-runbook.md).

**Audience:** whoever decides how a HOPE environment scales its model servers: platform engineers, and anyone standing up an environment that is not `hope-v2-dev`.

This is the living standard. It says what must hold in every environment, what is switched on only where the hardware allows it, and what a cluster must provide first. The operator steps are in [`inference-scaling-runbook.md`](inference-scaling-runbook.md). The ticket that produced it is `TASK-1174` in `hope-v2` (`docs/implementation/TASK-1174-Portable-AI-Inference-Scaling/README.md`).

> **No thresholds in this document.** Targets, cooldowns and maximum replica counts come from a per-card load test and live in the overlay. Until a card model has a measured row, no scaler is enabled for it.

Paths starting with `deployment/` or `eks/` are in this repo. Files in `hope-v2` are named with their repo. Examples use `hope-v2-dev` as the dev namespace; in commands elsewhere in these docs it is the variable `$NS`.

---

## 0. What a new cluster must install, and what is optional

Read this first. "Required" means the platform does not work without it; "optional" means nothing in the base platform depends on it.

| Component | Needed for | Required? | Where it comes from | State on `hope-v2-dev` (snapshot 2026-11-19) |
|---|---|---|---|---|
| Prometheus, Grafana, Alertmanager, the `hope:inference_*` recording rules, alerts and the vLLM dashboard | Layer 1 (always on) | **Required** | `deployment/k8s/base/` (synced by Argo CD with the rest of the platform) | Running inside `hope-v2-dev` |
| NVIDIA driver on the node, NVIDIA container toolkit, device plugin (or the NVIDIA GPU Operator) and a `nvidia` RuntimeClass | any GPU workload: `hope-stt`, `hope-stt-worker`, `hope-lmstudio`, vLLM pools, `hope-nlp` GPU image | **Required for GPU tiers** (CPU-only clusters such as orbstack skip it) | Not in the k3s overlays: installed by hand. EKS: `eks/out-of-band/runtimeclass-nvidia.yaml` and `eks/cluster/addons/nvidia-device-plugin.values.yaml` | GPU Operator in namespace `gpu-operator` (driver 590.48.01 pre-installed on the host, so the operator's driver, MIG and MPS DaemonSets are scaled to 0; CUDA 13.1) |
| GPU time-slicing ConfigMap `time-slicing-config` | sharing one physical card between several pods | **Optional**, only for shared cards. Never for a pool that autoscaling will scale | `deployment/k8s/base/gpu-time-slicing.yaml`. It is **not** in `base/kustomization.yaml`: it targets the cluster-wide `gpu-operator` namespace and is applied by hand. How the device plugin is pointed at it is not in this repo (Not verified) | Applied: `replicas: 4` on 2 physical RTX 2000 Ada (16 GB) cards = **8 allocatable `nvidia.com/gpu` units** (snapshot: 5 requested). The dev overlay gives `hope-lmstudio` 5 units; `hope-stt`, `hope-stt-worker`, `hope-nlp` and the vLLM pool instance request none and are pinned to a card by `CUDA_VISIBLE_DEVICES` through CDI |
| KEDA 2.21 and the `components/inference-autoscaling` component | Layer 2, pod autoscaling | **Optional.** Install only where whole GPUs are free (or CPU tiers with a queue signal) | `deployment/k8s/components/keda/` (Helm chart pinned by sha256, hand-written RBAC) | **Not installed.** No `keda` namespace. Kubernetes is k3s v1.34.5, inside KEDA 2.21's supported range (v1.34 to v1.36) |
| Node autoscaler (Cluster Autoscaler, Karpenter, AKS or GKE node-pool autoscaler) | Layer 3 | **Optional**, cloud only | EKS: `eks/cluster/addons/cluster-autoscaler.values.yaml` | None (single node `dell`) |
| S3-compatible store with a `hope-models` bucket, and a cluster that admits a privileged FUSE sidecar | model weights for every inference service | **Required** | In-cluster SILO (`base/silo.yaml`); see [`models-bucket-mount-runbook.md`](models-bucket-mount-runbook.md) | Running |
| Argo CD `ignoreDifferences` on `/spec/replicas` | a scaler that owns `replicas` | Only with Layer 2 | Already in all five Applications | Present in the Application (Argo CD itself runs on the separate management VM, not in the workload cluster) |

**Order on a new GPU cluster.** (1) Node driver, container toolkit, device plugin or GPU Operator, `nvidia` RuntimeClass. (2) If cards are shared, apply the time-slicing ConfigMap and confirm `kubectl get node <node> -o jsonpath='{.status.allocatable.nvidia\.com/gpu}'` shows the expected number. (3) Sync the platform (Layer 1 comes with it). (4) Publish and mount the model weights. (5) Only then, and only if the preconditions in the runbook hold, install KEDA.

**Base manifests request whole GPUs.** `base/stt.yaml`, `base/stt-worker.yaml` and `base/vllm.yaml` each request `nvidia.com/gpu: "1"`; `base/lmstudio.yaml` requests 4 (the dev overlay patches it to 5, and removes the STT and STT worker requests and pins them, and NLP, to a card with `CUDA_VISIBLE_DEVICES`). A new cluster that does not copy the dev overlay therefore needs one allocatable GPU per such pod, or a patch of its own.

---

## 1. The four layers

```
Layer 4  Route by load        least-loaded replica            only when a pool has 2+ replicas
Layer 3  Scale nodes          environment adapter              only where GPUs can be added on demand
Layer 2  Scale pods           KEDA + Prometheus, per pool      only where whole GPUs are free
Layer 1  Protect and observe  admission, 429/503, metrics,     ALWAYS, every environment
                              alerts, drain, verified weights
```

| Layer | What it does | Always on? |
|---|---|---|
| 1. Protect and observe | Bounded in-flight work, 429 / 503 with `Retry-After`, drain on SIGTERM, verified weights, metrics, recording rules, alerts, dashboards | **Yes, in every environment**, including a single-GPU box |
| 2. Scale pods | KEDA changes a target's replica count from a Prometheus signal | No. Only where whole GPUs are free |
| 3. Scale nodes | Adds a GPU node when a pod is Pending | No. Only where GPUs can be added on demand |
| 4. Route by load | Sends new work to the least-loaded replica | No. Only when a pool has two or more replicas, and only if measurement shows the Service spreads badly |

## 2. Portable core and environment adapter

Everything that is not node provisioning, storage class, ingress or identity is the same in every environment. This follows the layering rule in [`deploying-to-any-kubernetes.md`](deploying-to-any-kubernetes.md) §1: if two environments could reasonably disagree about it, it does not live in `base/`.

| Concern | Portable core (same everywhere) | Environment adapter (overlay) |
|---|---|---|
| Load signals | recording rules `hope:inference_*` in `base/prometheus/inference.rules.yml` | none |
| Pod scaling | Kustomize component `inference-autoscaling` (one KEDA `ScaledObject` per opted-in target) | which targets opt in; min, max, thresholds, schedule |
| Replica ceiling | rule: max is at most the whole free GPUs | the number, per pool |
| GPU allocation | `nvidia.com/gpu` request wherever a scheduler or node autoscaler must see the GPU | k3s pinned instances keep `CUDA_VISIBLE_DEVICES` |
| Node scaling | none | Cluster Autoscaler or Karpenter (AWS), node-pool autoscaler (AKS, GKE), none (fixed self-hosted) |
| Weights | verified publish and read-only bucket mount | S3 endpoint, credentials, whether privileged sidecars are allowed |
| Front door, storage class, identity | none | per environment (already so since TASK-854) |

The vendor-neutral parts, and the only ones the core may depend on:

| Part | Role |
|---|---|
| Prometheus | the single metrics store in every environment |
| KEDA (Prometheus scaler) | pod autoscaling, fallback, schedule triggers |
| NVIDIA device plugin or GPU Operator | exposes `nvidia.com/gpu` to the scheduler |
| DCGM exporter | GPU metrics |
| Kustomize and Argo CD | rendering and GitOps |
| S3-compatible object storage | the `hope-models` bucket |

## 3. Environment matrix and the GPU reality

| Environment | Layer 1 | Layer 2 | Layer 3 | Layer 4 |
|---|---|---|---|---|
| dev k3s (shared, time-sliced cards; KEDA not installed) | on | **off** for GPU tiers; placement stays console-driven (TASK-1165) | none | off |
| prod, one A6000 | on | **off** for GPU tiers; tune slots in one pod | none | off |
| Self-hosted with spare whole GPUs | on | on, max = spare GPUs | none; at-ceiling alert | when 2+ replicas |
| AWS EKS | on | on | Cluster Autoscaler now; Karpenter later (`aws-eks/11-capacity-and-scaling.md` §7.6) | when 2+ replicas |
| Azure AKS, Google GKE | on | on | managed node-pool autoscaler | when 2+ replicas |
| orbstack, standalone | on | off | none | off |

**Pod autoscaling adds capacity only where whole GPUs are free or can be added.**

| Environment | GPUs | Sharing | Can pod autoscaling add capacity? |
|---|---|---|---|
| dev k3s | 2 small cards | time-sliced, fully subscribed | **No.** A time-slice shares one card's compute and has no memory isolation |
| prod | 1 large card | whole card | **No.** More throughput comes from more slots in one pod |
| EKS templates | one GPU per node, tainted | one pod per GPU node | **Yes**, with the node layer |
| Next self-hosted GPU box | to be decided | to be decided | **Yes**, up to its free whole GPUs |

Benchmark and quantisation results do not transfer between GPU models. Each card model needs its own row.

CPU-only tiers (`hope-api`, harness, and NLP or guardrail where they run on CPU) keep their CPU HPAs. A queue-depth trigger may be added to them in any environment, because CPU nodes have no GPU ceiling.

## 4. The signal per tier

Signals are defined once, as Prometheus recording rules (contract C-2), and the dashboards, the alerts and the scaler all read the same series. The scaler query reads only these series.

| Contract | Series |
|---|---|
| C-1 | `hope_vllm_inflight_limit{model}`: the lease cap of a resident vLLM engine. `hope_vllm_inflight` and `hope_vllm_queue_depth` keep their names and meanings |
| C-2 | `hope:inference_replica_saturation:ratio`, `hope:inference_replica_active:sum`, `hope:inference_replica_waiting:sum` (per `{service, pod}`); `hope:inference_service_saturation:avg{service}`, `hope:inference_service_replicas:count{service}` |
| C-11a | `hope:inference_replica_latency_p95:seconds{namespace, service, pod}`: p95 of `hope_vllm_request_seconds` for `kind="asr"` over a 2-minute rate window. A scraped replica with no request in the window reads 0, not "no data". vLLM ASR only for now. **Source changed by C-12** |
| C-12 | Same series, name and labels. Since signal v3 (2026-11-11) it is the p95 of `hope_vllm_decode_request_seconds{decode="final"}` over a 2-minute rate window: the final decode is the request a user waits for. `partial` and `batch` requests never contribute. A replica that exports no decode series at all (an image from before TASK-1176) keeps the C-11a source; a replica that has the series but no final in the window reads 0 |

Do not scale on `hope_vllm_queue_depth`. It counts requests waiting for their engine to be loaded, not the decode queue.

| Tier | Primary signal | Secondary | Backstop | Min | Owner |
|---|---|---|---|---|---|
| vLLM ASR pool | (a) engine queue, `hope:inference_replica_waiting:sum` (from `vllm:num_requests_waiting`); (b) final-decode latency p95 per replica, `hope:inference_replica_latency_p95:seconds` | `hope_vllm_asr_rtf` | saturation ratio (in-flight ÷ cap), then rejections | 1 | TASK-1174 |
| vLLM text (`hope-vllm`) | `vllm:num_requests_waiting` per replica | time to first token p95 | `vllm:kv_cache_usage_perc` | 1 when enabled | TASK-1174 |
| LM Studio | text `QUEUE_SIZE` / `ACTIVE_GENERATIONS` | `TTFT_SECONDS` p95 | GPU memory headroom | 1 | TASK-1174; stays "by commit" until measured |
| TTS | `TTS_ACTIVE_STREAMS` per replica | synth latency | none | 1 | TASK-1174 |
| NLP, guardrail | queue-depth gauges | queue wait p95 | CPU | 1 | TASK-1174 |
| Live STT (`hope-stt`) | fleet session gauge | end-of-utterance latency | none | 1 | TASK-1098 W3 |
| Batch STT worker | Temporal backlog per pool | job wait | none | 1 | TASK-1098 W3 |
| Harness worker | Temporal backlog | activity latency | CPU | 1 | TASK-1174 (CPU, low risk) |
| `hope-text` | not scaled: one process by constraint (`aws-eks/11-capacity-and-scaling.md` §7.1) | | | 1 | out of scope |

**Why latency and queue, not the saturation ratio, for vLLM ASR.** The admission cap (`maxNumSeqs` × factor) sits far above the knee of the card, and on the live path the backlog forms in the speech service, not in the engine. So the ratio stays low while users already wait. Measured on dev on 2026-11-10 (one RTX 2000 Ada):

| Load | Request latency | Engine queue | Saturation ratio |
|---|---|---|---|
| Healthy: 64 direct streams | p50 0.34 s, p99 0.45 s | 0 | about 0.02 |
| Overloaded: 96 direct streams | p50 8.3 s, p99 9.1 s | 37 to 66 | 0.75 |
| Live path, 8 sessions | p95 1.0 s | 0 | at most 0.06 |
| Live path, 16 sessions | p95 2.5 to 4.2 s | at most 6 | at most 0.13 |

The queue is a clean signal for direct load and weak on the live path; latency catches the live path. Use both. The ratio, with its 0.9 bar, stays as a backstop only: it would have stayed silent in every realistic overload here. A scaler that reads only the saturation series is refused by the CI guard (§6.2). Other tiers keep the signals in the table until they are measured the same way.

**Why the final decode, not every request (signal v3, 2026-11-11).** A live session sends many tentative decodes (partials) and one final decode per utterance. The user waits for the final. Read over all requests, the p95 is dominated by the faster partials, and the all-request histogram has no bucket boundary between 0.5 and 1.0 s, so its p95 is interpolated towards 1.0 s and passes it late. Measured on dev with the product bar "final text p95 at most 1.0 s" (two 100-second runs, agent at a 1000 ms partial interval):

| Live sessions | Final text p95, at the client | Bar | Final-decode p95, pool | All-request p95, pool (signal v2) |
|---|---|---|---|---|
| 8 | 0.86 s | met | 0.70 to 0.82 s | 0.86 to 0.91 s |
| 10 | 1.42 s | missed | 1.12 to 1.24 s | 0.98 to 0.99 s |

A p95 threshold only means something at a bucket boundary: "final-decode p95 above 1.0 s" is exactly "more than 5 % of final decodes slower than 1.0 s". Batch requests are left out because their latency budget is different (BP-16).

Thresholds, cooldowns and maxima: **to be measured** per tier and card, then written to the overlay.

## 5. Best practices

Status: **Met** (HOPE does it), **Partial**, **Gap**. This table is the state on 2026-11-10 and was not re-assessed on 2026-11-19 (spot checks: KEDA still not installed, no scaler anywhere, `base/prometheus/inference.rules.yml` and the three scaling alerts present). Update it when a gap closes.

### A. Scale signal and pod autoscaling

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-1 | Scale on a **leading load signal from the model server**: queue depth first, latency second, memory backstop third. Never on CPU or GPU utilisation | A batching server sits near 100 % GPU across a wide range of load, so utilisation cannot tell "busy" from "overloaded" | **Gap**: every HPA is CPU |
| BP-2 | Express the signal **per replica** (queue per replica, latency per replica). A saturation ratio (in-flight ÷ cap) is a **backstop, not a sufficient scale signal** when the cap sits above the knee | A per-replica signal works for any replica count. A ratio against a cap above the knee read 0.13 while the GPU was at 100 % and users waited 7.6 s (§6.5) | **Met** for vLLM ASR (C-11a); other tiers per §6.4 |
| BP-3 | Set the threshold from a load test of one replica on the **target card AND on the live path**: find the knee, target 60 to 80 % of it. Count capacity in **live sessions**, not bench streams: a live session costs about one engine request per second, five to nine times a 7-second-window bench stream (about 8 per RTX 2000 Ada). Start queue-depth targets low and raise them | An untested threshold automates a guess, and a bench-only number overstates capacity several times over | **Partial**: first dev row for ASR (§6.5); production card not measured |
| BP-4 | Define signals once as **recording rules**; dashboards, alerts and the scaler read the same series | One definition, no drift between what pages and what scales | **Gap** until C-2 ships |
| BP-5 | Give the scaler a **safe fallback**: if the metrics store is unreachable, hold a fixed replica count, and alert | A broken scrape must not scale a GPU tier to its minimum | **Gap** |

### B. Capacity ceiling and the node layer

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-6 | Treat autoscaling as **two stages**: pods first, then nodes. Pending GPU pods trigger node provisioning | Without free GPUs a new pod only waits | **Partial**: Cluster Autoscaler exists in the EKS templates only |
| BP-7 | Cap replicas at **whole free GPUs**. Do not count time-slice units as capacity and do not autoscale onto a shared card | A time-slice adds no compute and no memory isolation | **Met** as a rule; enforced by the CI guard once it ships |
| BP-8 | When the ceiling is reached, **say so**: alert "at maximum and still saturated" | On fixed hardware the remedy is a purchase or a placement change, not a scaler | **Gap** |

### C. Cold start and model distribution

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-9 | Keep a **warm minimum of one replica** per live-path pool; no scale-to-zero on live paths | Cold start takes minutes; a clinician cannot wait for it | **Met** |
| BP-10 | Keep **headroom**: scale before saturation, sized so the spare capacity covers the ramp during one cold start | Reactive scaling arrives minutes late | **Gap** |
| BP-11 | **Pre-scale on a schedule** where load is predictable (clinic hours) | Consultation load is diurnal; a cron trigger removes the morning cold start | **Gap** |
| BP-12 | Shorten cold start: verified weights read from local or near storage, images pre-pulled or mirrored, engine build cached | Each minute saved is headroom not needed | **Partial**: bucket mount and offline mode in place; no image pre-pull; registry mirror is per node, by hand |
| BP-13 | Gate traffic on **real readiness**: a replica is Ready only when its pinned model is resident | Otherwise the first requests after scale-up fail | **Met** |

### D. Admission, shedding and priority

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-14 | **Admission control at the model server**: bounded in-flight work; refuse beyond it with 429 and `Retry-After` | Queues that grow without bound turn overload into timeouts for everyone | **Met** |
| BP-15 | **Fleet-wide and per-tenant limits**, not per-process ones | A per-pod guard multiplies when pods multiply; one tenant must not starve the rest | **Partial**: TASK-1098 W1 |
| BP-16 | **Separate live from batch**: batch queues and may be pre-empted; live is refused fast or served | Different latency budgets need different treatment | **Partial**: batch queue exists; priority classes exist only in the EKS templates (`eks/out-of-band/priorityclasses.yaml`) |
| BP-17 | Limit in the **unit the resource is spent in**: concurrent streams or audio seconds for speech, tokens for LLM | A request count hides a long stream behind one request | **Partial**: stream caps exist; no token or audio-second budget |

### E. Routing

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-18 | Make sure **new replicas receive traffic**: avoid long-lived connections that stay on old pods | Scaling out does nothing if callers keep their sockets | **Partial**: fine for STT to vLLM; keep-alive agents elsewhere |
| BP-19 | At two or more replicas, prefer **load-aware routing** (least in-flight, or an endpoint picker reading queue depth and cache state) over round-robin | Request cost varies widely; even spreading is not even load | **Gap**, irrelevant at one replica |

### F. Rollout, scale-down and disruption

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-20 | **Scale up fast, scale down slowly**: no stabilisation on the way up; a window of several minutes and one replica at a time on the way down | A replica costs minutes to bring back | **Gap** (nothing scales) |
| BP-21 | **Drain before exit**: stop taking work, finish in-flight work, grace period longer than the longest request | Scale-down must not cut a decode | **Met** for vLLM; check per tier |
| BP-22 | **PodDisruptionBudgets** and node-autoscaler protection for pods with in-flight work | Node consolidation is another kind of scale-down | **Met** for PDBs; node side reviewed in §8.1 |
| BP-23 | **One owner for `replicas`**: where a scaler owns it, GitOps must not write it | Otherwise Argo and the scaler undo each other on every sync | **Gap** |

### G. Observability

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-24 | Alert on **saturation, rejection, scaler health, and pods Pending on GPU** | These are the four ways scaling fails | **Partial**: `VllmSaturated`, `VllmAdmissionRejected`, `VllmKvCacheFull`, `VllmAsrSlow` exist; scaler and Pending alerts ship with this ticket |
| BP-25 | Record **time-to-ready** for each scale-up and keep it on a dashboard | It is the number that sizes headroom | **Partial**: `model_load_seconds` exists; no end-to-end figure |
| BP-26 | **Never reuse a metric name with a new meaning** | A reused name once corrupted gateway logic | rule to follow (this is why C-1 is a new name) |

### H. Security, tenancy and PHI

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-27 | **No tenant and no content in metric labels**; scaling decisions are fleet-level | Cardinality and PHI | **Met** |
| BP-28 | The scaler gets **least privilege**: read metrics, scale named targets; a network policy allows only that | It is a new controller with write access to workloads | **Built** (§6.3), not installed anywhere yet |
| BP-29 | HOPE scales **only its own engines**. A tenant's self-hosted endpoint is the tenant's to scale; HOPE only fails over along the TASK-1150 order | Ownership and egress rules | **Met** by design |

### I. Portability

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-30 | **Portable core, thin adapter**: everything that is not node provisioning, storage class, ingress or identity is identical in every environment | The rule in `deploying-to-any-kubernetes.md` §1 | **Partial**: true for workloads; no scaling layer yet |
| BP-31 | Use **open, vendor-neutral parts**: Prometheus, KEDA, NVIDIA GPU Operator or device plugin, DCGM exporter, Kustomize, Argo CD, S3-compatible storage | Each runs on any conformant Kubernetes | **Met** for all but KEDA |
| BP-32 | Request GPUs through the **Kubernetes resource API** wherever a scheduler or node autoscaler must see them | A card pinned by environment variable is invisible to both | **Partial**: pinned on k3s by design (TASK-1165) |
| BP-33 | Validate every overlay by **rendering it in CI** with assertions | A scaling component that silently changes an overlay it was not meant for is a production incident | **Met** as a pattern (`deploying-to-any-kubernetes.md` §5) |

### J. Cost

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-34 | In the cloud, let empty GPU nodes be **removed after a delay**; consider interruptible capacity for batch only | Idle GPUs are the largest line item; live PHI paths should not ride interruptible nodes | EKS templates: scale-down after 10 minutes; GPU groups do not scale to zero |
| BP-35 | **Fill a card before adding one**: raise slots and batch size in one replica up to the knee | Throughput per card comes from batching, not pod count | **Met** as a rule |

### K. Verification

| # | Rule | Reason | HOPE status |
|---|---|---|---|
| BP-36 | **Load-test per card model**, then test scale-up, scale-down and replica loss under load | Results do not transfer between GPUs; the failure cases are where users get hurt | **Partial**: TASK-1098 W0 and W4 cover STT |

## 6. Build rules

1. A scaled target has **exactly one** autoscaler. The base CPU HPA for that target is removed in the same overlay.
2. Argo CD **ignores `spec.replicas`** on scaled targets, and their manifests do not set it.
3. `maxReplicaCount` is declared next to the pool's whole free GPU count; a CI check fails the build when it is larger.
4. A scaler is never attached to a target on a time-sliced or pinned card.
5. Scale-down removes one replica at a time, after a stabilisation window longer than the measured time-to-ready.
6. Every scaler has a `fallback` and a paired alert.
7. A change to the Prometheus rules, scrape config or dashboards rolls Prometheus and Grafana on sync (§6.1), and a placeholder image digest wedges the whole Argo sync (see `inference-scaling-runbook.md#traps`).
8. Autoscaling changes **replica count only**. Which model a pool loads stays with `vllm.pools` and the owner's approval.

### 6.1 Rollout of rules and dashboards

There is no manual reload step. The Prometheus rule files, the scrape config and the dashboards are `configMapGenerator` output with a content hash in the name (`deployment/k8s/base/kustomization.yaml`). Changing one changes the hash, which changes the pod template, so Argo rolls the workload onto it:

- Prometheus is **recreated** (`strategy: Recreate`, `deployment/k8s/base/prometheus.yaml`), so for a short time there is no Prometheus. Scalers read it, so a scaler may hit its fallback during that window.
- Grafana rolls when a dashboard changes.
- A rule file Prometheus rejects does not leave the old config serving: it becomes a **crash-looping pod**, because the old pod is already gone. This is why the `prometheus-config` CI job runs `promtool` on the source files (`.gitlab-ci.yml`).
- This happens in **every environment that syncs the branch**. The dev Application syncs automatically (prune on, selfHeal off) and so does staging (prune and selfHeal off); the prod Application has no automated sync, so it rolls when an operator syncs it.
- Merging TASK-1174 did this once (history): it added `inference.rules.yml` and changed the vLLM dashboard. Any later edit to those files does it again.
- On dev, recreating Prometheus coincided with two residency admission rejections (cause not proven). Plan rule and dashboard changes for a quiet moment.

### 6.2 What the CI guard enforces

`scripts/check-autoscaling.py`, the `autoscaling` job in `.gitlab-ci.yml`, reads rendered overlays, one file at a time. It fails on:

| Check | Rule |
|---|---|
| Target exists | the workload a `ScaledObject` names is in the same render and the same namespace |
| GPU-ness derived | a target is a GPU workload if any container or init container requests or limits any `nvidia.com/*` resource, or the pod uses `runtimeClassName: nvidia`; the `scaling.hope/gpu` annotation must agree |
| Whole GPUs only | a scaled GPU target holds a whole `nvidia.com/gpu` limit on a main container; shared, MIG-only or runtime-class-only GPU targets are refused |
| No pins | no `CUDA_VISIBLE_DEVICES` and no `NVIDIA_VISIBLE_DEVICES` on any target |
| Ceiling | `maxReplicaCount` is at most `scaling.hope/whole-free-gpus` |
| Approval | a GPU `ScaledObject` carries `scaling.hope/model-load-approval: "<YYYY-MM-DD> <approver>"` |
| Triggers | only `prometheus` and `cron`, with at least one `prometheus`; no `authenticationRef`; the server address is `http://` plus a bare Service name or a name ending in `.svc` / `.svc.cluster.local`, with a port |
| Query | one of two forms (C-11d): `sum(<S>{...})` with `<S>` the saturation, active or waiting series and `metricType: AverageValue`; or `max(<L>{...})` / `avg(<L>{...})` with `<L>` the latency series and `metricType: Value`. Matchers are equality only, `service` equals the target name, `namespace` is non-empty |
| Signal | a `ScaledObject` whose prometheus triggers read only the saturation and / or the active series is **refused**: at least one trigger must read the waiting or the latency series. The latency series may only be read as `max(...)`, never `avg(...)`: a replica that has just started reads 0 and would hide the one that is still slow |
| Kinds | `keda.sh/v1alpha1` `ScaledObject` is the only object of any `keda.sh` API group allowed |
| One scaler | one scaler per target; no other HPA on a scaled target; a CPU HPA on a GPU workload must have min equal to max |
| KEDA rights | a binding to a service account in namespace `keda` is allowed only for the operator's read role (`keda-operator-namespaced`) and for a per-target `keda-scale-*` Role that grants scale on exactly one named target; a `ClusterRoleBinding` is never allowed in an overlay |
| Opt-in | a render with no managed `ScaledObject` contains no `keda.sh` resource |
| No replicas, fallback | the target sets no `spec.replicas`; `spec.fallback` is set; `minReplicaCount` is at least 1 |
| Dev | run with `--forbid-gpu-scaling` on the dev render, so dev stays manual |

What it **cannot see**: a card that is time-sliced at the device plugin without a resource rename (a slice still appears as an ordinary `nvidia.com/gpu`), a pin or GPU request that arrives through `envFrom`, the real number of free whole GPUs, whether a series has data, and objects rendered by another overlay. Rule 4 therefore also depends on the person writing the overlay and on review.

### 6.3 Scaler privilege

KEDA runs with hand-written RBAC; the chart's own roles are switched off. It may scale only targets that have a per-target Role, and an admission policy refuses an HPA written by the operator for any other target or for anything that is not an `apps/v1` Deployment. It can read Secrets only in its own `keda` namespace and cannot create Jobs or Pods. KEDA's admission webhook is disabled (it ran with `failurePolicy: Ignore` and enforced nothing; the CI guard covers what it checked), so the operator has no rights on webhook configurations. It may still update the external-metrics `APIService`, and a second admission policy lets only the certificate bundle change. Network: outbound to the API server address range, Prometheus and DNS only; inbound metrics from Prometheus only. The exact tables are in `deployment/k8s/components/keda/README.md`. In the Argo AppProject only the `keda.sh/ScaledObject` kind is whitelisted, and `keda` is not a destination.

None of this has run on a cluster (re-checked 2026-11-19: no `keda` namespace on dev). Whether KEDA 2.21 starts and reconciles with these reduced rights, and whether the two admission policies let its own certificate rotation and HPA writes through, is decided by the first install.

### 6.4 Known open items

- **The latency trigger can oscillate near the limit.** The HPA asks for `ceil(N × p95 / T)`, but latency is not proportional to load: it has a floor (about 0.3 s) and a knee. With T = 1.0 s, 9 to 10 live sessions on one replica give about 1.2 s, so the pool goes to two; split over two, latency falls to about 0.5 s, so after the scale-down window it returns to one, overloads and scales out again, and each cycle costs a GPU cold start. The scale-down window is the only hysteresis today. To settle with the first live scaling test: add a load-proportional trigger (requests per second per replica against a target at 70 to 80 % of the measured limit) as the steady-state signal, and keep queue and latency as the safety nets. Details: `deployment/k8s/components/inference-autoscaling/README.md`.
- **The capacity alert does not cover the static-scrape tiers** (`hope-text`, `hope-tts`, `hope-nlp`, `hope-guardrail`): their series carry no namespace label, so an overloaded NLP or guardrail queue does not raise `InferenceAtCapacityCeiling`. Its queue and saturation clauses do cover the text-generation pool `hope-vllm`; the 1-second latency clause is for ASR only.

- The static-scrape tiers (`hope-text`, `hope-tts`, `hope-nlp`, `hope-guardrail`) are scraped through their Service, so their load is not visible per replica until they move to per-pod scraping.
- The harness exports no backlog gauge, so it has no scaling signal.
- Because of the two points above, **no HOPE CPU tier can be scaled on these signals today**. The component's CPU example is a generic workload, not a HOPE tier. A scaler placed on a static-scrape tier reads nothing, stays in fallback, and `InferenceScalerFallback` fires for it.
- The fallback alert's missing-input half checks that some `hope:inference_replica_*` series exists for the target, not that the exact series the scaler queries returns data.
- KEDA 2.21 supports Kubernetes 1.34 to 1.36. The dev cluster runs k3s v1.34.5 (snapshot 2026-11-19), which is inside that range. Check any other cluster before installing.
- The component render tests (`components/inference-autoscaling/examples/render.test.sh`, `components/keda/render.test.sh`) run locally; CI runs the guard on the rendered examples but not these two scripts.
- **The 1.0 s threshold on the final-decode p95 rests on two 100-second runs on the dev card.** 9 live sessions were not measured with this series, so where the reading crosses 1.0 s between 8 and 10 is not known. There is no term for tentative text (partials): no partial was skipped in the runs, so there was nothing to set a threshold from.
- The pool labels a request `final` when the caller sends no `X-Hope-Decode-Kind` header. A speech-service image from before TASK-1176 in front of a newer pool therefore reads as signal v2 did (every request counted). The same holds for every caller that is not the speech service: a direct bench or probe against the pool is counted as final decodes and moves the signal as live finals would. Send `X-Hope-Decode-Kind: batch` from a bench that must not move it. During a staged rollout, an old speech-service pod's partials count as finals for as long as the stage lasts.
- Late audio that arises before the gateway makes users wait without any pool signal moving; `stt_streaming_stream_clock_lag_seconds` shows it.
- The latency signal exists for vLLM ASR only. No other tier exports a comparable histogram to the rule set, and the engine queue is weak on the live path (§4).
- The thresholds in the alert (final-decode latency p95 above 1 s, queue averaging 1 or more over 5 minutes, saturation above 0.9) are provisional until the production card is measured.
- The vLLM saturation ratio can read slightly above 1 for a moment: a warm lease bypasses the saturation check.
- Live scale-up, scale-down and routing are **unproven** until an environment has two whole free GPUs.
- A new replica gets traffic at once only from the STT to vLLM client (a new connection per request). The gateway's keep-alive agent keeps busy connections on the old pod, and the NLP to text client never rotates (BP-18).

### 6.5 Measured on dev (2026-11-10)

One card model only: RTX 2000 Ada. The pool's card also holds the NLP guard model, which takes compute and memory whenever workflows run (found 2026-11-11). The run used synthetic audio, no patient data. Source: TASK-1174 README §8.9.

- **Knee, direct to the pool:** between 64 and 96 streams, about 78 audio-seconds per second.
- **Live path:** the GPU is at 100 % from 8 live sessions. End of speech to final text, p95: 0.4 s at 1 session, 0.65 s at 4, 1.6 s at 8, 7.6 s at 16.
- **Capacity in live sessions:** about 8 per card of this type (BP-3).
- **These numbers are for the dev card only.** They must be re-measured on the production card before any threshold is chosen from them.
- **Alert:** `InferenceAtCapacityCeiling` was seen pending and clearing live. It was **not** seen firing. Rule tests cover firing.
- **Refusals** (429 / 503) at the lease cap were not exercised.
- **2026-11-11, with the agent at a 1000 ms partial interval:** 8 live sessions meet "final text p95 at most 1.0 s" (0.86 to 0.94 s); 10 do not (1.18 to 1.42 s). Final-decode p95 in the pool: 0.70 to 0.82 s at 8 sessions, 1.12 to 1.24 s at 10. Sustained load is limited by heat on this card (4 sessions held ten minutes, 6 reached 88 °C in four). Source: TASK-1176 README §17, TASK-1174 README §8.14 to §8.16.
- **Heat:** the dev GPU reached 91 to 92 °C at full load (43 °C idle) and `GPUTemperatureHigh` went pending. Long saturation runs there need care (see the runbook, `#run-a-workload-test`).
- **Not run:** the scaler itself (KEDA is not installed anywhere), scale-up, scale-down, routing.

## 7. Design choices and what was rejected

| Choice | Decision | Reason |
|---|---|---|
| Pod scaler | **KEDA with the Prometheus scaler** | Already decided (TASK-1098 OD-7); portable; reads the same recording rules; supports fallback and cron triggers. Pin the version at install and check the Kubernetes versions it supports |
| prometheus-adapter | rejected | A second way to do the same thing; no fallback or schedule |
| KServe | **not adopted** | It would replace the pool shell that carries tenant resolution, VRAM admission, pin / evict and the residency heartbeat, and its serverless mode needs Knative. HOPE needs only the scaler, which KEDA gives without it |
| Separate AI gateway | **not adopted** | The NestJS gateway already does auth, tenancy, rate limits and provider fallback |
| Gateway API Inference Extension | **spike only** | Its stated focus is large language models behind OpenAI-style chat endpoints; HOPE's first multi-replica pool is ASR behind its own shell. Needs a Gateway API implementation in the cluster |
| Model load on scale-up (OD-1) | **Standing approval per pool**, recorded in the overlay with date and approver, bounded by the pool's maximum | Enabling a scaler for a pool is the owner's approval for that pool's pinned models. **Dev stays manual** |
| Scale-to-zero (OD-5) | **No** on live paths. May be allowed later for batch-only or off-hours pools, by schedule | Cold start takes minutes |
| Pinned per-card vLLM instances (OD-4) | **Not scaled by a scaler** on fixed self-hosted cards; placement stays console-driven and the at-ceiling alert recommends a change. Where GPUs are requested through the resource API, the placement service writes one Deployment per pool without `replicas` and the scaler owns the count | One Deployment per (pool, card) with a pinned card cannot be scaled by raising `replicas`. The second case needs a small change in the TASK-1165 generator |
| Node autoscaler on AWS (OD-7) | **Cluster Autoscaler stays**; Karpenter is revisited when GPU cost is the main line item | Existing decision D7 |
| GPU sharing | Whole GPUs for scaled pools | Time-slices are not capacity. Dynamic Resource Allocation is revisited when the Kubernetes version and the NVIDIA driver both support it in production |
| Privileged s3fs sidecar (OD-8) | **Keep it**; state the requirement (§8) | Follow-up to compare a CSI object-storage driver, a ReadOnlyMany volume and OCI image volumes once a target cluster forbids privileged pods |
| Load-aware routing (OD-6) | **Measure first.** If the spread is poor, the smallest fix is a least-in-flight choice using the Redis residency heartbeat | Round-robin may be good enough |
| Token or audio-second budgets (OD-9) | Out of scope here | Stream caps already exist |

## 8. Adapter requirements per environment

What a cluster must provide **before** Layers 2 to 4 are switched on. Layer 1 needs none of this.

Two requirements apply to every GPU environment, because the serving manifests need them:

- **S3-compatible model storage.** Weights reach a pod through an s3fs FUSE native sidecar that mounts the `hope-models` bucket (`deployment/k8s/vllm-pool/deployment.yaml`, same pattern in `base/stt.yaml` and `base/tts-v2.yaml`). Any node in any cloud can serve a model if it reaches S3-compatible storage.
- **A privileged, FUSE-capable container.** The sidecar runs `privileged: true` with bidirectional mount propagation. A cluster that enforces the `restricted` Pod Security Standard, or a node image with no `/dev/fuse`, rejects the pod. See [`deploying-to-any-kubernetes.md`](deploying-to-any-kubernetes.md) §3.3 and [`model-bucket-and-serving.md`](model-bucket-and-serving.md).

### 8.1 AWS EKS

| Requirement | What it takes | Where in this repo |
|---|---|---|
| GPU device plugin or operator | NVIDIA device plugin and a `nvidia` RuntimeClass | `eks/out-of-band/runtimeclass-nvidia.yaml`; AL2023 NVIDIA AMI per `eks/cluster/cluster-aws-prod.eksctl.yaml:15` |
| How GPUs are requested | `nvidia.com/gpu` requests; no time-slicing, one pod per GPU node | `eks/cluster/cluster-aws-prod.eksctl.yaml` header comment (lines 12 to 16) |
| Node autoscaler | Cluster Autoscaler with auto-discovery by tag | `eks/cluster/addons/cluster-autoscaler.values.yaml` |
| Taints and labels | GPU groups carry label `workload=gpu`, `nvidia.com/gpu.present`, a role label, and taint `nvidia.com/gpu=true:NoSchedule`; node-template tags mirror them | `eks/cluster/cluster-aws-prod.eksctl.yaml:157-172`, `:194-207` |
| Model storage and sidecar | S3-compatible bucket, privileged FUSE sidecar allowed (EKS default pod security does not block it) | `docs/aws-eks/` |
| Prometheus | In-cluster Prometheus from `base/` | `deployment/k8s/base/prometheus/` |
| KEDA | Install once per cluster, pinned by chart sha256 and image digest, with hand-written RBAC. Not included by any overlay yet | `deployment/k8s/components/keda/README.md` |
| Front door | ALB ingress | `docs/aws-eks/` |
| Priority classes | Apply once by hand before the first sync | `eks/out-of-band/priorityclasses.yaml` |

**Review of the Cluster Autoscaler values and GPU node groups (read-only, 2026-11-10).** Nothing here was applied or run against a cluster. These are findings from the files; whether the `eks/` tree is deployed anywhere is not known from the repo.

| # | Finding | Evidence | Recommendation |
|---|---|---|---|
| F-1 | Scale-down needs a node to be unneeded for 10 minutes, and no scale-down for 10 minutes after a scale-up. Longer than the one vLLM ASR cold start measured on dev (98.5 s), but shorter than the probe budgets (300 to 900 s) | `cluster-autoscaler.values.yaml:18-19` | Keep. Re-check once time-to-ready is measured on EKS; the delay should be longer than it |
| F-2 | Utilisation threshold 0.5 | `cluster-autoscaler.values.yaml:20` | A GPU node with one running GPU pod is not "unneeded" by request share. Verify how the pinned autoscaler version counts GPU nodes before relying on this |
| F-3 | `skip-nodes-with-local-storage: true` and `skip-nodes-with-system-pods: true` | `cluster-autoscaler.values.yaml:23-24` | The serving pods mount weights through an `emptyDir`, which the autoscaler counts as local storage, so a node holding one is not removed while the pod runs. That protects in-flight work but also means a node is removed only after it is empty. Acceptable; state it in the overlay notes |
| F-4 | **No `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"` annotation on any serving pod.** A search of `eks/` and `deployment/` found none | search of `eks/`, `deployment/` | Protection today is by the two flags above and by PDBs only. Add the annotation to pods that hold live streams (live STT, vLLM ASR) if the flags are ever relaxed. Do this in the overlay, not in this lane |
| F-5 | Grace periods: `hope-stt` 120 s, vLLM pools 600 s. The autoscaler's own drain wait (`max-graceful-termination-sec`) is not set in the values | `deployment/k8s/base/stt.yaml:38`, `deployment/k8s/vllm-pool/deployment.yaml:80`; values file has no such key | Verify the default against the pinned chart version and make sure it is not shorter than the longest grace period |
| F-6 | `expander: least-waste` | `cluster-autoscaler.values.yaml:26` | Harmless with groups of one instance type. Where several GPU instance types share a role, choose the order deliberately (for example a priority expander) and write it down |
| F-7 | `max-node-provision-time: 15m` | `cluster-autoscaler.values.yaml:28` | The `InferenceGpuPodPending` alert budget must be longer than this, or it pages before the autoscaler gives up. Confirm the alert's `for:` once rules ship |
| F-8 | `balance-similar-node-groups: true` | `cluster-autoscaler.values.yaml:25` | The STT and LLM groups use the same instance type but different role labels. Verify the autoscaler does not treat them as one balanced set; the role label must keep pods on the right group |
| F-9 | Taints and node-template tags are correct and consistent with each other | `cluster-aws-prod.eksctl.yaml:161-172`, `:198-207` | The template tags matter only at `minSize: 0`; both GPU groups have a non-zero minimum, so they are harmless today |
| F-10 | Min and max: STT group 5 to 8, LLM group 2 to 3. Neither is 0, deliberately | `cluster-aws-prod.eksctl.yaml:149-151`, `:186-188` | The scaler's `maxReplicaCount` for a pool must not exceed the node group's `maxSize` that serves it. Add that to the overlay notes. Do not set a GPU group to 0 on a live path |
| F-11 | The existing CPU HPAs in `eks/components/scale-30-users/hpa.yaml` target the same workloads a KEDA scaler would | `eks/overlays/aws-prod/kustomization.yaml:55` | A target must have one autoscaler (rule 1). Remove the HPA for the target in the same overlay change |
| F-12 | Argo CD already ignores `/spec/replicas` on Deployments in the EKS Applications | `eks/argocd/application-aws-prod.yaml:47-54` | Rule 2 is met for EKS; confirm the same for any other Application that runs a scaled target |

### 8.2 Azure AKS

**This is a requirement list, not a tested deployment.** No HOPE environment runs on AKS. Verify each row against the provider's current documentation before relying on it.

| Requirement | What it takes |
|---|---|
| GPU device plugin or operator | A GPU node pool with the NVIDIA driver and device plugin, either provider-managed or through the NVIDIA GPU Operator. The workloads need `nvidia.com/gpu` to be advertised and a `nvidia` RuntimeClass |
| How GPUs are requested | `nvidia.com/gpu` resource requests. No time-slicing for scaled pools |
| Node autoscaler | The AKS cluster autoscaler enabled on the GPU node pool, with a minimum of at least 1 for live paths and a maximum that matches the pool's replica ceiling |
| Taints and labels | A GPU taint on the pool and a matching toleration and node selector in the overlay; a role label per pool |
| Model storage and sidecar | An S3-compatible endpoint reachable from the nodes (the bucket may be in-cluster or external), credentials, and a pod security level that allows the privileged FUSE sidecar |
| Prometheus | In-cluster Prometheus from `base/`, or a managed one that exposes the same series names |
| KEDA | Install KEDA once, pinned. The managed AKS add-on is an alternative; if used, record the version it pins |
| Front door | An ingress controller or gateway; the overlay supplies it |
| GPU quota | A quota for the chosen GPU series in the region, so the maximum can be reached |

### 8.3 Google GKE

**This is a requirement list, not a tested deployment.** No HOPE environment runs on GKE. Verify each row against the provider's current documentation before relying on it.

| Requirement | What it takes |
|---|---|
| GPU device plugin or operator | A GPU node pool with the NVIDIA driver and device plugin installed by the provider or by the NVIDIA GPU Operator. `nvidia.com/gpu` must be advertised |
| How GPUs are requested | `nvidia.com/gpu` resource requests. No time-slicing for scaled pools |
| Node autoscaler | Node-pool autoscaling on the GPU pool (or node auto-provisioning), with limits that match the pool's replica ceiling |
| Taints and labels | Provider-applied GPU taints and labels, plus a role label per pool; the overlay's tolerations and node selector must match what the provider applies |
| Model storage and sidecar | An S3-compatible endpoint reachable from the nodes, credentials, and a pod security level that allows the privileged FUSE sidecar. Some GKE modes restrict privileged containers: check the cluster mode first |
| Prometheus | In-cluster Prometheus from `base/`, or a managed one that exposes the same series names |
| KEDA | Install KEDA once, pinned |
| Front door | An ingress controller or gateway; the overlay supplies it |
| GPU quota | A quota for the chosen GPU type in the region |

### 8.4 Self-hosted with spare whole GPUs

Layer 2 on; Layer 3 none.

| Requirement | What it takes |
|---|---|
| GPU device plugin or operator | NVIDIA device plugin or GPU Operator, and a `nvidia` RuntimeClass (as in `deploying-to-any-kubernetes.md` §3.3) |
| How GPUs are requested | `nvidia.com/gpu` requests, **no time-slicing on the GPUs of scaled pools**. A pod pinned by `CUDA_VISIBLE_DEVICES` is invisible to the scheduler and must not be scaled |
| Node autoscaler | None. The ceiling is the number of free whole GPUs; `maxReplicaCount` equals it |
| Taints and labels | Label GPU nodes so the overlay can select them; a taint is optional on a dedicated box |
| Model storage and sidecar | S3-compatible storage (in-cluster MinIO is the dev pattern) and a cluster that allows the privileged FUSE sidecar |
| Prometheus | In-cluster Prometheus from `base/` |
| KEDA | Install once, pinned |
| Front door | Per environment (tunnel, load balancer or ingress) |
| At the ceiling | The `InferenceAtCapacityCeiling` alert fires; the remedy is a placement change or another GPU (see the runbook) |

### 8.5 Self-hosted, fixed or shared GPUs (Layer 1 only)

This is dev and prod today (dev: 2 shared cards, 8 time-sliced units, KEDA not installed). Layers 2 to 4 are **off** for GPU tiers. Section 0 lists what such a cluster must still install.

| Requirement | What it takes |
|---|---|
| GPU device plugin or operator | NVIDIA device plugin; time-slicing may be on |
| How GPUs are requested | As today: time-sliced units, or a pinned card |
| Node autoscaler | None |
| Taints and labels | As today |
| Model storage and sidecar | As today |
| Prometheus | In-cluster Prometheus from `base/`: **required**, since Layer 1 includes the rules, alerts and dashboards |
| KEDA | Not needed. Do not install it on a cluster whose GPU tiers are all time-sliced or pinned: the CI guard refuses a GPU `ScaledObject` there |
| Front door | As today |
| What to do instead of scaling | Tune slots and batch size inside one pod up to the knee (BP-35); watch the saturation and rejection alerts; plan a purchase or a placement change when they fire |

## 9. Not covered here, and where it lives

| Topic | Where |
|---|---|
| Speech-to-text scalers, fleet admission counters, Redis session state | TASK-1098 (W1 to W3). It follows this standard |
| Pool placement, reservation, GPU inventory | TASK-1165 |
| Token or audio-second budgets at the gateway | not planned; file a follow-up if a tenant-fairness problem is measured |
| Replacing the s3fs sidecar | follow-up, see §7 |
| Scaling the data tier (Postgres, Redis, MinIO, Temporal, Vault) | out of scope |
| Standing up a cluster on a new cloud | its own ticket; §8 says what that cluster needs |
| Bare-metal node provisioning | out of scope |
| The per-card knee measurements (W0), routing measurement (W4) and the live scale-up proof | not run; they need an environment with two whole free GPUs |

## 10. Sources

Read on 2026-11-10.

- AWS, "Autoscale AI model inference on GPUs with Amazon EKS": https://docs.aws.amazon.com/eks/latest/userguide/ml-inference-autoscaling.html
- Google Cloud, "Best practices for autoscaling LLM inference workloads with GPUs on GKE": https://docs.cloud.google.com/kubernetes-engine/docs/best-practices/machine-learning/inference/autoscaling
- vLLM, production metrics: https://docs.vllm.ai/en/latest/usage/metrics.html
- vLLM production stack, "Autoscaling with KEDA": https://docs.vllm.ai/projects/production-stack/en/latest/use_cases/autoscaling-keda.html
- Gateway API Inference Extension: https://gateway-api-inference-extension.sigs.k8s.io/
- Kubernetes blog, "Introducing Gateway API Inference Extension": https://kubernetes.io/blog/2025/06/05/introducing-gateway-api-inference-extension/
- KEDA 2.20.0 release notes: https://newreleases.io/project/github/kedacore/keda/release/v2.20.0
- Kubernetes v1.34 release (Dynamic Resource Allocation stable): https://kubernetes.io/blog/2025/08/27/kubernetes-v1-34-release

**Verify before relying on:** the NVIDIA driver's support level for Dynamic Resource Allocation; the maturity of OCI image volumes for model weights; KEDA's supported Kubernetes versions against each cluster; the exact KEDA 2.20 release date; whether the native `vllm:*` series are present on the ASR engines; every AKS and GKE row in §8.2 and §8.3; how the pinned Cluster Autoscaler version counts GPU nodes and its drain wait (§8.1 F-2, F-5).

## 11. Related documents

| Document | Covers |
|---|---|
| [`inference-scaling-runbook.md`](inference-scaling-runbook.md) | Enabling and disabling scaling, the three alerts, the traps |
| [`deploying-to-any-kubernetes.md`](deploying-to-any-kubernetes.md) | The layering rule and standing up a new environment |
| [`aws-eks/11-capacity-and-scaling.md`](aws-eks/11-capacity-and-scaling.md) | EKS capacity and node groups |
| [`model-bucket-and-serving.md`](model-bucket-and-serving.md) | The model bucket and how serving reads it (design) |
| [`models-bucket-mount-runbook.md`](models-bucket-mount-runbook.md) | Bringing the bucket mount up, operating and fixing it |
| [`vault-fresh-cluster-bootstrap.md`](vault-fresh-cluster-bootstrap.md) | Vault and secrets bootstrap on a new cluster |
| [`observability-alerting.md`](observability-alerting.md) | How alerts and runbook anchors are written |
| [`zero-downtime-deployments.md`](zero-downtime-deployments.md) | Rollout safety |
| `deployment/k8s/components/inference-autoscaling/README.md` | Exact files for a scaled target |
