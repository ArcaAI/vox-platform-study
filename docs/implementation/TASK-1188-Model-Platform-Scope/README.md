# TASK-1188: Model platform scope — shared model store, platform/tenant provider control

| Field | Value |
|---|---|
| Status | In Progress (Phases 1–2 merged locally 2026-11-23, except 2f; not pushed) |
| Approval | 2026-11-22, Tap Huynh: OD-1…OD-6, OD-8, OD-9 "approved as recommendations". OD-7 changed: "any successfully registered engines/services to the platform. do not show unneccessary/unregistered engines/services." Second round, 2026-11-22: OD-10, OD-11, OD-13…OD-18 "approve the recommendations". OD-12 changed: "in case our internal self-hosted services, I think counting GPU time, CPU time, disk and network usage are valid, however, for BYO self-hosted services, we just need to count related resources consumption such as network, disk, CPU, etc." New requirement: "we need to capture the activities and usage of BYO, as we do have guardrail for all inbound/outbound requests." OD-19, 2026-11-22: "Invoice as overhead". |
| Type | feature (umbrella: splits into sub-tickets after Phase 3) |
| Tier | Major — risk flags: PHI (guardrail/pseudonymization), tenancy/authz, config tier/cascade, DB schema, public API, infra/deploy |
| Source | Owner spec, 2026-11-22 (chat): "Default/shared model directory", "Platform admin scope", "Tenant admin scope" |
| Builds on | TASK-1150 (self-hosted providers, inference order), TASK-1164/1165 (vLLM pools, console placement), TASK-1166 (SYSTEM openai-compatible rows), TASK-1185 (speech vendors in Add Provider), TASK-998 (provider quotas) |

## Summary

The owner spec is about half built on dev-2.3. Shared bucket and mount, cloud/BYO connections, tenant self-hosted BYO and the HF token exist. Missing: local-path / GGUF model registration with an engine assignment, publishing to selected tenants, instance lifecycle beyond vLLM, support requests and provider announcements. One clause ("cloud providers: guardrail not applied") would disable cloud pseudonymization and is raised as OD-1, not implemented.
The 2026-11-22 cross-cutting review adds three gaps. Alerts reach no one. Billing has no per-tenant × provider spend cap and doesn't price self-hosted GPU time. Placement is vLLM-only and limited to one node, while TASK-1184 builds multi-node.
Agents, workflows and the harness choose models through several resolvers and a harness-side fallback, so no single place can enforce the new rules (S7).
**Next step:** Phase 1 is merged locally (hope-v2 `dev-2.3`, deployment `main`), nothing pushed. Phase 1 API e2e DEFERRED by the owner (2026-11-23) — must run before the first push of this ticket. Phase 2 merged locally 2026-11-23 except lane 2f (harness, waits for TASK-1095). Pre-push gates: API e2e (Phase 1 + 2 specs) and the console runtime check. Phase 2 follow-ups F1–F3 merged locally. Phase 3 merged locally 2026-11-23 (lanes 3a–3g), nothing pushed. Engine back-fill ships as a data migration (owner, 2026-11-23). API e2e and the console runtime check ran 2026-11-23 and are green after fixes. Ready to push on the owner's word (GitLab first).

## Requirement Analysis

### Owner spec (restated)

1. **Shared model store** — one bucket (MinIO/SILO), mounted at one path in every built-in service; visible in the console to platform admins only.
2. **Platform admin** — manages built-in/self-hosted engines (LM Studio, STT, TTS, NLP, guardrail, text, vLLM, Ollama…) incl. spin-up and lifecycle; manages cloud providers (Sarvam, OpenAI, Anthropic, Azure Foundry, Vertex/Gemini, Bedrock, HuggingFace) and OpenAI-compatible ones; sets the HF token; registers models from a local path and assigns the serving engine (e.g. GGUF → LM Studio); publishes a provider/model to all or selected tenants; manages cost, credit, budget and allocation.
3. **Tenant admin** — uses assigned platform providers/models; requests new self-hosted providers (support ticket); receives provider/model availability and lifecycle announcements; BYO self-hosted OpenAI-compatible and BYO cloud providers with model discovery, visible to its own tenant only.
4. **Guardrail** — self-hosted traffic is screened inbound and outbound per platform policy; *cloud traffic is not* (see OD-1).

### Acceptance criteria (Given/When/Then — each becomes a test)

**A. Shared model store**
- A1. Given any built-in service that loads weights, when it starts on the cluster, then the `hope-models` bucket is mounted read-only at `/mnt/models-bucket` and its HF cache resolves under it (extends the `models-mount` CI job to every such workload).
- A2. Given the generic vLLM deployment (`base/vllm.yaml`), when deployed, then it reads weights from the mount, not its own `HF_HOME` / `s3://` streamer — or it is retired (OD-6).
- A3. Given a tenant admin, when they call any storage or model-file API or console page, then `hope-models` is not listed and object reads return 404 (404-over-403).
- A4. Given a platform admin, when they open the model store view, then they can browse `hope-models` (read-only browse; writes only through the publisher).

**B. Model registration and engine assignment**
- B1. Given a platform admin and an object prefix already in `hope-models`, when they register it as a model with format `GGUF` and engine `lmstudio:<slug>`, then an `AiModel` SYSTEM row is created, its checksum is verified against the manifest, and the engine can load it.
- B2. Given a format/engine pair the engine cannot serve (e.g. GGUF → vLLM ASR pool), when registered, then the request is refused with a named error before any load.
- B3. Given HF import, when a platform admin registers from a hub repo, then the SYSTEM `model-registry:huggingface` token is used and a tenant cannot supply or read it (confirm/close the tenant-tier lookup at `huggingface-model-source.client.ts:263`).

**C. Publishing and allocation**
- C1. Given a SYSTEM model/provider published to "all tenants", when any tenant lists models, then it is visible (today's behaviour).
- C2. Given one published to tenants {T1, T2}, when T3 lists or invokes it, then it is absent and invocation fails `model_not_found` (404) — resolved as an entitlement/allow-list, never a per-tenant copy of the row.
- C3. Given a per-tenant credit or budget cap on a platform-funded provider, when the tenant exceeds it, then the inference chain treats it as unavailable and falls through per the TASK-1150 order (or stops, per OD-5).

**D. Built-in instance lifecycle**
- D1. Given a platform admin and an engine/service successfully registered with the platform, when they create/scale/delete an instance of it, then the console writes the deployment-repo change (TASK-1165 pattern) and the instance appears as a SYSTEM self-hosted provider once healthy.
- D3. Given an engine/service type that is not registered (or whose registration failed), when a platform admin opens the instance or provider views, then it is not listed and cannot be selected (OD-7).
- D2. Given an instance being removed, when tenants still route to it, then they are notified (E2) before removal.

**E. Tenant-facing**
- E1. Given a tenant admin, when they submit a "request a provider/model" form, then a request record is created, visible to platform admins, and its status is visible to the tenant.
- E2. Given a platform admin lifecycle change (deprecate, disable, outage, new availability) on a provider/model a tenant can use, when it is saved, then each affected tenant's admins get an inbox notification.
- E3. Given a tenant BYO cloud connection, when the tenant probes it, then the platform lists the vendor's models where the vendor exposes a list API (verify; today confirmed only for `openai-compatible`).
- E4. Given a tenant BYO provider, when another tenant lists providers/models, then it is absent (regression test; exists in principle today).

**F. Guardrail**
- F1. Given any inference request (self-hosted or cloud), when it is sent, then inbound and outbound guardrail screening runs per the effective policy (today's behaviour — pinned, see OD-1).
- F2. Given a cloud-bound request, when it is sent, then PII is pseudonymized from guardrail's spans before egress (today's behaviour — pinned).

**G. Logging and monitoring** (added 2026-11-22 after the cross-cutting review)
- G1. Given a firing critical inference alert, when Alertmanager routes it, then it reaches a real receiver: the gateway webhook, which writes a platform-admin inbox item (today every receiver is an empty sink).
- G2. Given a newly registered engine instance, when it becomes healthy, then Prometheus scrapes it with no manual scrape-config edit (pod-label discovery), and the generic `EngineInstanceDown` / `EngineSaturated` alerts cover it.
- G3. Given any inference call, when it is recorded, then latency, error and outcome are queryable per tenant × provider × model × locality from the usage ledger or Loki. Tenant is never a Prometheus label (OD-14).
- G4. Given a tenant BYO endpoint, when it fails health probes N times, then that tenant's admins (and only they) get an inbox notice.
- G5. Given an admin action on an engine, model, connection or publish scope, when it is saved, then an audit sys-event records actor, before and after, and reason.

**H. Billing**
- H1. Given a call served by an **internal** (platform) self-hosted engine, when it is metered, then usage events carry GPU time, CPU time, disk and network for that call, and each is priced from the price book (OD-12 as changed by the owner). Units missing from `AiUsageUnit` today, likely disk and network, are added by migration.
- H5. Given a call served by a tenant **BYO self-hosted** endpoint, when it is metered, then usage events carry only the platform-side resources it consumed: network (bytes to and from the endpoint), CPU (gateway and guardrail screening), disk (stored inputs and outputs), with no GPU. They are recorded under the BYO funding source and invoiced as a separate platform-overhead line, never as provider spend and never against a platform-provider cap. Until the price book holds a rate for a unit, that unit shows as notional (OD-12, OD-19).
- H2. Given a tenant with a monthly spend cap on a platform-funded provider, when spend reaches 80 % and 100 %, then the tenant's admins and the platform admins get inbox notices. At 100 %, the resolver treats that provider as unavailable for that tenant and falls through (OD-5, OD-11).
- H3. Given BYO **provider** usage (tokens and seconds billed by the tenant's own vendor or endpoint), when invoices are computed, then it stays `BYOK_NOTIONAL`: visible, never invoiced, never counted against a platform-provider cap (pins today's behaviour). How the platform-side resources from H5 are billed is decided by OD-19.
- H6. Given any BYO call (self-hosted or cloud), when it completes, then its **activity** is captured exactly as for platform providers: an inference attempt and usage event (tenant, provider, connection, model, unit, quantity), the guardrail inbound and outbound verdicts and evaluation ids, latency, outcome, and the agent or workflow that issued it. Both the tenant admin and the platform admin can see it in activity and consumption views (owner requirement 2026-11-22).
- H4. Given a tenant admin, when they open usage, then they see their own spend and cap per provider and nothing of other tenants.

**I. Deployment**
- I1. Given a registered engine type, when a platform admin places an instance, then the generated overlay names engine, node and GPU index. A GPU index without a node is refused once the cluster has more than one GPU node (OD-10).
- I2. Given a placement that would exceed a card's budget (TASK-1165 OD-4 headroom) on its node, when submitted, then it is refused before any merge request is opened.
- I3. Given a new GPU node, when an engine pod lands on it, then the s3fs sidecar mounts `hope-models` (privileged admission and `/dev/fuse` present), checked by the existing `models-mount` and `s3fs-argv` CI jobs plus a node-readiness check.
**J. Agents, workflows and harness integration** (added 2026-11-22, owner request)
- J1. Given any inference caller (agent invoke, workflow node, harness activity, summary, live-doc / pre-summary, DNA analyst, STT/TTS/NLP selection, guardrail judges), when it picks a model, then it goes through ONE eligibility check. That check covers registered, published to this tenant, not vetoed, under cap, and engine healthy. It is shared by every resolver (`agent-resolver`, `text-agent-resolver`, `tts-agent-resolver`, `harness-policy`, `inference-chain.ts`). A caller that bypasses it fails a contract test.
- J2. Given a harness workflow run, when a node needs a model, then the gateway hands it a pre-resolved chain: per-candidate model, connection, locality and credential handle, already filtered by J1. The harness executes that chain and never resolves or falls back on its own (`_text_fallback.py`, `llm_egress.py` consume the chain only).
- J3. Given a tenant model picker (agent, fallback chain, prompt, workflow node, task defaults), when it lists models, then models not published to the tenant are absent, and models unusable for another reason (cap reached, disabled, engine down) are shown greyed with the reason (OD-16).
- J4. Given a reference-set clone, re-sync or a tenant save, when an agent, fallback or workflow node references a model the tenant can't use, then the save or sync reports it, the item is flagged "model unavailable", and the tenant admin is notified. The content is never auto-rewritten (OD-17). At runtime the TASK-1150 chain still falls through.
- J5. Given a model unpublished, vetoed or removed by the platform admin, when tenants have agents or workflows bound to it, then the affected tenants and items are listed before the change is confirmed, and an announcement draft is created (E2).
- J6. Given any path in J1, when it calls a provider, then `provider_locality` is stamped and guardrail runs (F1, F2). An `AiUsageEvent` with tenant, provider, connection, model, deployment and unit is written, which makes cap enforcement (H2) complete.
- I4. Given console-driven replica changes, when Argo syncs, then they are not reverted and they don't conflict with the HPA/KEDA scaler from TASK-1174 (one owner per Deployment's replicas).

