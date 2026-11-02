# TASK-1138 — Service accounts skip the role-tier and tenant guards on role assignment

| Field | Value |
|---|---|
| Status | In Progress (defect confirmed locally; fix not started) |
| Type | bugfix (security) |
| Tier | Major. Risk flags: tenancy / authz, public API behaviour (a machine caller gets a new 403) |
| Priority | P0, confirmed 2026-11-02. A service account can create a login that reads across tenants |
| Repos | hope-v2 `dev-2.3` |
| Source | TASK-1118 finding F-48, found while reviewing the TASK-1135 ticket |
| Related | TASK-1135 (tenant self-service must not ship before this). TASK-873 (added `manage:UserRoleAssignment` to `admin:user:write`, git history only). TASK-1118 (the UAT ALaaS account holds this scope) |
| Depends on | None |

## Summary
Confirmed on the local test stack. A service account with `svc:admin:user:write` gets 201 when it assigns SUPER_ADMIN, or creates a user with it. The next login carries SUPER_ADMIN.
That login, in the tenant where the role was assigned, read all 10 tenants, a user in another tenant and the service-account list. A doctor gets 403 on all of these. Write access was not tested.
Nothing was sent to the cluster, and the fix is not started.
Next step: owner decides on the fix (recommended now) and on auditing and rotating credentials on the dev cluster (OD-2, AC-8).

## Findings covered
| ID | Sev | Finding text | Evidence |
|---|---|---|---|
| F-48 | High (security; confirmed on the local test stack 2026-11-02) | Role assignment guards run only for a human caller. A service account holding `svc:admin:user:write` skips the check that refuses the SUPER_ADMIN role, and the check that the target user is in the caller's tenant. The scope ceiling at issuance checks action and subject only, so it does not catch this. The UAT ALaaS service account holds this scope. | `packages/applications/src/services/user/userRoleAssignment/userRoleAssignment.service.ts:168-171`; `packages/applications/src/authorization/unified-auth.guard.ts:596-599`; `E2E/results/02-service-account-probe.json` |

## Requirement Analysis
- **AC-1** Given a service account principal with `manage:UserRoleAssignment`, when it calls `POST admin/users/:id/roles` with the SUPER_ADMIN role id, then the response is 403 and no assignment row is written. Run this first against the current code and record the result, RED or GREEN, in this README.
- **AC-2** Given the same principal, when the target user's memberships are all in another tenant, then the response is 403 and no row is written.
- **AC-3** Given the same principal, when it creates a user through `POST admin/users` with the SUPER_ADMIN `roleId`, then 403 and no user or assignment is written.
- **AC-4** Given the same principal, when it uses `POST admin/users/bulk-actions` with `assign-role` and the SUPER_ADMIN role, then it is refused and nothing is written. Already holds today: the route answers 403, "You do not have permission to assign roles". Keep this as a regression test.
- **AC-5** Given a service account principal, when it assigns a tenant-scoped role such as DOCTOR to a user in its own tenant, then the assignment succeeds. ALaaS user provisioning must keep working.
- **AC-6** Given a human TENANT_ADMIN, a human SUPER_ADMIN, and a system or bootstrap path with neither principal, then behaviour is unchanged. Existing tests stay green.
- **AC-7** Given a service account principal, when it removes a SUPER_ADMIN assignment through `DELETE admin/users/:id/roles/:assignmentId`, or one in another tenant, then 403 or 404, per OD-1. `removeRole` calls `deleteById` with no guard visible at `apps/api/src/modules/user/user.controller.ts` (the route after `assignRole`): verify this first.
- **AC-8** Given the audit question below, the answer is written in this README: which service accounts in the dev cluster hold `svc:admin:user:write`, and whether any non-seeded SUPER_ADMIN assignment exists. Read-only, and only with owner approval.

**Out of scope:** tenant self-service for service accounts (TASK-1135); changing what `admin:user:write` is called; API keys, unless the check in Current State shows they share the gap, in which case raise it here before coding.

**Assumptions:** the SUPER_ADMIN role row is readable by a machine caller, or its id is otherwise known. Not checked. Treat the id as discoverable, since hiding it is not a control.

**Open questions**
- **OD-1 (owner):** should a service account ever hold `manage:UserRoleAssignment` for SUPER_ADMIN? Recommended: never, with no exception. A platform account that must do this is a human super-admin action instead. If the owner wants an exception, it needs an explicit named scope and an audit test.
- **OD-2 (owner):** if AC-1 goes RED, rotate the credentials of service accounts holding this scope? Recommended: yes for any account whose secret left the cluster, including the UAT ALaaS account used on a laptop, after the fix is deployed. Rotation changes `.env` values, which the owner holds.
- **Q-3:** should the check be a machine-aware rule on the service, or a block in the scope layer? Recommended: the service, because that is where human callers are already refused, and one rule then covers all routes.

