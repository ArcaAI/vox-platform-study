# TASK-1138 — Service accounts skip the role-tier and tenant guards on role assignment

| Field | Value |
|---|---|
| Status | Review (merged to `dev-2.3`, not deployed; e2e passed locally; OD-2 and AC-8 open) |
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
Nothing was sent to the cluster. The fix is on branch `task-1138`, unit-proven, with the e2e spec waiting on the orchestrator.
Next step: run the e2e after merge; owner decides on auditing and rotating credentials on the dev cluster (OD-2, AC-8).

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

**Sweep (plan step 1), done 2026-11-02.** See the sweep tables under Implementation Summary.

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
Both services now name machine callers. `isMachinePrincipal()` is true when CLS holds `serviceAccount` or `apiKey`. A machine runs the role-tier and target-tenant guards unconditionally. A human SUPER_ADMIN, and a path with no principal in CLS at all, keep today's behaviour.

- **`isSuperAdmin()` is always false for a machine (OD-1).** That covers a platform account whose persisted `superAdmin` flag is in `principal.roles`, and the elevated `user` session `TenantOnboardingService.buildOnboardingSession` sets beside the principal.
- **`assertMachineWorkingTenant()` (found by the sweep, same class).** A machine may not write at the SYSTEM tier, or with no tenant at all. `policy.engine.ts:623` loads a SYSTEM row in every tenant, and a platform account with no working tenant resolves to SYSTEM (`service-account.service.ts:574`), so such a machine could have granted TENANT_ADMIN at a tier that reaches every tenant.
- **Removal (AC-7).** `deleteById` had no guard: confirmed by reading it, as `removeRole` calls it straight through. A machine now gets, in order: 403 at the SYSTEM tier (row-independent), 404 for an unknown or foreign row (404-over-403, `05-nestjs-api.md`), 403 for a SUPER_ADMIN row in its own tenant. Humans and no-principal paths delete straight through as before. `user.controller.ts` did not need a change.

### Acceptance
| AC | Result | Proof |
|---|---|---|
| AC-1 | Met at unit layer; e2e NOT RUN | `userRoleAssignment.machine-principal.task1138.test.ts`, spec |
| AC-2 | Met at unit layer; e2e NOT RUN | same |
| AC-3 | Met at unit layer; e2e NOT RUN | `user.service.machine-principal.task1138.test.ts`, spec |
| AC-4 | Held before this fix. The unit and e2e cases pass without it, so they pin a regression and are not proof of the fix; e2e NOT RUN | `apps/api/src/modules/user/__tests__/user.controller.machine-principal.task1138.test.ts`, spec |
| AC-5 | Met at unit layer; e2e NOT RUN | both service tests, spec |
| AC-6 | Met at unit layer, except the deliberate D1 narrowing: a human TENANT_ADMIN now gets 403 changing a SUPER_ADMIN holder | both service tests; related suites green |
| AC-7 | Met at unit layer; e2e NOT RUN. 404 foreign, 403 SUPER_ADMIN | URA test, spec |
| AC-8 | NOT RUN: not approved | open |

OD-1 applied as "never, no exception". OD-2 is not approved and stays open.

### Sweep: `requestUser` conditions and principal storage
**Where API-key principals live:** on their own `apiKey` CLS key, plus `user = { id, tenantId }` with no `roles` only when the key is bound to a human (`unified-auth.guard.ts:731-737`). So an unbound key has the same null `requestUser` as a service account. It does not reach the gap today: `admin/users` is `@ForbidApiKey()` (`user.controller.ts:84`), and an unbound key fails any route permission (`unified-auth.guard.ts:853`). The new guard names it anyway.

