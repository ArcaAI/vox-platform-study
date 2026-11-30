# TASK-1081 — Where Used Lookups

**Status:** Review (prompt + document templates; AI models not in this lane) · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Admins can't see what depends on a prompt template, document template or AI model before changing, deleting or unloading it. Audits: TASK-1080 C5 F22 (prompt delete confirm admits it can't tell), document templates (no where-used), C4 F27 (BYO model removal uses `GET admin/ai-models/:id/usage`, which covers models only).

## Current State Evaluation
Only `GET admin/ai-models/:id/usage` and `GET admin/agents/:slug/versions/:n/usage` exist. Prompt templates are pinned by agents (`instruction` fragments, `promptTemplateId`), department slots and workflow `core.agent` prompt pins (`PUT …/nodes/:nodeId/prompt`); document templates by tenant default + consultation context schemas.

## Implementation Plan
1. Backend: `GET admin/prompt-templates/:id/usage`, `GET admin/document-templates/:id/usage` → `{ count, agents[], workflows[], departments[] }` (tenant-scoped, 404-over-403, read ability on the resource); one repository query per relation, no N+1; e2e cross-tenant spec. 2. Console: show counts + names in delete/deprecate/unpublish confirms and a "Used by" section in each drawer (C5 F22, document templates, models). Best practice: show consequences before a destructive action (Nielsen 5), never block on a failed lookup — say it could not be checked.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Discovery (relations map) | `hope-scout` | haiku |
| Backend routes + tests | `hope-lane-deep` | sonnet, high |
| Console confirms + drawers | `hope-lane` | sonnet |
| Review (security/tenancy) | `hope-reviewer` | sonnet |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Implementation Summary

**Scope of this lane:** prompt templates and document templates (backend + console). The model half
(C4 F27 — BYO model removal reading `GET admin/ai-models/:id/usage`) was not part of this lane.

### Relations found (read from the code, not assumed)
| Template | Referrer | Where the binding lives |
|---|---|---|
| Prompt | Agent version | `Agent.instruction` JSON: `promptTemplateId` (single) or `fragments[].promptTemplateId` (composite) — read through `boundTemplateRefs` from `@arcaai/workflow-contract` |
| Prompt | Workflow version | `WorkflowDefinition.graph` JSON: `promptTemplateId` on a node, a `core.action` delegate or a policy (any depth, so the graph is walked for the key) |
| Prompt | Department | scalar columns `preSummaryPromptId`, `newPatientPromptId`, `revisitPromptId`, `dnaWritingStylePromptId`, plus the department the template is itself the default for (`PromptTemplate.departmentId`) |
| Document | Agent version | `Agent.instruction.documentTemplate.slug` |
| Document | Workflow version | node config `documentTemplateId` (row id) or `documentTemplateSlug` |
| Document | Tenant default | `DocumentTemplate.isDefault` |
Consultation context schemas do NOT reference document templates (no column or key); consultation sections stamp `documentTemplateVersionId` for documents already produced, which is history, not a dependency.

### Backend
- `GET admin/document-templates/:id/usage` → `{ count, isTenantDefault, agents[{slug,versionNumber,status}], workflows[{id,slug,versionNumber}] }`.
- `GET admin/prompt-templates/:id/where-used` → `{ count, agents[], workflows[{id,…}], departments[{id,name,slots[]}] }`.
  **Path deviation from the brief (`…/usage`):** `GET admin/prompt-templates/:id/usage` already exists and is the all-time run statistic, which the console grid calls once per ROW. Merging the tenant-wide agent/workflow scan into it would run that scan for every visible row, so the lookup is a sibling route. The document route has no such collision and keeps `/usage`.
- `count` counts distinct agent / workflow LINEAGES (+ departments, + 1 for the tenant default), so four versions of one agent are one referrer; the arrays are version rows (any non-deleted status — a deprecated version keeps running where it is pinned).
- `workflows[].id` is an addition to the brief's `{slug, versionNumber}`: Workflow Studio is addressed by definition row id (`/workflow-studio/:id`), so without it the console could not link.
- `TemplateUsageService` (`packages/applications/src/services/template-usage/`): repository-only, ONE read per relation (`AgentRepository.findInstructionRowsForTenant`, `WorkflowDefinitionRepository.findGraphRowsForTenant`, `DepartmentRepository.findReferencingPromptTemplate`), each projecting identity + the one JSON column walked (no `compiledConfig` etc.). The template is resolved first; unknown id and another tenant's id are one 404 and nothing else is read. Relations are read in the TEMPLATE's tenant.
- Authz: both routes inherit the controllers' class gate — `manage:PromptTemplate` / `manage:DocumentTemplate`, `@ForbidApiKey()`, `svc:admin:{prompt,document}-template:manage` — the admin-plane read posture of the sibling GETs (the prompt controller is deliberately `manage`, not `read`, so clinicians holding `read:PromptTemplate` cannot reach it).
- Tests: `template-usage-reads.task1081.test.ts` (domains, 7), `template-usage.task1081.test.ts` (applications, 15), controller tests (api), `apps/api/tests/e2e/task-1081-template-usage-cross-tenant.spec.ts` (written, NOT run).

### Console
- Shared `@/shared/where-used` (`WhereUsedPanel` + group builders): four states — checking (skeleton), **couldn't check** (said in words, with Retry; never rendered as "unused"), unused, used (counted, grouped, versions folded per slug, linked to `/agents?slug=`, `/workflow-studio/:id`, `/departments?dept=`).
- Prompt templates: delete confirm shows the panel (the C5 F22 placeholder sentence "HOPE cannot show which agents… use this prompt" is gone); detail drawer gains a **Used by (n)** tab (`?atab=used-by`).
- Document templates: delete confirm shows the panel; detail drawer gains a **Used by (n)** tab (`?dttab=used-by`); the tenant-default case is shown as its own row.
- A failed lookup never blocks the action: the type-to-confirm delete stays armable (tested).
- Neither feature has a deprecate/unpublish action, so delete is the only confirm that needed it.

### Not done / follow-ups
- The five generated API artifacts (route-manifest, openapi, portal, `vox-node gen:admin`) were NOT regenerated by this lane — the lane forbids it; the orchestrator must run `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin` and the three `:check` commands after merge.
- Model where-used (C4 F27) still uses `ai-models/:id/usage` and is a separate lane.
- Not verified in a running console or against a live gateway.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — prompt + document template where-used implemented (backend, shared console panel, delete confirms, Used by tabs); status Review.
