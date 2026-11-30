# Traceability — Guardrail Policy, Evaluations & Notices

Purpose: map the guardrail control plane (platform policy + guard-model selection, per-tenant
availability and policy, evaluation ledger, clinician-facing notices and holds) and the NLP task
instruction overrides to code and tests. The guardrail runtime engine itself (`apps/guardrail`) and
how generation paths call it are traced in [`summarization.md`](./summarization.md); model policy is
in `docs/architecture/guardrail-model-policy.md`.

Last verified: 2026-11-30 against hope-v2@9454ba28f

Route paths are relative to `/api/v1`. Test shorthand is in [`index.md`](./index.md#test-location-shorthand).
`—` means verified-absent.

## Capabilities

### GR1 — Platform guardrail policy, judge lanes & guard-model selection

| Field | Value |
|---|---|
| App / service | `apps/api` (platform-admin plane) → `apps/guardrail` |
| Key modules | `apps/api/src/modules/guardrail-policy` (`guardrail-policy.controller.ts`, `guardrail-model-selection.controller.ts`, `guardrail-metrics.controller.ts`); `packages/applications/src/services/guardrail-policy` (`guardrail-policy.service.ts`, `guardrail-model-selection.service.ts`, `guardrail-monitoring.service.ts`, `guard-model-test-lease.service.ts`, `guardrail-evaluation-reconciler.service.ts`) |
| Prisma models | `GuardrailPolicyRevision` (`db_main/guardrail-evaluation.prisma`); policy values live in `GlobalSetting` (`db_main/globalSetting.prisma`) |
| Key API endpoints | `GuardrailPolicyController` (`read`/`update` `AiModel`): `GET admin/guardrail/policy-keys[/{key}]`, `PUT …/{key}`, `POST …/{key}/reset`, `POST …/reset`, `GET …/{key}/revisions`, `POST …/{key}/revisions/{revisionId}/restore`, `GET`/`PUT admin/guardrail/judge-lanes`, `GET`/`PUT`/`POST …/reset admin/guardrail/judge-models/{modelId}/judge-meta`, `POST admin/guardrail/dry-run`. `GuardrailModelSelectionController`: `GET`/`PUT admin/guardrail/model-selection`, `POST …/restore`, `POST …/test`. `GuardrailMetricsController`: `GET admin/guardrail/metrics/{activity,evaluations,health,performance,posture}` |
| Console | `features/guardrail-control` — route `/guardrails/control` (tier 10–19, global): policy, models, monitoring and dry-run tabs |
| Tests | unit(api): `guardrail-policy/__tests__/{guardrail-policy.controller.task1050,guardrail-model-selection.controller.task1161}.test.ts`; unit(app): `guardrail-policy/__tests__/{guardrail-model-selection.service.task1161,guard-model-capability.task1161,guard-model-test-lease.task1161,guardrail-monitoring.service.task1050,guardrail-monitoring.posture.task1163,guardrail-evaluation-reconciler.task1050}.test.ts`; unit(console): `guardrail-control/components/__tests__/{guardrail-control-screen.task1050,models-tab.task1161,monitoring-tab.task1163}.test.tsx`; e2e: `task-1050-platform-guardrail-policy.spec.ts`, `task-1163-guardrail-posture-cross-tenant.spec.ts` |

### GR2 — Tenant guardrail availability & tenant policy

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/guardrail-availability` (`guardrail-availability.controller.ts`), `apps/api/src/modules/guardrail-tenant-policy` (`guardrail-tenant-policy.controller.ts`, `guardrail-rule-test.controller.ts`); `packages/applications/src/services/guardrail-availability` (`guardrail-availability.service.ts`, `guardrail-tenant-policy.service.ts`, `guardrail-rule-test.service.ts`) |
| Prisma models | `TenantGuardrailPolicy` (`db_main/guardrail-availability.prisma`) |
| Key API endpoints | Platform: `GET admin/guardrail/availability` and `…/catalogue` (`read:Tenant`), `GET`/`PUT admin/guardrail/availability/{tenantId}` (`update:Tenant`). Tenant admin: `GET`/`PUT admin/guardrail/policy` (`read`/`manage:TenantGuardrailPolicy`), `POST admin/guardrail/screen` (rule test) |
| Console | `features/guardrail-rules` — route `/guardrails` (tier 30–49, tenant); availability is edited in `features/guardrail-control` |
| Tests | unit(api): `guardrail-availability/__tests__/guardrail-availability.controller.test.ts`, `guardrail-tenant-policy/__tests__/{guardrail-tenant-policy,guardrail-rule-test}.controller.task1050.test.ts`; unit(app): `guardrail-availability/__tests__/{guardrail-availability.service,guardrail-availability.v2.task1050,guardrail-tenant-policy.service.task1050,guardrail-rule-test.service.task1050}.test.ts`; unit(console): `guardrail-rules/components/__tests__/guardrail-rules-screen.test.tsx`; e2e: `task-1050-tenant-guardrail-policy-cross-tenant.spec.ts` |

### GR3 — Evaluation ledger, notices & holds

| Field | Value |
|---|---|
| App / service | `apps/api` ← `apps/guardrail` / `apps/text` / `apps/harness` (internal ingest) |
| Key modules | `apps/api/src/modules/guardrail-evaluation-internal` (`guardrail-evaluation-internal.controller.ts`), `apps/api/src/modules/guardrail-notice` (`guardrail-notice.controller.ts`, `admin-guardrail-evaluation.controller.ts`); `packages/applications/src/services/guardrail-evaluation` (`guardrail-evaluation-ingest.service.ts`, `guardrail-evaluation-admin.service.ts`), `packages/applications/src/services/guardrail-notice` (`guardrail-notice.service.ts`, `guardrail-hold.service.ts`) |
| Prisma models | `GuardrailEvaluation`, `GuardrailNotice` (`db_main/guardrail-evaluation.prisma`) |
| Key API endpoints | Internal ingest: `POST internal/guardrail/evaluations` (service-token guarded, `@ApiExcludeController`). Clinician: `GET consultations/{id}/guardrail-notices`, `POST consultations/{id}/guardrail-notices/{noticeId}/ack`, `POST consultations/{id}/guardrail-hold/resume`. Admin read: `GET admin/consultations/{id}/guardrail-evaluations`, `…/{evaluationId}/withheld`, `GET admin/consultations/{id}/guardrail-notices` (`read:Consultation`) |
| Console | consultation activity inspector (`features/consultations/components/__tests__/consultation-activity-guardrail.task1050.test.tsx`); run-level panel in `features/workflow-runs` (`run-guardrail-panel`) |
| Tests | unit(api): `guardrail-evaluation-internal/__tests__/guardrail-evaluation-internal.controller.task1050.test.ts`, `guardrail-notice/__tests__/guardrail-notice.controller.task1050.test.ts`; unit(app): `guardrail-notice/__tests__/{guardrail-hold-round2.task1050,guardrail-hold-rules.multicheck.task1050,guardrail-hold.run-scope.task1072}.test.ts`; e2e: `task-1050-guardrail-notices-cross-tenant.spec.ts` |

### GR4 — NLP task instruction overrides

| Field | Value |
|---|---|
| App / service | `apps/api` → `apps/nlp` |
| Key modules | `apps/api/src/modules/nlp-task-instructions` (`nlp-task-instructions-admin.controller.ts`) |
| Prisma models | `TenantNlpTaskInstructions` (`db_main/tenant-nlp-task-instructions.prisma`) |
| Key API endpoints | `GET admin/nlp-task-instructions/row` (`read:TenantNlpTaskInstructions`), `PUT admin/nlp-task-instructions/row` (`manage:TenantNlpTaskInstructions`) |
| Console | — (no dedicated console feature) |
| Tests | unit(api): `nlp-task-instructions/__tests__/nlp-task-instructions-admin.controller.test.ts` |
