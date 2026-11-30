# TASK-1166: AI Platform redesign, product work (providers, registry, availability, monitoring, endpoint control)

| Field | Value |
|---|---|
| Status | Completed — closed by the owner 2026-11-09, live on `hope-v2-dev` at `dev-6294a19e`. The authenticated API e2e against dev was never run, and some browser cases stayed not run (see the hub report `ai-platform-browser-e2e`). |
| Type | feature |
| Tier | Major. Risk flags: tenancy / authz, PHI, DB schema + migration, public API / route / SDK contract, config tier / cascade |
| Base branch | `dev-2.3` |
| Design | `~/agent-hub/designs/hope-v2/platform-console/project/AIPlatform-Journeys.dc.html` + the 57 Proposed AI Platform boards (published artifact `GmmgDTP6aFnxawpfobaLoR`, current version `1794157223-1275`); snapshots in `../snapshots/` |
| Design plan + owner decisions | `~/agent-hub/work/hope-v2/plans/ai-platform-redesign.md` (D-1 to D-4), frozen contract `ai-platform-redesign-contract.md` |
| Code gaps | `~/agent-hub/designs/hope-v2/platform-console/GAPS.md` § "AI Platform redesign" |
| Related | `TASK-1167` (remove the TRIAL plan, OD-3) |
| Depends on | `TASK-1150` (tenant self-hosted inference, Review, deployed to dev) — this ticket builds on its `openai-compatible` provider, attempt plane and egress guard |
| Ticket number | Confirmed by the owner, 2026-11-08 |

## Decisions Recorded

Design decisions taken by the owner (Tap Huynh) on 2026-11-08, before this ticket:

| # | Decision |
|---|---|
| D-1 | One Providers list and one provider detail page. Ollama, LM Studio, HOPE vLLM, HOPE llama.cpp, Custom (OpenAI-compatible) and the cloud vendors are provider TYPES. LM Studio serving controls become the Runtime tab. |
| D-2 | Platform admin has full control over tenant endpoints: view, suspend, edit, delete. Every action needs a reason, is audited, and notifies the tenant's admins. The tenant sees the reason and who acted. |
| D-3 | A registered model is built-in for all tenants by default; a platform admin may limit it to plans; a tenant admin may switch a built-in model Off (veto). Outside the plan → "Not in your plan". |
| D-4 | The boards replace the as-built AI Platform boards; pieces the code lacks carry a Gap badge. |

**Plan approved** by the owner (Tap Huynh) on 2026-11-08, with the recommended answers except OQ-3. The owner's words: "OQ-3 we need to consolidate the plans: STARTER / PRO / ENTERPRISE. Remove the TRIAL please. for the rest, approve as recommended." Target branch: `dev-2.3`.

| # | Decision (answers OQ-n) |
|---|---|
| OD-1 | SYSTEM tier allows slug-addressed sibling rows for SELF-HOSTED provider types only; cloud vendors stay one SYSTEM row each. The owner-rule text in `00-project-context.md` is updated in W1. |
| OD-2 | Existing engine rows (`vllm`, `lm-studio`, `lmstudio`, `ollama`, `llama-cpp`) stay as they are and are presented through the single provider-type module. No data migration. |
| OD-3 | **Plans are STARTER / PRO / ENTERPRISE. TRIAL is removed** — in its own ticket **TASK-1167** (owner, 2026-11-08): TRIAL tenants and TRIAL plan-history rows become STARTER; the trial clock (`Tenant.trialEndsAt`, the expiry sweep and its admin route) is removed. TASK-1166 never offers TRIAL: `limitedToPlans` rejects it, and until TASK-1167 merges a TRIAL tenant is treated as STARTER for model limits. UI label for PRO: "Clinical Pro". |
| OD-4 | Task keys stay `text.generation`, `stt.transcribe`, `tts.synthesize`, plus Embeddings as a read-only platform row. The boards are revised to match. |
| OD-5 | Task defaults use every enabled routing row by `priority`, capped at 3 per tier. |
| OD-6 | Retries stay per tenant, live vs batch (`inference.retry.*`). Task defaults shows one retry panel. |
| OD-7 | `AiRoutingPolicy` is the source of the platform default. `PATCH admin/ai-models/:id/platform-default` writes the routing row. The `isPlatformDefaultFor` column is dropped in a later ticket. |
| OD-8 | Requests are grouped at query time, with a window of at most 7 days and the index `(startedAt DESC, tenantId, requestId)`. |
| OD-9 | Governance notifications are in-app only. |
| OD-10 | A tenant may edit a suspended endpoint but not enable it. Only the platform restores it. |
| OD-11 | A per-provider tenant switch-off covers built-in self-hosted providers and lives in `TenantAiOptOut`. |
| OD-12 | One ticket, in waves W0 to W5, each merged and gated on its own. |
| OD-13 | (owner, 2026-11-08, after W4) A SUSPENDED tenant endpoint is skipped and the chain moves on: agent fallbacks and task defaults, respecting autoSwitch. When it is the tenant's DEFAULT cloud account, the platform credential does NOT take over: that provider is blocked like a veto. |
| OD-14 | (owner, 2026-11-08) Merge the W1-P2, W3-M1, W3-M2 and W4 lane branches into `dev-2.3` from the primary checkout, with gates re-run after each merge. No push. |
| OD-15 | (owner, 2026-11-08, gap round) Fix every open gap and finding, verify locally (infra up, integration, API e2e, live browser), then push `dev-2.3` and run e2e against the dev cluster. Confirmed directly by the owner: "Yes, push when green". Then clean up the merged TASK-1166 / TASK-1167 worktrees and branches. |
| OD-16 | (owner, 2026-11-08) Drop `AiModel.isPlatformDefaultFor` in this round, which supersedes OD-7's "later ticket". First move every reader to the SYSTEM routing row, then a DROP COLUMN migration serialised after lane L3's migration (orchestrator). |

Schema note from OD-3: the new enums (`AiProviderHealth`, `AiConnectionAction`) go in their own model files, not `enums.prisma`. That keeps W0 and TASK-1167 on separate files.

## Requirement Analysis

Make the redesigned AI Platform screens real: (a) the platform admin registers any self-hosted OpenAI-compatible provider, which becomes built-in for every tenant; (b) sees each provider's models and registers them; (c) tenants use built-ins (limited by plan, with a per-model veto) and their own endpoints; (d) the platform admin monitors every request across tenants and governs tenant endpoints.

### Acceptance criteria (each becomes a test)

**A. Generic SYSTEM provider (replaces the hardcoded engine lists)**

- AC-A1. Given a platform admin, when they create a SYSTEM `llm` / `stt` / `tts` connection with provider `openai-compatible`, a `providerType` (`ollama | lm-studio | hope-vllm | hope-llama-cpp | custom`), a slug and a base URL, then it is saved (today: 400 "cannot be a platform connection", `ai-provider-connection.service.ts:2318`).
- AC-A2. Given two such SYSTEM rows with different slugs for the same service, both are saved (SYSTEM self-hosted rows are addressed by slug, see OQ-1); a duplicate slug returns 409 with a suggested slug.
- AC-A3. Given a SYSTEM `openai-compatible` connection, a tenant listing built-in providers sees its name, type, kind (Self-hosted), capabilities, health and model count, and never its `baseUrl` or key.
- AC-A4. Given a model registered from a SYSTEM `openai-compatible` connection, when an agent in any tenant uses it, the text / STT / TTS service calls that connection's base URL with locality `local` (raw PHI, no pseudonymization) and sends no `X-Service-Token`, `X-Tenant-Id` or other platform header.
- AC-A5. Given an embeddings connection, `openai-compatible` stays refused (embeddings remain platform engines, `PLATFORM_SELF_HOST_PROVIDERS`).
- AC-A6. The provider-type list exists in exactly ONE TS module (`@arcaai/types`), and `ai-model/constants.ts`, `ai-provider-connection/constants.ts`, `inference-engines/api/types.ts`, `provider-meta.ts`, `engine-meta.ts`, `reasoning-support.ts` and `nav-config.ts` derive from it (a drift test fails on a second literal list).
- AC-A7. Existing engine rows (`lm-studio`, `lmstudio`, `ollama`, `vllm`, `llama-cpp`) keep resolving unchanged (characterisation test first), and are presented with the matching provider type.

**B. Register from discovery (today 410)**

- AC-B1. Given an enabled SYSTEM connection, `GET admin/providers/:service/:slug/discover` returns the provider's `/v1/models` list, each id flagged `registered` / `discovered`.
- AC-B2. When a platform admin posts `POST admin/ai-models/register-from-provider` with a connection id and selected model ids (name, slug, capabilities, context length, availability), then one SYSTEM `AiModel` per id is created with `sourceConnectionId`, `wireModelId`, `deploymentKind` from the connection and no weights (`availability = NOT_APPLICABLE`), in one transaction, with a sys-event each.
- AC-B3. A model id that is already registered for that connection returns 409 for that id; a provider without `/v1/models` lets the admin type ids by hand (the same route accepts typed ids, the probe result is not required).
- AC-B4. For Ollama and LM Studio types the context length is required in the request (400 without it).
- AC-B5. `POST admin/ai-models/discovery/register` stays 410 (TASK-860 deprecation is not reversed).

**C. Plan-limited availability and per-model tenant veto (D-3)**

