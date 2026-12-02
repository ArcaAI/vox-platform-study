# Traceability — AI Models & Providers (the model plane)

The platform's AI model plane: the model registry, model discovery + lifecycle/retention,
non-agent task → model selection (`AiRoutingPolicy`), the AI-inference gateway,
tenant BYO cloud-provider connections, and the agent-trajectory observability that the
AI-operations console screens read. (Agent tasks — text generation, ASR, TTS — select
through the tenant's `Agent`, not through this plane.) Migrates legacy matrix rows **26** (the `AiModel`
registry part — the ASR-pipeline part stays in the transcription domain), **38**, and
**39**, and fills the P1 gaps the legacy matrix omitted (runtime profiles, inference
gateway, task defaults, discovery/lifecycle/retention).

Last verified: 2026-11-30 against hope-v2@9454ba28f

Contents: [Capabilities](#capabilities) · [Honest notes / gaps](#honest-notes--gaps)

Route paths are relative to the global prefix `/api/v1`. Test shorthand is defined in
[`index.md`](./index.md#test-location-shorthand). `—` means verified-absent.

The registry is a SUPER_ADMIN plane (guards pinned to `manage:all`, not the tenant-scoped
`manage:AiModel`); super admins manage per-tenant clones of the SYSTEM catalog through the
working-tenant context, with exact-tenant scoping enforced in the Prisma `tenant-scope`
extension.

## Capabilities

### M1 — AI model registry (catalog) — legacy row 26 (AiModel part)

| Field | Value |
|---|---|
| App / service | `apps/api` (the gateway resolves models and hands `apps/stt` a `ResolvedAsrSpec`; stt reads no database) |
| Key modules | `apps/api/src/modules/ai-model` (`ai-model-admin.controller.ts`); `packages/applications/src/services/ai-model` (`AiModelService`) |
| Prisma models | `AiModel` (`db_main/stt.prisma`) |
| Key API endpoints | `@Controller('admin/ai-models')` (`@Authorize(['manage','all'])`, via `@ApiEndpoint`): `POST /admin/ai-models`, `GET /admin/ai-models` (all-status, exact tenant), `GET /admin/ai-models/list` (paginated), `GET /admin/ai-models/:id`, `GET /admin/ai-models/slug/:slug`, `PATCH /admin/ai-models/:id` (`@RequiresIfMatch()` OCC — 412 drift / 428 missing), `DELETE /admin/ai-models/:id` |
| Console | `apps/admin-console` feature `ai-models` (`ai-models-screen`); route `/ai-models` (tier 10–19, global) |
| Tests | unit(api): `ai-model/__tests__/ai-model-admin.controller.test.ts`; unit(app): `ai-model/__tests__/aiModel.service.test.ts`; unit(console): `ai-models/components/__tests__/ai-models-screen.task1023.test.tsx`, `ai-models/api/__tests__/ai-models-api.test.ts` |

### M2 — Model discovery & registration — NEW

| Field | Value |
|---|---|
| App / service | `apps/api` (discovery probes upstream provider hosts via `HttpService`, URLs from `IConfigService`) |
| Key modules | `apps/api/src/modules/ai-model` (`ai-model-discovery.controller.ts`, `ai-model-discovery.service.ts`) |
| Prisma models | `AiModel` (a discovered model is registered as an `AiModel` row) |
| Key API endpoints | `@Controller('admin/ai-models')`: `GET /admin/ai-models/discovery` (probe available models); `POST /admin/ai-models/discovery/register` answers **410** ([TASK-860](../archive/TASK-860-Model-Registry-Platform-Catalogue/README.md)). Registering from a provider's discovered list is `POST /admin/ai-models/register-from-provider` ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md), M8), fed by `GET /admin/providers/:service/:slug/discover` |
| Console | `apps/admin-console` feature `ai-models` discovery drawer (`discovery-drawer`) under route `/ai-models` (tier 10–19, global) |
| Tests | unit(api): `ai-model/__tests__/ai-model-discovery.controller.test.ts`; unit(console): `ai-models/components/__tests__/discovery-drawer.test.tsx`; e2e: `ai-model-discovery.spec.ts` |

### M3 — Non-agent task → model selection (`AiRoutingPolicy`) — replaces `AiTaskDefault`

"Which model runs which NON-agent task" (`guardrail.*`, `nlp.*`, `harness.judge`, `vlm.extract` —
`AI_TASK_KEYS`). The elected (`isDefault`) row per `(tenant, taskKey)` binds a catalogue model by FK;
`AiRoutingPolicyService.resolveDefault` resolves tenant → SYSTEM on absence. Text generation, ASR and TTS
are selected through the tenant's assigned `Agent` ([TASK-861](../archive/TASK-861-Audio-Pipeline-Retirement/README.md)/876/879); since [TASK-1150](../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md) their TASK DEFAULTS
(`text.generation`, `stt.transcribe`, `tts.synthesize`) are tiers 3 and 4 of the inference order, and since
[TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) (OD-5) each tier contributes up to 3 enabled rows by `priority` (`agent/inference-chain.ts`). OD-7:
`PATCH /admin/ai-models/:id/platform-default` writes the SYSTEM routing row. `AiTaskDefault`
was absorbed by [TASK-862](../archive/TASK-862-Ai-Provider-Consolidation/README.md), its table dropped by the [TASK-870](../archive/TASK-870-Configuration-Governance-Program/README.md) wave-3a migration and its service + controller
deleted by [TASK-881](../archive/TASK-881-Models-Family-Retirement/README.md).

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/ai-routing-policy` (`ai-routing-policy-admin.controller.ts`); `packages/applications/src/services/ai-routing-policy` (`ai-routing-policy.service.ts` — `resolveDefault`, `getEffective`; `constants.ts` — `AI_TASK_KEYS`, `SUPER_ADMIN_ONLY_TASK_PREFIXES`) |
| Prisma models | `AiRoutingPolicy` (`db_main/ai-routing-policy.prisma`) |
| Key API endpoints | `@Controller('admin/routing-policies')`: `GET`/`POST /admin/routing-policies`, `GET`/`PATCH`/`DELETE /admin/routing-policies/:id` (`PATCH` under `If-Match`), `POST …/:id/activate`, `POST …/:id/default` (elect; `If-Match`), `POST …/:id/promote`, `GET …/effective`, `GET …/export`, `POST …/import`. Every write is SUPER_ADMIN-only (imperative `assertSuperAdmin`, rule 05 `AUTH-NOTE`); `nlp.*` / `harness.*` / `guardrail.*` also pin the runtime read to SYSTEM |
| Console | `apps/admin-console` feature `task-defaults` (route `/task-defaults`, [TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md)): the platform view edits SYSTEM defaults per task with ordered fallbacks and the retry panel; the tenant view shows its own default over the inherited platform default and the full 4-step order |
| Tests | unit(app): `ai-routing-policy/__tests__/{ai-routing-policy.service,ai-routing-policy.resolve-default,task-key-vocabulary,routing-gates,ai-task-kind}.test.ts`; unit(api): `ai-routing-policy/__tests__/ai-routing-policy-admin.controller.test.ts`; e2e: `task-779-policy-boundaries.spec.ts` |

### M5 — AI inference gateway (internal) — NEW

The `text-analyses` / `safety-checks` surface that fronts NLP + guardrail, resolving the model for
each call from the `nlp.*` / `guardrail.*` `AiRoutingPolicy` elections (SYSTEM tier).

| Field | Value |
|---|---|
| App / service | `apps/api` → `apps/guardrail` (`GUARDRAIL_URL`) + `apps/nlp` (`NLP_URL`), URLs from `IConfigService` |
| Key modules | `apps/api/src/modules/ai-inference` (`ai-inference.controller.ts`, `safety-check.controller.ts`, `ai-inference.client.ts`, `dto/`) |
| Prisma models | — (proxy; resolves the model through `AiRoutingPolicyService.resolveDefault`) |
| Key API endpoints | `@Controller('text-analyses')`: `POST /text-analyses/entities`, `/diagnosis`, `/topic`, `/intent`; `@Controller('safety-checks')`: `POST /safety-checks` |
| Tests | unit(api): `ai-inference/__tests__/{ai-inference.controller,ai-inference.client,ai-inference.dto,ai-inference-model-path.controller,ai-inference.usage.task957}.test.ts`; e2e: `ai-inference-proxy.spec.ts` |

### M6 — Tenant BYO cloud-provider connections — legacy row 38

| Field | Value |
|---|---|
| App / service | `apps/api` + `apps/text` (overrides injected into generation) |
| Key modules | `apps/api/src/modules/ai-provider-connection` (`ai-provider-connection.controller.ts`); `packages/applications/src/services/ai-provider-connection` (`resolveConnection`, `resolveTenantCloudOverrides`); `apps/api/src/modules/streaming` `TextProxyController.applyTenantProviderOverrides` |
| Prisma models | `AiProviderConnection` (`db_main/ai-provider-connection.prisma`) |
| Key API endpoints | `@Controller('admin/providers')` ([TASK-958](../archive/TASK-958-Multiple-Provider-Connections/README.md): a tenant may hold several connections per provider — one DEFAULT plus named siblings addressed by `slug`): `GET /admin/providers/:service`, `GET`/`PUT`/`DELETE /admin/providers/:service/:slug` (`PUT` under `@RequiresIfMatch()` OCC; `apiKey` write-only, no reveal route), `PUT …/:slug/models`, `POST …/:slug/reset`, `POST …/:slug/test`, `GET /admin/providers/:service/platform-defaults`. The resolved tenant credential is injected onto TEXT `POST /api/v1/generate` as `provider_overrides` by the gateway — a caller never supplies it |
| Console | `apps/admin-console` feature `ai-providers` (`/ai-providers`, shared tier 20–29: provider-connection cards, platform-defaults panel, "used by" panel) — legacy row 39 |
| Tests | unit(app): `ai-provider-connection/__tests__/{ai-provider-connection.service,ai-provider-connection.tenant-lane}.test.ts`; unit(api): `streaming/__tests__/text-proxy-tenant-byo.controller.test.ts`; e2e: `ai-provider-connections-cross-tenant.spec.ts` |

### M7 — Agent-trajectory observability & AI operations — NEW

Read side that the global AI-operations console screens consume; agent generation runs +
per-step trajectory, with retention.

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/agent-trajectory` (`agent-trajectory.controller.ts`); `packages/applications/src/services/agent-trajectory`, `packages/applications/src/services/agent-trajectory-retention`. `AgentTrajectory` and `McpServer` are dedicated RBAC subjects (see legacy row 34d) |
| Prisma models | `AgentTrajectoryStep` (`db_main/agent-trajectory.prisma`) |
| Key API endpoints | `@Controller('admin/agent-trajectory')` (read-only subject): `GET /admin/agent-trajectory/metrics/generation`, `GET /admin/agent-trajectory/sessions`, `GET /admin/agent-trajectory/sessions/:sessionId/steps` |
| Console | `apps/admin-console` features `ai-operations-runs` (route `/ai-operations/runs`) + `ai-operations-metrics` (route `/ai-operations/metrics`), tier 10–19 global. These are the "super-admin-only screen over per-tenant data" pattern: `(global)` tier + `WorkingTenantGate` (see rule 13 §Routing) |
| Tests | unit(api): `agent-trajectory/__tests__/agent-trajectory.controller.test.ts`; unit(app): `agent-trajectory/__tests__/{agent-trajectory.service,agent-trajectory.token-budget}.test.ts`, `agent-trajectory-retention/__tests__/agent-trajectory-retention.service.test.ts`; unit(console): `ai-operations-runs/components/__tests__/{ai-operations-runs-screen,step-stats}.test.tsx`, `ai-operations-metrics/components/__tests__/ai-operations-metrics-screen.test.tsx`, `ai-operations-metrics/api/__tests__/aggregate.test.ts`; e2e: `apps/api/tests/e2e/trajectory-admin.spec.ts` (agent-trajectory admin read plane — pagination, projection, 404-over-403) |

### M8 — Built-in self-hosted providers and register from provider — NEW ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md))

A platform admin registers any OpenAI-compatible server as a SYSTEM `AiProviderConnection(provider='openai-compatible')` with a `providerType` (`ollama | lm-studio | hope-vllm | hope-llama-cpp | custom`), several per service by `slug` (OD-1), and registers its discovered models as built-in SYSTEM `AiModel` rows. The provider-type list lives once in `@arcaai/types`.

| Field | Value |
|---|---|
| App / service | `apps/api` + `apps/text` / `apps/stt` / `apps/tts` (SYSTEM `openai-compatible` calls, locality `local`, no platform header) |
| Key modules | `packages/types/src/ai-provider-types.ts`; `packages/applications/src/services/ai-provider-connection` (`ai-provider-connection.service.ts` `assertWriteAllowed`); `packages/applications/src/services/ai-model` (`aiModel.service.ts` `registerFromProvider`) |
| Prisma models | `AiProviderConnection.providerType` (`db_main/ai-provider-connection.prisma`), `AiModel` |
| Key API endpoints | `@Controller('admin/providers')`: `GET /admin/providers/:service/:slug/discover`; `@Controller('admin/ai-models')`: `POST /admin/ai-models/register-from-provider` |
| Console | `apps/admin-console` feature `ai-providers` (`/ai-providers`, `/ai-providers/[id]`: Built-in and Tenant endpoints tabs, Register provider wizard, detail tabs Overview / Models / Runtime / Settings) |
| Tests | unit(app): `ai-provider-connection/__tests__/{ai-provider-connection.system-openai-compatible,ai-provider-connection.engine-rows.characterisation}.task1166.test.ts`, `ai-model/__tests__/ai-model.register-from-provider.task1166.test.ts`; unit(types): `ai-provider-types.drift.task1166.test.ts`; pytest: `test_task1166_system_openai_compatible.py` (text, stt, tts); e2e: owed ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) lane L5) |

