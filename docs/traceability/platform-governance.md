# Traceability — Platform Governance, Billing, Safety & Recovery

Purpose: map the platform-admin and tenant-admin governance surfaces that sit beside the core
domains — billing and spend caps, usage analytics, consent, security policy, service accounts,
allowed origins, release and changelog feeds, alert ingestion, tenant checkpoints, model residency
and inference-engine registry, and the feature / action-confirmation matrices. Core platform
operations (audit, throttling, health, queues, webhooks) stay in [`platform-ops.md`](./platform-ops.md).

Last verified: 2026-11-30 against hope-v2@9454ba28f

Route paths are relative to `/api/v1`. Test shorthand is in [`index.md`](./index.md#test-location-shorthand).
`—` means verified-absent.

## Capabilities

### PG1 — Billing, invoices & rate card

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/billing` (`billing-admin.controller.ts`, `rate-card-admin.controller.ts`, `my-billing.controller.ts`); `packages/applications/src/services/billing/billing.service.ts` |
| Prisma models | `BillingInvoice`, `BillingInvoiceLine`, `BillingAdjustment` (`db_main/billing.prisma`), `AiPriceBook` (`db_main/usage-ledger.prisma`) |
| Key API endpoints | `admin/billing/invoices`: `GET`, `GET :id`, `GET spend-status`, `POST compute-draft`, `POST :id/{finalize,void,adjustments}` (`manage:BillingInvoice`); `GET`/`POST admin/billing/rate-card`, `POST …/{id}/supersede` (`manage:AiPriceBook`); tenant: `GET tenants/me/invoices[/{id}]`, `GET tenants/me/spend` (`read:Tenant`) |
| Console | `features/billing` — route `/billing` (tier 10–19) |
| Tests | unit(api): `billing/__tests__/billing.controllers.test.ts`; unit(app): `billing/__tests__/{billing.service,invoice-math,billing-period,allowances}.test.ts`; unit(console): `billing/components/__tests__/billing-screen.test.tsx`; e2e: `task-615-billing-cross-tenant.spec.ts` |

### PG2 — Usage analytics & consumption cost

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/admin-usage` (`admin-usage.controller.ts`, `my-usage.controller.ts`) |
| Prisma models | `AiUsageEvent`, `AiUsageRollupHourly`, `AiUsageRollupDaily` (`db_main/usage-ledger.prisma`) |
| Key API endpoints | `GET admin/usage/{summary,timeseries,top-tenants,cost-per-encounter,provider-latency,byo-activity}` (`manage:UsageAnalytics`); tenant: `GET tenants/me/{usage-summary,usage-burndown,usage-latency,byo-activity}` (`read:Tenant`) |
| Console | `features/consumption-cost` — route `/ai-operations/consumption` (tier 10–19) |
| Tests | unit(api): `admin-usage/__tests__/{admin-usage.controllers,admin-usage.quality.task1188}.test.ts`; unit(console): `consumption-cost/components/__tests__/consumption-cost-screen.test.tsx`, `consumption-cost/api/__tests__/aggregate.test.ts` |

### PG3 — Provider spend caps

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/provider-spend-cap` (`provider-spend-cap-admin.controller.ts`, `my-spend-caps.controller.ts`); `packages/applications/src/services/provider-spend-cap/provider-spend-cap.service.ts` |
| Prisma models | `ProviderSpendCap` (`db_main/provider-spend-cap.prisma`) |
| Key API endpoints | `GET`/`POST admin/tenants/{tenantId}/spend-caps`, `GET`/`PATCH`/`DELETE …/{capId}` (`read`/`manage:ProviderSpendCap`); `GET tenants/me/spend-caps` |
| Console | — (no dedicated feature; read in `features/tenants` (`tenant-usage-tab.tsx`) and `features/platform` (`tenant-dashboard.tsx`)) |
| Tests | unit(api): `provider-spend-cap/__tests__/provider-spend-cap.controllers.task1188.test.ts`; unit(app): `provider-spend-cap/__tests__/{provider-spend-cap.service,provider-spend-meter}.task1188.test.ts`; e2e: `task-959-spend-limit.spec.ts` |

### PG4 — Consent grants

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/consent` (`consent.controller.ts`); `packages/applications/src/services/consent` (`consent-grant.service.ts`, `consultation-consent.service.ts`) |
| Prisma models | `ConsentGrant` (`db_main/consent.prisma`) |
| Key API endpoints | `GET`/`POST admin/consent-grants`, `PATCH admin/consent-grants/{id}/revoke` (`read`/`manage:ConsentGrant`) |
| Console | `features/consent` — route `/consent` (tier 30–49) |
| Tests | unit(api): `consent/__tests__/consent.controller.authorization.test.ts`; unit(app): `consent/__tests__/{consent-grant.service,consent-assert}.test.ts`; unit(console): `consent/components/__tests__/consent-screen.test.tsx`; e2e: `consent-abac.spec.ts` |

### PG5 — Security policy, service accounts & allowed origins

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/security-policy`, `apps/api/src/modules/service-account` (`service-account.controller.ts`, `service-account-token.controller.ts`), `apps/api/src/modules/tenant-allowed-origin`, `apps/api/src/modules/platform-knobs` (`platform-knobs.binder.ts` — log level and CORS origin resolver bound at startup); `packages/applications/src/services/security/secretPolicy/security-policy.service.ts`, `packages/applications/src/services/tenant-allowed-origin/tenant-allowed-origin.service.ts` |
| Prisma models | `GlobalSetting` (security policy), `ServiceAccount` (`db_main/service-account.prisma`), `TenantAllowedOrigin` (`db_main/tenant-allowed-origin.prisma`) |
| Key API endpoints | `GET`/`PUT admin/security/policy` (`read`/`manage:GlobalSetting`); `admin/service-accounts`: `GET`, `POST`, `GET scopes`, `GET`/`PATCH`/`DELETE :id`, `POST :id/rotate`; `POST auth/service-token` (public, client credentials); `admin/allowed-origins`: `GET`, `POST`, `GET posture`, `GET`/`PATCH`/`DELETE :id` (`manage:TenantAllowedOrigin`) |
| Console | `features/security-policy` (`/security-policy`, tier 10–19), `features/service-accounts` (`/service-accounts`, tier 10–19), `features/allowed-origins` (`/allowed-origins`, tier 30–49) |
| Tests | unit(api): `security-policy/__tests__/security-policy.controller.test.ts`, `service-account/__tests__/{service-account.controller,service-account-token.controller}.test.ts`, `tenant-allowed-origin/__tests__/tenant-allowed-origin.controller.test.ts`, `platform-knobs/__tests__/platform-knobs.binder.task610.test.ts`; unit(app): `tenant-allowed-origin/__tests__/tenant-allowed-origin.service.task610.test.ts`; unit(console): `security-policy/components/__tests__/security-policy-screen.test.tsx`, `service-accounts/components/__tests__/service-accounts-screen.test.tsx`, `allowed-origins/components/__tests__/allowed-origins-screen.test.tsx`; e2e: `task-762-service-account-cross-tenant.spec.ts`, `task-1138-service-account-role-guard.spec.ts`, `task-641-allowed-origins-cross-tenant.spec.ts` |

### PG6 — Changelog, service releases & alert ingestion

| Field | Value |
|---|---|
| App / service | `apps/api` ← deploy pipeline / Alertmanager (internal) |
| Key modules | `apps/api/src/modules/changelog` (`changelog.controller.ts`, `changelog-admin.controller.ts`), `apps/api/src/modules/service-release` (`service-release-admin.controller.ts`, `service-release-internal.controller.ts`, `service-release-token.guard.ts`), `apps/api/src/modules/platform-alert` (`platform-alert-internal.controller.ts`, `alertmanager-webhook-token.guard.ts`); `packages/applications/src/services/changelog/changelog.service.ts`, `packages/applications/src/services/platform-alert/platform-alert.service.ts` |
| Prisma models | `ChangelogEntry`, `UserChangelogAcknowledgement`, `ServiceRelease`, `ServiceInstance` (`db_main/platform.prisma`) |
| Key API endpoints | `GET changelog`, `GET changelog/unseen`, `POST changelog/acknowledge`; `POST admin/changelog`, `GET`/`PATCH admin/changelog/{id}`, `POST …/{id}/publish` (`manage:ChangelogEntry`); `GET admin/service-releases`, `…/current`, `…/{serviceName}/history`; internal `POST internal/service-releases`, `POST internal/service-releases/digest`, `POST internal/alerts/alertmanager` (dedicated bearer-token guards) |
| Console | `features/changelog` (`/changelog`, tier 20–29), `features/releases` (`/releases`, tier 20–29) |
| Tests | unit(api): `changelog/__tests__/changelog.controller.test.ts`, `service-release/__tests__/{service-release-admin.controller,service-release-internal.controller,service-release-token.guard}.test.ts`, `platform-alert/__tests__/platform-alert-internal.controller.task1188.test.ts`; unit(app): `changelog/__tests__/changelog.service.task648.test.ts`, `platform-alert/__tests__/platform-alert.service.task1188.test.ts`; unit(console): `changelog/components/__tests__/{changelog-screen,whats-new-dialog}.test.tsx`, `releases/components/__tests__/releases-screen.test.tsx`; e2e: `task-1188-alertmanager-webhook.spec.ts` |

### PG7 — Tenant checkpoints (backup, restore, recovery)

| Field | Value |
|---|---|
| App / service | `apps/api` + object storage (checkpoint archives) |
| Key modules | `apps/api/src/modules/tenant-checkpoint` (`tenant-checkpoint.controller.ts`, `tenant-checkpoint-platform.controller.ts`); `packages/applications/src/services/tenant-checkpoint` (`tenant-checkpoint.service.ts`, `bulk/checkpoint-bulk.service.ts`, `recovery/checkpoint-recovery.service.ts`, `lock/tenant-lock.service.ts`) |
| Prisma models | `TenantCheckpoint`, `TenantCheckpointRestore` (`db_main/tenant-checkpoint.prisma`) |
| Key API endpoints | Tenant: `admin/tenants/{tenantId}/checkpoints` — `GET`, `POST`, `GET`/`DELETE :id`, `POST :id/{cancel,download-url,restore}`, `GET restores[/{restoreId}]`, `POST uploads`, `POST uploads/{id}/{abort,complete}`. Platform (`manage:Tenant`): `admin/tenant-checkpoints/runs` (`GET`, `POST`, `GET {runId}`), `…/archives` (`GET`, `POST adopt`), `POST …/recovery-uploads`, `POST …/{checkpointId}/recover-tenant` |
| Console | `features/tenant-checkpoints` — routes `/checkpoints` (tier 30–49), `/tenant-checkpoints` (tier 10–19) |
| Tests | unit(api): `tenant-checkpoint/__tests__/{tenant-checkpoint,tenant-checkpoint-platform}.controller.test.ts`; unit(app): `tenant-checkpoint/__tests__/{tenant-checkpoint.service,tenant-checkpoint.service.restore}.test.ts`; unit(console): `tenant-checkpoints/components/__tests__/{checkpoints-screen,platform-checkpoints-screen,restore-dialog}.test.tsx`; e2e: `tenant-checkpoints.spec.ts`, `tenant-checkpoints-platform.spec.ts`, `tenant-checkpoints-cross-tenant.spec.ts` |

### PG8 — Model residency & inference-engine registry

| Field | Value |
|---|---|
| App / service | `apps/api` → `apps/vllm` pools, LM Studio / llama.cpp engines |
| Key modules | `apps/api/src/modules/model-residency` (`model-residency.controller.ts`, `vllm-residency.controller.ts`, `model-residency-overview.controller.ts`, `model-residency-history.controller.ts`), `apps/api/src/modules/inference-engines` (`inference-engine-registry.controller.ts`, `inference-engines.controller.ts`); `packages/applications/src/services/model-residency` (`model-residency.service.ts`, `vllm-pools.service.ts`, `autoscale/vllm-autoscale.service.ts`, `capacity/capacity.service.ts`), `packages/applications/src/services/inference-engine/inference-engine-registry.service.ts` |
| Prisma models | `ModelResidencyPolicy` (`db_main/model-residency-policy.prisma`), `InferenceEngine` (`db_main/inference-engine.prisma`) |
| Key API endpoints | `admin/model-residency` (`manage:ModelResidencyPolicy`): `GET`, `GET catalogue/readiness/policies/history/capacity/services`, `POST load[/preview]`, `POST unload`, `POST links`, `PUT pins`, `POST|PATCH|DELETE policies[/{id}]`, `GET operations/{operationId}`; vLLM: `GET`/`POST load`/`POST unload`/`PUT pins`/`GET`+`PUT placement`/`PUT`+`DELETE pools/{pool}`/`GET`+`PUT pools/{pool}/autoscale` under `admin/model-residency/vllm`. Registry: `GET`/`POST admin/inference-engines`, `GET`/`PATCH :id`, `POST :id/retire`; `GET admin/inference-engines/lm-studio/runtime`, `POST …/lm-studio/models/{modelKey}/load` |
| Console | `features/model-residency` (`/model-residency`, `/model-residency/readiness`), `features/inference-engines` (`/inference-engines`, `/ai-services/llama-cpp`), `features/mlflow` (`/ai-services/mlflow`, reads `GET admin/ai-services/mlflow/*` from the `ai-service-admin` module) — all tier 10–19 |
| Tests | unit(api): `model-residency/__tests__/{model-residency.controller.task1005,vllm-residency.controller.task1178,model-residency-overview.controller.task1178}.test.ts`, `inference-engines/__tests__/{inference-engine-registry.controller.task1188,inference-engines.controller.task1005}.test.ts`; unit(app): `model-residency/__tests__/model-residency.catalogue.task1005.test.ts`; unit(console): `inference-engines/components/__tests__/inference-engines-screen.task1188.test.tsx`, `mlflow/components/__tests__/mlflow-screen.test.tsx`, `model-residency/components/__tests__/*`; e2e: `task-1178-model-residency.spec.ts`, `task-1188-inference-engines-cross-tenant.spec.ts` |

### PG9 — Feature-availability matrix, action confirmations, quick start, developer docs

| Field | Value |
|---|---|
| App / service | `apps/api` (`settings-catalog`) + `apps/admin-console` |
| Key modules | `apps/api/src/modules/settings-catalog` (`settings-features.controller.ts`, `settings-action-confirmations.controller.ts`) |
| Prisma models | `GlobalSetting` (`db_main/globalSetting.prisma`) |
| Key API endpoints | `GET admin/settings/features/{matrix,effective}`, `PUT admin/settings/features/matrix`, `GET`/`PUT admin/settings/action-confirmations`, `GET …/effective` (`read`/`manage:GlobalSetting`) |
| Console | `features/feature-availability` (`/features`, tier 10–19), `features/action-confirmations` (`/action-confirmations`, tier 10–19), `features/quick-start` (`/quick-start`, tier 30–49; composes agents, workflow-assignments and context-schema reads), `features/developer-docs` (`/developer`, `/developer/{sdk,invoke,reference}`, tier 20–29; static guides + generated API reference) |
| Tests | unit(api): `settings-catalog/__tests__/{settings-features.controller,settings-action-confirmations.controller.task1057}.test.ts`; unit(console): `feature-availability/components/__tests__/feature-matrix-screen.test.tsx`, `action-confirmations/components/__tests__/action-confirmations-screen.test.tsx`, `quick-start/components/__tests__/quick-start-screen.test.tsx`, `developer-docs/components/__tests__/{developer-overview-screen,sdk-screen,invoke-guide-screen}.test.tsx` |