| Site | Verdict |
|---|---|
| `userRoleAssignment.service.ts:168` (pre-fix) | Fixed: the defect |
| `userRoleAssignment.service.ts:185` (pre-fix) | Was already closed for a real machine; now also closed under the onboarding session |
| `user.service.ts:188` (pre-fix) | Fixed: the defect |
| `userRoleAssignment.service.ts` `deleteById` | Fixed: AC-7 |
| `apikey.service.ts:665` | Not a guard: stamps `updatedBy` |
| `if (this.requestUserId)` at `model-path-registration:161`, `model-registry-operations:257`, `model-publisher-jobs:315`, `model-residency:1555,1770`, `ai-routing-policy:605,624,697`, `entitlements:645,680,774`, `tenant-checkpoint:238`, `consultation.service:2567,2644` | Not guards: stamp `updatedBy` |
| `resourceSubscription.service.ts:227` | Not a privilege check: fails closed with 401 when there is no user id |
| `isSuperAdmin(this.requestUser)` and `!this.isSuperAdmin()` across `role`, `policy`, `globalSetting`, `tenant`, `settings-registry`, `webhook`, `notification`, `tenant-allowed-origin`, `workflow-invariant-rule` | Fail closed for a machine: `requestUser` is null, so the answer is "not super admin" |
| `apps/api/src`: no `requestUser &&` condition; `user.controller.ts:396` `assertUserInScope` | Fail closed for a machine: 404 unless the target is in its tenant |
| `context-user-identity.service.ts:699`, `federated-auth.service.ts:434` | Write the assignment through the repository. Context-user takes the role from `identity.autoProvision.roleId`, not the caller, and `context-user-identity.service.ts:561` refuses SUPER_ADMIN by name. Federated auth was not read further |

### Follow-ups, not fixed here (read from code, not executed)
1. **`role.service.ts:387` `assignPolicy` has no ceiling.** It checks the role is mutable and never reads the policy. `admin:role:write` implies `manage:RolePolicy` (`apikey-scopes.registry.ts:381`), so a holder can attach a stronger policy to a tenant-owned role, which is the same outcome as F-48 by another route. It applies to a human holder as well. Worth its own ticket; verify on the test stack first.
2. Fixed: see "D1" below.
3. **`user.controller.ts:773` `removeRole`.** It is gated by class-level `manage:User`, not `manage:UserRoleAssignment`, and ignores `:id`, so the assignment need not belong to that user. A human TENANT_ADMIN can still remove a SUPER_ADMIN row in their tenant, which AC-6 keeps unchanged.
4. **`userRoleAssignment.service.ts` `update`** has no machine guard and `userId` is writable. No route calls it today.
5. **Behaviour change to note.** `POST admin/tenants/provision` by a machine with `svc:admin:tenant:write`, in `existing` admin mode, now answers 403 when that user has any active membership. The check runs before `tenantService.create`, so nothing is created or purged. Before, the onboarding session exempted it. A user with no membership, `new-local` mode and a human SUPER_ADMIN are unaffected. No e2e spec uses a machine on this route, by search. `packages/vox-node/src/resources/admin/tenant.ts` does call the route, and which mode its users send was not checked.
6. **A platform account with no working tenant now gets 403 on these routes.** Whether the UAT ALaaS account is tenant-bound was not confirmed. If it is a platform account, it must present a working tenant at exchange.
7. `assertTargetUserInCallerTenant` allows a user with no ENABLED membership, so a user soft-removed from another tenant can be taken in. Same for humans, by the existing onboarding design.

### D1: credentials and identity of a SUPER_ADMIN holder (security review, 2026-11-02)
The review's claim holds, by reading the code: `assertUserInScope` (`user.controller.ts:396`) only compares tenants. A platform account with no working tenant acts on SYSTEM (`service-account.service.ts:574`), where a super admin's row lives. A tenant admin or tenant machine passes when the holder has a row in their tenant. It was not executed.

`services/user/super-admin-target.guard.ts` now refuses with 403 unless the caller is a human SUPER_ADMIN, the human's own account, or a path with no principal. It reads `hasEnabledSuperAdminAssignmentUnscoped`, so it answers the same under any working tenant, and an unwired repository refuses. A machine is refused even with the `superAdmin` flag or an elevated session.