- AC-C1. Given a SYSTEM model with no plan limit, every tenant's catalogue (`GET admin/ai-models/catalogue`) lists it as Available.
- AC-C2. Given a model limited to plans {PRO, ENTERPRISE}, a STARTER tenant sees it as `notInPlan: true` (not bindable), and the resolver never serves it to that tenant at any tier, including as the platform task default.
- AC-C3. Given a tenant admin switches a built-in model Off, then the catalogue shows it Off for that tenant only, the resolver skips it at every tier (selected, agent fallback, tenant default, platform default), and an agent whose selected model is vetoed falls through to the next candidate only if its autoSwitch allows; otherwise the call fails with `MODEL_VETOED` (mirrors `ProviderVetoedException`).
- AC-C4. Given a tenant admin switches a built-in self-hosted PROVIDER Off, every model served by that provider is treated as vetoed for that tenant (today the veto exists only for cloud BYO default rows, `ai-provider-connection.service.ts:1258`).
- AC-C5. A tenant admin cannot set a plan limit; a platform admin cannot veto on a tenant's behalf without the D-2 reason flow; a tenant's veto never changes another tenant's catalogue (cross-tenant e2e).
- AC-C6. Limiting a model's plans returns the impact (tenants and agents that lose it) before commit (`dryRun=true`).

**D. Cross-tenant inference activity grouped into requests**

- AC-D1. Given a super admin with no working tenant, `GET admin/inference-requests` lists requests across ALL tenants, newest first, one row per `(tenantId, requestId)`: tenant, task, final status, serving tier (`candidateKind` of the last successful attempt), attempt count, total latency, provider and model that served it. Keyset paginated, time window required (max per OQ-8).
- AC-D2. Filters: tenant, provider, connection, model, task, tier, status, time range. An unknown tenant id returns 404, not an empty page.
- AC-D3. A tenant admin calling the same route sees only their tenant; a foreign `tenantId` returns 404 (404-over-403).
- AC-D4. `GET admin/inference-requests/:requestId` returns the attempts tier by tier with retries, error class, latency, locality, pseudonymized yes/no (derived from locality, see A-3) and compute with its source label.
- AC-D5. `GET admin/inference-activity/summary` returns requests, attempts, failure %, fallback-served %, p95 latency and a time series for the window; scoped the same way as AC-D1/D3.
- AC-D6. `GET admin/inference-activity/providers` returns per connection (built-in and tenant endpoints, with tenant id and name for the platform view): persisted health, attempts, error rate and p95 over the window.
- AC-D7. A scheduled health probe stores `healthStatus` (`HEALTHY | DEGRADED | UNREACHABLE | NOT_TESTED`) and `healthCheckedAt` on every enabled connection that has a base URL; tenant endpoints are probed through the egress guard; probe interval and the degraded error-rate threshold come from the settings registry, not code.

**E. Platform control of tenant endpoints (D-2)**

