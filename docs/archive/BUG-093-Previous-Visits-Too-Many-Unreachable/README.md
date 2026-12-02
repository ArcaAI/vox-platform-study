# BUG-093: PREVIOUS_VISITS_TOO_MANY is unreachable; clients get VALIDATION.FAILED

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix (Standard; public API contract → Major per risk flags, but a one-field change) |
| Source | TASK-1112 finding F-5 |
| Related | BUG-069 AC-2 |

## Requirement Analysis
Acceptance criteria:
- AC-1 Given an open-consultation request with more than 5 distinct previous visits (parent included), when it is posted, then the response is 400 with `code: PREVIOUS_VISITS_TOO_MANY`, not `VALIDATION.FAILED`.
- AC-2 The limit has one source: `PREVIOUS_VISIT_SELECTION_MAX` in `previous-visit-selection.ts`.
- AC-3 Non-array / non-string `previousConsultationIds` is still 400 validation.
- AC-4 OpenAPI no longer advertises `maxItems: 5` for the field (description keeps the documented code); the generated artifacts are regenerated.

## Current State Evaluation
`dto/open-consultation.request.ts:77` has `@ArrayMaxSize(5)` (a second copy of the limit). The service counts parent + previous (`previous-visit-selection.ts`), so only a 6th-via-parent case reaches the service code today.

## Open decisions
- **OD-1** (recommended: A) A) drop `@ArrayMaxSize` from the DTO; the service enforces the single constant. B) keep the bound and map the validation error to the code (needs a custom filter/pipe, keeps a duplicate literal or an export of the constant into the DTO).
  Trade-off of A: the array is unbounded at DTO level; the request body size limit still bounds it and the service dedupes before any DB read.

## Implementation Plan
Tests (RED first): `open-consultation.request.task813.test.ts` — 6 ids now PASS validation (was rejects); `previous-visit-selection.bug069.test.ts` already pins the service code; add an assertion for 5 previous + a distinct parent → TOO_MANY.
Files: `dto/open-consultation.request.ts`; regenerate `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{business,admin}.json`, plus route manifest / portal / vox-node admin per `05-nestjs-api.md` §Definition of Done (checked via `gen:*:check`).
Test-impact map (grep `previousConsultationIds`): `open-consultation.request.task813.test.ts:70` (update), `consultation.service.open-episode.task1045.test.ts` (2 uses, unchanged), `vox-node consultations.test.ts` and console files (no cap assertions, unchanged). No e2e spec pins the code.

## Approval
2026-10-31, user (via the orchestrating session's gate): approve, OD-1 = A (drop the DTO bound; the service owns the limit).

## Implementation Summary
- `dto/open-consultation.request.ts`: removed `@ArrayMaxSize(5)`, `maxItems: 5` and the unused import; description notes the service enforces the cap.
- Tests: `open-consultation.request.task813.test.ts` (6 ids now pass validation) was RED (`previousConsultationIds must contain no more than 5 elements`), now green; `previous-visit-selection.bug069.test.ts` +1 (5 previous + distinct parent → `PREVIOUS_VISITS_TOO_MANY`).
- Regenerated `apps/api/openapi.json`, `openapi.admin.json`, `openapi.business.json` (each only loses `maxItems`). Route manifest and vox-node admin: no drift.
- Evidence: `packages/applications` — `vitest related` `Test Files 891 passed (891) · Tests 11651 passed (11651)`; `tsc --noEmit` clean; eslint `0 errors, 413 warnings` (pre-existing). `api:openapi:check` OK, `api:portal:check` no drift, `vox-node gen:admin:check` no drift.
- Not run: API e2e (no spec pins the code; gateway not started here).

## Change History
- 2026-10-31 ticket opened; fixed; status Review.

- 2026-10-31 — re-verified on the dev cluster after promote dev-1eebabd9: PASS (TASK-1112).