## Test Result (2026-11-02)
Run on the local test gateway (`localhost:8968`, database `hope_test` on port 5433) with the seeded ArcaAI service account, `RESET_DB=false`. No request went to the dev cluster. No fix has been applied, so the failures below are the expected RED. Throwaway users were soft-deleted afterwards.

**Service unit test** (`userRoleAssignment.machine-principal.task1138.test.ts`)
```
FAIL AC-1: refuses the SUPER_ADMIN role and writes nothing
  AssertionError: promise resolved "{ id: 'written', …(2) }" instead of rejecting
FAIL AC-2: refuses a target user whose memberships are all in another tenant
  AssertionError: promise resolved "{ id: 'written', …(2) }" instead of rejecting
Tests  2 failed | 2 passed (4)
```
The two passes are the route-gate precondition and AC-5.

**API e2e** (`apps/api/tests/e2e/task-1138-service-account-role-guard.spec.ts`)
```
FAIL AC-1: POST admin/users/:id/roles refuses SUPER_ADMIN      Expected: 403  Received: 201
FAIL AC-3: POST admin/users refuses a new user with SUPER_ADMIN  Expected: 403  Received: 201
PASS AC-5: still assigns a tenant-scoped role in its own tenant
2 failed, 2 passed (3.4s)
```
The fourth test was a temporary reach probe, deleted after the run.

**What the role reaches: read-only GET probes**
| Route | Doctor, ArcaAI | After the assignment, ArcaAI login | After the assignment, `__GLOBAL__` login | Real super admin, no tenant |
|---|---|---|---|---|
| `GET admin/tenants` | 403 | **200, 10 tenants** | 403 | 200, 10 tenants |
| `GET admin/service-accounts` | 403 | **200, 1 item** | 403 | 200, 0 items |
| `GET admin/users/…0002` (tenant admin of Global) | 403 | **200** | 403 | 200 |
| `GET admin/users/…0040` (ArcaAI doctor) | 403 | **200** | 403 | 200 |
| `GET admin/tenants/<Global id>` | 403 | **200** | 403 | 200 |
| `GET admin/rbac/roles` | 403 | **200, 10 roles** | 403 | 200, 11 roles |

- The login response lists roles `["SUPER_ADMIN","DOCTOR"]` in every case, including with no tenant key.
- The role works only when logged in to the tenant that holds the assignment. The row carries the caller's tenant id, not SYSTEM (`policy.engine.ts:619-627` loads SYSTEM plus the request tenant). With no tenant, or in `__GLOBAL__`, the same routes answered 403.
- Adding `X-Tenant-Id: <Global id>` to the ArcaAI login answered 400 on all six routes. The reason was not read.
- **Not tested:** writes with the new role, PHI reads such as another tenant's consultations, and anything on the dev cluster.

**Other results**
- AC-4: bulk `assign-role` is refused with 403 for a machine, so the bulk path is not exposed.
- AC-7: the service account removed the SUPER_ADMIN assignment in its own tenant (204). Removing a seeded or another tenant's assignment was not tried, so as not to damage seed data.

**Exposure.** `manage:UserRoleAssignment` joined `admin:user:write` in `8f9f66f94` (TASK-873, 2026-09-05), and the guard shape dates from `80df296a7` (2026-06-06). Any account with the scope is affected: the seeded ArcaAI account (`seed/94-service-account.ts:166`) and the UAT ALaaS account (`E2E/results/02-service-account-probe.json`), whose secret sits on a developer laptop. The dev cluster was not tested. Whether it runs this code was inferred from history, not checked.

## Current State Evaluation
Read from code on `dev-2.3` at `5cc282a4e`; the Test Result above confirms it on the local stack.

**Mechanism**
1. A service account is stored on its own context key, deliberately never on `user`: `packages/applications/src/authorization/unified-auth.guard.ts:596-599`.
2. `requestUser` reads only `user`: `packages/applications/src/common/base.service.ts:164-166`. So for a machine it is null. `requestServiceAccount` exists next to it, at `:174-176`, and this service does not use it.
3. The guards are conditional on that value: `if (this.requestUser && !this.isSuperAdmin())`, at `packages/applications/src/services/user/userRoleAssignment/userRoleAssignment.service.ts:168-171`. The comment above them says only an authenticated non-super-admin is constrained, and that "system/bootstrap (no CLS user) paths" keep the old behaviour. A machine caller falls into that second group.
4. User creation has the same shape: `packages/applications/src/services/user/user/user.service.ts:188-190`.
5. The bulk `assign-role` arm calls the same service, and its comment relies on those guards: `apps/api/src/modules/user/user.controller.ts:557-565`.
6. The scope passes the route gate: `admin:user:write` implies `manage:User` and `manage:UserRoleAssignment` (`packages/applications/src/services/apiKey/apikey-scopes.registry.ts:323-342`). The route asks for exactly that (`apps/api/src/modules/user/user.controller.ts`, `@CanManage('UserRoleAssignment')` on `assignRole`).
7. The issuance ceiling does not help: `assertScopeCeiling` compares actions and subjects, not role names (`packages/applications/src/services/serviceAccount/service-account.service.ts:515-535`).

