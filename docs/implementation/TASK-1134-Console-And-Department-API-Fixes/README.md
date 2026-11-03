# TASK-1134 — Console and department API small fixes (six items, six commits)

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix (F-01, F-02, F-05, F-07), docs (F-03), feature, optional (F-08) |
| Tier | Standard overall. F-05 is Major on its own (public API route DTO, risk flag), with its own gates; F-02 option B is also Major (public API request field) |
| Priority | P3 (F-05 is P2: a documented header contract does not work as documented) |
| Repos | hope-v2 dev-2.3 (F-01, F-02, F-05, F-07, F-08); hope-v2-deployment main (F-03) |
| Source | TASK-1118 findings F-01, F-02, F-03, F-05, F-07, F-08 |
| Related | TASK-1104 (e6db06186, 13cf539d3: added the `patientDisplay` marker, SDK only), TASK-1069 (3f0cb4354: console If-Match write path; unrelated code), TASK-1070 service-account console (unrelated). No open ticket overlaps. Shares no files with 1132 or 1133 |
| Depends on | none; the six items are independent |

## Summary
Six small defects found while setting up the UAT tenant. Each gets its own acceptance criterion and its own commit, because they touch different layers and F-05 and F-03 have different gates and a different repo.
Recommended answers: F-02 drop the input (OD-1); F-08 optional, not in the first merge (OD-3); widen F-05 only to the two department routes (OD-2).
Status: draft. Next: owner answers OD-1 to OD-3.

## Findings covered
| ID | Severity | Finding text (from TASK-1118 findings.md) | Evidence |
|---|---|---|---|
| F-01 | Low | Console / tenants list: while the list loads, the footer reads "No results" under the skeleton rows | evidence/01-tenant (screenshot during load). That screenshot is not in the folder (it holds only 01-new-tenant-step3-admin.jpg, 02-tenant-created-detail.jpg, 03-tenant-admin-dashboard.jpg), so the finding is verified by code only |
| F-02 | Low | Console / New tenant wizard: step 1 collects a Description, but `POST /admin/tenants/provision` has no description field; the tenant is created with `Description: -` (input silently dropped) | evidence/01-tenant/02-tenant-created-detail.jpg (I opened it: "Description" shows a dash) |
| F-03 | Info | Docs / hostnames: the dev console is served at `admin.taphuynh.dev` (Argo externalURLs); `admin-dev.taphuynh.dev` does not resolve though the deployment repo mentions it | curl 000 vs 200 (not re-run; no network calls in this ticket run) |
| F-05 | Low | API / departments PATCH: `PATCH /admin/departments/:id` with a valid strong `If-Match: "1"` still returns 400 `expectedVersion must not be less than 1` unless `expectedVersion` is ALSO in the body; an unquoted `If-Match: 1` is 400 "Invalid If-Match". The house rule (05-nestjs-api.md) says the header overrides/supplies the version; the DTO validates before the header is applied | results/03-departments.json (GEN row: status 400, "Validation error", the saved row does not hold the long message) |
| F-07 | Low | Console / context schema: kind marker badges show Identity / Department / Visit type / Reference id / Case notes, but a kind with a `patientDisplay` marker shows no badge (marker is stored, verified in `GET /tenants/me/context-schema`) | evidence/04-context-schema/01-alaasv3-schema-published.jpg (I opened it: the `patient` kind shows only "STRUCTURED") |
| F-08 | Info | Console / context schema: no JSON import/paste for a schema definition: a 12-kind definition must be entered kind-by-kind in the UI, or published via `POST .../:id/publish` | none |