### M9 — Model availability: plan limits and tenant opt-outs — NEW ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md), D-3)

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `packages/applications/src/services/ai-model` (`model-availability.ts`, `availability/model-availability-admin.service.ts`); `packages/applications/src/services/tenant-ai-opt-out`; resolver checks in `ai-provider-connection/provider-credential-resolver.ts`, `ai-provider-connection/assert-provider-available.ts`, `agent/inference-chain.ts` |
| Prisma models | `AiModel.limitedToPlans`, `TenantAiOptOut` (`db_main/tenant-ai-opt-out.prisma`) |
| Key API endpoints | `@Controller('admin/ai-models')`: `PATCH /admin/ai-models/:id/availability` (dry-run impact), `GET`/`PUT /admin/ai-models/opt-outs`; the catalogue `GET /admin/ai-models/catalogue` carries `notInPlan` / `optedOut` |
| Console | `apps/admin-console` feature `ai-models` (`/ai-models`: availability editor, tenant Models view with per-model switch), agent model picker, plan edit list |
| Tests | unit(app): `ai-model/__tests__/{model-availability,aiModel.catalogue.availability}.task1166.test.ts`, `tenant-ai-opt-out/__tests__/tenant-ai-opt-out.service.task1166.test.ts`, `agent/__tests__/text-agent-resolver.availability.task1166.test.ts`; e2e: owed ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) lane L5) |