### Out of scope

- Tenant-owned GPU pools / tenant spin-up of platform engines (answered in chat 2026-11-22: needs its own owner decision).
- vLLM text-generation path (`/v1/chat/completions`) and vLLM GGUF loading.
- New cloud vendors already covered by TASK-1185.
- Billing UI redesign beyond the cap in C3.

### Assumptions

- The bucket, not a node directory, is the single source of truth (the hostPath cache was replaced by s3fs sidecars; deployment `docs/exposure-and-access.md:458`).
- text, guardrail and harness load no weights themselves (they call nlp / engines). Verify in Phase 2; if wrong, A1 covers them.
- "Platform admin" = unscoped `manage:all`; "tenant admin" = tenant-scoped admin role.

### Open questions (each with a recommended answer)

| # | Question | Recommendation |
|---|---|---|
| OD-1 | Spec says guardrail is not applied to cloud providers. Today guardrail screens every request, and cloud pseudonymization depends on guardrail's PII spans (`apps/guardrail/.../screen.py:137-142,495`). Skipping it sends raw, unscreened PHI to cloud vendors. | **Keep guardrail on all paths**; let policy differ by locality. If only medical output validation should skip cloud, state that narrower rule. |
| OD-2 | Who sets guardrail policy: platform only, or tenant may tighten (`TenantGuardrailPolicy` cascades tenant → SYSTEM today)? | Keep the cascade: platform sets the floor and guard models; tenant may only tighten. |
| OD-3 | Tenant BYO self-hosted endpoints are `local` → raw PHI, no pseudonymization (TASK-1150). Keep? | Keep, and show it as a warning when the tenant registers the endpoint. |
| OD-4 | "Publish to selected tenants" mechanism. | A per-model/per-connection tenant allow-list in the entitlement layer (configuration), absent = all tenants. Never clone rows. |
| OD-5 | When a tenant hits its credit/budget cap on a platform provider: fall through the chain, or stop? | Fall through to the next tier; stop only if the tenant set `autoSwitch` off. |
| OD-6 | Generic `base/vllm.yaml` (LLM, s3 streamer, own HF cache): migrate to the mount or retire? | Retire if unused on dev; otherwise migrate onto `vllm-pool`. |
| OD-7 | Which engine types get console lifecycle (D1), and Ollama: add or drop? | ~~Phase 1: vLLM + LM Studio; drop Ollama; fixed services stay Git-managed.~~ **Owner decision 2026-11-22:** every engine/service successfully registered with the platform gets console lifecycle; unregistered or unnecessary ones are not shown. Ollama appears only once registered. |
| OD-8 | Support requests: build in-console, or link to an external desk? | Minimal in-console request record + platform-admin queue; no external integration. |
| OD-10 *(open)* | Placement dimension. Today's instance is (pool, GPU index) on the single dev node. TASK-1184 is building a multi-node lab (lab-gpu-1..2). | An instance is (engine, node, GPU index) from the start. Engine instance placement (Phase 4) merges only after TASK-1184's lab overlay lands on `main`. |
| OD-11 *(open)* | Budget model: prepaid credit wallet or postpaid spend cap? Today there is no wallet or budget; "credit" exists only as an invoice adjustment memo. | Postpaid monthly spend cap per tenant × platform-funded provider (cost from the price book), with 80/100 % notices. A prepaid wallet is a later ticket. |
| OD-12 | Cost of self-hosted engines. | ~~Per-call `GPU_SECOND` only.~~ **Owner decision 2026-11-22:** internal self-hosted engines count GPU time, CPU time, disk and network. BYO self-hosted endpoints count only the related platform-side resources (network, disk, CPU), with no GPU. Apportioning reservation or idle cost comes later. |
| OD-19 | Are the platform-side resources a BYO call consumes (H5) **invoiced** or only shown (notional)? | **Owner decision 2026-11-22: "Invoice as overhead"** (the recommendation). Invoice them as a platform-overhead line, not as provider spend. They never count against a platform-provider cap. Until a price-book rate exists, show them as notional. |
| OD-13 *(open)* | Alert to tenant announcement. | Alertmanager sends to a gateway webhook, which creates a platform-admin inbox item plus a *draft* tenant announcement. A platform admin publishes it, with no automatic tenant broadcast. The exception is BYO endpoint health (G4), which goes straight to the owning tenant. |
| OD-14 *(open)* | Per-tenant observability. | Keep tenant off Prometheus labels (cardinality, PHI-adjacent). Per-tenant views come from the usage ledger rollups and Loki. |
| OD-15 *(open)* | Who owns `replicas` for an engine Deployment: the console placement or the TASK-1174 autoscaler? | The console sets min/max. KEDA/HPA owns the live count, and Argo keeps `ignoreDifferences` on `/spec/replicas`. |
| OD-16 *(open)* | Pickers: hide or grey out models a tenant can't use? Today all are greyed with a reason (`model-picker.tsx`, `usable:false`). | **Hide** models not published to the tenant (absent = 404 semantics, consistent with OD-7). **Grey with reason** models that are published but temporarily unusable (cap, disabled, engine down). |
| OD-17 *(open)* | Cloned or saved content that references an unavailable model. | Validate at clone, sync and save, flag the item and notify the tenant admin. Never auto-rewrite tenant content; the runtime chain falls through. |
| OD-18 *(open)* | The harness has its own fallback and egress (`_text_fallback.py`, `core/llm_egress.py`). | The gateway pre-resolves the whole chain per run step, and the harness only executes it. This gives one place for publish, cap, locality and credential rules. |
| OD-9 | HuggingFace as an *inference* provider (HF Inference Endpoints), or only as a model source? Sarvam as LLM? | Model source only for now; Sarvam LLM as a TASK-1185 follow-up. |

## Current State Evaluation (2026-11-22, dev-2.3 `b874c2aa2` + `hope-v2-deployment`)

| Area | Exists? | Evidence |
|---|---|---|
| Bucket `hope-models`, object-locked, RO reader identity | yes | `packages/types/src/model-registry.ts:11,14`; deployment `k8s/out-of-band/minio-bootstrap.yaml:25,53-67,350` |
| s3fs sidecar at `/mnt/models-bucket` (stt, stt-worker, nlp, tts, lmstudio, vllm-pool) | yes | deployment `k8s/base/{stt,stt-worker,nlp,tts-v2,lmstudio}.yaml`, `k8s/vllm-pool/deployment.yaml` |
| Generic vLLM on its own cache / `s3://` streamer | divergent | deployment `k8s/base/vllm.yaml:101-105,185` |
| Local dev path differs (`./models/gguf` → `/models`) | divergent | `infrastructure/docker/docker-compose.dev.yml:618` |
| Platform-only model admin API; storage "All tenants" view platform-only | yes (page guard unverified) | `apps/api/src/modules/ai-model/ai-model-admin.controller.ts:57-58`; `storage.controller.ts:84-87` |
| Cloud BYO providers: llm azure/bedrock/openai/anthropic/vertex; stt azure-speech/azure-foundry/sarvam/openai; tts azure/sarvam | yes | `packages/applications/src/services/ai-provider-connection/constants.ts:92-99` |
| SYSTEM connection lifecycle (`admin/providers`) | yes | `apps/api/src/modules/ai-provider-connection/ai-provider-connection.controller.ts:104-389` |
| SYSTEM `openai-compatible` self-hosted rows | yes | `constants.ts:224` (TASK-1166) |
| HF token (SYSTEM `model-registry:huggingface`) | yes; tenant lookup path ungated? | `constants.ts:50`; `huggingface-model-source.client.ts:55-62,263-266` |
| Model registration | HF import only; no local path; `format` has no GGUF | `ai-model/lifecycle/model-registry-operations.service.ts:122-293`; `ai-model.prisma:73,177-181` |
| Publish to selected tenants | no (all tenants + plan `tier:*` tags + `AiRoutingPolicy`) | `entitlements/model-access.ts` |
| Price book, allowances, provider quotas | yes; per-tenant credit/budget cap unconfirmed | `services/priceBook/`, `billing/allowances.ts`, `entitlements/provider-quotas.ts` |
| Instance lifecycle | vLLM only (TASK-1165, In Progress); others fixed in Git; no Ollama | `docs/implementation/TASK-1165-*/README.md` |
| Tenant BYO openai-compatible + `/v1/models` discovery + egress guard | yes | `common/egress/egress-policy.service.ts:50,98`; `apps/api/src/modules/ai-model/ai-model-discovery.*` |
| Support requests | no | — |
| Provider/model announcements | no (generic inbox only) | `apps/api/src/modules/notification/` |
| Guardrail on cloud and local; spans/pseudonymization only for cloud | yes | `apps/guardrail/src/guardrail/api/endpoints/screen.py:137-146,495`; `services/screening.py:1904-1913`; `apps/text/src/text/services/external_guardrail.py:279-344` |

### Cross-cutting review (2026-11-22)

| Area | Exists | Gap for this ticket | Evidence |
|---|---|---|---|
| Observability stack | Prometheus, Alertmanager, Grafana, Loki, Tempo, Alloy, OTel collector, DCGM + GPU-process exporters; 81 rules; vLLM, GPU and residency dashboards | **Alertmanager receivers are empty sinks, so no alert reaches anyone.** Scrape targets are static, so a newly registered engine isn't scraped. There's no provider error-rate alert beyond `TextProviderUnhealthy`, and no locality label | deployment `k8s/base/prometheus/prometheus.yml:35-485`, `docs/observability-alerting.md:6`, `platform.rules.yml:1099,1408` |
| Engine metrics | vLLM `hope_vllm_*` (slug, route, status; never tenant); text has a `provider` label | No per-instance health for engines other than vLLM; no BYO endpoint health | `apps/vllm/src/hope_vllm/core/metrics.py:3,54-120`; `apps/text/src/text/core/metrics.py` |
| Logs and PHI | OTel sets `hope.tenant_id`; log-line contract; deny-list plus pattern scrub | Live end-to-end redaction test not verified | `docs/operations/observability/log-line-contract.md`; deployment `docs/observability-phi-redaction.md:5-7` |
| Audit | Connection mutations broadcast sys-events; self-host endpoint audit row | Must extend to engine registration, model registration and publish scope | `ai-provider-connection.service.ts:535,744,757,806` |
| Metering | `AiUsageEvent` (tenant, provider, connection, model, deployment, unit, quantity, costMicros, costBasis) → outbox → hourly/daily rollups | Funding source is derived (`costBasis` + `deployment`), not a column | `usage-ledger.prisma:51,111,160,288,339` |
| Pricing | `AiPriceBook` by plane, tier, capability, provider, model, unit; a `GPU_SECOND` unit exists | Self-hosted calls aren't priced by GPU time; no reservation cost | `usage-ledger.prisma:211`; `enums.prisma:606`; `ai-inference-attempt.prisma:84` |
| Budgets and credit | Invoices and adjustment memos; provider quotas (RPM, concurrency); a tenant-wide usage budget constant (TASK-993) | **No per-tenant × provider spend cap, no budget check in the resolver, no near-limit notice**, no wallet | `billing.prisma:38,100,161`; `entitlements/provider-quotas.ts:35`; `entitlements.constants.ts:262-267` |
| BYO billing | `BYOK_NOTIONAL`: metered, never invoiced | — | `billable-usage.ts:42` |
| Topology | Dev: one k3s node with 2 GPUs, CDI `gpu=all`, pinned by `CUDA_VISIBLE_DEVICES`, no `nvidia.com/gpu` request. Lab (TASK-1184): 3 servers + 2 tainted GPU nodes | The scheduler doesn't account for GPUs; the GPU index is node-local | deployment `k8s/components/vllm-instance/kustomization.yaml`; `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/README.md:489-491,719` |
| Placement | TASK-1165 generated overlays `overlays/dev/vllm/<pool>-gpu<n>`, merged by MR, Argo auto-sync, `ignoreDifferences` on replicas | Template hardcodes the vLLM image, port and app label; no node or engine field; LM Studio is a separate base manifest | deployment `k8s/vllm-pool/deployment.yaml`, `overlays/dev/vllm/asr-gpu0/kustomization.yaml`, `argocd/application-dev.yaml` |
| s3fs | Per-pod native sidecar, privileged, read-only, `hope-models-reader` Secret, CI checks | Needs privileged admission and `/dev/fuse` on every new node; not tested across nodes | deployment `docs/models-bucket-mount-runbook.md:20,33,89,394` |
| Agent binding | `Agent.modelId` and `AgentModelFallback.modelId` hold an AiModel id only. The provider comes from the model row (`sourceConnectionId`). The chain is selected → agent fallback → tenant task default → platform task default, matching TASK-1150 | No publish-scope or cap hook in the chain | `agent.prisma:95,167-180`; `agent/inference-chain.ts:52-135`; `aiModel.service.ts:217,1491-1580` |
| Resolvers | Several: `agent-resolver`, `text-agent-resolver`, `tts-agent-resolver`, `harness-policy`, the platform-hidden DNA path | **No single choke point**, so a new rule has to be added N times | `harness-policy/harness-policy.service.ts:88`; `agent/platform-hidden-agents.ts` |
| Pickers | `model-picker.tsx` via `useModelCatalogue` shows BYO and greys unusable models; also fallback field, draft config, task-defaults order list | Publish scope must flow through `usable`; prompt and workflow editors not checked | `apps/admin-console/src/features/agents/components/model-picker.tsx`; `features/task-defaults/components/order-list.tsx` |
| Workflows and harness | Workflow definitions read `agent.compiledConfig.model.id`; harness `text_client.generate(provider, model)` with its own fallback and egress | **Can bypass gateway rules**; whether it re-resolves is unverified | `workflow-definition.service.ts:2684,2750`; `apps/harness/src/harness/services/text_client.py:376-426`; `core/llm_egress.py:72`; `temporal/interpreter/nodes/_text_fallback.py` |
| Reference set | Content is cloned with SYSTEM model ids; no availability check at clone or sync | An unpublished or vetoed model surfaces only at runtime | `tenant/reference-set/tenant-reference-set.service.ts:349-351` |
| Locality and metering | `provider_locality` is stamped in the harness, live-doc and pre-summary paths; the attempt ledger is append-only | Summary and DNA stamping unverified; completeness of usage events per path unverified | `text-request/provider-locality.ts`; `harness/temporal/interpreter/nodes/text_generate.py`; `ai-inference-attempt.service.ts:64` |
| **Work in flight (do not collide)** | TASK-1184 (multi-node lab, data-tier HA, Profile M), TASK-1174 (portable inference scaling, KEDA), TASK-1165 (placement MRs auto-merging), TASK-1178 (model residency workspace), TASK-1185 (speech vendors) | Deployment-repo branches `task-1174-inference-scaling`, `task-1184-lab`, `task-1184-w6b-data-tier-ha` and more, plus ~30 hope-v2 worktrees | `git branch -a` (deployment repo), `git worktree list` |

