# Inference scaling runbook

## Summary

- Steps to enable or disable KEDA pod autoscaling for one model-serving pool, and what to do when one of the three scaling alerts fires.
- Pod autoscaling is **optional and off everywhere**: KEDA is not installed on `hope-v2-dev` or any other environment, and dev GPU tiers stay manual by owner decision. The three alerts and the dashboard row ship with the base platform (Layer 1), so they exist on every cluster; the enable steps apply only to a cluster that has whole free GPUs.
- Status: **Last verified: 2026-11-19 against deployment repo 99a847d (+ live dev snapshot).** Written 2026-11-10 (TASK-1174). Nothing in the enable procedure has ever been run on a cluster (Not verified).
- Start at "Enable scaling for a pool" (preconditions first), or jump to an alert section. What to install on a new cluster before any of this: [`inference-scaling.md`](inference-scaling.md) section 0.

**Audience:** the operator who turns pod autoscaling on or off for a model-serving pool, or who has just been paged by one of the three scaling alerts.

Variables used below: `NS` is the platform namespace (dev: `hope-v2-dev`); `<namespace>` in YAML is the same value.

The rules and the reasons are in [`inference-scaling.md`](inference-scaling.md). This page is the steps. For the exact file contents of a scaled target, see `deployment/k8s/components/inference-autoscaling/README.md`; for the KEDA install, `deployment/k8s/components/keda/README.md`. This page does not repeat them.

All three alerts have severity `ticket`. Alert links point at the anchors below: `#inferenceatcapacityceiling`, `#inferencescalerfallback`, `#inferencegpupodpending`.

---

## Enable scaling for a pool

Do the steps in this order. Nothing here is switched on by default: no overlay includes KEDA or the scaling component today, and no `keda` namespace exists on dev (snapshot 2026-11-19).

### a. Preconditions

All three must be true. If one is not, stop.

| # | Precondition | How to check |
|---|---|---|
| 1 | The pool's replicas will each get a **whole free GPU**. Not a time-slice, not a card pinned by `CUDA_VISIBLE_DEVICES` | Count the free whole GPUs in the environment. The number goes in the target's `scaling.hope/whole-free-gpus` annotation; `maxReplicaCount` must not exceed it |
| 2 | A **per-card load-test row** exists for this card model and tier: knee, target, time-to-ready | Row in the TASK-1174 README (W0 results). Not measured yet: no scaler is enabled until it is |
| 3 | The **owner's standing approval** for this pool's pinned models is obtained, bounded by the pool's maximum | You will record it in step g. Dev stays manual: do not enable scaling on dev GPU tiers |

### b. Install KEDA (once per cluster)

Follow `deployment/k8s/components/keda/README.md`, section "Install". It is the source for the exact commands; in short:

1. Check the cluster's Kubernetes version against the range that KEDA release supports (the README lists it: KEDA 2.21 supports v1.34 to v1.36; dev runs k3s v1.34.5).
2. Download the chart, verify its sha256 with the command in the README, then install with `helm` using `deployment/k8s/components/keda/values.yaml`. The images are already pinned by digest in that file.
3. Copy `deployment/k8s/components/keda/example-env/` for the environment, set the three address values in `keda-environment.yaml` (control-plane CIDR, node CIDR, platform namespace; the README says how to find them; the shipped values are RFC 5737 examples and must be replaced), and apply it with `kubectl apply -k <that directory>`. It contains no Secret, so plain apply is safe here. This creates KEDA's hand-written RBAC, the HPA admission policy and the `keda` namespace NetworkPolicies from `components/keda/install`. Without the `keda-environment` values the component does not render.

### c. Let KEDA work in the platform namespace

Add both to the environment overlay's `components:`:

- `deployment/k8s/components/keda/platform-rbac` (binds the operator's read role in the platform namespace)
- `deployment/k8s/components/keda/platform-ingress` (lets the KEDA operator reach Prometheus)

Without the second one the default-deny policy blocks KEDA from Prometheus, and every scaler falls back.

### d. Scrape KEDA, and fix the target count

1. Append `deployment/k8s/components/keda/prometheus-scrape-job.yml` to `scrape_configs` in the environment's `prometheus.yml`. The `keda_*` half of `InferenceScalerFallback` needs it. The RBAC that lets Prometheus discover pods in `keda` was created in step b.
2. Raise the expected job count in the `ExpectedTargetCountMismatch` alert by one (`deployment/k8s/base/prometheus/platform.rules.yml`; the expression is `count(count by (job) (up)) < 26` on 2026-11-19, so it becomes 27).

Both are Prometheus config changes, so they recreate Prometheus (see Traps).

### e. Allow the kind in Argo CD

In the environment's Argo `AppProject` (`deployment/argocd/appproject-{dev,staging,prod}.yaml`, `eks/argocd/appproject-aws-{dev,prod}.yaml`; none whitelists `keda.sh` today), whitelist `keda.sh` / `ScaledObject` in `namespaceResourceWhitelist`. Whitelist only that kind, not the group. Without it the sync is refused. Do **not** add the `keda` namespace as a destination: KEDA's own objects are applied by the platform admin in step b, and a project that may sync into `keda` could start a pod as the KEDA operator's service account.

### f. Add the scaled target

1. Add a per-target kustomization that consumes `deployment/k8s/components/inference-autoscaling/component`. Set the target, min, max, fallback and the optional schedule from the load-test row; every number in the template is a placeholder. The thresholds are **two numbers per pool**, both from the load test: the engine queue per replica, and the request latency in seconds. The trigger shape is in the component README.
2. The component renders a Role and RoleBinding that let the KEDA operator scale **this one target only** (`component/rbac.yaml`); the per-target patch sets the name. Nothing is listed by hand. KEDA cannot scale a workload that has no such Role.

### g. Record the approval

On a GPU `ScaledObject`, set the annotation:

```
scaling.hope/model-load-approval: "<YYYY-MM-DD> <approver>"
```

It is mandatory. The CI guard fails a GPU `ScaledObject` without it.

### h. One autoscaler, no replica count in Git

1. Remove the target's `replicas` and any CPU HPA on the same target.
2. Argo must ignore `/spec/replicas` on Deployments. All five Applications already do (Argo CD runs on the separate management VM, not in the workload cluster): `deployment/argocd/application-{dev,staging,prod}.yaml` and `eks/argocd/application-aws-{dev,prod}.yaml`. An Application not in that list must add it before a scaled target is synced.

### i. Run the guard

Render the overlay (`kustomize build deployment/k8s/overlays/<env> > rendered.yaml`) and run:

```bash
python3 scripts/check-autoscaling.py rendered.yaml
```

What it enforces and what it cannot see is in [`inference-scaling.md`](inference-scaling.md) §6.2. Fix the reported line; do not edit the guard. CI runs it as the `autoscaling` job over every rendered overlay, and passes `--forbid-gpu-scaling rendered/dev.yaml` so dev stays manual.

### j. Verify on the dashboard

After Argo syncs, open the vLLM dashboard and the **Scaling** row. It has ten panels:

| Panel | What to check |
|---|---|
| Final-decode latency p95 (scale signal) | one line per replica against the 1 s line; an idle replica, or one with no final decode in the last two minutes, reads 0 |
| Replica saturation | a backstop: a number between 0 and 1 per replica (an idle replica reads 0) |
| Service saturation (average) | the value the scaler reads |
| In-flight vs limit | in-flight work against the exported cap |
| Replicas reporting | matches the scaler's minimum |
| Waiting requests | queue, normally near 0 |
| Time to ready (engine load) | the number that sizes headroom |
| Rejections | 429 and 503 by reason |
| Scaler replicas (current / max) | the KEDA HPA's current count against its maximum |
| GPU pods pending | empty |

Then check that the three alerts are loaded in Prometheus (`InferenceAtCapacityCeiling`, `InferenceScalerFallback`, `InferenceGpuPodPending`, defined in `deployment/k8s/base/prometheus/inference.rules.yml`).

---

## InferenceAtCapacityCeiling

> The engine-queue clause is a 5-minute average. After the load stops, the alert can stay firing for about five more minutes while that average drains; the latency clause drops within a minute. This is expected, not a second incident.

Severity `ticket`.

**What it means.** The pool is **overloaded and cannot add replicas**. Overloaded is any of: final-decode latency p95 above 1 s (more than 5 % of final decodes slower than 1 s; tentative and batch decodes are not counted); engine queue averaging 1 or more over 5 minutes; saturation above 0.9. The alert waits 10 minutes. The numbers are provisional until the production card is measured. The second half: either no KEDA HPA exists for the pool, or the HPA is at its maximum. The scaler has nothing left to add. Callers get 429 with `Retry-After` from the model server. On k3s dev, pinned per-card instances never have a KEDA HPA, so the alert fires per instance: placement is a console decision there.

**First checks**

1. Dashboard, **Scaling** row: "Final-decode latency p95 (scale signal)", "Waiting requests" and "Replica saturation" tell you which clause fired; then "Scaler replicas (current / max)" and "Rejections".
2. Is the maximum the real limit? Compare `maxReplicaCount` with the free whole GPUs and, in the cloud, with the node group or pool maximum.
3. Is the load real? Compare "Waiting requests" and "In-flight vs limit" with the usual daily shape. Remember capacity is counted in live sessions (about one engine request per second each).
4. Is one replica unhealthy and counted as saturated? Look at "Replicas reporting" and the per-pod series.

**Remedies**

| Environment | What to do |
|---|---|
| Fixed self-hosted hardware | A scaler cannot fix this. Change placement (move another model off a card in the console, per TASK-1165) or add a GPU. Then raise the maximum and the `whole-free-gpus` annotation together |
| AWS EKS | Check the GPU node group's `maxSize` (`eks/cluster/cluster-aws-prod.eksctl.yaml`) and the account's GPU instance quota. Raise the group maximum, then the scaler maximum |
| Azure AKS, Google GKE | Check the GPU node pool's autoscaler limits and the regional GPU quota. Raise them, then the scaler maximum |
| Any | If the peak is short and predictable, add a schedule trigger so replicas are up before it |

Do not raise the maximum above the free whole GPUs to silence the alert.

---

## InferenceScalerFallback

Severity `ticket`.

**What it means.** KEDA cannot read the scale signal, so a target holds its fallback replica count and does not follow load. Scaling is blind until the signal returns. There are two causes, and the alert covers them differently:

| Cause | How it shows |
|---|---|
| KEDA reports scaler errors or empty responses | the `keda_*` error series rise. **This needs the KEDA scrape job from step d**; without it, this half of the alert is silent |
| A KEDA HPA exists but its input series are missing | the HPA's inputs (the C-2 recording rules) are absent, for example because the rules are not loaded or the pods are not scraped |

An idle vLLM replica is not "no data": it reports saturation 0. A missing series means the scrape or the rules are broken, not that the pool is quiet.

**First checks**

1. Is Prometheus up and reachable from the KEDA operator? Check the KEDA operator logs for query errors.
2. Is the network path open? The `platform-ingress` component must be included (step c); a network policy change can also block it.
3. Did the rules load? After a rules change Prometheus is recreated (see Traps); check it came back and the `hope:inference_*` series exist.
4. Are the pool's pods scraped (`up` is 1)?
5. Did a series name or label change? The scaler queries read only the C-2 replica series and the C-11a latency series.

**Remedies**

| Cause | Fix |
|---|---|
| Prometheus down or restarting | Restore it. Replicas hold at the fallback count meanwhile |
| Rules missing or rejected | Fix the rule file; CI should have caught a rejected one. The pod crash-loops until fixed (Traps) |
| Network policy | Include `components/keda/platform-ingress` |
| Cannot fix quickly | Turn scaling off for the target (below) at a fixed count |

This is the same on every environment.

---

## InferenceGpuPodPending

Severity `ticket`.

**What it means.** A pod that requests `nvidia.com/gpu` has been Pending for 20 minutes. The wait is 20 minutes because node provisioning may take up to 15. A scale-up asked for a replica and no GPU could take it.

**First checks**

1. `kubectl describe pod` on the Pending pod. Read the scheduling events: insufficient `nvidia.com/gpu`, untolerated taint, node selector mismatch, or `NotTriggerScaleUp`.
2. Dashboard, **Scaling** row: "GPU pods pending" and "Scaler replicas (current / max)".
3. Does the environment have a node layer? On fixed hardware nothing will ever add a node, so the pod waits for a GPU that does not exist.
4. Is the pod asking for a GPU through the resource API? A card pinned by `CUDA_VISIBLE_DEVICES` is invisible to the scheduler.
5. Is a time-slice or another pool holding the GPU?

**Remedies**

| Environment | What to do |
|---|---|
| Fixed self-hosted hardware | There is no free GPU. Lower the scaler maximum to what exists, or change placement or add a GPU. On fixed hardware this alert usually means the scaler was enabled without a free GPU: re-check the preconditions |
| AWS EKS | Check the Cluster Autoscaler logs and the GPU node group `maxSize`; check the instance quota and capacity in the region; check the pod tolerates `nvidia.com/gpu=true:NoSchedule` and selects the right role label. The autoscaler gives up on a node after 15 minutes (`eks/cluster/addons/cluster-autoscaler.values.yaml:28`) |
| Azure AKS, Google GKE | Check the node-pool autoscaler status and limits, the regional GPU quota, and the pool's taint against the pod's tolerations |
| Any | If the capacity is simply not available, turn scaling off (below) so the pod does not sit Pending |

---

## EngineDown

**What fired:** an inference engine target (any pod or static job carrying the Prometheus label `hope_engine`, from the pod label `hope.ai/engine`) has returned `up == 0` for 5 minutes. Severity `ticket`.

**What it means:** the pod is Running but its metrics endpoint does not answer, so the engine is likely hung, still loading, or listening on the wrong port. A pod that is not Running drops out of discovery instead; the kube-state-metrics alerts cover that case.

**Check, in order:**
1. Open the engine's dashboard (vLLM: `vllm.json`, filtered by `pool`) and confirm which `service` and `pod` are down.
2. Read the pod's logs for a model load still in progress or a crash loop. A vLLM pool can take up to 600 s to load an engine.
3. If it is an engine-specific outage, the engine's own alert (for example `VllmPoolDown`) carries replica-aware detail. Act on that one first.
4. The gateway's engine health probe (TASK-1188 P2-OD-3) marks the engine `DEGRADED` after three failed probes, and every model chain then skips it. Restore the pod and the probe flips it back to `HEALTHY` on the next success.

## Run a workload test

Run one before choosing thresholds for a card, and again after any change to the signal or the card. Two tools, two different proofs.

| Tool | Proves | Where it runs |
|---|---|---|
| `apps/vllm/scripts/bench_concurrency.py` (in the `hope-v2` repo) | the pool itself: latency, decoded audio per second, engine queue and saturation at N parallel streams, and where it stops keeping up | from a pod that is allowed to call the pool, for example the STT pod, so the internal service token never leaves the cluster. Do not copy the token out of the pod |
| `pnpm load:stt-concurrency` (in the `hope-v2` repo) | the live path through the gateway: sessions started or lost, end of speech to final text, and the engine's view of the same load | from a workstation, with a session in a playground tenant and a speech agent on the model under test |

Rules for both:

1. **Synthetic audio only.** Never use patient or customer audio.
2. **Watch GPU temperature.** Stop the run if the GPU passes the level of the temperature alert (`GPUTemperatureHigh`, 85 °C in `platform.rules.yml`). The dev GPU reached 91 to 92 °C at full load, so hold times at saturation must be short.
3. Get the owner's approval before loading any model for the test, naming the model.
4. Take a baseline first: saturation 0, no live sessions, GPU idle.
5. Ramp in steps (for example 1, 4, 8, 16 sessions; 8, 32, 64, 96 direct streams), hold each step, and stop at the first step where users would wait.
6. Remove test files and temporary access afterwards. Change no setting, model or workload.

Record, per step, the columns of the TASK-1174 README §8.9:

| Path | Columns |
|---|---|
| Direct pool | streams, requests OK, latency p50 / p99, audio decoded per second, keeps up (yes / no), in-flight, engine waiting, saturation ratio |
| Gateway | sessions, started / lost, end of speech to final p50 / p95, engine requests per second, request p95, GPU utilisation, saturation ratio (max) |

Also note the GPU temperature, and whether any request was refused (429 or 503). Counts and timings only: no content, no tenant data.

---

## Turn scaling off

Use this when a scaler misbehaves, the fallback alert cannot be fixed fast, or capacity changed.

For **one target**:

1. Decide the fixed replica count the pool should run. Never below 1 on a live path.
2. In the overlay, remove the target's per-target kustomization that consumes `inference-autoscaling`, so no `ScaledObject` renders for it.
3. Set `replicas` on the target again (to the count from step 1). If the target used a CPU HPA before and you want it back, restore it in the same change; otherwise leave none.
4. Leave the Argo `ignoreDifferences` on `/spec/replicas` in place; the existing Applications carry it for all Deployments.
5. Run the `autoscaling` guard on the rendered overlay. An overlay with no scaled targets must render no `keda.sh` resource.
6. Merge. After the sync, confirm the replica count and that the `ScaledObject` is gone: `kubectl get scaledobject -n $NS`.

Do not delete the `ScaledObject` by hand and leave Git unchanged: Argo will recreate it. Git is the only write path.

Turning scaling off does not unload any model. The pool keeps its pinned models; only the replica count changes.

---

## Traps

| Trap | What happens | What to do |
|---|---|---|
| A change to rules, scrape config or dashboards recreates Prometheus and rolls Grafana | The rule files, the Prometheus config and the dashboards are `configMapGenerator` output with a content hash (`deployment/k8s/base/kustomization.yaml`). An edit changes the pod template, so Prometheus is **recreated** (`strategy: Recreate`) and Grafana rolls, in **every environment that syncs the branch**. Dev (prune on, selfHeal off) and staging sync automatically. Scalers may hit their fallback during the gap. (Merging TASK-1174 did this once; history.) A rule file Prometheus rejects becomes a crash-looping pod, because the old pod is already gone | There is no manual reload. Let the `prometheus-config` CI job (`promtool`, `.gitlab-ci.yml`) pass before merging, and do not bypass it. Pick a quiet time for a rules change on prod |
| A placeholder image digest wedges the whole Argo sync | One manifest with a placeholder digest fails the sync for every resource in the Application, including the scaler | Do not merge an overlay whose image digest is a placeholder. Fix the digest first, then sync |
| GPU pools roll with `maxSurge: 0` | `hope-lmstudio` (`base/lmstudio.yaml`) and the vLLM pool instances (`vllm-pool/deployment.yaml`) set `maxSurge: 0`: a surge pod cannot schedule on a fully allocated or time-sliced card, so a rollout removes the old pod before the new one is Ready. A rollout is a brief capacity dip. The text-generation `hope-vllm` (`base/vllm.yaml`, `replicas: 0`) is the exception: it sets `maxSurge: 1`, so enabling it needs a free GPU for the surge pod | Roll GPU pools in a quiet period. Do not set `maxSurge` above 0 on the others to speed it up |
| Never attach a scaler to a time-sliced or `CUDA_VISIBLE_DEVICES`-pinned instance | A new replica shares a card's compute with no memory isolation, or pins the same card as its neighbour | Scale only targets that request `nvidia.com/gpu` on a whole GPU. The guard catches an explicit pin, but cannot see a time-sliced card or a pin set through `envFrom`: check by hand |
| Adding replicas changes scrape target counts | Alerts that compare `up` or expected target counts with a fixed number can fire (`ExpectedTargetCountMismatch`, `VllmPoolDown`, `VLLMDown`) | Check these alerts' expressions when a pool first scales; do not silence them |

---

## Related documents

- [`inference-scaling.md`](inference-scaling.md): the standard
- [`observability-alerting.md`](observability-alerting.md): how alerts reach Prometheus and Alertmanager
- [`deployment-runbook.md`](deployment-runbook.md): operating the dev environment
- [`models-bucket-mount-runbook.md`](models-bucket-mount-runbook.md): the model-weights mount every scaled pod depends on
- `deployment/k8s/components/inference-autoscaling/README.md`: exact files for a scaled target
- `deployment/k8s/components/keda/README.md`: the KEDA install, RBAC and network policy