## Requirement Analysis
**Acceptance criteria**
- AC-1 (F-01). Given the tenants list is fetching, when the grid shows skeleton rows, then the pagination footer does not say "No results"; it shows an empty or skeleton status slot of the same height (no layout shift). Given a finished fetch with zero rows, it says "No results".
- AC-2 (F-02, option A). Given the New tenant wizard, when it renders, then step 1 has no Description input. (Option B, if the owner prefers: Given a description typed in step 1, when the tenant is created, then `GET /admin/tenants/:id` returns it.)
- AC-3 (F-03). Given the deployment docs, when a reader looks up the dev console and API hostnames, then each row names the host that resolves today and says which environment it belongs to; no row lists a host with no DNS without saying so.
- AC-4 (F-05). Given `PATCH /admin/departments/:id` and `PATCH /admin/departments/:id/prompt-config` with `If-Match: "<n>"` and a body that has no `expectedVersion`, when sent, then the call succeeds (200) for a current version and returns 412 for a stale one. Given no If-Match, 428 (unchanged). Given a body with `expectedVersion` and a header, the header wins (unchanged).
- AC-5 (F-05, regression). Given an unquoted `If-Match: 1`, then 400 "Invalid If-Match" stays: the decorator requires a quoted strong validator (RFC 7232 §3.1, as its own error text says). This half of the finding is behaviour by design and is pinned by a test, not changed.
- AC-6 (F-07). Given a kind that carries `patientDisplay`, when the kind list renders, then it shows a "Patient name" badge with an `aria-label` naming the field, in both themes, like the sibling badges.
- AC-7 (F-08, optional, only if OD-3 says yes). Given a pasted definition JSON in the editor, when it is valid, then it replaces the draft definition and shows the same problems list the editor shows today; when invalid, nothing changes and the error is shown.

**Out of scope.** The other 11 DTOs with the same required `expectedVersion` (see OD-2). Editing a tenant's description in the console after create. A schema editor redesign. Any DNS change (F-03 is text only).

**Assumptions.** F-07's marker is already stored and returned (the finding says so; the DTO and grammar accept it, `context-schema-definition.ts:130,154-155`). F-03: the deployment repo's `main` is the branch to edit.

**Open questions**
- OD-1 (owner). F-02: drop the Description input (recommended: console-only, no contract change) or add `description` to the provision request (needs `ProvisionTenantRequest`, the service and the five generated artifacts; the update DTO already accepts it, `updateTenant.request.ts:23`)? If the owner chooses add: AC-2 flips to option B, the item becomes Major and moves to its own commit and gate set.
- OD-2 (owner). F-05: fix only the two department routes (recommended) or sweep every DTO that declares `expectedVersion!`? Grep finds 13 such DTOs (webhook x2, tenant, tenant config, tenant-allowed-origin, ai-model, user-department, department x2, consent revoke, workflow-test-fixture, tenant-idp-config, assign-department-prompt). Whether each route is `@RequiresIfMatch` is unverified, so the sweep needs its own list. If the owner picks the sweep, it becomes a separate ticket.
- OD-3 (owner). F-08: build JSON import now, later, or never? Recommended: later. Publish by API already works and the UAT tenant is set up. It is a feature, so it should not hold the five defects.
- OD-4 (lead). F-07: also add the missing editor control for `patientDisplay` in `field-role-table.tsx`? Today the console cannot set or show the marker at all (grep of `features/context-schemas` finds no `patientDisplay`). Recommended: yes in the same commit, it is the same pattern as `externalRef`; skipped if the owner wants badge-only.

## Current State Evaluation
**F-01.** `VirtualizedDataGrid` passes `isBusy={isBusy || isLoading}` to `DataGridPagination` (`packages/ui/src/components/data-grid/virtualized-data-grid.tsx:497`). The pagination component accepts `isBusy` but only uses it to disable buttons and set `aria-busy` (`data-grid-pagination.tsx:22,95,121-217`). Its status text comes from `offsetStatus`, which returns "No results" when `total <= 0` (`:28`), and `total` is 0 while the first fetch is in flight. So the cause is read, not reproduced. The fix is inside `packages/ui`, so by owner directive (`01-development-workflow.md` Test Scope Exclusions) run `@arcaai/ui` tests for this commit only.

