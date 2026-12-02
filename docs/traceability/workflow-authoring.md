# Traceability — Workflow, Template & Context-Schema Authoring

Purpose: map the tenant authoring plane around workflows (assignments, invariant rules, node
registry, runs, sandbox runs, test fixtures), documentation templates, consultation context
schemas, governed prompts / the prompt inspector, and agent promotion to code and tests. Execution
of a workflow on the harness is traced in [`harness.md`](./harness.md); the end-to-end flows are in
[`workflows.md`](./workflows.md).

Last verified: 2026-11-30 against hope-v2@9454ba28f

Route paths are relative to `/api/v1`. Test shorthand is in [`index.md`](./index.md#test-location-shorthand).
`—` means verified-absent. All rows below are content (cloned per tenant), not configuration — see
`.claude/rules/00-project-context.md`.

## Capabilities

### WA1 — Workflow assignments & invariant rules

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/workflow-assignment`, `apps/api/src/modules/workflow-invariant-rule`, `apps/api/src/modules/workflow-node` (node-type registry read); `packages/applications/src/services/workflow-assignment/workflow-assignment.service.ts`, `packages/applications/src/services/workflow-invariant-rule/workflow-invariant-rule.service.ts` |
| Prisma models | `WorkflowAssignment`, `WorkflowAssignmentChange` (`db_main/workflow-assignment.prisma`), `WorkflowInvariantRule` (`db_main/workflow-invariant-rule.prisma`) |
| Key API endpoints | `admin/workflow-assignments`: `GET`, `POST`, `PATCH` (bulk), `GET`/`DELETE :id`, `PATCH :id/default` (`manage:WorkflowAssignment`). `admin/workflow-invariant-rules`: `GET`, `POST`, `GET`/`PATCH`/`DELETE :id` (`manage:WorkflowInvariantRule`). `GET admin/workflow-nodes` (`read:WorkflowDefinition`) |
| Console | `features/workflow-studio` — routes `/workflow-studio`, `/workflow-studio/assignments`, `/workflow-studio/[definitionId]` (tier 30–49) |
| Tests | unit(api): `workflow-assignment/__tests__/{workflow-assignment.controller,workflow-assignment.set-default.task1102}.test.ts`, `workflow-node/__tests__/workflow-node.controller.test.ts`; unit(app): `workflow-assignment/__tests__/{workflow-assignment.service,workflow-assignment.resolution,workflow-assignment.sets.task1102}.test.ts`, `workflow-invariant-rule/__tests__/workflow-invariant-rule.service.test.ts`; unit(console): `workflow-studio/**/__tests__/*` |

### WA2 — Workflow runs, trace & gate approval

| Field | Value |
|---|---|
| App / service | `apps/api` ← `apps/harness` (Temporal) |
| Key modules | `apps/api/src/modules/workflow-run` (`workflow-run.controller.ts`); `packages/applications/src/services/workflow-run` (`workflow-run.service.ts`, `workflow-run-result-retention.service.ts`) |
| Prisma models | `WorkflowRun` (`db_main/workflow-run.prisma`) |
| Key API endpoints | `GET admin/workflow-runs`, `GET admin/workflow-runs/{runId}`, `GET …/{runId}/trace`, `GET …/{runId}/gate` (`read:WorkflowRun`), `POST …/{runId}/gate/approve` (`update:Consultation`) |
| Console | `features/workflow-runs` — routes `/workflow-runs`, `/workflow-runs/[runId]` (tier 30–49): trace, node drawer, replay scrubber, gate approval panel |
| Tests | unit(api): `workflow-run/__tests__/workflow-run.controller.test.ts`; unit(app): `workflow-run/__tests__/{run-trace-access.task1038,run-start-limits.task1038,workflow-run.acting-user.task950}.test.ts`; unit(console): `workflow-runs/components/__tests__/{failure-panel,gate-approval-panel,run-node-detail-drawer}.test.tsx`; e2e: `task-723-workflow-runs-cross-tenant.spec.ts`, `workflow-run-result-cross-tenant.spec.ts` |

### WA3 — Workflow sandbox runs & test fixtures

| Field | Value |
|---|---|
| App / service | `apps/api` ← `apps/harness` |
| Key modules | `apps/api/src/modules/workflow-sandbox-run` (`workflow-sandbox-run.controller.ts`, `workflow-sandbox-stream.service.ts`), `apps/api/src/modules/workflow-test-fixture`; `packages/applications/src/services/workflow-sandbox-run/workflow-sandbox-run.service.ts`, `packages/applications/src/services/workflow-test-fixture/workflow-test-fixture.service.ts` |
| Prisma models | `WorkflowRun` (sandbox kind), `WorkflowTestFixture` (`db_main/workflow-test-fixture.prisma`) |
| Key API endpoints | `POST admin/workflow-definitions/{definitionId}/sandbox-runs` (`create:WorkflowRun`), `GET …/sandbox-runs/{runId}`, `GET …/{runId}/stream` (SSE), `POST …/{runId}/cancel` (`update:WorkflowRun`). `admin/workflow-test-fixtures`: `GET`, `POST`, `GET`/`PATCH`/`DELETE :id` (`manage:WorkflowTestFixture`) |
| Console | `features/workflow-studio` test tab (`components/test-tab/`, tier 30–49) |
| Tests | unit(api): `workflow-sandbox-run/__tests__/workflow-sandbox-run.controller.test.ts`, `workflow-test-fixture/__tests__/workflow-test-fixture.controller.test.ts`; unit(app): `workflow-sandbox-run/__tests__/workflow-sandbox-run.service.test.ts`, `workflow-test-fixture/__tests__/{workflow-test-fixture.service,workflow-test-fixture.service.encryption}.test.ts`; unit(console): `workflow-studio/components/test-tab/__tests__/test-tab.test.tsx` |

### WA4 — Documentation templates (definition, assignment, per-user preference)

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/document-template`, `apps/api/src/modules/document-template-assignment`, `apps/api/src/modules/document-template-preference`; `packages/applications/src/services/document-template` (`document-template.service.ts`, `resolution/document-template-resolution.service.ts`), `packages/applications/src/services/document-template-assignment` (`document-template-assignment.service.ts`, `document-template-assignment-self.service.ts`) |
| Prisma models | `DocumentTemplate`, `DocumentTemplateVersion` (`db_main/document-template.prisma`), `DocumentTemplateAssignment` (`db_main/document-template-assignment.prisma`) |
| Key API endpoints | `admin/document-templates`: `GET`, `POST`, `GET`/`PATCH`/`DELETE :id`, `POST :id/{pin,preview,publish}`, `GET :id/{usage,versions}` (`manage:DocumentTemplate`). `admin/document-template-assignments`: `GET`, `POST`, `GET resolve`, `GET`/`PATCH`/`DELETE :id`. Self-service: `GET tenants/me/document-template[s]`, `GET`/`PUT`/`DELETE users/me/document-template-assignments[/{visitTypeKey}]` |
| Console | `features/document-templates` — route `/document-templates` (tier 30–49); per-user choice in `features/account` (`my-note-templates-section`) |
| Tests | unit(api): `document-template/__tests__/{document-template.preview.task1082,document-template.usage.task1081}.test.ts`, `document-template-assignment/__tests__/admin-document-template-assignment.controller.test.ts`, `document-template-preference/__tests__/document-template-preference.controller.task1102.test.ts`; unit(app): `document-template/__tests__/{document-template.service,document-template-compiler,document-template-preview.task1082}.test.ts`, `document-template-assignment/__tests__/document-template-assignment.service.test.ts`; unit(console): `document-templates/components/__tests__/{document-templates-screen,template-preview.task1082,assignments.task1102}.test.tsx` |

### WA5 — Consultation context schemas

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/consultation-context-schema` (`consultation-context-schema.controller.ts`); `packages/applications/src/services/consultation-context-schema/consultation-context-schema.service.ts` |
| Prisma models | `ConsultationContextSchema`, `ConsultationContextSchemaVersion` (`db_main/consultation-context-schema.prisma`) |
| Key API endpoints | `admin/consultation-context-schemas`: `GET`, `POST`, `GET`/`PATCH`/`DELETE :id`, `POST :id/{pin,publish}`, `GET :id/{usages,versions}` (`manage:ConsultationContextSchema`); `GET tenants/me/context-schema` |
| Console | `features/context-schemas` — routes `/context-schemas`, `/context-schemas/[id]` (tier 30–49) |
| Tests | unit(api): `consultation-context-schema/__tests__/consultation-context-schema.controller.test.ts`; unit(app): `consultation-context-schema/__tests__/{consultation-context-schema.service,consultation-context-schema.usages.task982}.test.ts`; unit(console): `context-schemas/components/__tests__/{context-schemas-screen,context-schema-detail-screen,publish-confirm-dialog.task1057}.test.tsx` |

### WA6 — Governed prompts & prompt inspector

| Field | Value |
|---|---|
| App / service | `apps/api` ← `apps/harness` / `apps/text` (internal verify) |
| Key modules | `apps/api/src/modules/governed-prompt` (`governed-prompt-internal.controller.ts`), `apps/api/src/modules/prompt-inspector` (`composed-prompt-admin.controller.ts`, `prompt-preview.controller.ts`); `packages/applications/src/services/governed-prompt/governed-prompt-registry.service.ts`, `packages/applications/src/services/composed-prompt/composed-prompt.service.ts` |
| Prisma models | `GovernedPromptPiece` (`db_main/governed-prompt.prisma`), `ComposedPromptRecord` (`db_main/composed-prompt.prisma`) |
| Key API endpoints | `POST internal/governed-prompts/verify` (service token); `GET admin/composed-prompts[/{id}]`, `POST admin/consultations/{consultationId}/prompt-preview` (`read:Consultation`) |
| Console | `features/consultations` (`components/prompt-inspector.tsx`; test `components/__tests__/prompt-inspector.task1035.test.tsx`) |
| Tests | unit(api): `governed-prompt/__tests__/governed-prompt-internal.controller.task1047.test.ts`, `prompt-inspector/__tests__/prompt-inspector.controllers.task1035.test.ts`; unit(app): `governed-prompt/__tests__/governed-pieces.task1047.test.ts`; e2e: `prompt-inspector-cross-tenant.spec.ts` |

### WA7 — Agent promotion to SYSTEM

| Field | Value |
|---|---|
| App / service | `apps/api` |
| Key modules | `apps/api/src/modules/agent-promotion` (`agent-promote-to-system.controller.ts`, `agent-promotion.controller.ts`); `packages/applications/src/services/agentPromotion/agent-promote-to-system.service.ts` |
| Prisma models | `AgentPromotion` (`db_main/department-agent.prisma`) |
| Key API endpoints | `POST admin/agents/promote-to-system` (`manage:Agent`, platform admin); `GET`/`POST admin/agent-promotions`, `GET admin/agent-promotions/{id}` (`manage:WorkflowDefinition`) |
| Console | — (API-only; no console feature calls these routes) |
| Tests | unit(api): `agent-promotion/__tests__/{agent-promote-to-system.controller.task930,agent-promotion.controller}.test.ts`; e2e: `task-663-agent-promotion-cross-tenant.spec.ts` |
