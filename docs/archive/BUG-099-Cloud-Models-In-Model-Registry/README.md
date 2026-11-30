# BUG-099: Cloud Models In Model Registry

**Status:** Review (merged `a425d7c37`; registry tab verified live on `dev-6085c473`; no real generation through a cloud model; the temperature comment is tracked in TASK-1155 and not verified live)
**Type:** bugfix · **Tier:** Standard · **Issue:** ArcaAI/project-hope#99 · **Base:** `dev-2.3`

## Approval Record

The owner approved this fix on 2026-11-04, relayed by the orchestrator's brief.

| Decision | Ruling |
|---|---|
| OD-1 | Add a fourth "Cloud provider" tab that posts to the existing `POST admin/ai-models`. |
| OD-2 | No credential field. Keys stay on AI providers, and the tab says so with a link. |
| OD-3 | No API contract change: `ModelRegistrationSource` is unchanged and the tab type is local to the sheet. |

## Requirement Analysis

A platform admin could not register a cloud-hosted model at SYSTEM tier from the console. The sheet offered Hugging Face, MLflow and Local path, and `AiProviderConnectionService.declareModels` refuses SYSTEM with "Platform models are declared in /admin/ai-models".

**Acceptance criteria**

- Given the Register model sheet, when it opens, then "Cloud provider" is its fourth tab.
- Given provider, vendor model id, task type and display name, when Register is pressed, then `POST admin/ai-models` receives a CLOUD row with a `wireModelId`, a derived slug and no weights.
- Given the tab, then it has no key field, and it says keys live on AI providers with a link to `/ai-providers`.
- Given an incomplete form, then Register is disabled and the reason is shown beside it.
- Given a refusal from the gateway, then its message is shown in the sheet and the form is kept.
- Given a provider with no enabled, keyed SYSTEM connection, then the tab says so plainly.

**Out of scope:** the issue's suggested endpoint, API version and API key fields. Those are connection facts, and AI providers owns them. Document templates. The tenant view.

**Who can open the sheet:** only `ManageModelsScreen`, which `AiModelsScreen` shows when `GET admin/ai-models/access` answers `canManage`. Every other admin gets the read-only registry, so the tenant view is unchanged. The service also asserts a platform admin on the write.

## Current State Evaluation

- `CreateModelRequest` requires `category`, `modelType`, `source`, `sourceUri`, `format`, `libraryName`, `servedBy` and `deploymentKind`, and the service requires `wireModelId` for CLOUD. The factory starts a CLOUD row as `NOT_APPLICABLE` for availability.
- `buildByoModelProps` (`byo-model-declaration.ts`) already decides what a declared cloud row looks like, and seeded cloud rows hold the same values.
- `createModel` existed in the console client with no hook and no caller.
- Tests pinning the tab list: only `register-model-sheet.task1023.test.tsx`. `ai-models-a11y.task1019.test.tsx`, `manage-models-screen.test.tsx` and the e2e spec address tabs by name and needed no change.

## Implementation Plan

Test list, one per criterion, in `register-model-sheet.task1023.test.tsx`; mirror parity in `cloud-model-registration.bug099.test.ts`. Test-impact map: the sheet's test file only.

## Implementation Summary

**Provider list.** `cloudProvidersFor(service)` from `features/ai-providers/components/provider-meta.ts`, the list the AI providers cards render from, for `llm`, `stt` and `tts`. An option is the (capability, vendor) pair, because `azure` is Azure OpenAI under `llm` and Azure Speech under `tts`, and a connection belongs to one capability. `embeddings` is excluded: no workload executes a row for it (`BYO_DECLARABLE_SERVICES`).

**Task types.** `MODEL_TASK_TYPES_BY_SERVICE` from `features/ai-providers/api/types.ts`. The task defaults to the capability's first and resets when the capability changes.

**Row shape.** `cloud-model-wiring.ts` mirrors the library, served-by and category tables, because no route serves them and the console cannot import `@arcaai/applications`. `cloud-model-registration.bug099.test.ts` pins the mirror to `buildByoModelProps` and to the real `CreateModelRequest` validation.

**Slug.** `<provider>-<vendor id>` in the registry's grammar, matching `byoModelSlug`. The provider prefix is needed because one vendor id can exist on two vendors. It is shown in the summary and can be overridden under Advanced, as on the other tabs.

**Connection check.** A local read of `GET admin/providers/:service?tenantId=<SYSTEM>`, the same shape as `getModelRegistryConnectionStatus`. Only the provider's DEFAULT row counts. A failed read says it could not check, and does not claim either answer.