**What limits it, from the same code.** An explicit cross-tenant `tenantId` in the body is still refused for a machine, because that check has no `requestUser` condition (`userRoleAssignment.service.ts:185`). Issuance is SUPER_ADMIN-only today, so holders are accounts a super admin issued.

**Why no test caught it.** A search of the role-assignment tests found no case using a machine principal on this path: `git grep` over `packages/applications/src/services/user/**/__tests__` and `apps/api/tests/e2e/*role*`. This is a search result, not a full audit.

**Not checked:** whether API-key principals land on `user` or on their own key; other services using the same `requestUser &&` pattern as a security check. Plan step 1 covers both.

## Best Practice
- Google Cloud IAM service account guidance (R3 topic 7, https://docs.cloud.google.com/iam/docs/best-practices-service-accounts): identities must not be able to act on, or grant, anything more privileged than themselves. This sets the rule for AC-1 to AC-4: a machine gets no route to a role above it.
- [P] Inference, not stated by a source: a security check that depends on a value being present fails open when a new kind of caller appears. Prefer "refuse unless proven allowed". That is why plan step 3 names machine callers explicitly, rather than only adding them to the old condition.

## Implementation Plan
**Test list**
| AC | Layer | File |
|---|---|---|
| AC-1, AC-2, AC-5, AC-6, AC-7 | service unit, RED first | `packages/applications/src/services/user/userRoleAssignment/__tests__/userRoleAssignment.machine-principal.task1138.test.ts` (new) |
| AC-3 | service unit | `packages/applications/src/services/user/user/__tests__/user.service.machine-principal.task1138.test.ts` (new) |
| AC-1 to AC-5 | API e2e, because only it proves the real guard stack | `apps/api/tests/e2e/task-1138-service-account-role-guard.spec.ts` (new) |

**Test-impact map:** `apps/api/src/modules/user/__tests__/user.controller.test.ts` (`assignRole`, `removeRole`, bulk actions); `packages/applications/src/services/user/user/__tests__/user.service.task331.test.ts` (service-account user creation, must stay green); `apps/api/tests/e2e/task-986-users-bulk-and-export.spec.ts` (uses `assertAssignableRoleTier`); `apps/api/tests/e2e/task-776-route-authz-matrix.spec.ts`. Grep `assertAssignableRoleTier` and `requestUser &&` before editing.

**Order**
1. Sweep, read-only: every `requestUser &&` that guards a privilege in `packages/applications` and `apps/api`, and where API-key principals live. List them here. Extra instances become part of this ticket, or a follow-up if they are not role-related.
2. Done 2026-11-02: RED tests written, result above, priority set. Add AC-2 and AC-7 cases to the e2e spec.
3. Service layer: in both services, apply the tier rule when the caller is not a human SUPER_ADMIN and is not a system path, with machine callers named explicitly. Tenant check likewise.
4. Remove-role guard, per AC-7.
5. Keep AC-4 as a regression test. Gate stage ②, then stage ③ with the `API route / authz` gates from `01-development-workflow.md`.
6. AC-8 and OD-2, with owner approval.

**Rollback:** revert the commit. There is no data change.

**Parallel lanes:** owns the two service files and the three new tests. Touches `user.controller.ts` only if AC-7 needs it. TASK-1135 must merge after this ticket, and adds `svc:admin:user:write` to its tenant-issuable list only once this has landed.

**Suggested tier:** `opus` for the sweep verdict and the fix, `sonnet` for the tests. Security verdicts are not downshifted.

**Re-verify:** `E2E/scripts/verify-sa.mjs` (scope probe) on the dev cluster, plus a new negative case for SUPER_ADMIN assignment. That case writes to the database if the fix is missing, so run it only after deploy, and with owner approval.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 finding F-48. Read from code only; nothing executed. |
| 2026-11-02 | Owner approved the local test. RED seen in unit and API e2e; reach measured on the test stack. Priority confirmed P0. Tests are uncommitted, and they stay RED until the fix lands. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 never. OD-2 and AC-8 (rotation, cluster audit) are NOT approved and stay open. |