### M10 — Inference activity: requests, providers, health — NEW ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md))

Cross-tenant read of `AiInferenceAttempt` grouped into requests (serving tier = `candidateKind`), plus a scheduled health sweep that writes `AiProviderConnection.healthStatus`.

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/ai-inference-activity`; `packages/applications/src/services/ai-inference-attempt` (`ai-inference-activity.service.ts`, `inference-request-grouping.ts`); `packages/applications/src/services/ai-provider-connection/health` (sweep, Redis `SET NX EX` lock, `inference.health.*` settings) |
| Prisma models | `AiInferenceAttempt` (`db_main/ai-inference-attempt.prisma`), `AiProviderConnection.healthStatus` |
| Key API endpoints | `GET /admin/inference-requests`, `GET /admin/inference-requests/:requestId`, `GET /admin/inference-activity/summary`, `GET /admin/inference-activity/providers` (super admin: all tenants; tenant admin: own; foreign tenant 404) |
| Console | `apps/admin-console` features `ai-activity` (`/ai-activity`), `ai-platform-overview` (`/ai-platform`) |
| Tests | unit(app): `ai-inference-attempt/__tests__/ai-inference-activity.service.task1166.test.ts`, `ai-provider-connection/health/__tests__/provider-health.service.task1166.test.ts`; unit(api): `ai-inference-activity/__tests__/ai-inference-activity.controller.task1166.test.ts`; integration: `packages/domains/src/integration/ai-inference-activity-repository.integration.test.ts`; e2e: owed ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) lane L5) |

### M11 — Platform control of tenant endpoints — NEW ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md), D-2)

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/ai-provider-governance`; `packages/applications/src/services/ai-provider-connection/governance`; notifier `packages/applications/src/services/notification/producers/ai-endpoint-governance.notifier.ts` |
| Prisma models | `AiProviderConnectionAction` (`db_main/ai-provider-connection-action.prisma`), `AiProviderConnection.resourceStatus = SUSPENDED`, `NotificationCategory.AI_PROVIDER` |
| Key API endpoints | `POST /admin/providers/:service/:slug/suspend`, `POST …/restore`, `GET …/actions`; cross-tenant `PUT` (body `reason`) and `DELETE` (`?reason=`) on `/admin/providers/:service/:slug` require a reason. OD-13: a suspended endpoint is skipped; a suspended default cloud row blocks that provider |
| Console | `apps/admin-console` feature `ai-providers` tenant endpoint detail (Acting-on banner, raw-data notice, reason dialogs, action history) |
| Tests | unit(app): `ai-provider-connection/governance/__tests__/ai-provider-connection.governance.task1166.test.ts`, `ai-provider-connection/__tests__/ai-provider-connection.governance-wiring.task1166.test.ts`; unit(api): `ai-provider-governance/__tests__/ai-provider-governance.controller.task1166.test.ts`; e2e: owed ([TASK-1166](../archive/TASK-1166-AI-Platform-Redesign-Product/README.md) lane L5) |