## Implementation Plan

Phased. Each phase has goals, exit criteria (what must be true to start the next one), dependencies, and the stage-③ gates it owns. Each phase is planned in detail (test list, test-impact map, lanes) in its own Phase 3 gate before any code.

### Phase 0: Contracts and coordination (no behaviour change)
- **Goals:** freeze the four shared contracts:
  - engine registration record: engine type, endpoint or placement, served tasks and formats, health probe
  - instance placement shape: engine, node, GPU, min/max
  - publish scope: an allow-list in entitlements
  - budget cap: tenant × provider, monthly
    - model eligibility (C-5): the one check J1 every resolver calls
  - the pre-resolved chain handed to the harness (C-6)
  Agree boundaries with TASK-1184, TASK-1174, TASK-1165 and TASK-1178. Inventory every inference call site: resolver, locality stamp, guardrail, usage event (J1, J6). Pin today's behaviour with regression tests: F1, F2, H3, E4, and the TASK-1150 chain order.
- **Exit:**
  - contracts recorded here as C-1…C-6
  - owner answers to OD-10…OD-18
  - a call-site inventory table with no "unknown" cells
  - regression pins green
  - an overlap table naming which ticket owns which file
- **Depends on:** nothing. **Gates:** ② on the pin tests only.

#### Phase 0 results (2026-11-23)

**Status:** contracts approved. All five pins are in place; one is new. The call-site inventory still has open cells.

**C-1…C-6 (approved and frozen 2026-11-23, Tap Huynh: "Approve contracts")**

| # | Contract | Shape |
|---|---|---|
| C-1 | Engine registration | A SYSTEM configuration row per engine instance or endpoint: `slug`, `engineType` (vllm, lmstudio, ollama, llama-cpp, stt, tts, nlp, guardrail, text, external openai-compatible), `servedTasks[]`, `acceptedFormats[]`, `mode` (placed \| external URL), `healthProbe`, `status` (REGISTERED → HEALTHY / DEGRADED → RETIRED). Registering an engine creates and owns its SYSTEM self-hosted `AiProviderConnection` (TASK-1166 slug rows), so `AiModel.sourceConnectionId` keeps working unchanged. Consoles list only registered rows (OD-7). |
| C-2 | Placement | `{engineSlug, node, gpuIndex, minReplicas, maxReplicas, vramGiB}`. Generated overlay `overlays/<env>/engines/<engineSlug>/<node>-gpu<n>/` built from an engine-parameterised template and component. The TASK-1165 vLLM overlays migrate to it. Live replicas belong to the TASK-1174 scaler (OD-15). |
| C-3 | Publish scope | Next to the existing `AiModel.limitedToPlans`: `limitedToTenants: string[]` on the SYSTEM model and on the SYSTEM connection. Empty means all tenants. It is configuration, never a row copy. |
| C-4 | Spend cap | `{tenantId, service, provider \| connectionId, monthlyCapMicros, notifyAtPct: [80,100]}`, applied to platform-funded calls only. Spend = daily rollups + today's ledger. BYO provider spend never counts; BYO platform overhead (H5) is a separate line. |
| C-5 | Eligibility | Extend `isModelAvailableToTenant` / `TenantModelGate` (`ai-model/model-availability.ts:28,62,232`). It already powers the text, STT and TTS chains (`agent/inference-chain.ts`). New reasons: `NOT_PUBLISHED` (hidden), `ENGINE_NOT_REGISTERED`, `ENGINE_UNHEALTHY`, `SPEND_CAP_REACHED` (greyed). **Every** resolver calls it, including the SYSTEM-only helpers that skip it today (below). Those call it in a `platform-task` mode that checks only engine registration and health. |
| C-6 | Pre-resolved chain | The gateway returns `{autoSwitch, candidates: [{model, provider, connectionRef, deploymentKind, locality, credentialHandle}]}` per step. The harness walks it in order and derives nothing. `LOCAL_DIRECT_TRANSPORTS` (`apps/harness/src/harness/core/llm_egress.py:72`, a hardcoded list) is removed in favour of `candidate.locality`. STT's `fallback_chain` (spec bundle, `apps/stt/.../session_manager.py:71`) already has this shape. |

**Regression pins**

| Behaviour | Pinned by | Notes |
|---|---|---|
| F1 guardrail screens local and cloud | `apps/text/src/text/tests/unit/test_task1050_inbound_gate.py:190,200`; `apps/guardrail/src/guardrail/tests/test_task1059_outbound_locality.py:127-165` | Existing. Note that a guardrail **outage** on a local call degrades to `unverified` and continues, while a cloud call holds (`test_task1050_inbound_gate.py:100,121`) |
| F2 cloud pseudonymized; local skips PII spans | `apps/guardrail/.../test_task1050_screen_evaluation.py:571`; `apps/text/.../test_task1035_locality_and_pseudonymizer.py` | Existing |
| H3 BYOK notional, never a line | `packages/applications/src/services/billing/__tests__/billing.service.test.ts:440` ("golden (e)") | Existing. Note: BYOK **units** count toward allowance/overage quantity (D14, `billable-usage.ts:40-43`); only the cost is excluded. Phase 3 must keep the H5 overhead line from double counting |
| E4 BYO invisible to another tenant | Connections: `ai-provider-connection.self-host.task1150.test.ts:416`, `.multiplicity.task958.test.ts:448`, `.tenant-lane.test.ts:175`. Catalogue: **new** test in `ai-model/__tests__/aiModel.catalogue.task890.test.ts`, "never lists another tenant's BYO model, even when the repository hands one back" | RED against a mutant with the guard at `aiModel.service.ts:423` removed (the foreign row leaked), GREEN on real code: `Tests 18 passed (18)` |
| TASK-1150 chain order and `autoSwitch` off | `agent/__tests__/agent-invocation.chain.task1150.test.ts:112,205`; `inference-chain.ordered-defaults.task1166.test.ts:37,51,64` | Existing |

**Call-site inventory: summary of findings** (full tables in the scout notes; residual cells listed below)
1. **Four ways to resolve a text model:** `TextAgentResolver`, `AgentResolver`, `HarnessPolicy.resolveTextSelection`, and SYSTEM-only `routing.resolveDefault` helpers. Only the first three go through the gate.
2. **Gate bypasses (SYSTEM-only, no gate or tier):**
   - NER: `consultation/shared/resolveNerModelSelection.ts:260`, used from `summary.service.ts:2302`
   - harness `resolveTaskModel`: `consultation/harness/harness-internal.service.ts:637`
   - `nlp.topic` / `nlp.intent`: `apps/api/src/modules/ai-inference/ai-inference.controller.ts:551`
   - guardrail judges and screens: `guardrail-model-selection.service.ts:297,564`; `guardrail-policy.service.ts:470,660,864`
   
   These are platform tasks, so C-5 `platform-task` mode applies to them.
