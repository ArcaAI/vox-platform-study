# TASK-1139 — Tenant roles can reach `manage:all` through clone, policy and parent

| Field | Value |
|---|---|
| Status | In Progress |
| Type | bugfix (security) |
| Tier | Major. Risk flags: tenancy / authz, public API behaviour (new 403s on role routes) |
| Priority | P0 from the code read. AC-1 confirms it or lowers it |
| Repos | hope-v2 `dev-2.3`, through the `wave/p0-p1` integration branch |
| Source | TASK-1118 finding F-49, found by the security review of TASK-1138 |
| Related | TASK-1138 (the literal SUPER_ADMIN role; merge first). TASK-1135 (tenant self-service must not ship before this) |
| Depends on | TASK-1138 |

## Summary
The check on assigning SUPER_ADMIN compares the role's name only. Three role routes can give a differently named role the same policies, so a tenant admin, or a service account that creates a tenant admin, may reach `manage:all`.
Read from code by the security review and partly checked by the orchestrator. Not run yet. The first step is a failing test.
We will refuse any role or parent that reaches a platform-only policy, unless the caller is a human SUPER_ADMIN.
Next step: lane writes the RED tests, then the fix.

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
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from the TASK-1138 security review. Owner go-ahead for P0 work given in chat ("you can go with P0, P1"); F-49 was found after that, and is treated as P0. OD-1 default: keep allowed. |
