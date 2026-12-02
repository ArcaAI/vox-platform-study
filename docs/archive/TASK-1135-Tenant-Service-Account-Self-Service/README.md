# TASK-1135 — Tenant service-account self-service, and the `n_presummary` read scope

| Field | Value |
|---|---|
| Status | Pending (blocked on owner decision OD-1; no code before it) |
| Type | decision, then feature |
| Tier | Major. Risk flags: authz, secrets, DB schema, public API, tenancy |
| Priority | P2. A workaround exists (super admin issues a tenant-bound account). Requested flow is blocked |
| Repos | hope-v2 dev-2.3; ALaaSv3.0 design/web-ui-shadcn-redesign (F-40 only). No deployment change |
| Source | TASK-1118 findings F-04, F-40 |
| Related | TASK-1070 (Review: built the console screen, super-admin only, "No API, schema or SDK change"; extended here). TASK-762 and TASK-776 (commits 5be56b7ca, cc7a2c23b: the gate and its tests). TASK-1006 (f04cfa347, 25d761572). TASK-1129 (OD-3 decides F-40's future). TASK-1136 (same ALaaS file for the slug fallback). TASK-1090 (on owner hold; not touched). Hub `alaas-fu-test-infra` (e2e restart recipe; no overlap) |
| Depends on | TASK-1138 merges first (F-48). OD-1. F-40's clean-up follows TASK-1129 OD-3 |

## Summary
A tenant admin cannot issue a service account. That is a stated design, not a bug, so F-04 needs an owner decision on a security boundary. Options below; recommendation is option B: self-service limited to tenant-bound accounts, an allow-listed scope set, a quota that defaults to 0, expiry, and audit. F-40: `manage` is the wrong grant. Do not grant it. It no longer changes the outcome in UAT. Next: owner answers OD-1.

## Findings covered
| ID | Sev | Finding | Evidence |
|---|---|---|---|
| F-04 | High (requirement gap) | Service accounts. A TENANT_ADMIN cannot create a service account: API `POST /admin/service-accounts` → 403 `Missing permissions: manage:ServiceAccount`; console `/service-accounts` → "Page not found". By design (`service-account.service.ts:496-504`, SUPER_ADMIN only), but it contradicts the requested flow (tenant admin issues the ALaaSv3 integration credential). Workaround used: super admin issues an SA pinned to the UAT tenant. Owner decision needed if tenant admins should self-serve | evidence/02-service-account/01-tenant-admin-service-accounts-404.jpg, results/02-tenant-admin-sa-create-attempt-api.json |
| F-40 | Low | ALaaS pre-summary job. The job logs that it cannot read `n_presummary` because the service account lacks `svc:admin:workflow-definition:manage`, then falls back to the department's pre-summary agent. It works, but a changed agent in the workflow would be ignored. | broker log |

**Evidence checks.** F-04: JSON shows 403 and that exact message; screenshot shows "Page not found" under Platform > Service accounts. `results/02-service-account-probe.json`: 20 scopes granted, none is `workflow-definition:manage`; token exchange 200 with `expiresIn` 900; `GET /admin/service-accounts` with the SA token 403 as intended. Code gate is now at `service-account.service.ts:499-507`, not `:496-504`. F-40: **the broker log is not in the repository**; only findings.md mentions it. The log line itself is unverified, but the code path matches it (below).

## Requirement Analysis
ACs below assume OD-1 = B. If A is chosen, only AC-9 and AC-10 stay, plus AC-11 to AC-13 for F-40.
- **AC-1** Given a TENANT_ADMIN whose tenant has quota, when they POST a valid account, then 201, bound to their own tenant, secret returned once.
- **AC-2** Given a TENANT_ADMIN, when the body has `superAdmin: true` or `allowedTenantIds`, then 403 and nothing written. When it names another `tenantId`, then 404 (404-over-403).
- **AC-3** Given a scope outside the tenant-issuable list, or one the caller's ability does not cover, then 403 naming the scope, even if it is a valid `svc:*` scope.
- **AC-4** Given quota 0 (default) or quota used, then a typed quota refusal. Tenant → platform resolution: entitlements only bound; they supply no value.
- **AC-5** Given a TENANT_ADMIN and an account of another tenant, when they read, patch, rotate or revoke, then 404.
- **AC-6** Given a tenant admin's `update`, then the same ceiling applies, so scopes cannot be widened past the create limits.
- **AC-14** Given a platform-issued account bound to the tenant admin's own tenant, when the tenant admin tries to patch, rotate or revoke it, then 403 with a typed code and no change: a tenant admin manages only accounts the tenant issued. Added by review; the owner may decide otherwise under OD-1.
- **AC-15** Given a tenant-issued account with an allowed user scope, when it tries to assign SUPER_ADMIN, or targets a user in another tenant, then refused. Proven by TASK-1138's tests, re-run here with a tenant-issued principal.
- **AC-7** Given a service-account principal or a tenant API key, then issuance stays refused (`@ForbidServiceAccount`, `@ForbidApiKey`; boot audit stays green).
- **AC-8** Given a tenant-issued credential past `credentialExpiresAt`, when exchanged, then refused with a typed code. Rotation renews it; maximum 366 days (proposed; see OD-2).
- **AC-9** Given a TENANT_ADMIN, then `/service-accounts` opens and lists only their tenant's accounts. Under option A it is read-only and says who issues them.
- **AC-10** Given create, update, rotate, revoke and exchange, then an audit record names actor, tenant, client id and scopes, never secret material.
- **AC-11** Given ALaaS without the admin scope, when the job resolves the agent, then a 403 is logged once per cache window at info level, without implying a fault, and the fallback slug is used.
- **AC-12** Given a workflow with no `n_presummary`, then the job uses the fallback and logs "node names none" (exists; pin it).
- **AC-13** Given the ALaaS doc comment at `hope.service.ts:158-161`, then it no longer claims a `:read` sibling that HOPE does not have.

**Out of scope**: changing token TTL bounds; Vault write-back for secrets (the design note at `service-account.service.ts:86-106` stands); platform accounts; API keys.

**Assumptions**: a tenant-bound account cannot leave its tenant (`resolveWorkingTenant`, `service-account.service.ts:564`; guard not re-read here). `serviceAccountPolicyRules` at registry `:517` builds rules with no conditions, so tenant containment relies on that binding. Phase 2 must confirm this before issuance widens.

**Open questions**
- **OD-1 (owner), security boundary.** Who may issue a machine credential? See options. **Recommend B.** If A: the ticket shrinks to a read-only console route, a runbook, and F-40. If C: add a request table and an approval screen, and this ticket needs a new estimate.
- **OD-2 (owner)**: maximum credential lifetime for tenant-issued accounts. Proposal 366 days, GitHub's default cap, held as a platform-tier setting rather than a literal in code. Shorter is safer but raises outage risk for an integration. Platform-issued accounts: leave without expiry for now; say otherwise and AC-8 widens with a data backfill.
- **OD-3 (owner)**: the tenant-issuable list. Proposal: the 20 scopes of `02-service-account-probe.json`, which is what ALaaSv3 needed. `svc:admin:user:write` is NOT on the list until TASK-1138 lands: it is not equivalent to what a tenant admin can do, because the role-tier and tenant guards skip machine callers (F-48). That leaves 19, and `svc:admin:user:read` needs a conscious yes. Without the write scope, a tenant-issued account cannot provision users, which ALaaSv3 needs, so this ticket merges after TASK-1138. Excluded: every other `svc:admin:*`, including `svc:admin:workflow-definition:manage`. A code allow-list, as for `PLATFORM_HIDDEN_AGENTS`, because it is a security boundary, not a setting. Changing it is a code change with an owner decision.
- **OD-4 (owner)**: default quota. Proposal 0, so the feature is off until a platform admin sets a number per tenant.
- **Q-5**: F-40 after TASK-1129 OD-3. See below.

### OD-1: options for F-04
| | A. Keep SUPER_ADMIN only | **B. Bounded self-service (recommended)** | C. Tenant requests, platform approves |
|---|---|---|---|
| Who mints | Platform admin | Tenant admin, own tenant | Platform admin, on tenant request |
| Scope ceiling | Any `svc:*` (`service-account.service.ts:523`, fast path) | Allow-list AND caller's ability (existing `assertScopeCeiling:515-535`, today unreachable for non-super) | Allow-list, checked by reviewer |
| Tenant binding | By the issuer's choice | Forced to caller; `superAdmin` and `allowedTenantIds` refused | Forced |
| Audit | Sys-event and logs today | Add a record per act (AC-10) | Same, plus the approval |
| Rotation, revoke | Platform; tenant must ask | Tenant admin, overlap as `rotate:240-262`; platform can always revoke | Platform |
| Expiry | None today (entity has no such column) | New column, max per OD-2 | New column |
| `service-account.service.ts` | Unchanged | `assertMayIssue` splits into platform and tenant paths; class comment rewritten | New request flow |
| Permissions | Unchanged | `tenant-full-access` gains `manage:ServiceAccount` scoped to tenant; `DELIBERATE_PLATFORM_ONLY` loses it | Unchanged, plus a new request ability |
| Console `/service-accounts` | Move to `(shared)` read-only | Move to `(shared)`; hide super-admin switch, tenant fields | `(shared)` request form, `(global)` queue |
| Fit with owner rule 2 (tenant configures what the platform can express) | Needs its exception recorded | Fits, entitlement bounds it | Partly |
| Main risk | Slow onboarding; secret passes between organisations | A compromised tenant admin mints a durable credential that outlives their account | Slowest; queue for one platform team |

**Why B over A.** The current design says a tenant admin "must never be able to mint a service account, not even one scoped to their own tenant, because verifying scope-against-ability at mint time is a WEAKER guarantee" (`service-account.service.ts:77-80`). That is a fair point, and it is the argument to weigh. B answers it with limits checked in code rather than trust: an allow-list that excludes platform areas, a forced tenant, no `superAdmin`, no minting by machines, quota off by default, expiry, and audit. The worst case equals what a tenant admin can already do in their tenant, but lasts longer, which expiry and the audit trail bound. A leaves the issuing organisation holding another organisation's secret, a real exposure in the current workaround. If the owner values the current stance more, A is a sound choice: the 2026-08-18 owner decision in `01-policy.ts:142-153` says issuing "stays a platform act", so B reverses a recorded decision and needs an explicit yes.

**What a tenant-issued account can do clinically**: `svc:consultation:session:write` gates `POST :id/approve`, where a machine must name the clinician (`consultation.controller.ts:1379`, `:1390-1392`). A tenant admin may already name another clinician (`:1379`). B adds no new power, but it adds a durable holder. The owner should know this when answering OD-3.

## Current State Evaluation
- Two layers refuse today. CASL: `@CanManage('ServiceAccount')` (`apps/api/src/modules/service-account/service-account.controller.ts:54`) gives the 403 in the evidence, since TENANT_ADMIN holds only `read` (`packages/database/src/prisma/db_main/seed/01-policy.ts:142-153`). Then `assertMayIssue` (`service-account.service.ts:499-507`) refuses all but SUPER_ADMIN.
- The role's limit is pinned: `seed/__tests__/tenant-admin-authority.test.ts:186-196` (`DELIBERATE_PLATFORM_ONLY` includes `manage:ServiceAccount`); bootstrap note at `seed/93-bootstrap-tenant-admin.ts:30-42`.
- Reads already work for a tenant admin in the API: `getAll` scopes to the caller's tenant (`service-account.service.ts:185-186`).
- Console: route is in `(global)`, whose layout 404s non-elevated sessions (`apps/admin-console/src/app/(console)/(global)/layout.tsx`), and the nav entry needs `manage:all` (`shared/navigation/nav-config.ts:908-917`). TASK-1070 chose this. So the "Page not found" is the tier gate, even though the API would allow the read. The form exposes home tenant, allowed tenants and the super-admin switch (`features/service-accounts/components/service-account-form-dialog.tsx:87-134`). Exemplar for a shared-tier page: `(shared)/api-keys/page.tsx`.
- Missing for B: credential expiry (`ServiceAccountEntity.ts` has `lastUsedAt` and `previousCredentialExpiresAt` only); a quota (`maxApiKeys` exists at `entitlement.prisma:95`, `:276`, none for service accounts); an audit record (create and rotate emit sys-events, `service-account.service.ts:168-176`, `:255-258`; whether these reach `audit-log` was not verified).

**F-40**
- ALaaS reads the node through the admin plane because, per its comment, `workflows.schema` has no graph (`ALaaS apps/audio-stream-svc/src/hope/hope.service.ts:158-171`). I did not verify the claim about the schema response in HOPE.
- The route requires `svc:admin:workflow-definition:manage` at class level (`apps/api/src/modules/workflow-definition/workflow-definition.controller.ts:62`). That scope implies `manage:WorkflowDefinition` and `manage:WorkflowAssignment` (`apiKey/apikey-scopes.registry.ts:787-800`). A broker holding it could publish and assign clinical workflows. **That is too much to read one slug.**
- There is no `:read` sibling. The registry holds only `manage` for this area, and no `svc:admin:workflow-definition:read` exists in `packages/applications/src` or `packages/types/src` (grep). ALaaS's comment is wrong. The narrower read that exists, `svc:workflow:definition:read` (`workflows.controller.ts:121`, `:263`), does not serve the admin route.
- A new read scope would have a cost: the registry derives one scope per admin area, and boot-audit assertion D says each area is covered by "exactly one" (`service-account-scopes.registry.ts:19-23`). Route-level split gates would be needed.

**Does F-40 still matter?** In UAT, no.
| Case (`department-pre-summary-job.service.ts:1644-1661`) | Agent used |
|---|---|
| No scope (today): the read throws, caught, WARN | fallback slug |
| Scope granted, UAT v2 has no `n_presummary`: `workflowNodeAgentSlug` returns null | same fallback slug |

So granting changes nothing in UAT except removing a WARN. Elsewhere, for tenants that keep the node and re-point its agent, the job would ignore that choice. The effect is bounded: the owner decided the button's result is for reading only and never reaches the note (F-34, F-44, F-47). **Recommendation**: do not grant `manage`, and add no new scope now. Make the 403 quiet (AC-11, AC-13). If TASK-1129 OD-3 removes the node from SYSTEM and ArcaAI, delete the lookup later in ALaaS. If it keeps the node, and the owner wants the pointer honoured, raise a small ticket for a graph-free read, such as naming the node's agent in a business-plane response, rather than widening an admin scope.

## Best Practice
- Google IAM (https://docs.cloud.google.com/iam/docs/best-practices-service-accounts), R3 §7: users must not create keys for accounts more privileged than themselves; single-purpose account per app; disable before delete; log issuance. Changes the plan: AC-3 ceiling, the allow-list, AC-10. "Disable before delete" is not planned: revoke is immediate (`service-account.service.ts:269`), kept because a tenant needs a fast stop. Flag if the owner disagrees.
- GitHub token policy (https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization), R3 §7: owners can cap lifetime (default 366 days), and expired tokens are blocked. Changes the plan: AC-8 and the OD-2 number.
- [P] R3 §7, inference not stated by a source: grant only scopes held, max TTL with rotation overlap, secret shown once, audit of create, rotate, revoke. Most already exist; AC-3 and AC-10 take the rest.

## Implementation Plan
Plan assumes B. **Nothing starts before OD-1 to OD-4 are recorded in this README.**

**Test list**
| AC | Test | File |
|---|---|---|
| AC-1 to AC-6, AC-8 | service unit (RED first) | `packages/applications/src/services/serviceAccount/__tests__/service-account.tenant-issuance.task1135.test.ts` (new) |
| AC-2, AC-5, AC-7 | cross-tenant e2e | `apps/api/tests/e2e/task-1135-tenant-service-accounts.spec.ts` (new); matrix `task-776-route-authz-matrix.spec.ts` |
| AC-3 | registry unit | `serviceAccount/__tests__/service-account-scopes.registry.test.ts` (extend) |
| AC-4 | quota unit | `entitlements` tests beside `maxApiKeys` |
| AC-9 | screen + axe | `apps/admin-console/src/features/service-accounts/components/__tests__/service-accounts-screen.test.tsx` (extend) |
| AC-10 | audit unit | new file beside the service test |
| AC-11 to AC-13 | ALaaS unit | `apps/audio-stream-svc/src/patient-data/department-pre-summary-job.service.spec.ts:374+`, `hope/hope.service.spec.ts:88-103` |

**Test-impact map** (grep of `ServiceAccountService`, `admin/service-accounts`, `manage:ServiceAccount`)
- `serviceAccount/__tests__/service-account.service.test.ts:76` ("refuses a tenant admin with 403, even one holding every ability"): deliberately inverted; say so in the commit.
- `apps/api/tests/e2e/task-762-service-account-cross-tenant.spec.ts:56-63`: same inversion.
- `seed/__tests__/tenant-admin-authority.test.ts:186-196`: set shrinks from eleven; update doc comment in `seed/93-bootstrap-tenant-admin.ts:36`.
- `apps/api/src/bootstrap/__tests__/service-account-surface-audit.test.ts`; `modules/__tests__/task-773-admin-plane-reachability.test.ts`; `service-account/__tests__/service-account.controller.test.ts`: must stay green.
- `apps/api/tests/e2e/task-767-standalone-feature-credentials.spec.ts`: uses admin issuance, confirm.
- Console: `shared/navigation/__tests__` nav inventory table (counts pinned, `13-nextjs-apps.md`), `features/users/.../create-user-dialog` link text.
- `service-account.secret-policy.test.ts`: confirm unaffected.

**File order**
1. Database: `service-account.prisma` add `credentialExpiresAt`; `entitlement.prisma` add `maxServiceAccounts` (both rows); migration per `02-database-prisma.md`; `01-policy.ts` add the tenant-scoped ability; decide how existing policy rows get it (seed or migration).
2. Domain: generated trio; validation in `ServiceAccountEntity.validate`.
3. Services: `service-account-scopes.registry.ts` (allow-list), `service-account.service.ts`, entitlements.
4. API: controller comment and docs; class decorators unchanged.
5. Console: move route to `(shared)`, nav entry, form per role, skeleton.
6. ALaaS (after HOPE): comment, log level. Independent of the rest.

**Stage-③ gates**: migration drift empty and `gen:*:check`; `test:e2e` for affected specs; five artifacts and checks (`05-nestjs-api.md`); cross-tenant suite; console quality gates (runtime, both themes, axe). `hope-reviewer` security lens is required.

**Merge order**: HOPE first; ALaaS after. No deploy-repo change. A quota default of 0 keeps behaviour unchanged at deploy, which is the rollback: set quota 0 and revoke any tenant-issued accounts. The migration is additive.

**Parallel lanes**: owns `serviceAccount/**`, `service-account.prisma`, `features/service-accounts/**`, nav entry. Conflicts: `entitlement.prisma` with any quota ticket. `department-pre-summary-job.service.ts` with TASK-1136 (slug prefix): serialise. OpenAPI artifacts with TASK-1127, TASK-1128.

**Model tier**: OD paper and security review `opus` high. Service lane `opus`. Console lane `sonnet`. Scope and test inventories `haiku`.

**Re-verify**: `E2E/scripts/verify-sa.mjs` and the probe that wrote `results/02-service-account-probe.json`, using a tenant-issued account; `results/02-tenant-admin-sa-create-attempt-api.json` scenario returns 201 with quota, 403 without. Browser check as tenant admin replaces `evidence/02-service-account/01-…404.jpg`.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