3. **Locality** is stamped only through `applyTextRuntimeProfile` (`text-request/text-request-enrichment.service.ts:185`), at 8 text POST sites. The NLP and guardrail POSTs and `summary.service.ts:2105,2309` don't stamp.
4. **Fallback is decided in three places:** the harness walk (`_text_fallback.py`, over the gateway's list), STT `engine_switch`, and text `hub.py` (unverified). C-6 makes the gateway the only author of the list.
5. **Metering:**
   - **GPU time is estimated, not measured.** STT, NLP and TTS attempt rows carry *apportioned* `gpu_seconds` (occupancy share: `apps/stt/src/stt/pipeline/attempt_legs.py:5-10,121`; `apps/nlp/.../core/inference_attempts.py:153`; `apps/tts/.../routing/attempt_meter.py:41`). vLLM returns a measured `x_hope.decode_ms` (`apps/vllm/.../api/endpoints/openai_transcriptions.py:366,402-404`), but STT reads only `truncation` from it and drops it (`apps/stt/src/stt/streaming/vllm_asr.py:766-767`). H1 should meter the measured value.
   - **Usage path:** callers parse TEXT's `usage_detail` and `guardrail_usage` and call `recordUsage`. `internal/inference-attempts` is explicitly not a cost source.
   - **Usage is recorded** on text-proxy (`apps/api/src/modules/streaming/text-proxy.controller.ts:978,1150`), draft-test (`agent/agent-draft-test.service.ts:430`), prompt-management (`prompt-management.service.ts:2225`), chain-summary (`:610`), `nlp.classify` (`ai-inference.controller.ts:300`) and context (`context.service.ts:1008`, an external summary with caller-supplied counts).
   - **No usage write found** on fact-ledger extraction (`consultation/fact-ledger/*.ts`, grep) or in the pre-summary processor's own file. Whether another consumer meters pre-summary's result is not traced; this is carried into Phase 2 (J6).
6. **Guardrail lives inside `apps/text`**, so any gateway caller that posts to a model without going through text skips guardrail. The guardrail NLP client takes `model_id` / `model_path` from a source not yet traced (`apps/guardrail/.../external_nlp_client.py:272-275`).

7. **Defect, today, independent of TASK-1188: the agent path's PRIMARY model skips the eligibility gate.**
   - **What happens:** `AgentInvocationService.walkTextChain` (`agent/agent-invocation.service.ts:636-660`) calls the primary through `invokeTextOn` with the result of `AgentResolverService.resolve`, which holds no gate (`agent/agent-resolver.service.ts`, grep). `openModelGate` / `admitSelectedModel` run only in `textChainFor` (`:714`), after the primary fails.
   - **What the credential lookup does check:** connection visibility and the platform-default entitlement (`agent-resolver.service.ts:505-556`; `ai-provider-connection/provider-credential-resolver.ts:206`).
   - **What it doesn't:** the TASK-1166 reasons `NOT_IN_PLAN`, `MODEL_OPTED_OUT` and `PROVIDER_OPTED_OUT`. A built-in SYSTEM model with no `sourceConnectionId` gets no check at all.
   - **Affected callers:** standalone agent invoke, chain-summary (`chain-summary.service.ts:743`), fact-ledger (`fact-ledger.service.ts:512`).
   - **Not affected:** the text, TTS and ASR resolvers gate their primary (ASR via `gate.check`, `stt/agent-resolver/asr-agent-resolver.service.ts:278,703`).
   - **Status: FIXED 2026-11-23** (owner: "Yes, fix it now").
     - **Fix:** `TextAgentResolverService.admitPrimary` (`agent/text-agent-resolver.service.ts`) opens the tenant gate for the primary alone and reuses `admitSelectedModel`. `walkTextChain` calls it before the first attempt.
     - **Refused, autoSwitch off:** the 409 (`MODEL_VETOED` / `MODEL_NOT_IN_PLAN` / `CONNECTION_SUSPENDED`) propagates and nothing is called.
     - **Refused, autoSwitch on:** the primary is skipped and the chain serves. If no candidate is left, the call fails with the refusal. If every candidate fails, the last candidate's failure surfaces.
     - **Cost:** one gate read per call (the context load), while a successful call still reads no chain.
     - **Tests:** four new in `agent/__tests__/agent-invocation.chain.task1150.test.ts`, all seen RED (`Tests 4 failed | 21 passed (25)`), then GREEN (`25 passed`). Three new `admitPrimary` tests in `agent/__tests__/text-agent-resolver.availability.task1166.test.ts`.
     - **Stage ②:** `vitest related` on both changed files: `Test Files 1043 passed (1043)`, `Tests 13795 passed (13795)`. `pnpm --filter @arcaai/applications typecheck`: exit 0. eslint on the changed files: 0 errors (one pre-existing unused-import warning at `text-agent-resolver.service.ts:14`, not touched).
     - **NOT RUN:** the `apps/api` typecheck and e2e (the change is internal to `@arcaai/applications`, so they're left to stage ③).
8. **Closed residual cells:**
   - **Harness:** the harness POSTs (`harness-gateway.service.ts:498-824`) carry ids and signals only, never a model. The harness pulls models via `HarnessPolicyService.resolveTextSelection` → `TextAgentResolverService` (gated).
   - **apps/text:** gets connection and credential per request in `provider_overrides` (`core/connection.py:38-90`). It holds no credential config and has no provider fallback (`routing/hub.py` is a pub/sub hub). It refuses a missing `X-Tenant-Id` with 428 (`api/middleware/auth.py:126-142`).
   - **apps/tts:** gets its engine chain from the gateway agent spec (`api/endpoints/speech.py:57-66,198-202`).
   - **apps/nlp:** NER requires a gateway-injected model (`core/config.py:524-534`). Classify, diagnosis and guard fall back to the startup default instance when no model is sent (`schemas/classification.py:18-30`, `dependencies.py:819,838`), a possible bypass carried into Phase 2 (J1).
   - **Guardrail NLP client:** takes `model_id` from `AiRoutingPolicy`, tenant first (`apps/guardrail/.../core/dependencies.py:335-355,406`).
   - **Carried into Phase 2:** the target of apps/text's `record_attempt` emitter (`core/inference_attempts.py`) and the source of the guardrail dry-run `model_path` (`services/model_dry_run.py:103,148`).

**Phase 0 exit:**
- **Met:** contracts approved; ODs answered; pins green; ownership table recorded.
- **Inventory:** closed, except the four narrow items named above (pre-summary metering, the nlp default-instance path, the text attempt-emitter target, the dry-run `model_path`). They are carried into Phase 2 with owners J1/J6.

**Ownership overlap** (read only, 2026-11-23)

| Ticket | Live branches with commits ahead | Directories | TASK-1188 rule |
|---|---|---|---|
| TASK-1184 (multi-node lab, data-tier HA) | deployment `task-1184-lab` (181 files in `deployment/k8s`, about 20 in `scripts/`), `task-1184-w6b-data-tier-ha` (48 in `deployment/k8s`, `docs/lab-multinode.md`, `scripts/check-envfrom-coverage.py`). The hope-v2 `task-1184-*` worktrees have no commits ahead of dev-2.3 | `deployment/k8s/**`, `scripts/**` | Phases 1 and 4 touch no deployment file on these branches until they merge. Phase 4 starts after `task-1184-lab` lands on `main` |
| TASK-1174 (scaling) | merged into deployment `main` | — | C-2 builds on the merged scaler |
| TASK-1165 (vLLM placement) | `origin/vllm-placement/*` MR branches (auto-merge) | `deployment/k8s/overlays/dev/vllm/**` | C-2 migration is serialised with those MRs |
| TASK-1095 (ledger, rig) | `task-1095-ledger` (3 files in `apps/harness`), `task-1095-rig` (`scripts/` 21, `apps/harness` 3) | `apps/harness/**` | The C-6 harness change waits for or rebases on TASK-1095 |
| TASK-1178, TASK-1185 | none ahead (1178 Completed; 1185 Review) | — | — |

### Phase 1: Model store convergence and an alerting baseline (S1 + G1)
- **Goals:**
  - every weight-loading workload uses `hope-models` at `/mnt/models-bucket` (A1)
  - retire or migrate generic `base/vllm.yaml` (A2)
  - the bucket is hidden from tenants (A3, A4)
  - alerts reach a real receiver (G1)
- **Exit:** the `models-mount` CI job covers every weight-loading workload; a tenant-admin e2e test returns 404 on the bucket; a test alert lands in the platform-admin inbox on dev.
- **Depends on:** Phase 0. Coordinate the deployment-repo edits with TASK-1184 (a disjoint file list, rebased on `main`). **Gates:** deployment CI, `apps/api` e2e for storage, a dev check.

#### Phase 1 detailed plan (2026-11-23, approved by the owner 2026-11-23: "Approve as recommended", P1-OD-1…4 as recommended)

**Facts it rests on** (scout, re-checked where marked ✓):

| Fact | Evidence |
|---|---|
| Bucket-mounted already: stt, stt-worker, nlp, tts-v2, lmstudio, vllm-pool | deployment `k8s/base/{stt,stt-worker,nlp,tts-v2,lmstudio}.yaml`, `k8s/vllm-pool/deployment.yaml` |
| text, harness and harness-worker load no weights and have no mount. A `snapshot_download` seam exists in `apps/harness/src/harness/models/source_resolver.py:206-210,329`, and whether it runs is not yet known | grep over `apps/{text,guardrail,harness}/src` |
| guardrail loads no weights (moved to nlp, `safety_analyzer.py:3`) but still holds a PVC `guardrail-hf-cache` | deployment `k8s/base/guardrail.yaml:124-129,153` |
| Generic `hope-vllm` (TASK-990) is in `base/kustomization.yaml:23` at `replicas: 0`, on an emptyDir `HF_HOME`. Its only caller is a text egress rule | `k8s/base/vllm.yaml:15,185,271`; `k8s/base/text.yaml:191` |
| `check-models-mount.py` / `check-s3fs-argv.py` discover pods that already *have* the volume, so a weight-loading pod *without* it is never flagged | deployment `scripts/check-models-mount.py:73-75`; `.gitlab-ci.yml:204,222` |
| Alertmanager routes by severity to no-op receivers; the webhook block is commented out. The gateway has no inbound alert route; the inbox has `createSystem` | deployment `k8s/base/alertmanager.yaml:17-76`; `packages/applications/src/services/notification/INotificationInboxService.ts:67` |
| Tenant bucket listing is own-buckets only; physical view needs an unscoped platform admin. Pinned for listing and create | `apps/api/src/modules/storage/storage.controller.ts:78-107`; `__tests__/storage.controller.task932-cross-tenant.test.ts:85-149`; e2e `task-932-storage-cross-tenant.spec.ts:79,86` |
| ✓ Overlap: `task-1184-lab` changes `.gitlab-ci.yml` (+57/−9) and `base/stt.yaml`. Neither 1184 branch touches `alertmanager.yaml`, `guardrail.yaml`, `vllm.yaml`, `base/kustomization.yaml`, `text.yaml` or `check-models-mount.py` | `git diff --stat main...task-1184-lab` (deployment repo) |

**Phase 1 decisions for the owner**

| # | Question | Recommendation |
|---|---|---|
| P1-OD-1 | Retire the generic `hope-vllm` (0 replicas, own cache)? | **Retire**: drop it from `base/kustomization.yaml`, remove the `text.yaml:191` egress rule, and disable any SYSTEM `llm/vllm` connection or model row that points at it. LLM-on-vLLM returns later through C-1 engine registration. |
| P1-OD-2 | Drop guardrail's `guardrail-hf-cache` PVC? | **Drop** it. Guardrail loads no weights. Deleting the PVC only discards a cache. |
| P1-OD-3 | How does Alertmanager authenticate to the gateway? | A **dedicated** bearer token in vault-kv (`alertmanager-webhook`), not `INTERNAL_ACCESS_TOKEN`. The route accepts nothing else. |
| P1-OD-4 | Which alerts create inbox items? | `page` and `ticket` go to every platform admin; `info` goes nowhere. Repeats of a firing alert are grouped by `fingerprint` into one inbox item, so a long outage doesn't flood the inbox. |

**Test list** (one per AC, lowest layer that can prove it)

| AC | Test | Layer |
|---|---|---|
| A1 | New rule in `check-models-mount.py`: a workload labelled `hope.ai/loads-models: "true"`, or setting `HF_HOME` / `HF_HUB_CACHE`, **must** mount `models-bucket` at `/mnt/models-bucket`. Fixtures: unlabelled pod passes; labelled pod without the mount fails; emptyDir `HF_HOME` fails | `scripts/tests/test_check_models_mount.py` (deployment repo) |
| A1 | All six mounted workloads carry the label. The rendered dev, staging and prod overlays pass the new rule | CI render job (existing) |
| A1 | harness `source_resolver` is either unreachable at runtime (pinned by test) or routed to the mount | `apps/harness` unit test |
| A2 | `hope-vllm` is absent from every rendered overlay; no egress rule names it | render-check assertion in the same script |
| A3 | Object list and read on `hope-models` from a tenant admin return 404 (not 403). The bucket listing pin already exists | `apps/api/src/modules/storage/__tests__/` (unit) + e2e `task-932-storage-cross-tenant.spec.ts` (extended) |
| A4 | An unscoped platform admin can list `hope-models` objects read-only; a write is refused | same files |
| G1 | `POST /internal/alerts/alertmanager`: the wrong or missing token gets 401; a `page`/`ticket` alert creates one platform-admin inbox item; a repeat with the same fingerprint updates rather than duplicates; `info` creates none; `resolved` marks the item resolved | `apps/api` controller unit test + `@arcaai/applications` service unit test + one e2e |
| G1 | Alertmanager config renders with a webhook receiver for `page` and `ticket` pointing at the gateway with `bearer_token_file` | `check-*` render assertion (deployment repo) |

**Test-impact map** (existing tests that change)
- `scripts/tests/test_check_models_mount.py`: new fixtures. Its existing cases stay as they are.
- `apps/api/tests/e2e/task-932-storage-cross-tenant.spec.ts`: extended, not changed.
- Any deployment check or fixture that names `hope-vllm` (grep before the edit) is updated in the same commit as the retirement. Text egress fixtures likewise.
- Gateway: the five generated artifacts for the new internal route (`05-nestjs-api.md` §Definition of Done). `turbo.json#globalEnv` only if a new env var is needed; the plan uses vault-kv, so none is expected.

**Lanes** (after approval; the orchestrator owns merges, and nothing is pushed until the owner says so)

| Lane | Repo, branch | Owns | Does not touch |
|---|---|---|---|
| L1 deployment | `hope-v2-deployment`, `task-1188-p1-store` off `main` | `base/guardrail.yaml`, `base/vllm.yaml`, `base/kustomization.yaml`, `base/text.yaml` (egress line only), `base/alertmanager.yaml`, the six workload labels (**except `base/stt.yaml`**, which `task-1184-lab` edits: its label goes in a dev-overlay patch instead), `scripts/check-models-mount.py` and its tests | `.gitlab-ci.yml` (changed on `task-1184-lab`), `base/stt.yaml`, anything under `overlays/*/vllm/**` |
| L2 gateway | `hope-v2` worktree `../hope-v2-task-1188-p1`, branch `task-1188-p1-alerts` off `dev-2.3` | new alert-webhook controller and service, notification wiring, storage object-route guards and tests, SYSTEM `vllm` row disable (seed / migration if needed) | `apps/harness` (TASK-1095 is active there; the harness A1 test is a separate step after it merges) |

**Exit:** both lanes are merged locally and stage ③ is green: turbo build/lint/typecheck/test over changed packages, API e2e for storage and alerts, and deployment render plus checks. Pushing to GitLab and the dev-cluster proof (a test alert reaching the inbox) wait for the owner's go-ahead once the scaling experiments allow.

### Phase 2: Registry — engines and models (S4a + S2 + G2 + G5)
- **Goals:** ship the engine registration record and console list, where only registered engines appear (D3, OD-7). Register a model from a local bucket path, including GGUF, with engine assignment and refusal of format/engine pairs the engine can't serve (B1, B2). Close the tenant HF token path (B3). Scrape registered instances by pod-label discovery with generic engine alerts (G2). Audit every mutation (G5).
  Introduce the single eligibility check (C-5) and route every resolver through it, with "registered and healthy engine" as its first rule (J1). Close gaps in locality stamping and usage events found by the Phase 0 inventory (J6).
- **Exit:**
  - a GGUF model registered from the bucket is served by a registered LM Studio instance on dev, and a tenant agent bound to it runs end to end
  - an unregistered engine type is invisible
  - the new instance shows up in Grafana with no config edit
  - a contract test fails any resolver that skips eligibility
- **Depends on:** Phase 1. **Gates:** DB migration (`02-database-prisma.md`), API e2e plus the five generated artifacts, a UI quality-gates check.

#### Phase 2 detailed plan (2026-11-23, approved by the owner 2026-11-23: "Approve as recommended", P2-OD-1…6 as recommended)

**Facts it rests on** (three read-only scouts, 2026-11-23)

| Fact | Evidence |
|---|---|
| No engine, instance, placement or pool table exists. vLLM pools and placement are `vllm.pools` / `vllm.placement` config behind `admin/model-residency/vllm` | `vllm-residency.controller.ts:51,147,222,239`; `model-residency/vllm-pools.service.ts` |
| Model registration routes exist: `register-from-path`, `register-from-provider`, `register-from-hub`, `discovery/register`. `format` is only `@IsEnum(AiModelFormat)`; nothing refuses a format an engine can't serve | `ai-model-registration.controller.ts:65,89`; `ai-model-admin.controller.ts:150`; `dto/create-model.request.ts:134` |
| SYSTEM self-hosted rows take `providerType` ∈ {ollama, lm-studio, hope-vllm, hope-llama-cpp, custom} — a code list, not registered rows | `ai-provider-connection.service.ts:2112-2147` |
| Console provider/engine lists are static: `PROVIDER_TYPES` + `CLOUD_BYO_PROVIDERS`, plus `provider-meta.ts`, `residency-options.ts`, `services-display.ts` — the OD-7 violations | `apps/admin-console/src/features/ai-providers/model/provider-catalogue.ts:14-31` |
| HF token = SYSTEM `model-registry:huggingface` connection, read only for SYSTEM. Whether a tenant can WRITE a `model-registry` row is not yet pinned (B3) | `huggingface-model-source.client.ts:248`; `ai-provider-connection.service.ts:1365-1380` |
| Gate coverage: text agent, standalone invoke, DNA, TTS, ASR, task defaults and the tenant catalogue are gated. NER, guardrail model selection, pre-summary agents, harness policy, model residency and embeddings call no gate. No test asserts that every resolver calls it | `consultation/shared/resolveNerModelSelection.ts`; `guardrail-policy/guardrail-model-selection.service.ts:59,64`; scout grep |
| Carried items resolved: text `record_attempt` posts to the gateway's `POST /internal/inference-attempts` (exists). The harness HF `snapshot_download` IS reachable at runtime (atomic-fact model path, `activities.py:3107-3121` → `source_resolver.py:329`). nlp classify/diagnosis/guard fall back to the startup default instance when no model is sent. Guardrail dry-run `model_path` caller still untraced | `apps/text/.../inference_attempts.py:42-54`; `apps/nlp/src/nlp/dependencies.py:819-840` |
| Monitoring: the `kubernetes-pods` job discovers by `prometheus.io/scrape` annotation; only the vLLM pool carries it. vLLM alerts match `service=~"hope-vllm-.+"`; LM Studio alerts and the `vllm.json` dashboard are name- or pool-specific; no `hope.ai/engine` label exists | deployment `base/prometheus/prometheus.yml:423-461`; `inference.rules.yml:52-135`; `platform.rules.yml:789-807` |
| Audit: create/update/delete on `AiModel` and `AiProviderConnection` already broadcast sys-events (G5 holds for them; the new engine row must match) | `aiModel.service.ts:609,730,902,946,1252`; `ai-provider-connection.service.ts:535-2410` |

**Phase 2 decisions for the owner**

| # | Question | Recommendation |
|---|---|---|
| P2-OD-1 | Where does the C-1 engine registration live? | A new SYSTEM-only configuration table `InferenceEngine` (slug, engineType, servedTasks[], acceptedFormats[], mode, healthProbe, status, `connectionId` → the SYSTEM self-hosted `AiProviderConnection` it creates and owns). Never tenant-owned, never cloned. One migration. |
| P2-OD-2 | Which engines are REGISTERED at seed? | Exactly the ones deployed today: stt, tts-v2, nlp, guardrail, text, lmstudio, and one row per `vllm.pools` entry (migrated from config). `ollama`, `hope-llama-cpp` and `custom` stay unregistered, so they disappear from the console until someone registers one (OD-7). |
| P2-OD-3 | Who decides HEALTHY / DEGRADED? | The gateway: a repeatable job probes each engine's `healthProbe` (60 s), with hysteresis (3 failures → DEGRADED, 1 success → HEALTHY). Prometheus stays for alerting and dashboards; the platform doesn't read Prometheus to route traffic. |
| P2-OD-4 | What does a DEGRADED engine do to routing? | `ENGINE_UNHEALTHY` refuses it at every chain tier, so `autoSwitch` moves to the next candidate. With autoSwitch off, the call fails 409 as today. RETIRED or unregistered → `ENGINE_NOT_REGISTERED`, hidden in catalogues. |
| P2-OD-5 | The nlp startup-default fallback (classify/diagnosis/guard with no model sent)? | Remove it: the gateway always sends the resolved model, and nlp refuses a request without one (400). That closes the bypass at the Python side. |
| P2-OD-6 | The harness atomic-fact `snapshot_download`? | Route it to the bucket mount (read `/mnt/models-bucket`, never download at runtime); a missing model fails the activity loudly. Done after TASK-1095 merges, since that ticket owns `apps/harness` today. |

**Test list** (one per AC, lowest sufficient layer)

| AC | Test | Layer |
|---|---|---|
| D3 / OD-7 | Engine registry list returns only REGISTERED/HEALTHY/DEGRADED rows; RETIRED and unseeded types are absent; console provider picker renders from that API, not `PROVIDER_TYPES` | applications unit + admin-console component test |
| D3 | Registering an engine creates its SYSTEM self-hosted connection in one transaction; retiring it disables the connection; a tenant caller gets 404 on every engine route | applications unit + api e2e (cross-tenant) |
| B1 | `register-from-path` with a bucket path and `engineSlug` creates an `AiModel` with `sourceConnectionId` = the engine's connection | applications unit |
| B2 | A format outside the engine's `acceptedFormats` (GGUF on vLLM) is refused 400 `FORMAT_NOT_SERVED_BY_ENGINE` on every registration route | applications unit (one per route) |
| B3 | A tenant admin cannot create, edit or resolve a `model-registry` connection (404); the HF download path reads SYSTEM only (pin) | applications unit + api e2e |
| J1 | C-5 gains `ENGINE_NOT_REGISTERED` and `ENGINE_UNHEALTHY`; each of the six ungated resolvers refuses a model on an unregistered/unhealthy engine (platform-task mode) | applications unit per resolver |
| J1 | **Contract test**: a registry of every resolver class; the test fails if a resolver that picks a model does not route through the gate (spy on the gate under a refusing fixture) | applications unit |
| J1 / P2-OD-5 | nlp classify/diagnosis/guard without a model → 400; gateway NLP callers always send one | `apps/nlp` pytest + applications unit |
| G2 | Every engine pod carries `hope.ai/engine: <type>` + scrape annotations; a rendered new vLLM pool or LM Studio instance is scraped by `kubernetes-pods` with no config edit; generic `EngineDown` / `EngineSaturated` alerts match by the `engine` label (promtool tests) | deployment check script + `promtool test rules` |
| G5 | Engine create/update/retire broadcast sys-events (audited) | applications unit |
| J6 | Locality stamping and usage events on the paths the Phase 0 inventory named (pre-summary metering traced and fixed if missing) | applications unit |

**Test-impact map**
- `ai-provider-connection.service` providerType validation tests: the code list becomes "a registered engine of that type".
- admin-console provider-catalogue tests and snapshots that enumerate `PROVIDER_TYPES`.
- `model-availability.task1166.test.ts`: new reasons added; existing reasons unchanged.
- seed tests that count SYSTEM connections or pin `vllm.pools`.
- deployment `inference.rules.yml` / `platform.rules.yml` tests for LM Studio and vLLM alerts that name services (rewritten to the `engine` label); the Phase 1 `hope-vllm` rule leftovers deleted here.
- route-manifest / openapi / portal / vox-node regenerated for the new `admin/inference-engines` routes; `task-776-route-authz-matrix` admin count.

**Sequence and lanes** (contract between lanes frozen before spawn: the `InferenceEngine` schema and the `IInferenceEngineRegistry` read interface — `isServing(connectionId)`, `listRegistered()`)

| Step | Lane | Owns | Depends on |
|---|---|---|---|
| 2a | **Registry** (hope-v2 worktree) | Prisma model + migration, domain trio, `services/inference-engine/`, `admin/inference-engines` routes, seed of P2-OD-2 rows, `vllm.pools` migration, health job, B1/B2/B3, G5 | — (runs first; the orchestrator authors the migration) |
| 2b | **Eligibility** (hope-v2 worktree) | `model-availability.ts`, `inference-chain.ts`, the six ungated resolvers, the contract test, J6 | 2a schema + interface merged |
| 2c | **Console** (hope-v2 worktree) | `apps/admin-console` provider/engine lists from the registry API | 2a routes merged; parallel with 2b |
| 2d | **Monitoring** (deployment worktree) | `hope.ai/engine` labels + scrape annotations, `prometheus.yml` relabel, generic engine alerts + promtool tests, stale `hope-vllm` rule cleanup | none; parallel with 2a |
| 2e | **nlp** (hope-v2 worktree) | `apps/nlp` refusal (P2-OD-5) | parallel with 2b; the gateway half lands in 2b |
| 2f | **harness** | P2-OD-6 | after TASK-1095 merges |

**Exit:** a GGUF model registered from the bucket is served by the registered LM Studio engine and a tenant agent bound to it runs end to end on dev; an unregistered engine type is invisible in the console; a new engine instance appears in Grafana with no config edit; the contract test fails a resolver that skips the gate. Gates: migration per `02-database-prisma.md`, the five artifacts, API e2e (with the Phase 1 specs), admin-console quality gates (both themes, axe), deployment render + promtool. Nothing pushed without the owner's word.

### Phase 3: Publishing and billing (S3 + H1, H2, H4 + C1–C3)
- **Goals:** the publish-to-selected-tenants allow-list, never a row copy (C2, OD-4). Internal self-hosted calls metered and priced by GPU, CPU, disk and network (H1). BYO self-hosted calls metered by platform-side network, disk and CPU (H5). BYO activity captured on a par with platform providers, guardrail verdicts included (H6) (OD-12, OD-19). A monthly spend cap per tenant × platform provider, with 80/100 % notices and resolver fall-through (H2, C3, OD-5, OD-11). Tenant usage views (H4). Per-tenant latency and errors from the ledger or Loki (G3). Publish scope and caps are added as eligibility rules, so agents, workflows and the harness inherit them (J1). The harness runs on gateway pre-resolved chains (J2, OD-18). Pickers hide unpublished models and grey out unusable ones (J3, OD-16). Clone, sync and save flag unavailable models (J4, OD-17). An unpublish shows its impact first (J5).
- **Exit:**
  - the same workflow run in T1 and T3 resolves a different chain, and T3 never calls the T1-only model
  - re-syncing the reference set into a tenant without the model flags the agent and notifies the tenant admin
  - harness replay-compat tests stay green
  - the cross-tenant fixture proves T3 can't see a model published to T1 and T2
  - a cap breach on dev falls through to the next tier and the tenant is notified
  - internal self-hosted calls show GPU, CPU, disk and network cost in consumption
  - a BYO self-hosted call shows network, disk and CPU, no GPU, plus its guardrail verdicts in the tenant's activity view
- **Depends on:** Phase 2 (registered engines give the price-book keys; the eligibility check exists). **Gates:** DB migration, API e2e, `test:integration` for the metering and resolver paths, cross-tenant contracts, harness replay-compat (`06-python-services.md`) for the chain hand-off.

#### Phase 3 detailed plan (2026-11-23, approved by the owner 2026-11-23: P3-OD-1…7 as recommended)

**Facts it rests on** (three read-only scouts, 2026-11-23)

| Fact | Evidence |
|---|---|
| Plan limits are the model for publishing: `AiModel.limitedToPlans` with a full write path (`PATCH admin/ai-models/:id/availability`, If-Match, `dryRun`), read by the gate (`NOT_IN_PLAN`) and the catalogue (`notInPlan`). `AiProviderConnection` has no tenant or plan restriction | `ai-model.prisma:159`; `availability/model-availability-admin.service.ts:38-62`; `model-availability.ts:86,427,467` |
| Pickers grey out a blocked model; nothing hides one | `features/agents/components/model-picker.tsx:56-72,262`; `features/ai-models/components/tenant-models-screen.tsx:52,117` |
| Reference-set clone is missing-only, copies the model binding inside the agent clone, flags nothing and notifies nobody | `tenant/reference-set/tenant-reference-set.service.ts:345-359` |
| An impact query exists: `referrersOf` (agent, agent fallback, ASR sub-model, routing policy, residency policy) and `impactOf` (tenants × agents on losing plans). Workflows are not covered | `model-usage.reader.ts:63-111`; `model-availability-admin.service.ts:65-85` |
| The cross-tenant fixture has only TENANT_A and TENANT_B | `tests/cross-tenant/fixtures.ts:61-92` |
| Ledger: `AiUsageEvent` (deployment SELF_HOSTED / CLOUD / BYOK, unit, quantity, `costBasis` INTERNAL / BYOK_NOTIONAL) through `AiUsageOutbox` → drainer → hourly/daily rollups. Price book COST/SELL, supersede-only. Units include GPU_SECOND; **no CPU, disk or network unit**; a CPU-hour price row exists | `usage-ledger.prisma:51,160,211,288,339`; `enums.prisma:590,673`; `seed/20-ai-price-book.ts:222,438` |
| GPU time is apportioned in stt, nlp and tts and lands on the inference attempt. vLLM emits `decode_ms`; nothing downstream reads it | `stt/pipeline/attempt_legs.py:121`; `nlp/core/inference_attempts.py:153`; `tts/routing/attempt_meter.py:41`; `apps/vllm/.../engine/base.py:63` |
| Money caps: one `monthlySpendLimitMicros` per tenant (`assertSpendLimit`, 402), called only by DNA. TASK-998 quotas are RPM/concurrency. No per-provider money cap, no 80/100 % notices, no fall-through | `billing.service.ts:347`; `entitlement.prisma:323`; `provider-capacity.service.ts:33` |
| Guardrail verdicts: `GuardrailEvaluation`, one row per request × direction, tenant-scoped, admin read under `admin/consultations`. No tenant activity view joins usage and verdicts; whether BYO calls produce verdicts is unverified | `guardrail-evaluation.prisma:22`; `admin-guardrail-evaluation.controller.ts` |
| Usage views exist: `admin/usage` (summary, timeseries, cost per encounter, top tenants), `tenants/me` usage summary and burndown, console `consumption-cost`, tenant usage tab | `admin-usage.controller.ts`; `my-usage.controller.ts:37,48` |
| Invoice lines: `BillingLineKind` PLAN_FEE / OVERAGE / ADJUSTMENT; **no OVERHEAD** | `enums.prisma:727`; `billing.prisma:100` |
| Harness: `core.agent` calls `GET internal/agents/resolve` and already walks the gateway's `textFallback` chain (`autoSwitch` + ordered candidates with `deploymentKind`). `LOCAL_DIRECT_TRANSPORTS` is still used by judge attempts and the PHI redactor/egress | `harness/services/api_client.py:570`; `nodes/_text_fallback.py:1-40,136,302`; `core/llm_egress.py:76,161`; `guards/phi/{redactor,egress}.py` |
| TASK-1095 does NOT block `dev-2.3` harness work: research only, status Review, code on unmerged `dev-2.2` branches. The only recent `dev-2.3` harness commits are TASK-1184's | `docs/implementation/TASK-1095-Note-Quality-Experiments/README.md`; `git log --all -- apps/harness` |
| Per-call latency and error class are already on `AiInferenceAttempt` (`totalMs`, `ttftMs`, `queueMs`, `status`, `errorClass`, index `(tenantId, startedAt)`); no per-tenant latency/error panel exists | `ai-inference-attempt.prisma:29-101`; deployment `dashboards/platform.json` |

**Phase 3 decisions for the owner**

| # | Question | Recommendation |
|---|---|---|
| P3-OD-1 | How are CPU, disk and network measured per call (H1, H5)? | **Network:** request + response bytes counted on the wire per call, exact. **CPU:** container CPU-seconds apportioned by request share, the way GPU time is today. **Disk:** bytes the platform persists for the call (attempt, composed-prompt and transcript rows). New units `CPU_SECOND`, `NETWORK_BYTE`, `DISK_BYTE`; SELL price rows start as placeholders the platform admin sets. |
| P3-OD-2 | vLLM ASR GPU time? | Use vLLM's measured `decode_ms` as GPU time for the vLLM path instead of apportioning; keep apportioning elsewhere. |
| P3-OD-3 | Spend caps: keep the existing per-tenant total limit? | Keep it (402, unchanged) and add C-4 caps per tenant × service × provider or connection, platform-funded calls only. A reached cap refuses with `SPEND_CAP_REACHED` at that tier so the chain falls through (OD-11); 80 % and 100 % notices go to the tenant admins, once per month per cap. |
| P3-OD-4 | Built-in stt/tts models have no connection, so the engine check skips them. | Give each built-in provider a SYSTEM self-hosted connection owned by its engine (`stt`, `tts`), with a guard test that proves every existing resolution returns the same model before and after. |
| P3-OD-5 | Engines for nlp, guardrail, text? | **nlp** becomes an engine (it serves NER/classify/guard models) under P3-OD-4's pattern. **guardrail** and **text** load no weights: they stay services, shown on the console's services view, not as engines. |
| P3-OD-6 | Per-tenant latency and errors (G3): ledger or Loki? | From `AiInferenceAttempt` (already per call, indexed by tenant): a tenant usage view + an admin per-tenant table. No new Loki queries. |
| P3-OD-7 | The harness lanes (2f bucket mount, J2 pre-resolved chain): run now? | Yes. TASK-1095 does not hold `dev-2.3`. Stay disjoint from TASK-1184's harness files and keep the replay-compat tests green. |

**Test list** (lowest sufficient layer)

| AC | Test | Layer |
|---|---|---|
| C2 / J1 | `limitedToTenants` on a SYSTEM model and connection: empty = all; a tenant outside it gets `NOT_PUBLISHED` at every tier; the catalogue omits it (hidden, J3) while `NOT_IN_PLAN` stays greyed | applications unit + cross-tenant contract (new TENANT_C) |
| C2 | The same workflow run in T1 and T3 resolves a different chain; T3 never calls the T1-only model | `test:integration` |
| J4 | Clone and sync flag an agent bound to a model the target tenant may not use, and notify that tenant's admins | applications unit |
| J5 | Unpublish (and plan change) `dryRun` returns impact incl. workflows | applications unit |
| H2 / C3 | Cap at 80 % → one notice; at 100 % → `SPEND_CAP_REACHED`, the chain falls through to the next tier; BYO spend never counts | applications unit + integration |
| H1 | An internal self-hosted call writes GPU, CPU, network and disk quantities, priced from the price book | Python unit per service + applications unit (drainer) |
| H5 / H6 | A BYO self-hosted call writes network, CPU and disk (no GPU) on an OVERHEAD line; its guardrail verdicts appear in the tenant activity view; BYO provider cost stays notional (pin `billing.service.test.ts:440`) | applications unit + api e2e |
| H4 / G3 | Tenant usage view shows spend, units, latency p50/p95 and error rate per provider from the ledger | applications unit + console component + api e2e |
| J2 | The harness takes locality from `candidate.locality`; `LOCAL_DIRECT_TRANSPORTS` removed; judge and PHI guards follow the candidate | harness pytest + replay-compat |
| P3-OD-4/5 | Built-in stt/tts/nlp models resolve to the same model before and after; an unhealthy stt engine refuses them | applications unit (golden before/after) |

**Test-impact map**
- `model-availability*.test.ts` and the J1 contract test: new reasons `NOT_PUBLISHED`, `SPEND_CAP_REACHED`.
- catalogue tests that expect every SYSTEM model listed; picker tests that expect greyed rows only.
- `billing.service.test.ts` golden lines (new OVERHEAD kind); price-book seed tests; usage drainer tests.
- harness `test_task1166_llm_egress_generic.py` (pins `LOCAL_DIRECT_TRANSPORTS`), `test_phi_redactor.py`, `test_phi_egress.py`, judge attempt tests; replay-compat must stay green unchanged.
- seed tests counting SYSTEM connections (P3-OD-4 adds rows); `built-in-provider-defaults` contract.
- `tests/cross-tenant/fixtures.ts` gains TENANT_C; specs using two tenants are unchanged.
- the five generated artifacts for new/changed admin routes.

**Sequence and lanes** (frozen before spawn: one migration — `limitedToTenants` on `AiModel` and `AiProviderConnection`, a `ProviderSpendCap` table per C-4, units `CPU_SECOND` / `NETWORK_BYTE` / `DISK_BYTE`, `BillingLineKind.OVERHEAD`, `ResourceType.ProviderSpendCap`)

| Step | Lane | Owns | Depends on |
|---|---|---|---|
| 3a | **Schema** (orchestrator) | the migration above | — |
| 3b | **Publishing** | availability admin (tenants), gate `NOT_PUBLISHED`, catalogue hide, impact incl. workflows, reference-set flag + notify, TENANT_C fixture | 3a |
| 3c | **Caps** | `ProviderSpendCap` service + admin routes, gate `SPEND_CAP_REACHED`, notices | 3a; after 3b merges (both touch the gate) |
| 3d | **Metering** | Python per-call CPU/network/disk + vLLM `decode_ms` (stt/nlp/tts/text/guardrail/py-obs), drainer + price book + OVERHEAD line, BYO activity with verdicts | 3a; parallel with 3b |
| 3e | **Console** | publish-to-tenants in the availability dialog, caps UI, tenant usage view with latency/errors and verdicts | 3b–3d routes merged |
| 3f | **Harness** | 2f (bucket mount, P2-OD-6) + J2 (locality from the candidate) | parallel; disjoint from TASK-1184 harness files |
| 3g | **Built-in engines** | P3-OD-4/5 connections + engines for stt/tts/nlp, golden resolution test | after 3c (touches seed + connection service) |

**Exit:** the Phase 3 exit list above holds on dev (after the owner allows a push); locally: stage ③ green, `test:integration` for metering and resolver paths, cross-tenant contracts, harness replay-compat, API e2e (Phases 1–3) and the console runtime check.

#### Phase 3 Implementation Summary (2026-11-23, merged locally into `dev-2.3`, nothing pushed)

| Lane | Merge | What landed |
|---|---|---|
| 3a schema | `7a81598b8` | Migration `20261123200000_task_1188_publish_scope_spend_caps`: `limitedToTenants` on `AiModel` / `AiProviderConnection`, `ProviderSpendCap`, `BillingLineKind.OVERHEAD`, `ResourceType.ProviderSpendCap`; drift diff empty. No new usage units (TASK-959 already has CPU/byte/GB-day). |
| 3b publishing | `b808e9a8f`, `3d5eb55df` | Gate reason `NOT_PUBLISHED` (409 `MODEL_NOT_PUBLISHED`) at every tier; catalogue, pickers and registry hide unpublished models; `PATCH admin/ai-models/:id/availability` takes `limitedToTenants`; new `PATCH admin/ai-models/connections/:connectionId/availability`; impact includes workflows (`workflow` referrer also blocks retire); reference-set clone/sync returns `modelFlags` and notifies tenant admins (`PLATFORM_ALERT`); TENANT_C fixture + cross-tenant contract. |
| 3c caps | `bb5d306b5` | `ProviderSpendCap` trio + service; `admin/tenants/:tenantId/spend-caps` CRUD (platform admin, If-Match), `GET tenants/me/spend-caps`; gate reason `SPEND_CAP_REACHED` on platform-funded candidates (chain falls through; autoSwitch off → 409); 80/100 % notices claimed once per cap per month on the usage drain. |
| 3d ledger | `0a03dc245` | OVERHEAD invoice line for BYO platform CPU/bytes (BYO provider cost stays notional, golden (e) unchanged); placeholder SELL rows; storage snapshot counts composed prompts; `tenants/me/usage-latency`, `tenants/me/byo-activity`, `admin/usage/provider-latency`, `admin/usage/byo-activity`; stt `engineMs`/`engineDevice` → GPU_SECOND; nlp topic/intent `text_deployment_kind`; keyless tenant endpoint stamped `funding: tenant`; gateway↔nlp hop bytes; Phase 2 leftovers (NER `deploymentKind`, pre-summary `AiActivityRun`, context-judge metering, `withDefaultFlip` joins the caller's transaction). |
| 3d py | `0e96fbf87` | Wire bytes on the vLLM path, BYO self-hosted platform CPU (stt/tts/text), vLLM measured `decode_ms` as GPU time (P3-OD-2), nlp forwards topic/intent locality. |
| 3e console | `c31ab6a6a`, `75df7f34c` | Publish-to-tenants (model + connection) with dry-run impact and 412 handling; reference-set sync action with `modelFlags`; latency/error and BYO activity panels; OVERHEAD invoice line; spend caps (admin CRUD, tenant read-only); plain wording for greyed reasons. |
| 3f harness | `b793c28be` (+ gateway `2aca5decf`) | P2-OD-6: weights only from the bucket mount, never downloaded. J2: `LOCAL_DIRECT_TRANSPORTS` removed; judge and PHI screen follow the candidate locality, unknown = cloud; gateway sends `judgeDeploymentKind`. Replay-compat unchanged and green. |
| 3g engines | `a0615808b` | `stt/hope-stt` and `nlp/hope-nlp` SYSTEM connections + engines; 24 built-in stt/tts/nlp models linked to their engines; golden contract `built-in-engine-resolution.task1188` (38 cases, same model at every tier). guardrail and text stay services. `nlp` joins `PROVIDER_SERVICES` as a platform-only plane (D-4 no-BYO kept). |
| orchestrator | `f82869fc2`, `a0d505631`, `6f45d7d51`, `2595ef045`, console `nlp` fix | SYSTEM connection reads carry `limitedToTenants` for platform admins only; five artifacts + MCP catalog regenerated. |

**Gate evidence (stage ③, 2026-11-23):** turbo `build lint typecheck test --filter=...[0e572b9d3]`: 75/77 tasks, the two failures fixed and re-run green (console provider-services drift → `nlp` added, 311 passed; MCP catalog regenerated → 87 passed; the MCP 413 timeout passes alone, load). Root contracts + cross-tenant: 773 passed, 1 failed (the known `note-plan-parity`, since TASK-1154). Integration (orchestrator only; the config truncates the test DB, re-seeded after): publish-scope 3/3, spend-cap 5/5 (fixture moved to `beforeEach`), inference-quality read 3/3. Python: stt 5461, nlp 1329, tts 687, text 3071, guardrail 1468, harness 5785 passed (replay-compat green). `api:openapi:check`, `api:portal:check`, `gen:admin:check`: no drift.

**Pre-push gates (2026-11-23, run on the owner's word "Run both now"):**
- **API e2e, full suite** against the test gateway (:8968, fresh reset + seed): 1857 passed, 9 failed, 113 skipped, 16 did not run. Two real defects, fixed in `296f4d7a4`: (1) the engine registry answered a tenant admin **403** at the guard (`@CanManage('AiModel')`), breaking D3's 404 — the class decorator is now `@CanRead('AiModel')` so the service's super-admin gate answers 404 on every route (all five routed methods call it first); route-manifest/openapi/portal/MCP catalog regenerated; (2) `ai-provider-connections.spec.ts` still expected `llm:vllm` enabled (retired by P1-OD-1). Re-run of the affected specs: engines, provider connections, role members, authz matrix — 22 + 28 passed. Not regressions: role-members `memberCount` 39 vs 40 (passes alone, load), tenant-checkpoints (needs `pnpm checkpoint:dev`, which the e2e setup does not start; with the worker running, 49 passed).
- **Console runtime check** (`admin-console-test`, :5179 → :8968, `@axe-core/playwright` via `tests/e2e/helpers/a11y.ts`): new `task-1188-model-platform.spec.ts` scans `/inference-engines`, `/ai-operations/consumption`, `/billing` and the tenant Usage tab (spend caps) in light and dark with 0 WCAG 2.2 AA violations; with `task-1166-ai-platform`, `ai-models`, `tenants`, `dashboard`: 74 passed, 1 skipped (`398c7275a`). Spec updates, not app changes: the Register-provider wizard offers only registered engine types (OD-7), so the specs pick LM Studio instead of Custom; the wizard pre-selects nothing (F-8); `/ai-services/llama-cpp` shows "not registered" when no llama-cpp engine exists; the catalogue count regex accepts the singular "1 model".
- Manual keyboard and 200 % zoom pass: NOT RUN (axe covers the automated half only).

**Engine rows in existing environments (owner decision 2026-11-23, "Yes, as migration"):** the seed reaches only an empty database, so the engine rows and model links ship as the idempotent data migration `20261123210000_task_1188_built_in_engines_backfill` (applied by the `hope-db-migrate` PreSync job). Proven on a throwaway DB: empty DB → applies, drift diff empty, seed on top gives 6 engines / 24 links; seeded DB with engines and links stripped → run 1 restores 6 / 24, run 2 changes nothing.

**Follow-ups:** `notionalOverhead` is computed at draft time only (an invoice re-read shows none; needs a persisted snapshot); cap response lacks the billing `currency` (console assumes USD); H6 usage↔attempt join (usage keyed on the text task id, attempts on `requestId`); OVERHEAD applies to every BYOK rollup row, cloud BYO included (confirm intent); gateway→stt streaming audio hop bytes unmetered; guardrail screening CPU unmetered; live NER tool usage (owner decision); in-process engines are never probed (stay REGISTERED); two concurrent provider-wide cap creates can both pass the duplicate check; `atomic_fact_model_cache_dir` now unread; harness-worker needs the models bucket mounted (deployment repo) before the atomic-fact sensor can run; H2 says platform admins are notified too, P3-OD-3 built tenant admins only.

### Phase 4: Instance lifecycle across nodes (S4b + D1, D2 + I1, I2, I4)
- **Goals:** generalise the TASK-1165 placement template from vLLM-only to any registered engine (an engine-parameterised template and component). Add the node dimension (I1, OD-10). Check card budgets per node before opening an MR (I2). Give `replicas` a single owner alongside the TASK-1174 scaler (I4, OD-15). Notify tenants before an instance they route to is removed (D2).
- **Exit:**
  - on the TASK-1184 lab, a platform admin places an LM Studio and a vLLM instance on `lab-gpu-2` from the console
  - Argo syncs it and the s3fs mount works on that node (I3)
  - an over-budget placement is refused
- **Depends on:** Phase 2, plus TASK-1184's lab overlay and TASK-1174's scaler merged to deployment `main`. **This phase does not start while those branches are open.** **Gates:** deployment CI (render, capacity, autoscaling, s3fs-argv, models-mount), lab proof, dev rollout.

### Phase 5: Tenant-facing features (S5 + S6 + E1–E3 + G4)
- **Goals:** provider/model requests with a platform-admin queue (E1, OD-8). Lifecycle announcements, with alerts creating drafts that a platform admin publishes (E2, OD-13). Model-list discovery for BYO cloud vendors (E3). BYO endpoint health notices to the owning tenant only (G4).
- **Exit:** a tenant submits a request and sees its status; a VllmPoolDown alert on dev produces a draft that, once published, reaches only the affected tenants.
- **Depends on:** Phase 1 (G1 receiver) and Phase 3 (publish scope, to know who is affected). Can run alongside Phase 4. **Gates:** API e2e, UI quality gates.

### Phase 6: Close
- **Goals:** run stage ③ once over everything merged; repeat the multi-node proof on the lab; check PHI redaction end to end (the open item in the deployment docs); prepare the dev rollout and the runbook update.
- **Exit:** gates pasted here; the owner confirms closure.

| Sub-ticket | ACs | Phase |
|---|---|---|
| S1 Model store convergence | A1–A4 | 1 |
| S2 Local-path / GGUF registration and engine assignment | B1–B3 | 2 |
| S3 Publishing, metering and budget caps | C1–C3, H1–H6, G3 | 3 |
| S4a Engine registry | D3, G2, G5 | 2 |
| S4b Instance lifecycle across nodes | D1, D2, I1–I4 | 4 |
| S5 Provider requests and announcements | E1, E2, G1 (Phase 1), G4 | 1 / 5 |
| S6 BYO cloud model discovery | E3, E4 | 5 |
| S7 Agents, workflows and harness integration | J1, J6 (Phase 2); J2–J5 (Phase 3) | 0 inventory / 2 / 3 |
| Guardrail | F1, F2 | 0 (pins only) |

## Implementation Summary

### Phase 0 (2026-11-23)
Contracts C-1…C-6 frozen; finding 7 fixed — the agent primary model is gated before invocation (`6c3ecc660`).

### Phase 1 (2026-11-23, merged locally, not pushed)
| Repo | Commits | What |
|---|---|---|
| hope-v2 `dev-2.3` | merge `d7ea23b8e` (lane `5d01927f8`, migration `0927461c8`), `efa4cefb6` | `POST /api/v1/internal/alerts/alertmanager` (dedicated vault-kv token `alertmanager-webhook`, constant-time compare, `INTERNAL_ACCESS_TOKEN` refused); `PlatformAlertService` → one SYSTEM-tier inbox item per platform admin, dedupe key `alertmanager:<fingerprint>:<startsAt>` (`createIfAbsent`), `resolved` → `updateSystemData`, `info` → nothing, write failure → 503. Inbox `createSystem` accepts a SYSTEM-tier target by an ENABLED SYSTEM role assignment (platform admins have no department). Migration `20261123120000_task_1188_notification_category_platform_alert` (additive enum value; shadow-DB drift empty). `hope-models` object list/read by a tenant admin pinned 404 (characterisation, seen RED under a mutant). Seed creates the generic `llm/vllm` row DISABLED. Tag `internal-alerts` declared. |
| deployment `main` | merge `024017e` (lane `68783c9`) | `base/vllm.yaml` + `config/vllm.env` deleted and unreferenced (base, dev/orbstack overlays, eks patches, text egress); `guardrail-hf-cache` PVC dropped; `hope.ai/loads-models: "true"` on stt-worker, nlp, tts-v2, lmstudio, vllm-pool (stt via dev/staging/prod JSON6902 patch, `base/stt.yaml` untouched); `check-models-mount.py` fails a labelled or HF-env pod without the bucket mount, an emptyDir `HF_HOME`, or any object named `hope-vllm`; Alertmanager `page`/`ticket` → gateway webhook (`send_resolved`), token from Secret `alertmanager-webhook-token` (optional mount). |

**Gate evidence (stage ③):** `turbo run build lint typecheck test --filter=...[eab4759a0] --filter=!@arcaai/ui`: 31/33 tasks; failures were `api` `tags.test.ts` (undeclared tag — fixed in `efa4cefb6`, re-run `7 passed`) and `applications` `live-documentation.failed-flush-recovery.task1079.test.ts` (timing flake under load, untouched code; isolated re-run `6 passed` ×3). Five artifacts regenerated: `openapi-coverage OK`, `gen-api-portal no drift`, `vox-node-codegen no drift`. Deployment: `scripts/tests` `11 passed, 73 subtests`; dev/staging/prod/standalone/aws-dev/aws-prod renders pass `check-models-mount`, `check-s3fs-argv`, `check-config-refs`, `check-probes`, `check-envfrom-coverage`; trial merge with `origin/main` (+5) clean.

**NOT RUN:** API e2e (`task-1188-alertmanager-webhook.spec.ts`, extended `task-932-storage-cross-tenant.spec.ts`, `task-776-route-authz-matrix` 45→46 internal routes) — the shared test infra is in use by another session and needs a schema push for `PLATFORM_ALERT`; `check-secret-keys` (crashes on multi-doc input); orbstack overlay render (needs a local CA); dev-cluster proof (no push yet).

### Phase 2 (2026-11-23, merged locally except 2f, not pushed)
| Lane | Repo, merge | What |
|---|---|---|
| schema (orchestrator) | hope-v2 `2f977feca`, `c661f30bd` | `InferenceEngine` table + `ResourceType.InferenceEngine`, migration `20261123180000_task_1188_inference_engine` (shadow-DB drift empty), tenant-scope + shared-read lists |
| 2a registry | hope-v2 merge `e60ef42c6` | domain trio; `services/inference-engine/` (register creates/links the owned SYSTEM connection in one transaction, update with OCC, retire disables it; non-super-admin → 404); `IInferenceEngineRegistry` (`listRegistered`, `servingStateFor`); `admin/inference-engines` routes; B1 `engineSlug` + B2 `FORMAT_NOT_SERVED_BY_ENGINE` on every registration route; B3 pinned (tenant write on `model-registry` = 403 by the existing `assertWriteAllowed`, read 404); health hysteresis on the existing TASK-1166 sweep, threshold setting `inference.health.engineDegradedAfterFailures` (default 3); seed engines `lm-studio`, `vllm-asr`, `tts-kokoro`, `tts-indic-parler` |
| 2b eligibility | hope-v2 merge `84e919a8f` | C-5 reasons `ENGINE_NOT_REGISTERED` / `ENGINE_UNHEALTHY` at every tier (batched, ≤3 reads); `platform-task` gate on NER, harness task model, `/text-analyses`, guard model selection, harness judge; J1 resolver contract test (RED `7 failed | 10 passed` → `17 passed`); gateway NLP callers and the guardrail NLP client never send a request without a model |
| 2c console | hope-v2 merge `ee6b8c91f` | platform Register wizard self-hosted types from registered engines; read-only `/inference-engines` page; llama.cpp page gated on a registered engine |
| 2d monitoring | deployment merge `90aa6d0` (`74a9018`, `5e0ba06`, `09eb05e`) | pod label `hope.ai/engine`; Prometheus target label `hope_engine` (not `engine`, which would rename vLLM's native label to `exported_engine`); generic `EngineDown` (ticket) + promtool tests; dead `VLLMDown` rule removed; runbook section |
| 2e nlp | hope-v2 merge `1ad7ddc93` | classify/diagnosis/guard without a model → 400 `MODEL_REQUIRED` (was 503; the startup-default fallback was already gone) |
| fix | hope-v2 `6d0c09f8d` | Phase 1 regression: reset default for the retired `llm/vllm` row is disabled, matching the seed (root contract test) |
| 2f harness | — | NOT STARTED: P2-OD-6 waits for TASK-1095 |

**Gate evidence (stage ③, base `8223967ee`):** `turbo run build lint typecheck test --filter=...[8223967ee] --filter=!@arcaai/ui`: 42/43 tasks; the one failure, admin-console `connection-models-editor.limit.test.tsx` (untouched since TASK-1166), passes `7 passed` twice in isolation (load flake). Root `tests/contracts`: `1 failed | 715 passed`, the failure being `note-plan-parity` (pre-existing since TASK-1154, out of scope). `pnpm nlp:test` `1321 passed`; `pnpm guardrail:test` `1468 passed`. Five artifacts: no drift. Deployment: promtool tests SUCCESS, rule files load (10 + 77), config valid, six overlays render and pass the check scripts, `scripts/tests` `11 passed`.

**NOT RUN (pre-push gates):** API e2e incl. `task-1188-inference-engines-cross-tenant.spec.ts` (its tenant-admin case assumes `@CanManage('AiModel')` admits a tenant admin before the service's 404 — verify); admin-console runtime check of `/ai-providers/new`, `/inference-engines`, `/ai-services/llama-cpp` in both themes + axe (dev stack not running).

**Phase 2 follow-ups:**
- Built-in stt/tts models carry no connection, so the engine check reads them as not-an-engine; only models on the four engine-owned connections are covered.
- An unwired gate (DI null) still admits everything (pre-existing pattern in `openModelGate`); should fail closed.
- Harness by-slug `resolveRegistryModel` is ungated and outside the contract scan.
- Pre-summary job processor writes no usage; NER and `/text-analyses` NLP calls don't stamp locality (J6).
- nlp, guardrail and text have no connection to own, so no engine is registered for them.
- The platform console can no longer add an Ollama / llama.cpp / Custom provider until an engine of that type is registered, and the console has no engine-create screen yet (API only).
- `upsertRow`'s connection sys-event fires before the engine transaction commits.

### Phase 2 follow-ups (2026-11-23, merged locally, not pushed)
| Lane | Merge | What |
|---|---|---|
| F1 gate | `f28640b98` | Unwired eligibility gate refuses 503 `ELIGIBILITY_GATE_UNAVAILABLE` (was admit-all) in `inference-chain`, text/TTS/ASR resolvers, `platform-task-gate`, `resolveNerModelSelection`, credential resolver, routing-policy opener, and `agent-invocation.service.ts:659`; harness by-slug `resolveRegistryModel` (`consultation/harness/harness-internal.service.ts`) behind the full tenant gate (409 reason code) and in the J1 contract; `upsertRow` holds connection sys-events until the engine transaction commits. Production wiring proved against real module metadata (`internal/__tests__/eligibility-gate-wiring.task1188.test.ts`); a live boot was not possible without Postgres/Redis/Vault |
| F2 metering | `fb13a65df` | Pre-summary job writes `presummarize` + `guardrail.validate` usage through the ledger (served attempt only; ledger failure never fails the job); `/text-analyses` entities and diagnosis stamp `deployment` from the elected model |
| F3 console | `71417fdb2` | Register / edit (If-Match, 412 reload) / retire engines on `/inference-engines`; a registered ollama engine appears in the Register Provider wizard |

**Gate evidence (stage ③, base `80f372187`):** 27/27 turbo tasks green; root contracts `1 failed | 715 passed` (known `note-plan-parity`); `pnpm guardrail:test` `1468 passed`.

**Left for Phase 3 (3d metering unless noted):** summary `extractEntities` NER still stamps SELF_HOSTED (add `deploymentKind` to `NerModelSelection`); the live NER tool writes no usage (owner decision: it would bill text units per live flush); `/topic` and `/intent` locality needs nlp to forward `provider_locality`; pre-summary writes no `AiActivityRun` (H6) and the context-judge call is unmetered; `withDefaultFlip` opens its own transaction (escapes the caller's lane); dead no-resolver branches in text/TTS/ASR; console "link existing connection" takes a raw id.

**Follow-ups (carried):**
- The alert token lives twice (vault-kv for the gateway, k8s Secret for Alertmanager) and must be created and kept equal by hand until a vault-agent pattern exists for Alertmanager.
- Existing databases keep the generic `llm/vllm` row ENABLED (the seed only creates); needs a data update.
- An unscoped platform admin cannot read the SYSTEM-tier inbox yet — Phase 2 (G2) surface.
- A SUPER_ADMIN working in the SYSTEM tenant can still write an adopted `hope-models` row — not covered.
- Prometheus rules, check-script waivers and docs still name `hope-vllm` (the paging rule is guarded by `replicas > 0`, so it cannot fire) — Phase 2 cleanup.

## Change History

| Date | Change |
|---|---|
| 2026-11-22 | Drafted from the owner spec and a gap assessment of dev-2.3 + `hope-v2-deployment` (Phase 1). |
| 2026-11-23 | Phase 1 detailed plan written: facts, P1-OD-1…4, test list, test-impact map, two lanes disjoint from TASK-1184. |
| 2026-11-23 | Owner approved the Phase 1 plan and P1-OD-1…4 as recommended ("Approve as recommended"). Lanes L1 and L2 started. |
| 2026-11-23 | Phase 2 detailed plan written from three scouts: facts, P2-OD-1…6, test list, test-impact map, lanes 2a–2f. |
| 2026-11-23 | Owner approved the Phase 2 plan and P2-OD-1…6 as recommended ("Approve as recommended"). |
| 2026-11-23 | Phase 2 follow-ups F1–F3 merged locally into `dev-2.3`; stage ③ green apart from the known `note-plan-parity`. Nothing pushed. |
| 2026-11-23 | Owner approved the Phase 3 plan and P3-OD-1…7 as recommended ("Approve as recommended"). Lane 3a started. |
| 2026-11-23 | Pre-push gates run: API e2e (engine registry 403→404 fix, vllm expectation), console e2e + axe both themes (new TASK-1188 spec, OD-7/F-8 spec updates). |
| 2026-11-23 | Owner: ship the engine back-fill as a migration. Added `20261123210000_task_1188_built_in_engines_backfill` (idempotent, insert/link only), proven on a throwaway DB; the `sql/` file stays (TASK-1184 lab ran it and links it), marked superseded. Also fixed: `RegisterInferenceEngineRequest.connectionId` used `@IsUUID()` (v4/v5), which refused the seeded `87000000-…` connection ids; now `@IsUUID('loose')` with a DTO test (hub item `task-1188-engine-upgrade-backfill-and-uuid`). |
| 2026-11-23 | Phase 3 lanes 3a–3g merged locally into `dev-2.3`; stage ③ green apart from the known `note-plan-parity`; nothing pushed. See Phase 3 Implementation Summary. |
| 2026-11-23 | Lane 3a: migration `20261123200000_task_1188_publish_scope_spend_caps` — `limitedToTenants` on `AiModel` and `AiProviderConnection`, `ProviderSpendCap` table (C-4), `BillingLineKind.OVERHEAD`, `ResourceType.ProviderSpendCap`; drift diff empty. **Deviation from P3-OD-1 (fact correction):** the scout was wrong that no CPU, network or disk unit exists — TASK-959 already ships `CPU_SECOND`, `EGRESS_BYTE` / `INGRESS_BYTE` and `STORAGE_GB_DAY` (a byte-day cannot be priced in integer micros, `enums.prisma:642`). Lane 3d reuses them; no new units. Disk is therefore the tenant's storage stock (GB-day), not a per-call byte flow. |
| 2026-11-23 | Phase 3 detailed plan written from three scouts: facts, P3-OD-1…7, test list, test-impact map, lanes 3a–3g. Awaiting approval. |
| 2026-11-23 | Phase 2 lanes 2a–2e merged locally (hope-v2 `dev-2.3`, deployment `main`); 2f waits for TASK-1095. Deviations: engine health reuses the TASK-1166 sweep (no new job); only four engines seeded (nlp/guardrail/text own no connection); Prometheus label `hope_engine`. Nothing pushed. |
| 2026-11-23 | Owner deferred the Phase 1 API e2e run ("can we postpone it and keep moving to next items?"). It becomes a pre-push gate: the specs run, green, before any TASK-1188 commit is pushed to GitLab. |
| 2026-11-23 | Owner approved the unplanned `PLATFORM_ALERT` enum migration and the local merges ("Yes, add and merge"). Phase 1 merged locally into hope-v2 `dev-2.3` and deployment `main`; nothing pushed. |
| 2026-11-23 | Finding 7 fixed: the agent-path primary model now passes the tenant model gate before it is called (`admitPrimary` + `walkTextChain`). 7 new tests (RED → GREEN); stage ② green. |
| 2026-11-23 | Phase 0 closed. Residual inventory cells resolved; GPU-metering finding corrected (estimated, not absent; vLLM `decode_ms` dropped). New defect: agent-path primary model skips the eligibility gate (finding 7). Four narrow items carried into Phase 2. |
| 2026-11-23 | Contracts C-1…C-6 approved by the owner and frozen. |
| 2026-11-23 | Phase 0 started: draft contracts C-1…C-6, pin audit (one new E4 catalogue pin, RED on a mutant, then GREEN), gateway and Python call-site inventory findings, ownership overlap. |
| 2026-11-22 | OD-19 decided: invoice BYO platform-side resources as a platform-overhead line (H5 updated). All ODs closed. |
| 2026-11-22 | Owner decisions, round 2: OD-10, OD-11 and OD-13…OD-18 as recommended. OD-12 changed (internal self-hosted: GPU, CPU, disk, network; BYO self-hosted: network, disk, CPU). New BYO activity-capture requirement: H1 reworded, H3 narrowed, H5 and H6 added, OD-19 opened. |
| 2026-11-22 | Owner request: integration with agents, workflows and harness. Added ACs J1–J6, OD-16…OD-18, sub-ticket S7 and goals in Phases 0, 2 and 3. |
| 2026-11-22 | Cross-cutting review of logging/monitoring, billing and deployment (including multi-node work in flight). Added ACs G1–G5, H1–H4, I1–I4, OD-10…OD-15, and a six-phase plan with goals and exit criteria. |
| 2026-11-22 | Owner decisions recorded: OD-7 changed (lifecycle for every registered engine/service, hide unregistered; D3 added, S4 widened); OD-1…OD-6, OD-8, OD-9 as recommended. |
- 2026-11-23: **Boot fix, found by TASK-1184 (lab caveat #93).** The gateway refused to start with "1 /internal/* route(s) are reachable off a platform service-token guard: /internal/alerts/alertmanager on PlatformAlertInternalController", because `AlertmanagerWebhookTokenGuard` (a dedicated shared secret, constant-time, fail-closed) was missing from `RECOGNISED_SERVICE_TOKEN_GUARD_NAMES` (`apps/api/src/bootstrap/api-key-scope-audit.ts`). Fixed by registering it, adding the controller to the "every REAL /internal/* controller" audit test (RED: the lab's exact boot error), and updating the pinned allow-list. bootstrap + platform-alert tests 399 passed; a local boot on the test infra answers health 200. Still open for this ticket: `tests/contracts/built-in-provider-defaults.contract.test.ts` llm:vllm is red on dev-2.3 (hub item `contract-built-in-provider-defaults-vllm`).
- 2026-11-23: **CI fix, found by the TASK-1184 lab build (pipeline 1768 `python-dead-settings` failed).** Lane 3f (`5e36d9795`, atomic-fact weights read from the models bucket only) stopped reading `harness:Settings.atomic_fact_model_cache_dir` (`HARNESS_ATOMIC_FACT_MODEL_CACHE_DIR`) but left it declared. Removed the field, its two `.env.sample` entries and the `turbo.json#globalEnv` entry, and regenerated the env surface (`env:python-surface`, `env:sync`). `env:python-dead`, `env:sync:check` and `env:python-surface:check` are all OK.
