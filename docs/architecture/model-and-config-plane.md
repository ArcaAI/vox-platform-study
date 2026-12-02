# HOPE Model & Configuration Plane

How HOPE decides which model runs a task, where its provider lives, how it is authenticated, how long it stays resident, and how an admin changes that at runtime.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [configuration-storage-classification.md](./configuration-storage-classification.md) · [guardrail-model-policy.md](./guardrail-model-policy.md) · [data-and-domain-model.md](./data-and-domain-model.md#57-ai-config-plane) · owner rules in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#configuration-principles-always-apply)

Contents: [1. Layers](#1-layers-at-a-glance) · [2. Settings registry](#2-settings-registry-catalog--effective-config) · [3. Task → model selection](#3-task--model-selection-airoutingpolicy) · [4. Provider connections](#4-provider-location-credentials--ceilings-aiproviderconnection) · [5. Hyperparameters](#5-hyperparameters--concurrency) · [6. Model registry](#6-model-registry-discovery--source-resolution) · [7. Lifecycle & retention](#7-model-lifecycle--retention) · [8. ASR selection](#8-asr-selection--fallback) · [9. Adjacent surfaces](#9-adjacent-plane-surfaces) · [10. Known limitations](#10-known-limitations) · [11. Owner rulings](#11-owner-rulings-on-providers-settings-and-feature-gates)

This is the reference for how HOPE decides **which model runs a task, where its
provider lives, how it is authenticated, how long it stays resident, and how an
admin changes any of that at runtime without a redeploy**. This is the config /
model plane that sits underneath the AI services described in
[overview.md](./overview.md); the persisted models are catalogued in
[data-and-domain-model.md](./data-and-domain-model.md#57-ai-config-plane).

The plane is a **control plane in Postgres, read at request time by the gateway,
and either injected into (or polled by) the stateless Python services**. No
Python service reads Postgres directly; each either receives resolved values from
the gateway on the request path or polls a service-token-authenticated internal
endpoint for its own service-level knobs.

---

## 1. Layers at a glance

| Layer                         | Persisted in                                         | Resolved by                                         | Consumed by                                              |
| ----------------------------- | ---------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------- |
| Settings registry / catalog   | descriptor code + `GlobalSetting` (`global-kv` lane) | `EffectiveSettingsService` (registry-key addressed) | admin console (catalog), internal effective-config route |
| Task → model selection        | the Agent (agent tasks) and `AiRoutingPolicy` default rows (task defaults, non-agent tasks) | agent resolvers; `AiRoutingPolicyService.resolveDefault` | gateway proxies to guardrail / nlp / text / harness; guardrail's own SQL read |
| Provider location + auth + ceilings | `AiProviderConnection`                          | `ProviderCredentialResolver` (tenant → SYSTEM, veto, entitlement gate) | gateway inference proxies, agents ([TASK-863](../archive/TASK-863-Agent-First-Class-Entity/README.md)), workflow nodes |
| Hyperparameters               | the Agent's `parameters`; connection ceilings on `AiProviderConnection` | agent resolver / `runtimeProfiles` on the effective-config pull | Python services (pool limits), agents |
| Model registry + discovery    | `AiModel` (+ live server enumeration)                | `AiModelDiscoveryService` (merge view)              | admin registration, agent / routing-policy references    |
| Model source resolution       | `AiModel.sourceUri` / `localPath`                    | each service's `resolve_model_dir`                  | stt, guardrail, nlp, harness                             |
| Model lifecycle / retention   | `global-kv` settings keys                            | internal effective-config route                     | in-process model caches (all services)                   |
| ASR selection / fallback      | the `Agent` (`task=SPEECH_TO_TEXT`) + `AgentModelFallback` chain | `AgentAssignment` (department → tenant) / `AsrAgentResolverService` → `ResolvedAsrSpec` | apps/stt (session-create, batch dispatch) |
| External identity             | `TenantIdentityProvider` (+ federation)              | `idp-resolver`                                      | auth (OIDC login)                                        |
| External tools                | `McpServer`                                          | harness at call time                                | harness MCP transport                                    |

Every model row follows the standard field template (uuid v7 id, `_version` OCC,
`tenantId`, soft-delete `resourceStatus`, audit columns) unless it is explicitly
telemetry (see [data model §5.10](./data-and-domain-model.md#510-agentic-telemetry--evaluation)).
The reserved SYSTEM tenant `00000000-0000-0000-0000-000000000000` owns every
platform-default row.

---

## 2. Settings registry, catalog & effective config

The **settings registry** is a single queryable catalog assembled from
descriptor arrays that feature modules contribute
(`packages/applications/src/services/settings-registry/registry.ts` →
`HOPE_SETTINGS_REGISTRY`). Descriptor groups are one file per family under
`settings-registry/descriptors/` — platform storage, entitlements and metering,
STT / TTS / NLP service-runtime knobs, batch transcription, guardrail and harness
judge tuning, agentic context / eval / few-shot, consultation gates and realtime,
platform-ops (rate limiting, audit retention, agent-trajectory retention),
security policy, feature availability. Model SELECTION is not a setting — it resolves through
the Agent or `AiRoutingPolicyService.resolveDefault` (§3). Registering a key at its current runtime default changes
no behaviour — it only makes the key **catalogable and admin-addressable**.

Each descriptor carries a `tier`, a `sensitivity` (`secret` keys are never
resolvable through a read surface), and scope rules (`globalOnly` keys are
system-scoped, never tenant-set).

### Resolution — first-set-wins cascade

`walkCascade` (`settings-registry/scope-cascade.ts`) is the dependency-free
primitive: walk the caller-ordered tiers deepest → shallowest and return the
**first tier that supplies a set value**, else the code default. `false` / `0` /
`""` count as _set_; only `null` / `undefined` mean "inherit". Tier ordering and
max-scope filtering are the caller's responsibility.

`EffectiveSettingsService` (`settings-registry/effective-settings.service.ts`) is
the registry-key-addressed read facade — "what is the effective value of key `K`
for this context, and which tier set it?". It delegates to the existing per-tier
resolvers (the `global-kv` lane via the tenant-settings / `AppSettingsService`
resolvers, the `db-config` lane per key family — e.g. platform storage) rather than
re-implementing data access, and **refuses `secret`-sensitivity keys** so a
secret value can never leak through a config read. It returns the value plus the
`sourceScope` that supplied it (audit/debug trace).

### Serving config to the Python services

Service-level knobs (not per-request model selection) are pulled by each Python
service over an internal, service-token-authenticated route:

```
GET /api/v1/internal/effective-config?service=<name>
```

`effective-config.controller.ts` (guarded by `InternalServiceTokenGuard`, `@Public()`
so the boot-time route-permission audit passes, excluded from public Swagger).
`<name>` is one of the Python services (including `vllm`); an unknown
service is a 400. If the control plane is unreachable a service keeps its own
env/bootstrap value — **a degraded control plane never changes behaviour**.

The admin console reads/writes the catalog through the gateway's
`settings-catalog` module (catalog endpoint + registry-write controller with the
standard `_version` / `If-Match` OCC path).

---

## 3. Task → model selection (`AiRoutingPolicy`)

**Inference order for every task** (owner rule, [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#tenant-self-hosted-providers-and-the-inference-order-owner-decision-2026-11-04-task-1150)): the selected model and provider, the agent's own `AgentModelFallback` chain, the tenant task default, then the platform task default, each with its retries. The last two tiers change only model and provider and keep the tenant's agent prompt. `autoSwitch` off on a tenant-funded primary, or a vetoed task election, stops the chain.

The agent is the selector for agent tasks (text generation, ASR, TTS); it is resolved by `AgentAssignment` (department → tenant → `AGENT_NOT_ASSIGNED`; SYSTEM is never read for content). A **task default** is the elected `AiRoutingPolicy` row (`isDefault = true`, at most one per selection — a DB partial unique index), binding a catalogue model (`modelId` FK) and optionally a provider connection (`providerConnectionId` FK).

`AI_TASK_KEYS` ([`constants.ts`](../../packages/applications/src/services/ai-routing-policy/constants.ts)) holds the `guardrail.*`, `nlp.*`, `harness.judge` and `vlm.extract` keys, plus `text.generation`, `stt.transcribe` and `tts.synthesize` — the task defaults a failed agent model falls to (not selectors). Read the constant for the full list.

`AiRoutingPolicyService.resolveDefault(tenantId, taskKey)` ([`ai-routing-policy.service.ts`](../../packages/applications/src/services/ai-routing-policy/ai-routing-policy.service.ts)) is **tenant elected row → SYSTEM elected row → null**, widening only on absence; `getEffective` is the richer read for the router (match predicate, funded and gated fallback chain).

`apps/guardrail` — the one Python service with a sanctioned direct SQL read — selects `AiRoutingPolicy ⋈ AiModel` by `modelId` (tenant → SYSTEM, a disabled tenant row is a veto, fail-closed) and takes its judge tuning from the winning row's `configJson`. Guard-model policy: [guardrail-model-policy.md](./guardrail-model-policy.md).

**Governance:** `nlp.*`, `harness.*` and `guardrail.*` are platform-only (`SUPER_ADMIN_ONLY_TASK_PREFIXES`): writes are super-admin-only and the runtime read pins to SYSTEM, so a tenant row for one of them never wins and never vetoes. The SYSTEM election is edited from the model registry's platform-default action (`PATCH admin/ai-models/:id/platform-default`) and `admin/providers/:service/platform-defaults`.

---

## 4. Provider location, credentials & ceilings (`AiProviderConnection`)

`AiProviderConnection` records where a serving provider lives, how to authenticate to it and how hard it may be driven. Identity is **`(tenantId, service, slug)`**; at most one row per `(tenant, service, provider)` is the DEFAULT (`defaultForProvider`). `service` is one of `PROVIDER_SERVICES` ([`ai-provider-connection/constants.ts`](../../packages/applications/src/services/ai-provider-connection/constants.ts)); `provider` is capability-scoped (`azure` is Azure OpenAI under `llm`, Azure Speech under `stt`). Location columns: `baseUrl`, `region`, `apiVersion`, `deploymentName`, plus a validated `extraJson`. Ceilings: `maxConcurrent`, `rpmLimit`, `tpmLimit`, `timeoutS` (nullable; a positive integer is a hard cap). The SYSTEM `llm` rows' ceilings are served to `apps/text` as `runtimeProfiles` on the effective-config pull.

**Credentials (tenant-secret class):** `encryptedApiKey` is Vault-Transit ciphertext; plaintext is never stored and no read DTO returns it (`hasKey` only); `keyVersion` tracks the Transit key generation.

**Three states, read on the DEFAULT connection:** absent = no opinion, the platform default may serve (a cloud platform default still needs `featurePlatformDefaultCredential`); enabled + keyed = the tenant's own credential wins; **disabled = a VETO** that blocks the platform key too. A named sibling connection is reached only by a model that names it (`AiModel.sourceConnectionId`) and vetoes nothing.

**Who may hold a row:** a TENANT may hold cloud-vendor connections (`CLOUD_BYO_PROVIDERS`) and its own `openai-compatible` endpoints for `llm`, `stt` and `tts` (`TENANT_SELF_HOST_PROVIDERS`; `mayTenantHold` asks "either"). A tenant endpoint is public HTTPS, checked on save and at call time, treated as `local` (raw PHI, no pseudonymization), and never receives platform credentials or headers. Platform engine endpoints are SYSTEM-only (403, a privilege boundary); the SYSTEM tier keeps one row per cloud provider and may hold several slug-addressed self-hosted rows.

**The resolver — `ProviderCredentialResolver`** (exported from `@arcaai/applications`) returns the override, the `fundingTier` and the connection id, or null; it throws `ProviderVetoedException` (409) on a disabled tenant row and `QuotaExceededException` when the entitlement gate suppresses a cloud provider's SYSTEM tier. `fundingTier` is derived from the row that supplied the credential and is what the usage ledger stamps `BYOK` vs `CLOUD` from.

**Surface:** `admin/providers/:service` and `admin/providers/:service/:slug` (CRUD with `If-Match`, plus `test`, `discover`, `models`, `suspend` / `restore` / `reset` and `actions`); console screen `/ai-providers`. Per-route auth: [api-controller-inventory.md](./api-controller-inventory.md#controllers) (`ProviderConnectionController`, `ProviderGovernanceController`).

---

## 5. Hyperparameters & concurrency

- Connection-level ceilings (`maxConcurrent`, `rpmLimit`, `tpmLimit`, `timeoutS`) live on `AiProviderConnection` (§4), per tier.
- Generation hyperparameters and engine ride-alongs (`temperature`, `topP`, `maxTokens`, `contextLength`, `keepAliveSeconds`, `extraJson`) are the Agent's `parameters`.
- TEXT-side generation floors stay in the settings registry (`text-generation.descriptors.ts`).

---

## 6. Model registry, discovery & source resolution

### 6.1 Registry (`AiModel`) — one catalogue, SYSTEM-owned (TASK-860)

`AiModel` (`packages/database/src/prisma/db_main/ai-model.prisma`) is the
platform catalogue of the shared model bucket. Since [TASK-860](../archive/TASK-860-Model-Registry-Platform-Catalogue/README.md) its rows live
**only in the SYSTEM tenant**: `AiModelService` pins `tenantId = SYSTEM` on
every write, refuses a non-platform-admin caller with `403` (a privilege
boundary, not the 404-over-403 cross-tenant posture), and writes through the
unscoped base-client lane so a super admin's elevated working tenant never
rewrites the row. Tenants READ the catalogue through the tenant-scope
extension's shared-read widening; the per-tenant clones the seed used to
materialise are gone (soft-deleted by the TASK-860 migration + seed sweep).

Rows are organised the way the Hugging Face Hub is:

| Facet | Column | Notes |
|---|---|---|
| task (`pipeline_tag`) | `taskType` (enum) | the DTO derives the kebab-case `pipelineTag` from `MODEL_TASK_TYPE_TO_PIPELINE_TAG`; the HOPE extensions `GUARDRAIL` / `SPEAKER_*` map onto the nearest Hub tag |
| serving library (`library_name`) | `libraryName` | the loader is selected by this, from the closed `AI_MODEL_LIBRARIES` vocabulary (`packages/applications/src/services/ai-model/constants.ts`, mirrored by the seed's `shared.ts`, parity-pinned by `tests/contracts/ai-model-providers.contract.test.ts`) |
| owning workload | `servedBy` | `stt` · `nlp` · `tts` · `lmstudio` · `text` · … — cloud rows are governed by the gateway and executed by the owning service |
| deployment | `deploymentKind` + `wireModelId` | `CLOUD` rows carry the vendor wire id and are `NOT_APPLICABLE` for availability |
| card metadata | `license`, `gated`, `baseModel`, `languages`, `hfRevision` | mirrored from the Hub |
| bucket identity | `bucketPrefix`, `primaryObject`, `manifestDigest` | written by the publisher; `localPath` is **derived** (`/mnt/models-bucket/` + prefix [+ primary object]) and never typed |
| measured availability | `availability`, `availabilityCheckedAt`, `availabilityDetail` | written by the inventory job and the publisher only |
| platform default | derived, not stored | the API field is derived from the SYSTEM `AiRoutingPolicy` default rows; `PATCH admin/ai-models/:id/platform-default` moves that election |

Models are referenced **by slug** only by workflow-node config (`core.classify`);
`AiRoutingPolicy.modelId` and the Agent's model binding are FK references.
The seeded catalogue is [`seed/06-ai-models.ts`](../../packages/database/src/prisma/db_main/seed/06-ai-models.ts); retired slugs are listed in `RETIRED_AI_MODEL_SLUGS`. `AiModel.limitedToPlans` bounds which tenant plans may bind or be served a built-in model (empty = every plan).

### 6.2 One publisher, one inventory

**Publisher.** `POST admin/ai-models/:id/download` (path kept for the frozen
contract; the action is *publish to bucket*) enqueues `DownloadAiModel`. The
processor fetches the weights from `sourceUri` (Hub or `s3://`, with the SYSTEM
`model-registry/huggingface` token for gated/private repos), content-addresses
them, and publishes them under the layout `infrastructure/docker/minio/README.md`
§5 prescribes — flat `<slug>/<version>/` for GGUF / CT2 / ONNX / pth, a verbatim
HF cache `hf/hub/models--<org>--<repo>/{refs/main, snapshots/<sha>/}` for the
transformers family (no symlinks — s3fs cannot follow them). It writes
`bucketPrefix` / `primaryObject` / `manifestDigest` / `hfRevision`, the derived
`localPath` and `availability = AVAILABLE` back; `sourceUri` keeps the Hub
identity. The deployment repo's `hope-models-publish.yaml` is to become a
bootstrap wrapper over this code path (cross-repo follow-up).

**Inventory.** `ModelInventoryService` (`POST admin/ai-models/inventory`, and
hourly when `modelRegistry.inventory.enabled` is on) lists the bucket once,
verifies every row's `bucketPrefix` + `manifestDigest` + manifest objects, stamps
`AVAILABLE` / `MISSING` / `PARTIAL` / `NOT_APPLICABLE`, and lists the
manifest-bearing prefixes no row references ("In bucket, not registered →
Register", which creates the row with its `bucketPrefix`). Availability is a
FACT about the bucket, so an admin edit never sets it.

### 6.3 Discovery hub — read-only

`AiModelDiscoveryService` / `AiModelDiscoveryController` still produce the
**merge view** of registry rows against models enumerated live from
server-managed providers (`DISCOVERABLE_AI_MODEL_PROVIDERS = ['ollama',
'lm-studio', 'vllm', 'llama-cpp']`), tagged `registered` / `discovered` /
`registered-missing-on-server` with the engine's load state. Since TASK-860 it
is **read-only**: `POST admin/ai-models/discovery/register` answers `410 Gone`. Registration happens from the catalogue —
`POST admin/ai-models`, optionally with an inventory-reported `bucketPrefix`.

### 6.4 Source resolution

`AiModel.sourceUri` follows a scheme grammar honoured by every service's
`resolve_model_dir` (stt, nlp, tts, harness — `tests/contracts/source-resolver-parity.contract.test.ts`
keeps the four copies in step):

| Scheme                                   | Behaviour                                                               |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `hf:<org>/<repo>` or bare `<org>/<repo>` | HuggingFace Hub snapshot; honours `HF_HUB_OFFLINE` (cache read before any raise) |
| `file:///abs/path`                       | verified in place, never copied                                         |
| `s3://bucket/prefix`                     | downloaded once into the service cache, single-flight + SHA256-verified |

Anything else is a hard `ModelSourceError` — never a silent fallback
(`azure-blob://` is deferred). The derived `localPath` keeps the **highest
precedence**, ahead of scheme dispatch, and may name a FILE (the primary object
of a whisper.cpp / llama.cpp row) or a directory — every resolver checks
`exists()`, not `is_dir()`. A set-but-missing path falls through to scheme
dispatch with a warning. `checksum` (SHA256) is verified for single-file
artifacts after download and on first use of a pre-existing cache entry.

Loader coverage per library (TASK-860 §3.5): `deepfilternet3` fails closed
when the package is absent (`ModelLoadError`, never a silent no-op);
Nemotron/Parakeet transducer checkpoints load through transformers
`AutoModelForRNNT` behind a version gate (`RNNT_MIN_TRANSFORMERS`); Kokoro loads
`KModel(config, model)` + voice `.pt` paths from `TTS_KOKORO_MODEL_PATH` (the
published prefix) instead of `HF_HOME`; Indic Parler ships as the tts
`[indic-parler]` image variant; SpeechBrain treats a local source as its own
`savedir`.

---

## 7. Model lifecycle & retention

Every in-process model is loaded **on first request** and released after an
**idle TTL** (default **600 s**, clamped to `[60 s, 3600 s]`). Models in active
use are _pinned_ and never evicted. Retention is set from the admin console
(settings registry), served over the internal effective-config route, and
applied within one refresh window (~60 s).

Keys are `globalOnly`, `tier: global-kv`, system-scoped:

| Key                             | Default                                         | Meaning                                           |
| ------------------------------- | ----------------------------------------------- | ------------------------------------------------- |
| `<svc>.modelCache.ttlSeconds`   | 600                                             | idle TTL before eviction (clamped `[60, 3600]`)   |
| `<svc>.modelCache.maxModels`    | stt 5 · nlp 3 · guardrail 2 · harness 1 · tts 2 | max resident models (LRU beyond it)               |
| `<svc>.modelCache.vramBudgetMb` | 0 (unset)                                       | optional VRAM bound (NVML hosts only)             |
| `stt.modelCache.maxMemoryMb`    | 10000                                           | stt only — MB-estimate budget                     |
| `text.modelCache.ttlSeconds`     | 600                                             | not a cache — forwarded to server-managed engines |

`<svc>` ∈ `stt`, `nlp`, `guardrail`, `harness`, `tts`; defaults are transcribed from each service's own fallback in [`service-runtime.descriptors.ts`](../../packages/applications/src/services/settings-registry/descriptors/service-runtime.descriptors.ts), which wins over this table. The operator runbook is
[operations/inference/model-retention.md](../operations/inference/model-retention.md).

---

## 8. ASR selection / fallback

ASR selection and fallback are content, not configuration. A published `SPEECH_TO_TEXT` `Agent` carries its own `AgentModelFallback` chain; `AgentAssignment` resolves department → tenant like every other agent task; `AsrAgentResolverService` resolves the winning agent into a `ResolvedAsrSpec` (ASR / VAD / denoise / diarization models, decoding parameters, fallback chain) that the gateway hands `apps/stt` at session create and batch dispatch. The client-facing selector is `agentSlug` alone — omitted, the assignment cascade picks one, echoed back as `agentSource` (`'explicit' | 'workflow' | 'department' | 'tenant'`). There is no ASR pipeline template table; the former `AsrPipeline`, `AsrPipelineVersion` and `TenantSttConfig` tables were dropped by migration `20260925043212_task_1006_drop_asr_pipeline_and_stt_config`.

---

## 9. Adjacent plane surfaces

- **Per-tenant TTS**: there is no per-tenant TTS spec row. The gateway resolves the tenant's TEXT_TO_SPEECH `Agent` per
  request and pushes a `ResolvedTtsSpec` to the stateless tts service; BYO
  provider keys live on `AiProviderConnection(service='tts')` with every other
  vendor credential.
- **Registry resolve for the durable lane**: the harness
  interpreter's `core.classify` node does not read Postgres. It resolves a catalogue model by
  slug over `GET /api/v1/internal/harness/models/resolve?tenantId&slug[&taskType]`
  (`HarnessServiceTokenGuard`), which applies the same visibility rule as the tenant catalogue —
  the tenant's own BYO row first, the SYSTEM row on absence — and answers 404 for a foreign,
  unknown or disabled slug. The response carries `taskType`, `sourceUri`, `servedBy` and
  `provider`, which is what the node then dispatches on (`TOKEN_CLASSIFICATION` → nlp
  `/classify/tokens`, `TEXT_CLASSIFICATION` → `/classify/text`).
- **External identity** (`TenantIdentityProvider` + `FederatedIdentity` +
  `TenantIdentityProviderDomain`): per-tenant OIDC federation (v1); client
  secret + directory credentials are Vault-Transit refs. Home-realm discovery
  routes a verified email domain to exactly one provider. The `idp-resolver`
  service backs OIDC login. SAML lands on the same table via a follow-up ticket.
- **External tools** (`McpServer`): super-admin-managed registry of MCP tool
  servers the harness may call. SYSTEM-only rows + SYSTEM-shared read; **no
  secret material in the DB** (`authRef` is a Vault path only, resolved at call
  time). `phiBoundary` defaults to `"external"` so an unmarked server is treated
  as cloud egress and the harness PHI-egress guard screens outbound tool args
  fail-closed. `enabled` is a per-server kill-switch; the whole feature is
  additionally gated off by `HarnessPolicy.mcpToolsEnabled` (default off). All
  tools are read-only.

---

## 10. Known limitations

- **Embedding diarization is the only backend.** `audioFrontEnd.diarization.backend` accepts `embedding` alone; a stored agent version whose enabled stage names anything else is refused with 409 `ASR_AGENT_DIARIZATION_BACKEND_UNSUPPORTED` (see [overview §3.5](./overview.md#35-speaker-diarization--voice-profile-enrollment)).
- **The ECAPA-TDNN (192-dim) speaker-embedding cutover is not applied.** Voice profiles run on the 256-dim default embedding model; the cutover is a config + `vector(192)` migration + re-enroll step.

---

## 11. Owner rulings on providers, settings and feature gates

Standing owner statements that decide visibility and authorisation across the providers, settings and feature screens. They are dated; a later row overrides an earlier one. The inference order and the configuration-versus-content rule are in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md); guard-model selection is in [guardrail-model-policy.md](./guardrail-model-policy.md).

| Date | Ruling | Where it shows |
|---|---|---|
| 2026-08-24, 2026-09-05 | Built-in inference services (LM Studio, Ollama, vLLM, llama.cpp, transformers with Hugging Face, the S3/MinIO weight store) are platform-managed and super-admin only; tenants never see or control them. Cloud BYO providers are per tenant and affect only that tenant. SYSTEM rows are the shared default and fallback | provider screens, [§4](#4-provider-location-credentials--ceilings-aiproviderconnection) |
| 2026-09-09 | The AI providers screen has no "Platform default / tenant" toggle: the shell's working tenant decides scope (none plus an elevated role means SYSTEM; a tenant admin means their own tenant) | `apps/admin-console` provider screens |
| 2026-09-09 | Settings are for platform admins; platform (system-only) keys are never shown to tenant admins; the bootstrap, credential and data-plane tiers are locked for everyone | settings registry ([configuration-storage-classification.md](./configuration-storage-classification.md)) |
| 2026-09-09 | Feature flags are consolidated into one per-tenant availability matrix with reset-to-SYSTEM-default | `FEATURE_AVAILABILITY_SETTINGS` |
| 2026-09-10 | Only a platform admin manages which features are enabled for each tenant. `FEATURE_AVAILABILITY_SETTINGS` encodes it as two fields answering different questions: `globalOnly: true` (who may write; a literal in the mapper, so no entry can opt out) and `maxScope: 'tenant'` (where the row lives). Enforced at the settings-registry write lane (403 for a non-super-admin) and by `assertPlatformMatrixAccess()` on both halves of the feature matrix (`feature-availability.service.ts`). A new per-tenant capability gate needs no bespoke guard: put it in that family and take the defaults | [`feature-availability.descriptors.ts`](../../packages/applications/src/services/settings-registry/descriptors/feature-availability.descriptors.ts) |
| 2026-09-09 | Realtime scribe: the workflow names every agent (no dropdowns), the default language is empty (code-switch), DNA redaction runs at finalise, and seeds use prompt templates v3 | consultation seeds |
| 2026-11-04, amended 2026-11-05 | Tenant admins may bring their own self-hosted OpenAI-compatible endpoints as well as cloud keys (provider types Self-hosted and Cloud; LLM, STT and TTS on day 1). A tenant may save any custom endpoint as self-hosted, including a known cloud vendor host, after acknowledging that exact host; the row stays `local`, so that vendor receives raw PHI | [`TASK-1150`](../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md) |
| 2026-11-08 (design) | One Providers list and detail page; Ollama, LM Studio, HOPE vLLM, HOPE llama.cpp, Custom (OpenAI-compatible) and the cloud vendors are provider types, and the platform may register any as built-in (D-1). A platform admin has full control over tenant endpoints (view, suspend, edit, delete) with a reason, audit and tenant notification (D-2). Registered models are built-in for all tenants, optionally limited to plans, and a tenant may switch one off (D-3) | [`TASK-1166`](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) |
| 2026-11-10 | The inference order stays four tiers. A tenant-wide "Follow platform defaults" switch, on by default, with a per-task override (`inference.platformDefaults.follow*`, `global-kv`, tenant-writable) drops only the platform tier. The tenant's choice (that switch, and an agent's fallback Off) wins even on platform-funded models, so `effectiveAutoSwitch` is the agent's own toggle on any primary and the earlier funding exception is gone. When the platform tier is dropped, the spec says `fallback.platformDefaultsOff` and a call that needs it answers 503 `PLATFORM_DEFAULTS_OFF` | [`TASK-1168`](../archive/TASK-1168-Platform-Defaults-Switch-And-HOPE-Services/README.md), `text-agent-resolver.service.ts` |
| 2026-11-10 | HOPE's own services (STT and worker, NLP, guardrail, TTS) are a platform-only "HOPE services" group under Providers, Built-in; tenant providers are called "Your providers"; platform credentials is its own Platform Ops page; the Instructions tab on Agentic policy is never gated (OD-14) | admin console navigation |

The `autoSwitch` switch lives on the agent (`parameters.fallback.autoSwitch`, on by default), not on a task or tenant. With it off, the resolver skips the task defaults and the runtime reads `fallback.autoSwitch` verbatim, so the agent's own fallback models do not run either: in UI copy say "only the agent's own model runs".