**F-02.** The dialog keeps `description` in state (`create-tenant-dialog.tsx:55,65`, input at `:175-179`) but the body sent has only `tenantName`, optional `tenantKey`, `plan` and `admin` (`:102-109`). `ProvisionTenantRequest` has the same four fields (`provisionTenant.request.ts:37-56`). The console type `CreateTenantRequest` has `description` but belongs to the plain create route, not provision (`features/tenants/api/types.ts:15-20`). The detail screen has no edit control for it, so a typed value has nowhere to go.

**F-03.** Two documents in the deployment repo disagree. `docs/cloudflare-tunnel.md:126-127` lists `api-dev.taphuynh.dev` and `admin-dev.taphuynh.dev` as the dev hosts, and `:503` says "`api-dev`, `admin-dev`: keep public". The dev overlay renders the console at `admin.taphuynh.dev` (`deployment/k8s/overlays/dev/kustomization.yaml:45695,45702`), and serves `api-dev` only as a second host beside `api.taphuynh.dev` (`:45675-45679`, comment at `:56-58`). The overlay's own comment (`:25-41`) says the dev move to `-dev` names is NOT done ("an owner call") and, dated 2026-09-02, that "api-dev / admin-dev -> no DNS at all", which is stale for api-dev. `docs/exposure-and-access.md:70` lists `admin.taphuynh.dev`. What to change: `cloudflare-tunnel.md:127` and `:503` use `admin.taphuynh.dev` (or state that `admin-dev` is planned and has no DNS); the overlay comment at `:33` drops the api-dev claim. Whether `admin-dev` resolves today I did not test; the finding says no.

**F-05.** `UpdateDepartmentRequest.expectedVersion` is `@IsInt() @Min(1)` with no `@IsOptional` (`update-department.request.ts:77-79`); the prompt-config DTO is the same (`update-department-prompt-config.request.ts:48-51`). The controller merges the header over the body (`department.controller.ts:157`, prompt-config `:186`) but the global validation pipe runs on the body before the handler, so a missing field fails first. The sibling `update-department-summary-trigger.request.ts:28-31` already uses `@IsOptional()`, which shows the intended pattern. The route documents "the header overrides the body" (`department.controller.ts:134-136`). Header parsing: strict `"<digits>"`, anything else is 400 (`expectedVersion.decorator.ts:75-83`), so the unquoted case is correct by RFC. Evidence limit: the GEN row only says "Validation error"; the long text in the finding is not saved.

**F-07.** The kind accordion renders one badge per marker in `definition-editor.tsx:117-147` (userIdentity, department, visitType, externalRef, streamContext, materializeAs, deprecated). There is none for `patientDisplay`. The console type `ContextKind` has no `patientDisplay` property (`features/context-schemas/api/types.ts`, markers at `:120-168`), and `field-role-table.tsx:36` lists only five single-role keys. TASK-1104 added the marker in the grammar (`context-schema-definition.ts:130,154`) and the SDK type, not the console.

**F-08.** The editor builds the definition kind by kind; `publishContextSchema` posts a whole definition (`api/client.ts:69`). No import control exists. Nothing else to read.

## Best Practice
- F-05: `If-Match` uses strong comparison; on mismatch return 412; 428 when a conditional request is required. Source: MDN, If-Match, https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/If-Match (R3 topic 8). [P] (inference in R3, not stated by the source): parse the version from the header before body validation, so 428 and 412 win over a body 422. Changes: AC-4 makes `expectedVersion` optional in the body DTO when the route requires the header, and AC-5 keeps the strict parse. R3's [P] is inference; the in-repo precedent (the summary-trigger DTO) is the firmer support.
- Other items: R3 has no source; none cited.