## Honest notes / gaps

- M7's agent-trajectory admin read plane is covered by `apps/api/tests/e2e/trajectory-admin.spec.ts`.
- **M3 SUPER_ADMIN-only enforcement is imperative, not declarative.** Every `AiRoutingPolicy` write is gated in the service via `assertSuperAdmin` (and the `nlp.` / `harness.` / `guardrail.` prefixes additionally pin the READ to SYSTEM), so the `@Authorize` decorator alone understates the gate — read the service, per rule 05.
- Model discovery probes are upstream-host dependent; the discovery e2e (`ai-model-discovery.spec.ts`) covers registration, not live probing of every provider host.
- **Text/RAG embedding is infra-tier, not catalog-tier — by design, not omission.** The `FEATURE_EXTRACTION`/`SENTENCE_SIMILARITY` `ModelTaskType` values have no seeded `AiModel` row. Verified 2026-07-28: `AI_TASK_KEYS` (`packages/applications/src/services/ai-routing-policy/constants.ts`) has no embedding task key, and `apps/harness`'s only embedding consumer (`RetrievalConfig` → `EmbeddingsClient`, `apps/harness/src/harness/core/config.py` + `services/embeddings_client.py`) resolves its endpoint/model entirely from `HARNESS_RETRIEVAL_EMBEDDINGS_*` env vars — never from `AiModel`/`AiProviderConnection`/`AiRoutingPolicy`. There is no DB-catalog lookup for a text embedder anywhere in the codebase. Do not re-flag this as a Day-1-defaults gap without first confirming a new resolver actually reads an embedding row from the catalog.