| Surface | Result |
|---|---|
| `setTemporaryPassword`, `createResetLink` | Guarded |
| `UserService.update`: password, username, `externalId`, `isServiceAccount`, status. Reaches `PATCH :id`, `PATCH :id/status`, bulk enable and disable | Guarded. `externalId` links a federated login |
| `UserService.deleteById`: `DELETE :id`, bulk delete, bulk action delete | Guarded |
| `UserProfileService.upsertByUserId`: `PATCH :id/profile` | Guarded. `requestSelfServiceReset` mails a token to the profile email, and `staffId` is what the machine plane resolves by |
| API key creation for that user | No such route: `apikey.service.ts:293` binds a new key to the caller. Nothing to fix |
| `POST admin/api-keys/:id/rotate` (`rotateKey`) | Guarded. The raw key acts as `oldKey.userId`, and `manage:ApiKey` passes `assertKeyAccess` for any key in the tenant, so the claim holds by code (not executed). An unbound key has no holder to ask about |
| `PATCH admin/api-keys/:id` (`update`) | Guarded only when it widens: an added scope, re-activation, or any `allowedIps`, `rateLimit`, `expiresAt` or `environment` value. A rename, a description, a removed scope and a disabled status still pass. It hands out nothing; the widening helps whoever holds the raw key |
| `POST admin/api-keys/:id/revoke`, `DELETE admin/api-keys/:id` | Left on purpose: taking a credential away is not a takeover. A tenant admin can still revoke a holder's key, pinned by a test |
| Regenerate | No such route on `api-key.controller.ts` |
| `completeReset` | Left: a token already issued to a holder stays valid until its 1h TTL |
| `PATCH :id/departments`, `PATCH :id/settings`, adding a role, `removeRole` by a human | Left: not a credential or identity. See follow-up 3 for `removeRole` |
| Tenant IdP configuration and federated JIT | Not read beyond the comment that new links go through `FederatedIdentity`. Worth a look |

**Other review points.**
- `user.service.ts:133-135` was dead (short-circuited by `isMachine ||`) and mine: removed. The same branch in `UserRoleAssignmentService.isSuperAdmin` is live, because the explicit cross-tenant check reads it. Kept.
- The superAdmin-flag tests never read `principal.roles`: true of the code, since nothing reads it. They still pin the rule: a temporary mutation making `isSuperAdmin` read `principal.roles` turned the two URA cases RED (`Tests 2 failed | 25 passed (27)`). Kept.
- Not covered by e2e: the platform account on SYSTEM, because no such account is seeded. Unit only.

`role.service.ts` and `assertAssignableRoleTier` are TASK-1139's, and were not touched.

**Tests updated, with the reason.** `user.service.test.ts`, `user.service.task402.test.ts`, `userPassword.service.test.ts` and `userProfile.service.task328.test.ts`: their mocks gained the holder check, answering false. No expectation changed.

### Files changed
- `packages/applications/src/services/user/userRoleAssignment/userRoleAssignment.service.ts`
- `packages/applications/src/services/user/user/user.service.ts`
- `packages/applications/src/services/user/userRoleAssignment/__tests__/userRoleAssignment.machine-principal.task1138.test.ts`
- `packages/applications/src/services/user/user/__tests__/user.service.machine-principal.task1138.test.ts` (new)
- `apps/api/src/modules/user/__tests__/user.controller.machine-principal.task1138.test.ts` (new)
- `apps/api/tests/e2e/task-1138-service-account-role-guard.spec.ts`
- `packages/applications/src/services/user/super-admin-target.guard.ts` (new)
- `packages/applications/src/services/user/userPassword/userPassword.service.ts`, `packages/applications/src/services/user/userProfile/userProfile.service.ts`
- `packages/applications/src/services/tenant/onboarding/tenantOnboarding.service.ts`
- `packages/applications/src/services/apiKey/apikey.service.ts`, new `apikey.service.super-admin-holder.task1138.test.ts`, and the mock in `apikey.service.test.ts` (holder check answering false; no expectation changed)
- New tests: `userPassword.super-admin-target.task1138.test.ts`, `userProfile.super-admin-target.task1138.test.ts`, `tenantOnboarding.machine-principal.task1138.test.ts`