## Implementation Plan
**Commits (separate, in this order):**
1. `fix(task-1134/F-01)` `packages/ui/src/components/data-grid/data-grid-pagination.tsx`: pass busy state into the status text.
2. `fix(task-1134/F-02)` `apps/admin-console/src/features/tenants/components/create-tenant-dialog.tsx`.
3. `fix(task-1134/F-07)` `definition-editor.tsx`, `field-role-table.tsx`, `api/types.ts` (+ OD-4).
4. `fix(task-1134/F-05)` API/DTO only; own gate set.
5. `docs(task-1134/F-03)` in hope-v2-deployment. Merge after the hope-v2 commits; no ordering constraint with them.
6. `feat(task-1134/F-08)` only if OD-3 says yes.

**Test list (RED first)**
- AC-1: `packages/ui/src/components/data-grid/__tests__/data-grid.vitest.tsx` (the existing "No results" case at `:272` stays) plus a new case with `isLoading` and zero rows; console check in `tenants-list-screen.test.tsx`.
- AC-2: `apps/admin-console/src/features/tenants/components/__tests__/create-tenant-dialog.test.tsx`.
- AC-4, AC-5: new `apps/api/tests/e2e/task-1134-department-if-match.spec.ts` (Playwright, live gateway; the closest existing is `department-summary-trigger-cross-tenant.spec.ts`), plus a DTO unit test beside the DTO.
- AC-6: new `apps/admin-console/src/features/context-schemas/components/__tests__/definition-editor.patient-display.task1134.test.tsx` (pattern: `definition-editor.user-identity.task950.test.tsx`; and `field-role-table.task951.test.tsx` for OD-4).
- AC-3: no test; reviewed text.

**Test-impact map.** F-05 also: `apps/api/tests/e2e/task-776-response-parsing.spec.ts:217-254` documents header-only PATCH returning 400 as a "DIVERGENCE" and pins it (test at `:241`). Update it, with this ticket as the reason; keep the malformed-header cases at `:178-190` (AC-5). F-01: `data-grid.vitest.tsx`, `virtualized-data-grid` tests, every console screen whose test asserts footer text (grep `Showing` and `No results` in `apps/admin-console/src/**/__tests__`). F-02: `create-tenant-dialog.test.tsx` (it may assert the Description field). F-05: tests importing `UpdateDepartmentRequest` or the department routes: `packages/vox-node/src/resources/admin/department.ts` and `schemas.ts` are GENERATED from the route manifest and openapi (never hand-edit): the body field turns optional, so they will change on regeneration; check `packages/applications/src/services/department/department.service.ts` call sites. F-07: the two context-schema test files above.

**Gates (stage 3).** Console: `pnpm --filter @arcaai/admin-console build lint test`, runtime check in both themes, axe (`13-nextjs-apps.md`). `@arcaai/ui`: `pnpm --filter @arcaai/ui test` (the change is inside it). F-05 (own gate set): `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `api:openapi:check`, `api:portal:check`, `gen:admin:check`; `test:e2e` for the new spec and `task-776-route-authz-matrix.spec.ts` (run with `npx dotenv -e .env.test -- npx playwright test <filter>`, `RESET_DB=false` if infra is seeded). Deployment repo: kustomize render unaffected (text only).

**Rollback.** Per commit revert. F-05 relaxes validation only; stale versions still 412.

**Parallel lanes.** Owns `packages/ui/.../data-grid-pagination.tsx`, `features/tenants/**`, `features/context-schemas/**`, `packages/applications/src/services/department/dto/**`, `apps/api` department controller if touched, and the two deployment docs. No file shared with 1132 (agents) or 1133 (agents/studio). Lanes: console (1, 2, 3), API (4), docs (5) run in parallel in separate worktrees. Tiers: sonnet for 1, 2, 3, 5; opus for 4 (public contract) and for the final check that the F-05 header-wins rule still holds.

**Re-verify on the cluster.** `E2E/scripts/03-departments.mjs` (rename GEN from "General Practice" with only the header: expect 200); `E2E/scripts/04-publish-schema.mjs` then open the schema screen to see the "Patient name" badge; create a tenant via the wizard and check the detail page; reload the tenants list throttled and check the footer; `curl` the doc'd hostnames.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