**Missing key does not block registering (decision for review).** A SYSTEM catalogue row is also served by a tenant's own key, so the row is valid without a platform key, and an admin may register before adding the key. The tab says so and links to AI providers.

**Cross-feature import (deviation).** `13-nextjs-apps.md` says features never import each other. The brief forbids a second provider list when one can be imported, so the panel imports those two constants from `features/ai-providers`. Precedents exist (`tenants` from `users`, `platform` from `audit-logs`). The connection read stays local, per the rule.

### Behaviour to know about

- A taken slug is a 400 on this route, where the other sources answer 409 `SLUG_TAKEN`. The panel handles both.
- `AiModelService.create` checks slugs with `findBySlug`, which reads ENABLED rows only, so a slug held by a disabled or unregistered row reaches the unique index. Not exercised here.
- A platform slug such as `openai-gpt-4o` equals what a tenant's default connection generates for that id, so the tenant's declaration gets the existing `BYO_SLUG_SHADOWS_PLATFORM` refusal with its `byo-` suggestion.

### Known limits

- **Azure OpenAI at SYSTEM tier uses the connection's deployment.** `overrideForModel` (`text-generation-spec.ts:148`) keeps the connection's `deployment_name` for a SYSTEM row, and `azure_openai.py:193` prefers it over the request's model. So when the connection names a deployment, every platform Azure OpenAI model calls that deployment and the vendor model id is not what is called. Read from the code, not run. The coordinator ruled on 2026-11-04 that routing stays as it is: the tab warns, naming the deployment, when it differs from the id entered, and does not block.
- **Cloud rows display "Source: Local".** The edit sheet shows it, as for seeded cloud rows, because `AiModelSource` has no cloud member.

### Files changed

- `apps/admin-console/src/features/ai-models/components/register-model-sheet.tsx`
- `apps/admin-console/src/features/ai-models/components/register-cloud-panel.tsx` (new)
- `apps/admin-console/src/features/ai-models/components/cloud-model-wiring.ts` (new)
- `apps/admin-console/src/features/ai-models/api/{client,hooks,keys,types}.ts`
- `apps/admin-console/src/features/ai-models/components/__tests__/register-model-sheet.task1023.test.tsx`
- `packages/applications/src/services/ai-model/dto/__tests__/cloud-model-registration.bug099.test.ts` (new)

No migration. No route, DTO or generated-artifact change.

### Gate evidence (stage 2)

```
RED   register-model-sheet.task1023.test.tsx   Tests  17 failed | 14 passed (31)
GREEN register-model-sheet.task1023.test.tsx   Tests  31 passed (31)
GREEN cloud-model-registration.bug099.test.ts  Tests  24 passed (24)
PROOF the same test, azure-foundry mirror deliberately wrong:
      AssertionError: libraryName: expected 'azure-speech' to deeply equal 'azure-foundry'
RELATED vitest related (console, 7 changed files)  Test Files 18 passed (18), Tests 178 passed (178)
TYPECHECK @arcaai/admin-console, @arcaai/applications  clean
LINT  @arcaai/admin-console  eslint src --max-warnings 0  clean
```

**NOT RUN:** a running app, both themes and the manual keyboard pass (no app or infra started on the shared machine); Playwright e2e; stage 3. ESLint ignores the new test file in `packages/applications`, so it was not linted.

## Follow-ups

- Add an e2e case for the tab beside the MLflow and Local path cases in `apps/admin-console/tests/e2e/ai-models.spec.ts`.

## Change History

- 2026-11-04: Cloud provider tab added, test first. Status set to Review.
- 2026-11-04: Added the Azure OpenAI deployment warning and recorded the known limits. The gate evidence above predates this change; the sheet's test file now holds 37 tests.
- 2026-11-04: Deployed on `dev-454d4d73`. Not exercised live: the stored platform session had expired, and the browser pane refused `admin-dev.taphuynh.dev`.
- 2026-11-04: Verified live on `dev-6085c473` as `super_admin`: the tab renders with no key field and a link to AI providers, warns that OpenAI has no platform key, and created SYSTEM row `openai-bug099-verify-model` (`deploymentKind=CLOUD`, `wireModelId=bug099-verify-model`, `TEXT_GENERATION`), shown in the grid. Unregistered through the UI; status `DELETED`. Keyboard pass and light theme not run.
- 2026-11-05: Issue audit corrected the stale status header. Fix confirmed in deployed `ddcbf4dce`.
