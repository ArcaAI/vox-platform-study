# TASK-1139 — Tenant roles can reach `manage:all` through clone, policy and parent

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3`, not deployed; e2e passed locally; owner audit of existing roles open) |
| Type | bugfix (security) |
| Tier | Major. Risk flags: tenancy / authz, public API behaviour (new 403s on role routes) |
| Priority | P0, confirmed by test: AC-1 to AC-3 went RED on current code, and `manage:all` crosses tenants on several routes (see Measured reach) |
| Repos | hope-v2 `dev-2.3`, through the `wave/p0-p1` integration branch |
| Source | TASK-1118 finding F-49, found by the security review of TASK-1138 |
| Related | TASK-1138 (the literal SUPER_ADMIN role; merge first). TASK-1135 (tenant self-service must not ship before this) |
| Depends on | TASK-1138 |

## Summary
Confirmed. On current code a tenant admin or service account could clone SUPER_ADMIN, attach `system-full-access`, or set SUPER_ADMIN as parent; AC-1 to AC-3 were all RED.
The result is `manage:all` in the holder's tenant. `isSuperAdmin` stays false, but `admin/pstudio` raw SQL, queue admin and global policy edits still cross tenants, so priority stays P0.
Fixed in the service layer by judging policy data and the whole parent chain, not names. Cloning TENANT_ADMIN and DOCTOR, super-admin paths and bootstrap paths are unchanged.
Next step: orchestrator runs the e2e after merge; owner runs the read-only audit of existing roles on the cluster.

## Findings covered
| ID | Sev | Finding text | Evidence |
|---|---|---|---|
| F-49 | Critical if confirmed (security; read from code, not executed) | `assertAssignableRoleTier` refuses only a role named SUPER_ADMIN. Three routes reach `manage:all` under another name: clone the SUPER_ADMIN role (`role.service.ts:503`, documented as having no super-admin gate), `assignPolicy` with `system-full-access` (`:387`), and `parentRoleId` set to SUPER_ADMIN (`:632`, inherited at `policy.engine.ts:699`). Seeded TENANT_ADMIN holds `manage:RolePolicy` and create on non-system roles (`seed/01-policy.ts:363,370`). A service account with only `svc:admin:user:write` could create a TENANT_ADMIN user, log in, and clone. | `packages/applications/src/services/rbac/role/role.service.ts`; `packages/database/src/prisma/db_main/seed/01-policy.ts` |

## Requirement Analysis
- **AC-1** Given a human TENANT_ADMIN, when they clone the SUPER_ADMIN role, then 403 and no role is written. Run first on current code and record RED or GREEN here.
- **AC-2** Given a tenant admin and a custom role, when they assign a platform-only policy (`system-full-access`, `rbac-system-manage`, `prisma-studio-manage`), then 403 and nothing is written.
- **AC-3** Given a tenant admin, when they create or update a role with a `parentRoleId` whose chain reaches a platform-only policy, including indirectly, then 403 and nothing is written.
- **AC-4** Given a tenant admin, when they assign to any user a role reaching a platform-only policy, whatever its name, then refused: the tier check looks at what the role grants, not only its name. This covers roles made before the fix.
- **AC-5** Given a tenant admin, when they clone TENANT_ADMIN or DOCTOR, assign an allowed policy, or use an allowed parent, then it still works. Cloning a SYSTEM built-in remains the supported way to get an editable role.
- **AC-6** Given a human SUPER_ADMIN, seed or bootstrap paths, then behaviour is unchanged.
- **AC-7** Given a service account with role-management scopes, then the same refusals apply, as for a tenant admin.
- **AC-8** Given a TENANT_ADMIN, when they call `DELETE admin/users/:id/roles/:assignmentId` with an `assignmentId` that is a SUPER_ADMIN row or does not belong to `:id`, then it is refused and nothing changes (`user.controller.ts:773` ignores `:id`).

**Out of scope:** the 403 versus 404 oracle on foreign targets (`userRoleAssignment.service.ts:356`, Low), left as a follow-up; `isSuperAdmin` being name-based elsewhere; reworking the role model.

**Assumptions:** the set of platform-only policies is the policies whose scope marks them as system-level. The lane must find this from the seed's `PolicyScope` or a marker, not a hardcoded list of names, if the data allows. If it does not, a named constant with a parity test against the seed is acceptable, and the lane says so.

**Open questions**
- **OD-1 (owner):** may a service account grant TENANT_ADMIN at all? Recommended default for now: keep allowed, because tenant provisioning uses it; with AC-1 to AC-4 closed it no longer leads to `manage:all`. If the owner says no, the role tier check adds TENANT_ADMIN for machine callers.

## Current State Evaluation
Read from code, `dev-2.3` plus TASK-1138.
- `clone`: "Any admin may call this (no isSuperAdmin gate)". It copies the source's policy set into a new CUSTOM role in the caller's tenant (`packages/applications/src/services/rbac/role/role.service.ts:498-520`).
- `assignPolicy`: guards only that the target role is not a system role (`:387-398`). It does not check what the policy grants.
- `validateParentRole`: checks existence and cycles (`:632` onward). Policies inherit through the parent at `packages/applications/src/authorization/policy.engine.ts:699`.
- Tier check: `role?.name === SUPER_ADMIN_ROLE` (`packages/applications/src/services/user/userRoleAssignment/userRoleAssignment.service.ts`, and the copy in `user.service.ts`).
- Effect claimed by the review, not proven: `manage:all` passes `POST admin/pstudio` raw SQL if `ENABLE_PRISMA_STUDIO=true`. `isSuperAdmin` stays false, so `GET admin/tenants` stays own-tenant. So reach may be narrower than F-48's: measure it.

## Best Practice
- Google Cloud IAM service account guidance (https://docs.cloud.google.com/iam/docs/best-practices-service-accounts, in `TASK-1118 results/fix-ticket-research/R3-platform.md` topic 7): identities must not grant what is more privileged than themselves. So the check is on what a role grants, not its name.

## Implementation Plan
**Test list:** `packages/applications/src/services/rbac/role/__tests__/role.service.escalation.task1139.test.ts` (new) for AC-1, 2, 3, 5, 6, 7; `userRoleAssignment.grant-tier.task1139.test.ts` (new) for AC-4 and AC-8; `apps/api/tests/e2e/task-1139-role-escalation.spec.ts` (new, the orchestrator runs it).

**Test-impact map:** existing `role.service` tests, `apps/api/src/modules/rbac/__tests__/`, `roles-members.task444.test.ts`, `apps/api/tests/e2e/task-776-route-authz-matrix.spec.ts`. Grep `clone`, `assignPolicy`, `parentRoleId`, `assertAssignableRoleTier`.

**Order:** RED on current code; a shared helper that resolves a role's effective policies including parents; apply to clone, assignPolicy, create and update parent, then both tier checks; removeRole.

**Rollback:** revert. No data change. Any role already holding such a policy is not altered; AC-4 refuses assigning it, and the audit query for existing rows is an owner step on the cluster.

**Parallel lanes:** owns `role.service.ts`, the tier checks in the two user services, `removeRole` in `user.controller.ts` or its service. TASK-1138's follow-up edits password methods in `user.service.ts`: different methods.

**Suggested tier:** `opus` high.

**Re-verify:** the e2e spec locally; then the owner decides on a read-only audit of custom roles on the dev cluster.

## Implementation Summary

### AC-1 to AC-3 on current code (run before any fix)
`role.service.escalation.task1139.test.ts` against unchanged code, real `RbacRoleService`, real `PolicyEngine`, real seed:

```
× TASK-1139 refusals for a tenant admin > AC-1 refuses to clone SUPER_ADMIN and writes nothing
× TASK-1139 refusals for a tenant admin > AC-2 refuses to attach system-full-access and writes nothing
× TASK-1139 refusals for a tenant admin > AC-3 refuses create, update and patch with a parent reaching it: SUPER_ADMIN directly
AssertionError: promise resolved "{ id: 'written', …(10) }" instead of rejecting
Tests  36 failed | 14 passed (50)
```
All three routes were open, for a tenant admin and a service account. The 14 that passed were AC-5 and AC-6, which must pass before and after. No route was already safe at the service layer. One is narrower at the guard: `POST admin/rbac/roles` needs `manage:Role`, which a seeded TENANT_ADMIN lacks, so its live parent route is `PUT`/`PATCH :id`.

AC-4 and AC-8 were also RED on current code (name-only tier check; `:id` ignored).

### Measured reach
Abilities built by the real `PolicyEngine` from the real seed (`policy.engine.platform-reach.task1139.test.ts`, green before and after, since it describes a role that already exists). Routes below are a code read, not run.

| Question | Answer |
|---|---|
| What does a clone, an attached `system-full-access`, or a SUPER_ADMIN parent grant? | `manage:all`, so every CASL gate passes in the tenant holding the assignment. In another tenant the same user has no such rules. |
| Grandparent? | Grants nothing today: `loadUserPolicies` inherits one parent level. Still refused (AC-3), so an engine change cannot widen it. |
| `isSuperAdmin`? | False. It reads role names, and the global `Role_name_unique` stops a tenant role taking the name `SUPER_ADMIN`. So the Prisma tenant scope stays pinned. |
| Stays own-tenant or refused | Scoped reads and writes; `GET admin/tenants`; `POST admin/users/:id/impersonate` (fresh DB role name check); global-setting reveal (`isSuperAdmin` plus password). |
| **Crosses tenants despite that** | `POST admin/pstudio`: raw SQL on the unscoped client, gated only by CASL. Queue admin: pause, clean and read jobs platform-wide, no imperative check. `admin/rbac/policies`: `Policy` is global, so editing rules changes grants in every tenant; `PolicyService` has no super-admin gate. Rate-limit admin: platform config, no imperative check in the controller. Entitlements admin takes any `:tenantId` with no imperative check; whether the write crosses depends on the repository client, not verified. |
| Does `admin/pstudio` need a separate flag? | Yes, `ENABLE_PRISMA_STUDIO=true`, or the module is not registered. The local `hope-v2-deployment` dev overlay sets it (`deployment/k8s/overlays/dev/kustomization.yaml`), so it is open there. `prisma-studio-manage` alone is enough; `manage:all` is not required. |
| Chain from a machine | A service account with only `svc:admin:user:write` can create a TENANT_ADMIN user (OD-1 default keeps this), and that user could clone. After the fix the chain stops at the clone. |

### What changed
- **`isPlatformOnlyPolicy`** (`policy.engine.ts`): the policy's data decides. `isProtected`, any non-inverted grant on subject `all` (conditions do not count, because the guard's class-level check does not read them), or GLOBAL scope with a `manage` rule. Today that is exactly `system-full-access`, `rbac-system-manage`, `prisma-studio-manage`, `harness-platform-manage`, pinned against the seed by a parity test.
- **Plan deviation:** the ticket assumed scope alone would do. It does not: `api-documentation-read` and `federated-learning-access` are GLOBAL and carried by TENANT_ADMIN, DOCTOR and SERVICE_ACCOUNT, so a pure scope test would break AC-5. No list of names was needed, and no schema or seed change.
- **`rolesReachingPlatformOnlyPolicy`**: walks the whole parent chain. It shares a walker with `rolesReachingDepartmentAdminPolicy` (extracted, behaviour unchanged) and follows the engine: ENABLED links only, parents and policies whatever their status.
- **`RbacRoleService`**: `clone`, `assignPolicy` (including re-enable), and parent on `create`, `update`, `patch` refuse with 403 before any write. A human SUPER_ADMIN or a path with no principal skips the check. A machine principal never does, even beside an elevated `user` session.
- **Tier checks** in `UserRoleAssignmentService.create` and `UserService.create`: the name check stays, because `isSuperAdmin` is name-based and the name grants the tier by itself; the grant check is added. Password methods untouched.
- **`removeRole` (AC-8)**: `deleteById(assignmentId, userId)`. For anyone but a human SUPER_ADMIN or a principal-less path: a row of another user or tenant is the same 404 as an unknown id, and a SUPER_ADMIN row is 403.
- **Decision to check:** removal refuses only the literal SUPER_ADMIN row. A tenant admin may still remove a role that merely reaches a platform-only policy: that lowers a grant, and it can already delete such a role.

### Acceptance
| AC | Result | Proof |
|---|---|---|
| AC-1 clone | Met | escalation test; RED then GREEN |
| AC-2 attach | Met | escalation test, including re-enable and a custom policy judged by rules |
| AC-3 parent | Met | escalation test: direct, parent, grandparent, policy holder |
| AC-4 assign | Met on the two service paths | `grant-tier` tests. Federated-auth not covered, see Follow-ups |
| AC-5 still works | Met | clone TENANT_ADMIN, DOCTOR, DEPARTMENT_HEAD, NURSE; allowed policies; allowed parents |
| AC-6 unchanged | Met | human SUPER_ADMIN, with and without a tenant; no principal |
| AC-7 machine | Met | same refusal table run for two service-account shapes |
| AC-8 removal | Met | `grant-tier` test, controller test |
| e2e, all ACs | NOT RUN | `apps/api/tests/e2e/task-1139-role-escalation.spec.ts`; the database is shared, orchestrator runs it. The seeded account may lack `svc:admin:role:write`, so its AC-7 case may stop at the scope gate; the service logic is proved by unit test. |
| Existing role data | NOT RUN | owner step below; the lane may not touch the cluster |

### Owner step: existing data
Any role made before this fix keeps its grant, and its holders keep it, until someone removes it. The fix only refuses new clones, attachments, parents and assignments. Run the read-only `sql/audit-platform-reaching-roles.sql` on each cluster and expect zero rows. Not run here. For any hit: treat as a security event, remove the assignments, delete the role, and review `PRISMA_STUDIO_EVENT` audit rows. The lane did not run this, and its results are unknown.

### Gate evidence (stage ②)
```
RED  (new tests, unchanged code) Tests  36 failed | 14 passed (50)
GREEN (four new files)           Test Files  4 passed (4)   Tests  91 passed (91)
Scoped (user, rbac, authorization, api user and rbac)   Test Files  92 passed (92)   Tests  1374 passed (1374)
vitest related                   Test Files  12 failed | 1402 passed (1414)   Tests  6 failed | 17750 passed | 3 skipped
```
The 12 failures are all in `packages/stt`: `Failed to resolve import "@arcaai/room"`, a package not built in this worktree. `packages/stt` and `packages/room` are untouched and nothing in `packages/stt/src` imports `@arcaai/applications` or `@arcaai/domains`.

`typecheck`: `@arcaai/applications` and `@arcaai/api` pass, after rebuilding `@arcaai/applications` in this worktree. `lint`: 0 errors on the touched files. Repo-wide `turbo run` without `--only` tries `db:generate`, which failed on the missing `.env.dev` and changed nothing, so `--only` was used.

### Existing tests changed
- `role.service.task307`, `task766`, `user.service.test`, `task331`, `task402`, `task983`, `userRoleAssignment.service.test`, both `machine-principal.task1138` files: fixtures gain the new graph read (`role.findMany`, or the engine method).
- `userRoleAssignment.machine-principal.task1138`: the "human TENANT_ADMIN deletes straight through, with no guard read" row removed, because AC-8 deliberately adds that read. SUPER_ADMIN and no-principal rows stay. New behaviour is covered in `grant-tier`.
- `department-admin-reach.task1102`: the "empty list" case now runs as SUPER_ADMIN, so its `role.findMany` not-called assertion still isolates the department check from the new tier read.
- `user.controller.test`: `removeRole` takes `(id, assignmentId)`.
- `rbac.spec.ts` needed no change: its clone test picks the first system role by name, `DEPARTMENT_ADMIN`. `task-776-route-authz-matrix` not changed; orchestrator confirms when running e2e.

### Follow-ups
- **Not fixed, outside this ticket's files:** `federated-auth.service.ts:409` has a third name-only tier check, so an IdP mapping or `defaultRoleId` can still assign a pre-existing role that reaches a platform-only policy. Same one-line helper applies.
- **Not fixed:** `PolicyService.create`/`update` have no super-admin gate, so a service account holding `svc:admin:rbac-policy:write` can author or edit global rules. A rule on a TENANT policy with `manage:PrismaStudio` would also not match the predicate; `manage:all` would. Decide with TASK-1135 before tenant self-service ships.
- **Owner question:** `federated-learning-access` is GLOBAL with unconditional writes, and any tenant admin can already grant it through SERVICE_ACCOUNT. Left allowed, as today.
- **`admin/pstudio`, queue admin and rate-limit admin** rely on `manage:all` meaning super admin. This ticket closes the known ways to reach it; an imperative check on them would be defence in depth.
- `UserRoleAssignmentService.update` can move a row to another `userId` with no tier check. No HTTP route calls it today.
- Roles route Swagger does not list the new 403s; adding it needs an openapi regeneration, so it was left out. No generated artifact is required by this change as written. Comment on `POST :id/clone` in `roles.controller.ts` still says any admin may clone.

### Files
`packages/applications/src/authorization/policy.engine.ts`; `services/rbac/role/{role.service,IRoleService}.ts`; `services/user/userRoleAssignment/{userRoleAssignment.service,IUserRoleAssignmentService}.ts`; `services/user/user/user.service.ts`; `apps/api/src/modules/user/user.controller.ts`; new tests and `authorization/__tests__/seed-role-graph.task1139.ts`; the e2e spec; `sql/audit-platform-reaching-roles.sql`; existing tests listed above.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from the TASK-1138 security review. Owner go-ahead for P0 work given in chat ("you can go with P0, P1"); F-49 was found after that, and is treated as P0. OD-1 default: keep allowed. |
| 2026-11-02 | Lane: AC-1 to AC-3 proved RED on current code, P0 confirmed, fix on `task-1139`. Platform-only read from policy data, not scope alone, because TENANT_ADMIN and DOCTOR hold a GLOBAL policy. OD-1 default kept: a service account may still grant TENANT_ADMIN, and that no longer leads to `manage:all`. Status Review. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
