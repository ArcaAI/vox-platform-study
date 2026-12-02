# TASK-1085 — Test Unsaved Prompt

**Status:** Review · **Type:** feature · **Branch:** `dev-2.2`
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Admins can only test the SAVED prompt draft; there is no edit → test → save loop (TASK-1080 C5 F06, C1 #28 model override picker).

## Current State Evaluation
`POST admin/prompt-templates/:id/test` tests stored versions only. Composed prompts are governed (guardrail screening, R1) — an inline body must be screened before any provider call.

## Implementation Plan
1. Backend: accept an inline `{ content, variables }` on the test route (dry-run and live), screened through the governed-prompt path synchronously, never persisted, audited as a test. 2. Console: "Test this edit" in the Overview tab while dirty. 3. Expose provider-native model ids in the model catalogue so C1's "Try with another model" becomes a picker. Best practice: test-before-save (Doherty threshold; no context switch); clearly label results as from an unsaved edit.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Design (governance of inline prompts) | `Plan` | opus, medium |
| Backend route | `hope-lane-deep` | opus, medium |
| Console | `hope-lane` | sonnet |
| Review (security/guardrail) | `hope-reviewer` | opus, low |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.

## Design (lane decision, 2026-10-21)

| Question | Decision |
|---|---|
| Wire shape | `inline: { content, variables }` on `POST :id/test` AND `POST :id/test/finalize` (`InlinePromptTestOverride`, same bounds as the update DTO: content ≤ 50 000, `variables` = typed declaration ARRAY). The existing top-level `variables` stays the sample VALUES. Mutually exclusive with `versionNumber` (400). |
| Governance (R1) | Screened in `startPromptTemplateTest` right after the local render (syntax / missing-variable 400s stay first) and BEFORE model resolution, quota or any TEXT call — dry runs included. Uses `IGovernedPromptRegistry.validateAuthoredPieces` (screen, NEVER register: an unsaved body must not become a governed digest) on the pointer-rendered body (`templateBodyPieces`), under the template's tenant, like approve. No `judgeMedicalScope` (TASK-1059 I-2: save paths only). |
| Failure shape | Identical to approve: 409 `{ reason: 'PROMPT_SCREENING_REFUSED', code, findings }`; 503 `{ code: 'PROMPT_SCREENING_UNAVAILABLE', findings }`. Advisory findings pass. No registry / no `validateAuthoredPieces` wired → 503 (fail-closed). |
| Persistence | Nothing written at submit. Finalize with `inline` scores against the edit, meters (`PROMPT_TEST` ledger trigger) and writes a `PromptUsageRecord` with `_metadata { source: 'PROMPT_TEST', inline: true, runMetrics }`, but does NOT stamp `lastTest*` or bump `_version` (those describe the saved draft). Audit = `ResourceViewed` with `forceAuditLog: true`, `data { action: 'test', inline: true, score }` — no prompt text. |
| Guards | Unchanged: `update:PromptTemplate`, `@ForbidApiKey`, svc scope, If-Match on finalize, 404-over-403 + mutate gate run before screening. |
| Catalogue | `GET admin/ai-models/catalogue` models gain `providerModelId` (= `wireModelId`, never the `sourceUri` locator) and `wireProvider` (`textWireProvider` for TEXT_GENERATION/SUMMARIZATION, `provider` otherwise) — exactly the `{ provider, model }` the agent test override takes. Reverses the TASK-890 §3.7 omission of the routed id for this one field (ticket-sanctioned). |
| Console | Overview "Test this edit" (only while content/variables differ, variables valid) → Test run tab with "Your unsaved edit" selected; the variable inputs follow the edit's declarations; the run's edit is frozen at Run and echoed to finalize; results carry a "From your unsaved edit" badge and "Not saved to the template"; a screening refusal is a persistent alert panel (not a toast); Recent runs mark "test · unsaved edit". |

## Implementation Summary

Backend (`packages/applications`, `apps/api`): `dto/inline-prompt-test.dto.ts` (new), `inline` on `TestPromptTemplateRequest` / `FinalizePromptTestRequest`, `inline?` on `PromptTestAckResponse` / `PromptTestResultResponse` / `PromptUsageRecordResponse`; `PromptManagementService` (`assertInlineBodyScreened`, `finalizeInlineTest`, shared `throwIfScreeningFailed` now also used by approve, `measureAndRecordTestRun(…, inline)`, usage-record `inline` mapping); catalogue mapper + DTO (`wireProvider`, `providerModelId`); controller docs (409/503). Five API artifacts regenerated (route-manifest unchanged — no route/auth change).

Console (`apps/admin-console`): `features/prompt-templates/{api/types.ts, api/client.ts, api/hooks.ts, components/test-run-panel.tsx, components/template-form-dialog.tsx, components/agent-detail.tsx}`, `shared/catalog/hooks.ts` (types only).

Tests: `prompt-management.inline-test.task1085.test.ts`, `inline-prompt-test.request.task1085.test.ts`, `model-catalogue.provider-native.task1085.test.ts` (+ pinned key set in `aiModel.catalogue.task890.test.ts`), `prompt-management.controller.inline.task1085.test.ts`, `test-unsaved-edit.task1085.test.tsx`.

Known limitation: finalize trusts the client's `inline` echo to decide "do not write the row". A caller who started an inline run and finalizes WITHOUT `inline` stamps that output onto `lastTest*` — same caller, same `update` ability, and the body was screened at submit, so no privilege is gained; binding the run server-side needs a per-task store (TEXT echoes no request metadata).

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-21 — lane implementation (inline test override + screening, console "Test this edit", catalogue provider-native ids); status Review.