No migration, no route or DTO change, no generated artifact.

### Gate evidence (stage ②)
RED, before the fix, both service test files:
```
AssertionError: promise resolved "{ id: 'new-user', …(2) }" instead of rejecting
Test Files  2 failed (2)
     Tests  19 failed | 19 passed (38)
```
GREEN, the three test files:
```
Test Files  3 passed (3)
     Tests  40 passed (40)
```
Related (`vitest related` over the two services, 1391 affected files):
```
First run:  Test Files 141 failed | 1250 passed. Causes: "@arcaai/async-contract" and "@arcaai/room" not built in this fresh worktree
Built both in this worktree, re-ran those 141: Test Files 2 failed | 139 passed. Both "Test timed out in 30000ms" under load
Re-ran those 2 alone: Test Files 2 passed (2), Tests 15 passed (15)
```
D1 and onboarding, RED then related:
```
Test Files  4 failed (4)
     Tests  49 failed | 26 passed (75)
AssertionError: promise resolved "{ temporaryPassword: 'T3mp!…' }" instead of rejecting

vitest related over the five changed sources:
Test Files  1382 passed (1382)
     Tests  17505 passed | 3 skipped (17508)
```
API keys, RED then related:
```
Test Files  1 failed (1)
     Tests  7 failed | 15 passed (22)
AssertionError: promise resolved "{ …(2) }" instead of rejecting

vitest related over apikey.service.ts:
Test Files  1383 passed (1383)
     Tests  17527 passed | 3 skipped (17530)
```
The first RED's "an added scope" case passed for the wrong reason, because its scope was unknown to the registry. It now uses a real scope.
`pnpm --filter @arcaai/applications typecheck` and `pnpm --filter ./apps/api typecheck`: clean. ESLint on the changed files: 0 errors; the warnings are on lines this change did not touch. Prettier: clean.

**NOT RUN:** the e2e spec, by the lane brief, because the test database is shared. Its AC-2, AC-4, AC-7 and D1 cases have never executed, including the human super admin grant in the AC-7 setup, which assumes a tenant-less super admin login may name `tenantId` in the body.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 finding F-48. Read from code only; nothing executed. |
| 2026-11-02 | Owner approved the local test. RED seen in unit and API e2e; reach measured on the test stack. Priority confirmed P0. Tests are uncommitted, and they stay RED until the fix lands. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 never. OD-2 and AC-8 (rotation, cluster audit) are NOT approved and stay open. |
| 2026-11-02 | Sweep done, fix implemented on `task-1138`: machine principal named in both create guards, SYSTEM-tier refusal added, AC-7 removal guard, AC-3, AC-4, AC-6, AC-7 tests, AC-2, AC-4, AC-7 e2e cases. Unit gates green. E2E NOT RUN. Status set to Review. |
| 2026-11-02 | Security review must-fix: D1 guard on holder credentials and identity (password, update, delete, profile), machine onboarding pre-check before tenant creation, dead code removed, AC-4 evidence corrected, D1 e2e cases added (NOT RUN). `rotateKey` listed, not fixed. |
| 2026-11-02 | Coordinator request: `rotateKey` and widening `update` on a SUPER_ADMIN holder's key now 403 unless the caller is a human SUPER_ADMIN or the owner. Revoke and delete left on purpose. E2E case added (NOT RUN). |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
| 2026-11-20 | AC-4 regression fixed on `fix/dev-2.3-preexisting-e2e`. `8d287620c` (2026-11-18) publishes a service account's ability, so the bulk `assign-role` arm passed its ability check and answered 200 with a per-item failure instead of the AC-4 403 (nothing was written either way). The arm now refuses any service-account caller before the ability check (`user.controller.ts` `bulkActions`). RED: `user.controller.machine-principal.task1138.test.ts` "refuses a service account whose ability IS published" (promise resolved instead of rejecting). GREEN: that file 3/3; e2e `task-1138-service-account-role-guard.spec` AC-4 green. |