- AC-E1. Given a platform admin acting on a tenant connection, `POST admin/providers/:service/:slug/suspend?tenantId=` with a reason (required, 10 to 500 chars) sets it `SUSPENDED`; the resolver stops serving it immediately (next request), and the tenant cannot re-enable it; `POST …/restore` with a reason reverses it.
- AC-E2. Platform edit (`PUT …/:slug`) and delete (`DELETE …/:slug`) of a tenant-owned connection require a reason when the actor is acting outside their own tenant; without it → 400 `GOVERNANCE_REASON_REQUIRED`. The tenant's own edits need no reason.
- AC-E3. Every such action writes an `AiProviderConnectionAction` row (connection, tenant, action, reason, actor, changed fields, at) that survives the connection's deletion, and an `AuditLog` entry via sys-event carrying the reason in metadata.
- AC-E4. Every such action creates one in-app notification for the tenant (category AI provider, deduped per action id) naming the endpoint, the action, the reason and who acted.
- AC-E5. The tenant's `GET …/:slug` includes `governance: { state, reason, actorName, at }` for the latest platform action; the history is listable.
- AC-E6. A tenant admin calling suspend/restore gets 403 (or 404 for another tenant's row).

**F. Task defaults and activity routes (console)**

- AC-F1. `/task-defaults` (platform view): one row per task key (OQ-4) with the platform default model and provider, its ordered fallbacks, the retry budget (live and batch, from `inference.retry.*`) and the number of tenants with their own default. Edit drawer: primary, ordered fallbacks with Move up/Move down, saved as `AiRoutingPolicy` SYSTEM rows by `priority`.
- AC-F2. `/task-defaults` (tenant view): tenant default or "Platform default (inherited)", the full 4-step order, and the count of agents with autoSwitch off (linking to them); the switch itself stays on the agent.
- AC-F3. The resolver uses the ordered SYSTEM/tenant task-default rows as candidates (not just the one `isDefault` row) when OQ-5 is answered yes; order and de-duplication are covered by tests.
- AC-F4. `/ai-activity` (platform: all tenants with tenant filter; tenant: own) with Requests and Providers tabs and the request drawer, backed by D.
- AC-F5. AI Platform sidebar matches the contract (Overview, Providers, Model registry, Task defaults, Inference activity, Model residency, Guardrail control); `/ai-services/{lm-studio,vllm,ollama,llama-cpp}` redirect to the matching provider detail; `/ai-providers/[id]` has tabs Overview · Models · Runtime (LM Studio, Ollama, HOPE engines only) · Activity · Settings.
- AC-F6. Every new screen passes the `13-nextjs-apps.md` gates: runtime check, both themes, axe clean, loading / empty / error states, destructive confirms state impact in numbers.

### Out of scope

- Guardrail control and guard-model selection (TASK-1160/1161).
- Model residency screens (kept as is), MLflow and Hugging Face registration (existing routes, re-skinned only).
- Splitting `text.generation` into finer task keys (see OQ-4) and per-task retry budgets (OQ-6).
- Email notifications (in-app only, OQ-9).
- Changing the per-agent, all-or-nothing autoSwitch semantics (`text-agent-resolver.service.ts:241`); boards draw it as it is.
- Billing / price book for built-in self-hosted models.
- Cluster manifests (`hope-v2-deployment`) — no infra change expected; the health probe runs in an existing worker.

### Assumptions

- A-1. TASK-1150 (Review) merges unchanged; this ticket branches from `dev-2.3` after it.
- A-2. A SYSTEM `openai-compatible` endpoint is platform-operated and may sit on a private cluster host, so the public-HTTPS egress check stays skipped for SYSTEM writes (`service.ts:2039`), as it is for engines today.
- A-3. "Pseudonymized" on an attempt is derived from `locality = cloud`; no new column. If guardrail can disable pseudonymization per tenant, a column is needed (verify in lane D).
- A-4. The tenant notification inbox is read by tenant admins; whether it is filtered by role is verified in lane E (`notification-inbox.service.ts:160` is tenant-addressed). If every tenant user sees it, an audience field is added.
- A-5. Python services already call a tenant `openai-compatible` connection (TASK-1150); the SYSTEM path reuses that client and only the closed engine lists in `apps/text/src/text/core/{locality,defaults}.py`, `apps/harness/src/harness/core/llm_egress.py` and `apps/guardrail/src/guardrail/core/tenant_config.py` need the generic case.

### Open questions (one batch, recommended answer first)

| # | Question | Recommendation |
|---|---|---|
| OQ-1 | The SYSTEM tier is "ONE row per provider, named after it" (TASK-958). A generic SYSTEM `openai-compatible` needs several rows (Speech pool, Ollama GPU-2, LM Studio lab…). Allow slug-addressed siblings on SYSTEM for self-hosted types only? | **Yes, self-hosted only.** Cloud vendors stay one SYSTEM row each. Update the owner rule text in `00-project-context.md`. |
| OQ-2 | Keep the existing engine rows (`vllm`, `lm-studio`, `ollama`, `llama-cpp`) as they are, or migrate them to `openai-compatible` + `providerType`? | **Keep them** (no data migration, Python routing untouched); present them through the single provider-type module. Migrate later if wanted. |
| OQ-3 | Plans in code are `STARTER / PRO / TRIAL / ENTERPRISE` (`enums.prisma:38`); the boards say Starter, Clinical Pro, Enterprise. | **Use the enum; label PRO "Clinical Pro" in the UI; TRIAL behaves like STARTER for limits.** |
| OQ-4 | Boards list 8 tasks (Clinical note, Live summary, Pre-summary, Medical entities, Transcription, Batch transcription, Voice, Embeddings); TASK-1150 settled on 3 task keys (`text.generation`, `stt.transcribe`, `tts.synthesize`). | **Keep the 3 keys** (+ Embeddings as a read-only platform row). Clinical note etc. are agents, not tasks; live vs batch is the retry budget. Boards get a revision. |
| OQ-5 | Task defaults hold ordered fallbacks on the boards; the resolver uses only the single default row per tier (`inference-chain.ts:37-43`). Use all enabled rows by `priority`? | **Yes**, capped at 3 per tier, with a test for de-duplication against the agent chain. |
| OQ-6 | Retries per task (boards) or per tenant (today, `inference.retry.*`, tenant → SYSTEM)? | **Per tenant, live vs batch** (as today); Task defaults shows one retry panel. |
| OQ-7 | `AiModel.isPlatformDefaultFor` (`PATCH :id/platform-default`) and SYSTEM `AiRoutingPolicy` are two writers of "platform default". | **`AiRoutingPolicy` is the source**; `PATCH :id/platform-default` becomes a thin wrapper that writes the routing row; drop the column in a later ticket. |
| OQ-8 | Request grouping at query time (bounded window, new index) or a materialised request row written with the attempts? | **Query time**, window max 7 days, index `(startedAt DESC, tenantId, requestId)`; revisit with measurements. |
| OQ-9 | Tenant notification channel for D-2 actions. | **In-app only** in this ticket. |
| OQ-10 | May a tenant edit a suspended endpoint? | **Yes, edit but not enable**; only the platform restores. |
| OQ-11 | Per-provider tenant switch for built-in SELF-HOSTED providers (boards show it on every built-in). | **Yes** (AC-C4), stored in the same opt-out table as the model veto. |
| OQ-12 | Ship as one ticket in waves, or child tickets per wave? | **One ticket, five waves**, each merged and gated on its own (below). |

## Current State Evaluation

Verified on `dev-2.3` at `6e51b59cb` (2026-11-08). DB dir `D = packages/database/src/prisma/db_main`.

| Area | Today | Gap |
|---|---|---|
| Provider rows | `AiProviderConnection` (`D/ai-provider-connection.prisma:60`): tenantId, service, provider, slug, defaultForProvider, baseUrl, encryptedApiKey, enabled, limits, `resourceStatus` (enum has `SUSPENDED`, `D/enums.prisma:23`). Unique `[tenantId, service, slug]`, `[tenantId, service, defaultForProvider]`. | No provider type, no persisted health, no governance fields. |
| SYSTEM `openai-compatible` | Refused by `assertWriteAllowed` (`ai-provider-connection.service.ts:2318`). `TENANT_SELF_HOST_PROVIDERS` (`ai-provider-connection/constants.ts:217`), `mayTenantHold` (:229). | AC-A1/A2. |
| Engine lists | `ENGINE_SERVED_PROVIDERS` (`ai-provider-connection/constants.ts:327`), `PLATFORM_SELF_HOST_PROVIDERS` (:148), `DISCOVERABLE_AI_MODEL_PROVIDERS` (`ai-model/constants.ts:49`), `InferenceEngineProvider` (`admin-console/src/features/inference-engines/api/types.ts:26`), `BUILT_IN_ENGINE_PROVIDERS` (`features/ai-providers/components/provider-meta.ts:75`), `engine-meta.ts`, `shared/reasoning/reasoning-support.ts`, nav items `/ai-services/{lm-studio,vllm,ollama,llama-cpp}` (`nav-config.ts:556-600`); Python: `apps/text/src/text/core/{locality,defaults}.py`, `apps/harness/src/harness/core/llm_egress.py`, `apps/guardrail/src/guardrail/core/tenant_config.py`. | AC-A6. |
| Discovery | `GET admin/ai-models/discovery` (`ai-model-discovery.controller.ts:28`) for engines only; `POST discovery/register` → 410 (`:51-67`, TASK-860). Per-connection probe `POST admin/providers/:service/:slug/test` (`ai-provider-connection.controller.ts:365`, ephemeral, returns discovered models, `provider-connection-probe.ts`). | AC-B1/B2: no route creates SYSTEM models from a connection's discovered list. |
| Model availability | `AiModel` (`D/ai-model.prisma:30`): `sourceConnectionId` :118, `deploymentKind` :97, `availability` :148 (weights inventory, not tenant availability), `isPlatformDefaultFor` :155. Catalogue `GET admin/ai-models/catalogue` (`ai-model-catalogue.controller.ts:61`, service `aiModel.service.ts:~989`, gate `featurePlatformDefaultCredential`). | No plan limit, no per-tenant model override table. |
| Veto | Per provider: tenant DEFAULT row, disabled, cloud BYO only (`service.ts:1258`); enforced in `provider-credential-resolver.ts:80-87` and `assert-provider-available.ts:44`. | AC-C3/C4. |
| Plans | `TenantPlan` enum (`D/enums.prisma:38`), `Tenant.plan` (`D/tenant.prisma:13`), `PlanEntitlement`/`TenantEntitlement` (`D/entitlement.prisma:82/:263`). | No model-to-plan link. |
| Inference order | `text-agent-resolver.service.ts:225-273`: selected → agent fallback → (if autoSwitch) `resolveTaskDefaultModels` (`agent/inference-chain.ts:28`, ONE default row per tier) → retry policy (`agent/inference-policy.ts:38`). Shared by `tts-agent-resolver.service.ts` and `stt/agent-resolver/asr-agent-resolver.service.ts`. | AC-C2/C3 skip rules; AC-F3 ordered rows. |
| Task defaults | `AiRoutingPolicy` one row per candidate (`priority`, `isDefault`, `enabled`, `modelId`, `providerConnectionId`); `admin/routing-policies` (`ai-routing-policy-admin.controller.ts:104`); task keys `AI_TASK_KEYS` (`ai-routing-policy/constants.ts:46`), inference uses 3 (`inference-chain.ts:14`). Retries: `inference.retry.{maxRetries,live.maxRetries,totalBudgetMs,live.totalBudgetMs}` (`settings-registry/descriptors/inference-retry.descriptors.ts:21`). Console: `features/ai-providers/components/task-defaults-panel` on `/ai-providers`. | No `/task-defaults` route; OQ-5/OQ-7. |
| Attempts | `AiInferenceAttempt` (`D/ai-inference-attempt.prisma:29`): tenantId, requestId, tier, `candidateKind` (`primary, fallback-agent, fallback-model, tenant-default, platform-default`, `inference-attempt.constants.ts`), provider, connectionId, endpointHost, model, locality, fundingTier, timings, status, errorClass, compute + source. Indexes: tenantId, (tenantId, startedAt), startedAt, requestId, connectionId. Written by every Python service via `POST internal/inference-attempts`. | The serving tier IS recorded (GAPS.md is wrong on that point). Missing: cross-tenant read, grouping into requests, provider/model/tier filters, summary, console UI. |
| Attempts read | `GET admin/inference-attempts` (`ai-inference-attempt.controller.ts:30`), scope `svc:admin:agent-trajectory:read`, `resolveScopedTenantId` → always one tenant. Cross-tenant helper exists: `resolveScopedTenantIdOptional` (`apps/api/src/shared/tenant-scope.ts:51`). | AC-D1. |
| Health | `GET admin/ai-services/readiness` (`ai-service-admin.controller.ts:47`) snapshot of engines + HOPE services; tenant probe never persisted. | AC-D6/D7. |
| Governance | `AuditLog` (`D/audit.prisma:1`), `AuditAction` has no SUSPEND (:106), no reason column; written via `broadcastSysEvent`. `Notification` (`D/notification.prisma:1`), `NotificationInboxService.createSystem` (`notification-inbox.service.ts:160`), tenant-addressed. Platform edit of a tenant row is technically possible via `?tenantId` on `PUT/DELETE admin/providers/:service/:slug` but takes no reason and notifies nobody. Acting-on: BFF `app/api/auth/working-tenant/route.ts`, API `x-tenant-id` (`interceptors/context.interceptor.ts`). | AC-E1…E6. |
| Console routes | `(shared)/ai-platform`, `(shared)/ai-providers`, `(shared)/ai-models`, `(global)/ai-services/{lm-studio,vllm,ollama,llama-cpp,mlflow}`, `(global)/model-residency`, `(global)/ai-operations`; features `ai-providers`, `ai-models`, `inference-engines`, `ai-services`. | No `/task-defaults`, `/ai-activity`, `/ai-providers/[id]`. |

## Implementation Plan

### Frozen contract (lanes may not change it without the orchestrator)

DB (one migration, wave 1 owns it all so lanes never race on `prisma`):

```prisma
// AiProviderConnection (add)
providerType      String?              // ollama | lm-studio | hope-vllm | hope-llama-cpp | custom; null for cloud vendors
healthStatus      AiProviderHealth     @default(NOT_TESTED)
healthCheckedAt   DateTime?
healthDetail      Json?                // { errorClass, httpStatus } only, never a message
// AiModel (add)
limitedToPlans    TenantPlan[]         @default([])   // empty = all tenants

enum AiProviderHealth { HEALTHY DEGRADED UNREACHABLE NOT_TESTED }

model TenantAiOptOut {                 // configuration, tenant-owned, references SYSTEM rows (not a copy)
  id String @id @default(uuid(7)); tenantId String
  modelId String?; connectionId String? // exactly one set (CHECK)
  createdBy String?; createdAt DateTime @default(now())
  @@unique([tenantId, modelId]) @@unique([tenantId, connectionId])
}
enum AiConnectionAction { SUSPEND RESTORE EDIT DELETE }
model AiProviderConnectionAction {     // append-only, survives deletion (soft ref)
  id String @id @default(uuid(7)); tenantId String; connectionId String
  connectionSlug String; service String
  action AiConnectionAction; reason String; actorUserId String; actorName String
  changedFields String[]; createdAt DateTime @default(now())
  @@index([tenantId, connectionId, createdAt])
}
// AiInferenceAttempt (add index)
@@index([startedAt(sort: Desc), tenantId, requestId])
```

Provider-type module: `packages/types/src/ai-provider-types.ts` exports `PROVIDER_TYPES` with per-type capability flags `{ kind, discoverable, hasRuntime, requiresContextLength, legacyProviderIds }`. These are code behaviours (which adapter, which tab), not configuration, so they are a code constant; hosts, models and limits stay DB config.

API routes (new or changed):

| Route | Who | Note |
|---|---|---|
| `PUT admin/providers/:service/:slug` (changed) | platform: SYSTEM `openai-compatible` allowed; cross-tenant requires `reason` | If-Match unchanged |
| `GET admin/providers/:service/:slug/discover` | platform (SYSTEM), tenant (own) | wraps the probe, adds `registered` flag |
| `POST admin/providers/:service/:slug/suspend` · `…/restore` | platform only | body `{ reason }`, `?tenantId` |
| `GET admin/providers/:service/:slug/actions` | platform, owning tenant | governance history |
| `DELETE admin/providers/:service/:slug` (changed) | cross-tenant requires `reason` | |
| `POST admin/ai-models/register-from-provider` | platform | batch, transactional |
| `PATCH admin/ai-models/:id/availability` | platform | `{ limitedToPlans, dryRun }` → impact |
| `PUT/DELETE admin/ai-models/:id/opt-out` · `PUT/DELETE admin/providers/:service/:slug/opt-out` | tenant admin (own tenant) | veto on / off |
| `GET admin/ai-models/catalogue` (changed) | all | adds `notInPlan`, `optedOut` |
| `GET admin/inference-requests` · `/:requestId` | platform cross-tenant, tenant own | keyset, window required |
| `GET admin/inference-activity/summary` · `/providers` | same | |

Error codes: `GOVERNANCE_REASON_REQUIRED` (400), `MODEL_VETOED`, `MODEL_NOT_IN_PLAN` (resolver), `CONNECTION_SUSPENDED` (tenant enable attempt, 409).

### Waves, lanes and file ownership

Merge order is the wave order; each wave runs gate ② per lane and gate ③ once after its merge. Lanes run in worktrees from `dev-2.3` (`14-multi-agent-worktrees.md`).

| Wave | Lane | Owns | Agent / tier |
|---|---|---|---|
| **W0** (orchestrator, sequential) | Migration + regenerated client + domain trios for the contract above | `D/*.prisma`, migration, `packages/domains/**/{tenant-ai-opt-out,ai-provider-connection-action}/**`, entity/mapper fields | orchestrator |
| **W1** providers + registration | P1 SYSTEM `openai-compatible`, provider-type module, engine-list derivation (TS) | `packages/types/src/ai-provider-types.ts`, `ai-provider-connection/{constants,ai-provider-connection.service}.ts`, `ai-model/constants.ts`, `ai-model-discovery.service.ts` | hope-lane-deep / opus |
| | P2 Python generic case | `apps/text/src/text/core/{locality,defaults}.py`, `apps/harness/src/harness/core/llm_egress.py`, `apps/guardrail/src/guardrail/core/tenant_config.py` (+ stt/tts clients if A-5 fails) | hope-lane / sonnet |
| | P3 register-from-provider + discover | `ai-model/{aiModel.service,dto/register-from-provider.request}.ts`, `ai-model-registration.controller.ts`, `ai-provider-connection.controller.ts` (discover only) | hope-lane / sonnet |
| **W2** availability + veto | V1 catalogue + resolver skip rules | `ai-model/aiModel.service.ts` (catalogue), `ai-provider-connection/{provider-credential-resolver,assert-provider-available}.ts`, `agent/inference-chain.ts`, new `ai-model/model-availability.ts` | hope-lane-deep / opus |
| | V2 routes | `ai-model-admin.controller.ts` (availability, opt-out), opt-out on provider controller | hope-lane / sonnet |
| **W3** activity + health | M1 request grouping, summary, providers aggregate | `ai-inference-attempt/**`, new `apps/api/src/modules/ai-inference-activity/**` | hope-lane-deep / opus |
| | M2 health probe job + settings descriptors | new `ai-provider-connection/health/**`, `settings-registry/descriptors/inference-health.descriptors.ts`, scheduler registration | hope-lane / sonnet |
| **W4** governance (D-2) | G1 suspend/restore/edit/delete with reason, action log, audit, notification | `ai-provider-connection/governance/**`, controller routes, `notification/producers/ai-endpoint-governance.notifier.ts` | hope-lane-deep / opus |
| **W5** console | C1 nav + redirects + Providers list/detail/register wizard/tenant views | `apps/admin-console/src/shared/navigation/**`, `features/ai-providers/**`, `app/(console)/(shared)/ai-providers/**`, retire `features/inference-engines` into the Runtime tab | hope-lane-deep / opus |
| | C2 Model registry + availability + tenant models | `features/ai-models/**`, `(shared)/ai-models/**` | hope-lane / sonnet |
| | C3 `/task-defaults` | new `features/task-defaults/**`, `(shared)/task-defaults/**` | hope-lane / sonnet |
| | C4 `/ai-activity` + Overview + TenantDetail AI usage | new `features/ai-activity/**`, `(shared)/ai-activity/**`, `(shared)/ai-platform/**` | hope-lane / sonnet |

W1 and W3 touch disjoint files and may run in parallel after W0; W2 needs W1's P3 merged (models from providers); W4 is independent of W2/W3; W5 lanes start once the W1–W4 API is merged and the five artifacts are regenerated. OQ-5 (ordered task defaults) lands in V1, since V1 owns `inference-chain.ts`.

### Test list (lowest layer; each seen RED first)

| AC | Test | Layer |
|---|---|---|
| A1, A2, A5 | `ai-provider-connection.system-openai-compatible.task1166.test.ts` (create, sibling slug, 409 suggestion, embeddings refused) | unit (applications) |
| A3 | same file: tenant built-in view omits baseUrl/key; `task-1166-providers.spec.ts` cross-tenant | unit + e2e |
| A4 | `test_locality_generic_openai_compatible.py` (text), `test_llm_egress_generic.py` (harness), header-strip test reused from TASK-1150 | pytest |
| A6 | `ai-provider-types.drift.task1166.test.ts` (greps the listed files for a second literal list) | unit |
| A7 | characterisation: existing engine rows resolve unchanged (written BEFORE the change) | unit |
| B1–B5 | `ai-model.register-from-provider.task1166.test.ts`; `ai-model-registration.controller.task1166.test.ts`; existing 410 test kept | unit |
| C1–C4 | `model-availability.task1166.test.ts` (plan filter, veto, provider veto); `text-agent-resolver.availability.task1166.test.ts` (skip at each tier, autoSwitch off → `MODEL_VETOED`); same for tts/asr resolvers | unit |
| C5 | `task-1166-availability.spec.ts` (tenant cannot limit plans; veto isolated per tenant) | e2e |
| C6 | dry-run impact counts | unit |
| D1–D5 | `ai-inference-activity.service.task1166.test.ts` (grouping, serving tier, filters, window bound); `task-1166-inference-activity.spec.ts` (super admin all tenants, tenant own, foreign tenant 404) | unit + integration (grouping SQL on test DB) + e2e |
| D6–D7 | `provider-health-probe.task1166.test.ts` (status mapping, egress guard for tenant rows, threshold from settings) | unit |
| E1–E6 | `ai-provider-connection.governance.task1166.test.ts` (reason required, SUSPENDED stops resolution, tenant cannot enable, action row survives delete, notification deduped); `task-1166-endpoint-governance.spec.ts` | unit + e2e |
| F1–F6 | Vitest component tests per feature (`features/{task-defaults,ai-activity,ai-providers,ai-models}/**/__tests__`), `nav-config.test.ts` updated, redirect tests; Playwright console e2e for the four journeys | unit + console e2e |
| OQ-5 | `inference-chain.ordered-defaults.task1166.test.ts` | unit |

### Test-impact map (existing tests that change because behaviour changes)

| Test | Why | Action |
|---|---|---|
| `ai-provider-connection/__tests__/ai-provider-connection.self-host.task1150.test.ts`, `provider-class.task1150.test.ts` | assert SYSTEM `openai-compatible` is refused | update: refused only for embeddings |
| `ai-provider-connection.multiplicity.task958.test.ts`, `ai-provider-connection.review-fixes.task958.test.ts` | assert one SYSTEM row per provider | update for self-hosted siblings (after OQ-1) |
| `ai-provider-connection.tenant-built-ins.task1150.test.ts`, `ai-provider-connection.built-in.task932.test.ts` | built-in list shape | extend with providerType, health |
| `provider-credential-resolver.test.ts`, `provider-credential-resolver.self-host-switch.task1150.test.ts`, `agent/__tests__/text-agent-resolver.service.test.ts`, `harness-policy.agent-first-text.task876.test.ts`, `internal/__tests__/stt-internal.controller.test.ts` | veto / availability added to candidate filtering | extend; existing expectations must stay green |
| `features/ai-providers/components/__tests__/provider-meta.drift.test.ts`, `shared/reasoning/__tests__/reasoning-support.test.ts` | lists now derived from `@arcaai/types` | update source of truth |
| `shared/navigation/__tests__/nav-config.test.ts`, `admin-console/tests/e2e/inference-engines.spec.ts` | engine nav items removed, redirects added | update / replace with provider-detail e2e |
| `ai-model-discovery.controller.test.ts`, `tests/e2e/ai-model-discovery.spec.ts` | discovery unchanged; 410 stays | keep; add register-from-provider cases elsewhere |
| `ai-model-admin.controller.test.ts`, `tests/e2e/task-890-ai-model-catalogue.spec.ts`, `task-1023-model-registry-access.spec.ts` | catalogue gains `notInPlan`/`optedOut`; `platform-default` writes routing (OQ-7) | update |
| `ai-inference-attempt.controller.task1150.test.ts`, `tests/e2e/task-1150-tenant-self-host.spec.ts` | attempts route unchanged | keep (regression) |
| `bootstrap/__tests__/task-773-admin-scope-map.test.ts`, `admin-scope-audit.test.ts`, `task-776-route-authz-matrix.spec.ts` | new admin routes | add rows |
| `tests/contracts/inference-attempt-fields.fixture.json` | unchanged (no attempt column added) | keep |
| `tests/e2e/ai-provider-connections-cross-tenant.spec.ts`, `admin-providers.spec.ts`, `task-958-provider-connections.spec.ts`, `task-1019-provider-probe-tier.spec.ts` | platform write on tenant row now needs a reason | update cross-tenant write cases |
| seeds `17-ai-provider-connection.ts`, `ai-models/*` | providerType for engine rows; optional sample SYSTEM `openai-compatible` | update seed |
| `apps/text`, `apps/harness`, `apps/guardrail` tests covering the engine lists | generic case | extend |

### Stage ③ gates required by the risk flags

- `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`.
- DB: migration authored per `02-database-prisma.md` §Migration Workflow against a shadow DB, drift diff empty, `gen:*:check`.
- API: all five artifacts regenerated (`pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`) + their `:check`; authz matrix `task-776-route-authz-matrix.spec.ts`; e2e `npx dotenv -e .env.test -- npx playwright test task-1166 ai-provider-connections task-1150 task-890 task-958` (with `RESET_DB=false` when seeded).
- Integration: `pnpm test:integration` (request-grouping SQL).
- Python: `pnpm text:test`, `pnpm harness:test`, `pnpm guardrail:test` (+ `stt`/`tts` if touched).
- UI: `13-nextjs-apps.md` gates on every new screen: runtime check with `next-dev-loop`, light and dark, axe, responsive at 390/820/1440.
- Dev rollout check: a SYSTEM `openai-compatible` provider pointed at the dev llama.cpp pool, one model registered from discovery, an agent served by it, its request visible in `/ai-activity`; a tenant endpoint suspended and the tenant notified.

### Sizing

Roughly five waves; W1–W4 are 1–2 lane-days each, W5 is the largest (four console lanes, ~20 screens). Total estimate 2 to 3 weeks of lane time with W1/W3/W4 in parallel.

## Implementation Summary

Plan approved 2026-11-08 (OD-1 to OD-12).

### W0 — schema, migration, domain trios (orchestrator, 2026-11-08, done)

Migration `20261108122802_task_1166_ai_platform_providers_availability_governance` (additive only):
- `AiProviderConnection`: `providerType`, `healthStatus` (default `NOT_TESTED`), `healthCheckedAt`, `healthDetail`.
- `AiModel.limitedToPlans TenantPlan[]` (empty = every tenant).
- New `TenantAiOptOut` (tenant-scoped, soft-delete columns, FK Cascade to `AiModel` / `AiProviderConnection`, unique per (tenant, model) and (tenant, connection), CHECK `TenantAiOptOut_exactly_one_target_check` written by hand).
- New `AiProviderConnectionAction` (tenant-scoped, append-only, in `MODELS_WITHOUT_SOFT_DELETE`).
- `ResourceType` gains `TenantAiOptOut`. Index `AiInferenceAttempt_startedAt_tenant_request_idx`.

**Deviation from the frozen contract (orchestrator):** `healthStatus` and `action` are plain TEXT governed by constants in `@arcaai/applications`, not Prisma enums. This follows the `AiProviderConnection.service` and `AiInferenceAttempt` precedent (new value, no DDL). It also keeps W0 out of `enums.prisma`, which TASK-1167 edits. Lanes W2 to W4 own the constants: `AI_PROVIDER_HEALTH_STATUSES = ['HEALTHY','DEGRADED','UNREACHABLE','NOT_TESTED']` and `AI_CONNECTION_ACTIONS = ['SUSPEND','RESTORE','EDIT','DELETE']`.

Domain: `TenantAiOptOut*` and `AiProviderConnectionAction*` entity, factory, mapper and repository were written by hand and registered in `CoreDatabaseModule`; the barrels are updated. `AiProviderConnection` and `AiModel` entities and factories carry the new columns. The allow-lists `TENANT_SCOPED_MODELS` (+2, 105) and `MODELS_WITHOUT_SOFT_DELETE` (+1) are updated.

Evidence:
- Migration replayed onto a throwaway shadow DB (`timescale/timescaledb-ha:pg18-all`, port 55432, removed afterwards). `prisma migrate diff --from-config-datasource --to-schema src/prisma/db_main --script` → `-- This is an empty migration.` The CHECK refuses a row with no target (`DETAIL: Failing row contains …`).
- `gen:model:check` → `no drift — 225 generated file(s)`. `generate-data-entity --check` / `generate-factory --check` → `no drift — 120 generated file(s)`, `Schema coverage OK`.
- RED seen: `tenant-scope.test.ts` against the old allow-list → `Tests 3 failed | 110 passed`; GREEN → `113 passed`. The entity invariant tests in `ai-platform-w0.task1166.test.ts` were written after the entities; a mutation (invariants disabled) → `2 failed | 7 passed`; restored → `9 passed`.
- Gate ②: `@arcaai/domains` test → `Test Files 220 passed | 2 skipped`, `Tests 2287 passed`. `@arcaai/database` test → `1 failed | 2781 passed`. The one failure is pre-existing and not caused by W0: `config-plane-seed.test.ts` expects `deployment:gitlab` enabled, but commit `6ff46fa91` (TASK-1165 BUG-101) ships it disabled. W0 touches no seed. `typecheck` of database, domains and applications → exit 0. `lint` of database and domains → exit 0.

NOT RUN: syncing the local dev DB (`pnpm db:push`), because local Postgres was not running (port 5432 closed). The next `pnpm db:push` / `pnpm db:all` applies it. Also not run: e2e and integration (later waves).

### Wave merges into `dev-2.3` (orchestrator, 2026-11-08, OD-14)

| Lane | Branch @ commit | Merge | Post-merge gate (primary checkout) |
|---|---|---|---|
| W1-P2 Python | `refs/heads/agent/task-1166-w1-python-260346` @ `a15f2d12a` | `9dab86e70` | text 445 passed (openai-compat/1150/1166 subset); stt 116 passed (subset); tts unit 624 passed, 4 skipped; harness 1166 suite 20 passed; guardrail 1166 suite 14 passed |
| W3-M1 activity API | `refs/heads/agent/task-1166-w3-activity-4ad5e3` @ `6542e3dfe` | `171c5b557` | domains + applications build 0, applications + api typecheck 0; repository test 15 passed; `ai-inference-attempt` 107 passed; api `ai-inference-activity` + `ai-inference-attempt` + `bootstrap` 405 passed |
| W3-M2 health probe | `refs/heads/agent/task-1166-w3-health-b90f8d` @ `364f82b9d` | `f45777993` | `health` + `settings-registry` 825 passed; typecheck 0. **Merged inert**: the scheduler is not registered until the lane adds a cross-replica `SET NX EX` lock and its own `ProviderHealthServiceModule` (sent back to the lane) |
| W4 governance | `refs/heads/agent/task-1166-w4-governance-d73f0d` @ `d0d4db88d` | `3cbac82bd` | applications `ai-provider-connection` + `notification` 807 passed; api `ai-provider-governance` + `ai-provider-connection` + `bootstrap` 408 passed; build/typecheck 0; `api:lint` 0 errors. **Merged unregistered**: `AiProviderGovernanceModule` is not in `AppModule` yet |

**W3-M2 follow-up merged:** `8de3152d5` adds a Redis `SET NX EX` sweep lock (TTL = interval + probe timeout, fails open like the exemplar) and `ProviderHealthServiceModule`. Merge `merge(task-1166): W3-M2 health sweep lock…`. The module is imported only in `apps/api/src/modules/ai-provider-connection/ai-provider-connection.module.ts`, so the sweep runs in the API process, never in a worker. Post-merge gates:
- applications build 0, api typecheck 0;
- `ai-provider-connection` + `ai-readiness` + `inference-engine` + `settings-registry` 1542 passed;
- api `ai-provider-connection` + `bootstrap` 401 passed;
- `api:lint` 0 errors.

NOT RUN: an API boot with live Redis (local infra down).

**W1 merged:** `refs/heads/agent/task-1166-w1-providers-41a3d0` @ `91c6ab06d`, merge `edab666d4`. It brings the provider-type module in `@arcaai/types`, SYSTEM `openai-compatible` with slug siblings (OD-1), `/discover`, and `register-from-provider`.
- **Semantic conflict with TASK-1167**, resolved in the merge: `TenantPlan.TRIAL` no longer exists, so any value outside `TenantPlan` → 400 `PLAN_NOT_OFFERED`.
- **Post-merge gates:** types/domains/applications build 0; `@arcaai/types` test 337 passed; applications `ai-model` + `ai-provider-connection` + `ai-readiness` + `inference-engine` + `model-residency` + `agent` 3130 passed; api `ai-model` + `ai-provider-connection` + `ai-provider-governance` + `bootstrap` 537 passed; applications / api / admin-console typecheck 0; `api:lint` 0 errors.
- **W1 finding, handed to W2:** `provider-credential-resolver.ts:97` drops SYSTEM `openai-compatible` bindings when a tenant has self-hosted inference off.

**Contract change (orchestrator, 2026-11-08):** tenant opt-out routes move from `admin/providers/:service/:slug/opt-out` and `admin/ai-models/:id/opt-out` to one surface, `GET/PUT admin/ai-models/opt-outs` `{ modelId | connectionId, optedOut }`. This keeps `admin/providers` with lane W4 (one writer per file).

**Next round (2026-11-08):**
- W4 is wiring its own integration points: provider service and controller, repository finder, `app.module.ts`, scope map, `NotificationCategory.AI_PROVIDER` migration.
- Proposed as session cards for the owner to start: W2 (availability, opt-outs, OD-5, OD-7, OD-13 in the resolver), W5-C1 (sidebar + Providers screens), W5-C3/C4 (Task defaults, Inference activity, Overview, tenant AI usage).
- W5-C2 (Model registry screens, Agents model picker, Plan edit list) waits for W2.

**Round 3 merges (orchestrator, 2026-11-08, after the usage-limit pause):**

| Lane | Branch @ commit | Merge | Post-merge gate |
|---|---|---|---|
| W4 wiring | `refs/heads/agent/task-1166-w4-governance-d73f0d` @ `63e693f47` (+ migration `20261108150000_task_1166_notification_category_ai_provider`) | `merge(task-1166): W4 wiring…` | full replay on a throwaway DB → `-- This is an empty migration.`; `gen:model:check` no drift; domains `repositories` 537 passed; applications `ai-provider-connection` + `notification` + `agent` 1862 passed; api provider + governance + bootstrap 418 passed; typecheck (after rebuilding `@arcaai/database`) and lint 0 |
| W2 availability | `refs/heads/agent/adoring-feistel-0b4fcb` @ `c1566c639` | `merge(task-1166): W2…` | applications `agent` / `ai-model` / `ai-provider-connection` / `ai-routing-policy` / `stt` / `tenant-ai-opt-out` / `harness-policy` / `tts` / `notification` 4086 passed; api `ai-model` / provider / governance / `agent` / `internal` / `bootstrap` 1007 passed. API typecheck failed after the merge (W2 added collaborators; 14 controller constructions in old tests), fixed in `5dfe9d308`, then 0. Lint 0 |
| W5-C3/C4 console | `refs/heads/agent/reverent-kare-402406` @ `3bfa3f1cb` | `merge(task-1166): W5-C3/C4…` | full admin-console suite 769 files / 6987 tests passed; typecheck 0; lint 0 |

Follow-ups surfaced by these lanes (not fixed):
- **Editing a task default is not atomic.** The console writes new routing rows and then removes the old ones, because `priority` is only editable on DRAFT rows. A mid-way failure can leave a task with no default for that tier. An atomic "replace ordered defaults" API is owed.
- A tenant admin cannot read SYSTEM routing rows (403), so step 4 shows "Set by HOPE".
- "Tenants overriding" is counted per tenant client-side (capped at 50); it needs a count endpoint.
- The activity API has no agent field (the agent column and filter on the boards are missing), and the Attempts tab is not built.
- There is no cross-tenant health status for tenant endpoints on the Overview (it shows attempts and failure rate instead).

**W5-C1 merged:** `refs/heads/agent/objective-mayer-5a95fa` @ `403ac2866`, merge `merge(task-1166): W5-C1 AI Platform sidebar and Providers screens`. It brings the grouped AI Platform rail with the per-engine items removed, the Register provider wizard with its error states, provider detail (Overview / Models / Runtime / Settings) by connection id, per-engine redirects, tenant Providers screens (list, Add endpoint wizard, Your endpoint detail), and the platform view of a tenant endpoint (Acting-on, raw-data notice, edit / suspend / restore / delete with a reason, action history). Provider-type labels come from one table, `shared/ai-platform/provider-types.ts`, derived from `@arcaai/types`. The old AI providers screen is retired. Post-merge: full admin-console suite 772 files / 7005 tests passed; typecheck 0; lint 0. NOT RUN: a live-browser check (local infra down) and the console Playwright specs (`inference-engines.spec.ts` targets retired routes and must be replaced).

**W5-C2 merged:** `refs/heads/agent/task-1166-c2-models-ad1f09` @ `661ef551e`, merge `merge(task-1166): W5-C2 Model registry…`. It brings register from provider, the availability editor with dry-run impact, the model detail drawer, the tenant Models view with per-model switch and "Not in your plan", the agent model picker grouped Built-in / Your endpoints with blocked options, and the plan-edit list of models limited to the plan. Post-merge: full admin-console suite 778 files / 7067 tests passed; typecheck 0; lint 0. NOT RUN: a live-browser check.

### Gap round (OD-15 / OD-16, 2026-11-08 → 09)

| Gap / finding | Lane | Branch @ commit | Post-merge gate (primary checkout) |
|---|---|---|---|
| Tenant HTTP clients trusted the host environment (`.netrc`, `HTTPS_PROXY`) | L1 (orchestrator) | `f4ead116d` on `dev-2.3` | Sarvam and text guarded-pool tests RED → GREEN; tts unit 627, text subset 1298 passed; ruff clean |
| Task-default edit not atomic; tenant step 4 "Set by HOPE"; override count capped at 50 | L2 | `refs/heads/agent/exciting-sanderson-1e68fa` @ `788ff1031` | applications `ai-routing-policy` + `agent` 1241, api routing + bootstrap 432, console task-defaults 20 passed; typecheck 0 |
| No agent field on attempts; no Attempts tab; no tenant-endpoint health on the Overview | L3/L4 | `refs/heads/agent/sharp-edison-fd2864` @ `4a82358ff` (migration `20261108160507_task_1166_inference_attempt_agent`) | full replay on a throwaway DB → empty diff; domains 1444, applications 2098, api 577, contracts 630, console 50 passed; py-obs 183, text 3000, stt 4571 passed |
| e2e specs owed; `inference-engines.spec.ts` targeted retired routes | L5 | `refs/heads/agent/admiring-almeida-7f0da4` @ `a5826d652` | specs merged (run in the local phase below) |
| `AiModel.isPlatformDefaultFor` duplicated the routing election (OD-16) | OD-16 (subagent) | `refs/heads/worktree-agent-ac6002f3302e719a5` @ `fe714ec51` (migration `20261108230000_task_1166_drop_ai_model_is_platform_default_for`, backfills missing SYSTEM chain elections before the DROP) | replay → empty diff; gen checks no drift; applications `ai-model` + `ai-routing-policy` 1112, api `ai-model` 132 passed; typecheck 0. The response field is derived from routing rows for every kind. Writes cover only the three chain kinds; the console edits only those |

Artifacts regenerated after the round (`37cc44a61`), all three checks green. The changeset declares a vox-node major: the create request no longer accepts `isPlatformDefaultFor`.

Known limit (OD-16): a model whose only text-generation election sits on another key (`harness.judge`, `nlp.topic`) shows Text generation ticked in the platform-default dialog, and unticking it changes nothing there. The field does not carry the key.

### Local verification (orchestrator, 2026-11-09, OD-15)

Infra: `pnpm infra:dev:up` + `pnpm infra:test:up` (all services healthy). Dev DB: `pnpm db:all` + `RUN_SEED=all pnpm db:seed` (the database did not exist, so nothing was lost). Test DB: `pnpm test:db:reset`, then `pnpm setup:test` (the test Vault was recreated, so the AppRole credentials in `.env.test` were re-issued).

| Gate | Result |
|---|---|
| `pnpm test:integration` | 16 files, 150 tests passed, 51 skipped. Includes the W3-M1 live-SQL repository test (11 cases). The first run failed only on stale Vault AppRole creds; it passed after `setup:test` |
| Stage-③ environment-only failures re-run with infra up | `updateWithVersion.postgres.test.ts` 2/2, `task-1021-vllm-seed.test.ts` 19/19 |
| API e2e: TASK-1166 / TASK-1167 specs + affected (`ai-provider-connections*`, `admin-providers`, `task-958`, `task-1019`, `task-1150`, `task-890`, `task-1023`, `ai-model-discovery`, `task-776-route-authz-matrix`, `notification-inbox`, `task-779`, `tenant-data-model-contract`, `task-776-occ-tier-a`, `backend-residuals`) | **197 passed** after fixes. The first full run found: **a real bug** (seeded platform ids rejected by strict `@IsUUID()` on register-from-provider and opt-out → `IsUUID('loose')`, `78405f299`); two specs colliding on ArcaAI's default `openai-compatible` row in parallel (moved to `tts` / `stt`); outdated expectations from OD-1 (TASK-1150 SYSTEM refusal, provider-name lookup) and W2 (catalogue key set); and a governance-spec body that failed validation before the 410 |
| Console Playwright `task-1166-ai-platform` | 29 passed |
| Live browser (test console :5179 against the test gateway :8968) | `/ai-platform`, `/ai-providers`, `/ai-models`, `/task-defaults`, `/ai-activity` render fully in light AND dark (theme tokens applied, no skeleton left, no error alert). Live data: the health sweep marks HOPE llama.cpp unreachable, L2's override count shows, L3's agent filter appears. **A real bug was found**: `/ai-activity` server rendering crashed with "window is not defined" (`SummaryStats` read the browser global); fixed RED → GREEN in `fix(task-1166): /ai-activity…`. Full console suite 781 files / 7077 tests; typecheck and lint 0 |

NOT RUN locally: screenshots for evidence (the browser pane was hidden, so the checks used the live DOM instead), and the 390 / 820 widths (card layouts below 768 px are a known design gap).

### Push and dev deploy (orchestrator, 2026-11-09, OD-15)

- **Pushed** `dev-2.3` `6e51b59cb..41a071839`. That is 70 TASK-1166 commits, 5 TASK-1167 commits, plus one docs-only TASK-1165 commit (`5b608f237`) another session had committed to the shared branch.
- **Pipeline** 1642 built and promoted. `hope-v2-deployment` commit `f2d74df` reads "promote(dev): dev-41a07183 from pipeline #1110" (`promotion-state/dev.state` → `41a071839`).
- **Argo CD** `hope-v2-dev`: Synced / Healthy on `f2d74df7`, op Succeeded 2026-11-08T18:21:09Z. The `hope-db-migrate` pre-sync hook ran the three new migrations (W0, TASK-1167, the AI_PROVIDER category, L3 agent, OD-16 drop).
- **Gateway** `GET https://api-dev.taphuynh.dev/api/v1/health` reports `version 0.0.0-dev-2-3.41a07183`.
- **Dev route smoke (unauthenticated)**: every new route answers 401 (mounted, auth required) — `inference-requests`, `inference-activity/{summary,providers}`, `ai-models/register-from-provider`, `ai-models/opt-outs`, `ai-models/:id/availability`, `providers/:service/:slug/{discover,suspend,actions}`, `routing-policies/{tasks/:taskKey/defaults,platform-defaults,tenant-overrides}`. The removed `entitlements/trial-expiry/run` answers 404 (TASK-1167), as does an unknown route.
- **Authenticated API e2e against dev: NOT RUN.** The suite's seeded test users do not exist on dev (login 401, then the login throttle answers 429). The dev super-admin credential lives only in the owner's local gitignored `.e2e-tools/cluster-admin.env`, which is not a test fixture. Running the suite with it is the owner's call (command in the hand-over).
- **Console e2e against dev (2026-11-09, owner request).** Target `https://admin.taphuynh.dev` (gateway `api-dev`, build `ccb99932`). The owner ran the one-time sign-in (`--project=setup`) with the dev credential. The specs then reused the saved session, so the agent never handled the password.
  - `task-1166-ai-platform`: **28 / 28 passed**. Covered: the rail and overview; Inference activity tabs; Task defaults; retired-route redirects; platform vs tenant views (impersonating `arcaai_admin`); the Register provider wizard (cancels before saving); axe on the five screens in both themes.
  - The older provider and model specs: **7 passed, 16 failed, 14 did not run, 1 skipped**. Every failure is a stale locator, not a product fault. `ai-models.spec.ts` (9 failures), `task-1150-self-hosted-providers.spec.ts` (5), `task-1150-derive-limit.spec.ts` (1) and `task-958-providers.spec.ts` (1) still look for the old headings "AI Model Registry" and "AI providers", the "AI models" link and grid, and the old register dialog. The redesign renamed these to "Model registry" / "Models" and "Providers". These four specs were not part of L5. They need updating to the redesigned screens (follow-up).
  - Leftover check: the working tenant used (BCMCH) holds only its four built-in engine rows afterwards. The specs' temporary `openai`, `openai-research` and `anthropic` connections were removed by their `finally` / `afterAll` cleanup.
  - Not run on dev: `task-932-ai-providers.spec.ts`, because it saves then resets the SYSTEM LM Studio row, a platform-wide write. Also `entitlements.spec.ts`, because it may flip platform-wide enforcement on for a moment.
- **Stale specs moved to the redesigned screens (2026-11-09, owner request).**
  - `ai-models.spec.ts`: platform "Model registry", tenant "Models" (`Built-in models` table), the "Register models" drawer opening on "From a provider", and "Loaded on engines" under More actions.
  - `task-1150-self-hosted-providers.spec.ts`: tenant Providers (Built-in · Your endpoints) and the Add endpoint page's raw-patient-data notice.
  - `task-958-providers.spec.ts`: two accounts of one vendor as two rows, each with its own page; a malformed id refused inline on Add endpoint; deleting a default with a live sibling refused 409 and said to the user; sibling, then default, removed through the UI; axe and 640 px reflow. The old card UI ("Make default", the add-connection dialog) no longer exists, so its tests went with it.
  - `task-1150-derive-limit.spec.ts`: moved to the endpoint page's Models tab.
  - The rewritten specs act as a real tenant admin (impersonating `arcaai_admin`). Writes land in that tenant, need no platform reason, and send no notification.
- **Two product defects the re-run found, both fixed with a failing unit test first:**
  - On the redesigned endpoint page, "Derive from provider" could never be used: the header's Test connection listing never reached the Models editor (the TASK-1150 over-limit choice was unreachable). `your-endpoint-detail.tsx` now passes the probe result to the editor of the probed row. Test: `your-endpoint-detail.test.tsx` "Test connection hands its model listing…" (RED: "3 listed by provider" not found).
  - The Add endpoint page had two links both named "Cancel" (the house distinct-names guard, WCAG 2.5.3). The header link is now "Cancel and return to Providers". Test: `add-endpoint-wizard.test.tsx` "its two Cancel links…" (RED: 1 distinct name, expected 2).
- **Dev results before those fixes deploy:**
  - `ai-models` 15 passed (the Hugging Face register test excluded on dev: it registers and downloads a SYSTEM model).
  - `task-958-providers` 7 / 7.
  - `task-1150-self-hosted-providers` 3 passed; its 2 axe tests fail only on the duplicate "Cancel" name, which is fixed but not deployed.
  - `task-1150-derive-limit` fails at "150 listed by provider", the fixed defect, also not deployed.
  - No leftovers in BCMCH or ArcaAI.
  - Two rows on dev are not from these specs, so they were left alone: SYSTEM `e2e-guide-lm-studio`, and ArcaAI's keyed `anthropic`, both updated by someone else on 2026-11-09.
- ~~Known gap (follow-up): the Add endpoint wizard lists every discovered model with no search and no 100-model cap, so an over-limit choice is refused only on save.~~ Closed 2026-11-09: step 2 now has a "Search models" filter, an "N of 100 chosen" count, and stops new ticks at 100. Unticked boxes are disabled, and a note next to the list gives the reason (`aria-describedby`). The limit is `MAX_DECLARED_MODELS`, now exported from `connection-models-editor.tsx` and shared, not copied. The backend limit is unchanged. Test: `add-endpoint-wizard.test.tsx` "over 100 listed models…" (150 ids; RED: no "Search models" label).

### Browser findings round, F-1 to F-16 (2026-11-09, owner: "All 16 now")

Source: the design session's browser pass 1 on `dev-ccb99932`, in `~/agent-hub/work/hope-v2/research/ai-platform-browser-e2e.md`. The wizard search and 100-model cap were merged at `35ff3748e` and pushed in `cc45bbc1c`. Five lanes then worked in their own worktrees, each fix with a failing test first, and all five merged into `dev-2.3`. Lane A is merge `431ab9cb9`; the B, C, D and E merges come before it. Artifacts were regenerated once in `fcc9c3d1a`. Pushed `cc45bbc1c..fcc9c3d1a`.

| F | Fix | Lane |
|---|---|---|
| F-1 | Test connection on a stored row saves the sweep's health verdict. Health is written by `AiProviderConnectionRepository.writeHealth`, one parameterised UPDATE that moves neither `_version` nor `updatedAt` (the sweep moved `updatedAt` before; that was the ArcaAI anthropic timestamp). | A |
| F-2 | `tier=system` task defaults resolve the SYSTEM tenant for a super admin (GET and PUT), with no working tenant needed. | A |
| F-10 | NLP attempts mint their own request id. A request is only its own service's attempts (auxiliary `nlp` / `guardrail` excluded), in TS and SQL, which also fixes rows already stored. | A |
| F-12b | The Add endpoint wizard asks a platform admin acting for a tenant for a reason, sent on every connection write. | B |
| F-8 | The register wizard pre-selects nothing, hides malformed ids, and marks embedding ids "Provided by HOPE". | B |
| F-9 | Context length is shown on the provider Models tab, the model drawer and in list rows (`contextLength`). | B, C, E |
| F-7 | Done-page footer reworded; "1 request" / "1 attempt" on the Overview and the tenant AI usage section. | B, C, orchestrator |
| F-13 | Status column on Tenant endpoints (from 24 h activity); footnote corrected. | B |
| F-14 | Platform-service cards drop inference-only fields. | B |
| F-11 | LM Studio runtime actions, the tenant switch helper and both task-default tables wrap at 1280 px. | B, D |
| F-15 | Product wording for the GPU note and the registry footer. The data grid announces the new total, not the previous page's. | B, C, E |
| F-3 | "From a provider" lists every SYSTEM self-hosted provider. `register-from-provider` accepts the built-in engines (LM Studio, vLLM, Ollama, llama.cpp) via `sourceConnectionId`. | C, E |
| F-4 | Plan names in the "Available to" column (list rows carry `limitedToPlans`) and in the drawer. | C, E |
| F-5 | One provider-kind derivation (`shared/ai-platform/provider-types.ts`) for the Providers tab and the Overview. The activity Providers tab gets a Capability column, and the stored `built-in` is shown as "HOPE in-process models". | C, D |
| F-6 | The Overview counts providers the way Providers does; "Not tested" skips providers that are Off. | C |
| F-12 | The tenant Embeddings row reads as a sentence. | D |
| F-16 | One "Acting on" banner on Providers (the shell's); long tenant names truncate with a title. | D |

Contract: `GET admin/ai-models` rows gain `limitedToPlans` and `contextLength` (additive), with changeset `task-1166-model-list-plan-context` (vox-node minor). No request shape changed, and there is no migration.

Gates on the merged tree:
- Full console suite: 785 files, 7121 tests passed.
- `api:openapi:check`, `api:portal:check` and `gen:admin:check`: no drift. vox-node typecheck: 0.
- Integration (activity repository and health write): 13 passed.
- NLP: 1286 passed. `test_task1049_bench_memory.py` was excluded; it is killed under memory pressure and passes alone.
- Stage ③ `turbo run build lint typecheck test --filter=...[cc45bbc1c]`: 33 of 36 tasks green. The 3 test tasks failed on 4 cases, all outside this round's files and all green alone (62 tests): `audit-correlation` and `asr-pipeline-stack-removed` (30 s timeouts), `prisma-pool-metrics` (a timing bucket), and `settings-registry-screen` (known flaky under load).

Not code fixes:
- ArcaAI UAT's openrouter.ai endpoint is typed Self-hosted, so it receives raw PHI. Retyping it is the owner's data decision.
- Registering embeddings from a provider needs an API and task-type decision.
- F-13's status is derived from activity, because there is no cross-tenant endpoint-state read.

Pipeline 1646 (`cc45bbc1c`) failed only on `scan-tts`, which timed out downloading the Trivy DB. The job was retried and is superseded by `fcc9c3d1a`.

### Known remaining gaps (design notes, outside the owner's fix list; boards v`1794157223-1275`, hub GAPS.md)

- Runtime load / unload for provider types other than LM Studio.
- Per-check connection-test results (the test reports one verdict).
- Provider health history, and "Used by" counts on providers.
- Full impact previews when unregistering a model or turning a provider off.
- Registry tenant-reach counts and a context-length column.
- Context length and plan limits on the Hugging Face, local-path and MLflow register paths (only register-from-provider captures them).
- A stored pseudonymized flag on attempts (today it is derived from `locality`, A-3), and a decided retention limit for request details.
- Card layouts below 768 px on the AI Platform tables.

**All lanes merged (2026-11-08).** Closing steps by the orchestrator:
- **The five API artifacts were regenerated once**, after every lane (`b356ae322`): `api:build`, `api:route-manifest`, `api:openapi`, `api:portal`, `vox-node gen:admin` all exit 0; `api:openapi:check`, `api:portal:check`, `gen:admin:check` all exit 0. The route manifest now carries the suspend, opt-out, inference-request, register-from-provider, discover and availability routes, and no `trial-expiry` route.
- **SDK:** `AI_PROVIDER` was added to the hand-written `NotificationCategory` unions in `@arcaai/vox-node` and `@arcaai/vox` (vox-node / vox typecheck 0, vox-node tests 995 passed), with changeset `task-1166-ai-provider-notification` (minor). TASK-1167's removal of `runTrialExpiry` and TRIAL from `hope.admin.*` got its own changeset `task-1167-remove-trial-plan` (major for vox-node).

**Wiring: done.** All the W4 integration points above landed with the W4 wiring merge (round 3), as did `ProviderHealthServiceModule` and the five API artifacts (`b356ae322`). OD-13 is enforced in the resolver by W2.

Lane findings recorded here:
- W4 A-4: notifications are per user, so tenant admins get them and clinicians never do. No audience change is needed.
- W4: the audit row lands in the actor's working tenant; the tenant reads the action row instead.
- W1-P2: follow-up, not fixed: the TTS tenant client uses httpx `trust_env=True`, so `HTTPS_PROXY` would bypass the egress guard.
- W3-M1 semantics: `from`/`to` are required; tier and status filters match the serving attempt; fallback % is over served requests.

## Change History

| Date | Change |
|---|---|
| 2026-11-08 | Ticket created; Phases 1–3 (requirements, current state, plan) written from the 57 Proposed boards, D-1 to D-4 and the code survey. Status Pending approval. |
| 2026-11-08 | Owner approved the plan: OD-1 to OD-12. OQ-3 changed: plans consolidate to STARTER / PRO / ENTERPRISE, and TRIAL removal is split into TASK-1167. Status In Progress. |
| 2026-11-08 | W0 done: migration `20261108122802_task_1166_…`, domain trios, allow-lists. `healthStatus` / `action` are TEXT, not enums (deviation recorded). |
| 2026-11-08 | Merged W1-P2, W3-M1, W3-M2 (inert) and W4 (unregistered) into `dev-2.3` (OD-14). OD-13 recorded. Checkpoint registry gap from W0 fixed (`ffae523fc`). |
| 2026-11-08 | W3-M2 lock follow-up merged; health sweep registered in the API provider module only. |
| 2026-11-08 | TASK-1167 (TRIAL removal) merged into `dev-2.3` (`feb8e6c40`) on owner instruction; its migration runs after W0 and converts `AiModel.limitedToPlans`. Proven together on a throwaway DB. |
| 2026-11-08 | W1 merged (`edab666d4`), TRIAL semantic conflict resolved; opt-out routes moved to `admin/ai-models/opt-outs`; W4 wiring underway; W2, W5-C1 and W5-C3/C4 proposed. |
| 2026-11-08 | Round 3: W4 wiring, W2 and W5-C3/C4 merged with post-merge gates; W2 API typecheck fix `5dfe9d308`; follow-ups recorded. |
| 2026-11-08 | W5-C1 merged; full admin-console suite green after the merge. |
| 2026-11-08 | Stage ③ on the merged tree: 40 of 43 turbo tasks green. The 3 failures are environment-only (`updateWithVersion.postgres.test.ts` needs live Postgres; `task-1021-vllm-seed.test.ts` reaches Vault :8201 under `.env.test`), pre-existing (`config-plane-seed.test.ts`, TASK-1165), or flaky under load (`settings-registry-screen.test.tsx`, 44/44 alone). Python full unit suites: text 2991, stt 4567, harness 5648, guardrail 1449, tts 627 passed. Gap round: tenant HTTP clients `trust_env=False` (`f4ead116d`; TTS Sarvam + openai-compatible, text guarded pool; STT already did); lanes L2 (routing), L3/L4 (activity agent field, Attempts tab, endpoint health) and L5 (e2e specs) proposed. Traceability M8–M11 added. |
| 2026-11-08 | W5-C2 merged; all lanes in. Five API artifacts regenerated with checks green; SDK `AI_PROVIDER` category plus changesets. |
| 2026-11-09 | Gap round merged: L2, L3/L4, L5, OD-16 (+ L1 earlier); artifacts regenerated. Local verification started. |
| 2026-11-09 | Design row to boards v`1794157223-1275`; known remaining design gaps listed. |
| 2026-11-09 | Local verification green (integration, API e2e 197/197, console e2e 29, live browser in both themes); two real bugs found and fixed. |
| 2026-11-09 | Pushed (`41a071839`), promoted (`f2d74df`), Argo Synced/Healthy; dev route smoke green; authenticated dev e2e waits for the owner. |
| 2026-11-09 | Cleanup per rule 14 §5: 16 merged TASK-1166 / TASK-1167 worktrees and their branches removed (`git worktree remove`, `git branch -d`, no force; the OD-16 subagent tree was unlocked first, as its lock holder was this session). Left on purpose: `task-1095-*`, every `bug-*` tree, and three unmerged `worktree-agent-*` branches of TASK-996 / TASK-985. |
| 2026-11-09 | Console e2e against dev (`admin.taphuynh.dev`): `task-1166-ai-platform` 28/28. Four older provider/model specs fail on pre-redesign locators only (follow-up); no leftovers on dev. |
| 2026-11-09 | The four specs moved to the redesigned screens. Two defects found and fixed (Derive unreachable on the endpoint page; duplicate "Cancel" names). Dev: ai-models 15, task-958 7/7; derive and the Add endpoint axe test wait for the deploy. |
| 2026-11-09 | Wizard search + 100-model cap merged (`35ff3748e`); pushed `cc45bbc1c`. Browser findings F-1 to F-16 fixed in five lanes, merged, artifacts regenerated, pushed `fcc9c3d1a`. |
| 2026-11-09 | Known gap closed: the Add endpoint wizard's model step adds a search filter and the 100-model limit, with a visible reason on disabled boxes. TDD (150-id probe stub); `vitest related` 7 files / 98 tests, console lint and typecheck green. Not deployed, and not tried in a browser. |
| 2026-11-09 | Browser pass 2 on `dev-fcc9c3d1` found N-1 to N-7 (`~/agent-hub/work/hope-v2/research/ai-platform-browser-e2e.md`). N-1 to N-6 fixed in four lanes and merged locally. Gates: console typecheck and build exit 0, lint green, activity integration 13/13, turbo 26 of 30 before the fixture fix; 4 test timeouts, all green alone. Tests were written without a RED run. Not pushed or deployed. N-7 and guard.pii request grouping await the owner. |
| 2026-11-09 | Re-check on `dev-d8f5db9e` (platform admin, dark theme): N-1 to N-6 hold, lane D cause confirmed on live rows (0 of 46 guard.pii requests multi-row after F-10; 4 of 53 before, max 66). New N-8: built-in LM Studio Models tab is empty because `llm:lm-studio` takes the reachability-only probe default. Not fixed. Pipeline 1650 passed on one retry of two scan jobs (image lookup errors). |
| 2026-11-09 | N-8 fixed, approved by the owner in chat: built-in engines (`lm-studio`, `ollama`, `llama-cpp`, `vllm`) read `/v1/models` on Test connection and discover, keeping the old verdict (only 5xx or no answer fails), and their catalogue rows count as registered. `vitest` on ai-provider-connection + ai-model 124 files / 1627 tests, applications typecheck, lint 0 errors. Not deployed. |
| 2026-11-09 | Owner asked for the remaining findings to be fixed on the agent's recommendations. Lane A: an auxiliary-only request groups by trace in list, summary and detail (no schema change); detail reads within 1 h of the id's first row. Lane B: `azure-foundry` label, readable Activity provider filter, attempts note on the Providers tab, drawer no longer says Not downloaded for a provider-served model. After merge: integration 23/23 on Postgres 5433, unit 102 files / 1201 tests, typecheck domains, applications, console, console lint, console and API builds exit 0. e2e not run. Not deployed. |
| 2026-11-09 | Re-check on `dev-6931df13` found three inaccuracies, fixed: Activity filter kept raw ids when the directory label was only the id; a registered LM Studio model read Missing when listed as a variant `x@q4_0`; a reachable engine with no listing (vLLM STT) called its registered model missing. Gates: applications 47 files / 771 tests, console 61 files / 600 tests, typecheck, lint, console build exit 0. Owner decisions recorded: Ollama and TEI off on dev (seed unchanged, it is create-only and TEI is valid for local compose), E2E stub deleted on ArcaAI UAT, BCMCH STT stays on Sarvam cloud, a provider keeps the type it was created with. |
| 2026-11-09 | Final re-check on `dev-6294a19e`: Activity filter names, variant listing and the vLLM STT state all correct. Ticket closed by the owner. `openrouter-ai` on ArcaAI UAT keeps its self-hosted type by owner rule; it sends raw patient data to openrouter.ai, flagged to the owner. |
| 2026-11-20 | Outdated e2e expectation corrected on `fix/dev-2.3-preexisting-e2e`. `task-1166-providers.spec` still asserted "an engine row is not registrable" (400), which F-3 / N-8 reversed in `78822c9da`, so it failed with 201. The refusal case now uses a SYSTEM cloud vendor row (still 400 `PROVIDER_NOT_REGISTRABLE`), and a new F-3 case asserts a seeded engine row registers (201) and removes what it registered. Unit coverage was already in `ai-model.register-from-provider.task1166.test.ts`. |
