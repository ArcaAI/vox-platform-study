# TASK-1167: Remove the TRIAL plan (plans are STARTER / PRO / ENTERPRISE)

| Field | Value |
|---|---|
| Status | Pending (plan written 2026-11-08, waiting for owner approval) |
| Type | refactor (removal) |
| Tier | Major. Risk flags: tenancy / billing, DB schema + enum migration, public API / SDK contract |
| Base branch | `dev-2.3` |
| Work branch | `agent/task-1167-remove-trial-1851ea` (worktree `.claude/worktrees/task-1167-remove-trial-1851ea`) |
| Parent | `TASK-1166` OD-3 (AI Platform redesign, plan approved 2026-11-08) |
| Ticket number | Confirmed by the owner, 2026-11-08 |

## Summary

Remove `TenantPlan.TRIAL` and the whole trial clock. TRIAL tenants and TRIAL plan-history rows become STARTER; `Tenant.trialEndsAt`, the 7-day factory default, the trial-expiry sweep, its admin route and the console hints all go.
One migration rewrites the Postgres enum and drops the column. Status: plan only, no code written.
Next step: owner approves the plan and answers OQ-1 / OQ-2 below.

## Owner Decisions

Taken by the owner (Tap Huynh) in chat on 2026-11-08.

| # | Decision |
|---|---|
| OD-1 | TRIAL removal is its own ticket, **TASK-1167** (number confirmed), split out of TASK-1166 OD-3. |
| OD-2 | Tenants on TRIAL today **and** `TenantPlanHistory` rows that say TRIAL (in `plan` or `previousPlan`) become **STARTER**. The migration records this. |
| OD-3 | The trial clock is removed: `Tenant.trialEndsAt`, the 7-day default in `TenantFactory`, the trial-expiry sweep and its manual admin route (`POST admin/entitlements/trial-expiry/run`), and the console hints. |

## Open Questions (need an answer with the approval)

| # | Question | Recommendation |
|---|---|---|
| OQ-1 | Two seeded rows still hold TRIAL and cannot simply become STARTER. **`PlanEntitlement` TRIAL** (`B0000000-…-0002`): `plan` is `@unique` and STARTER already has its row, so the only way out is a hard `DELETE` (rule 02 needs your explicit approval for `DELETE`). **`AiPriceBook` TRIAL plan-fee row(s)** (`B1000000-…-0001-000000000001`, $0): either hard `DELETE`, or retag to STARTER **and** soft-delete it (`resourceStatus = DELETED`, window closed, `_metadata.task1167.originalPlanTier = 'TRIAL'`). | `DELETE` the `PlanEntitlement` row (seed-owned reference config, no history value, nothing references it). Retag + soft-delete the price-book row(s): no hard delete on the billing plane, and any invoice line that stamped that `priceBookId` still resolves to a row. |
| OQ-2 | `GET entitlements/me` and `GET admin/entitlements/tenants/:id/capabilities` return a `trial` object (`isTrial`, `trialEndsAt`, `daysRemaining`, `expired`). With no trial clock it is always `{ isTrial: false, … }`. Remove the field, or keep it constant for one release? | **Remove it** (breaking for any reader of `trial`; the only in-repo readers are the two console screens this ticket edits, and vox-node's generated types). |

Consequences of OD-2 the owner should know (no decision needed, recorded here):

- A TRIAL tenant was PRO-entitled. As STARTER it gets STARTER limits (5 seats, no agentic loop, no own cloud-ASR quota). The migration is a plain relabel: nothing is soft-disabled. With enforcement ON, rows above the STARTER limits are grandfathered and only new creates are blocked (the Q10 rule).
- A closed TRIAL plan-history segment becomes a STARTER segment. TRIAL's plan fee was $0 and STARTER's is $50/month, so **re-computing** an invoice for a period that included a trial now bills the STARTER fee for those days. Issued invoices are stored snapshots and do not change.
- A tenant whose trial already expired has history `TRIAL → STARTER`; after the rewrite it reads `STARTER → STARTER` (`previousPlan = plan`). Proration reads `plan` + window only, so billing is unaffected.

## Requirement Analysis

### Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | `TenantPlan` has exactly `ENTERPRISE`, `PRO`, `STARTER` in Prisma, the domain enum, every DTO / `@ApiProperty` enum and every console union. |
| AC-2 | After the migration no row in `Tenant.plan`, `TenantPlanHistory.plan/previousPlan`, `PlanEntitlement.plan` or `AiPriceBook.planTier` holds TRIAL; former TRIAL tenants and history rows read STARTER (OD-2). |
| AC-3 | `Tenant.trialEndsAt` is gone from the schema, the model, the entity, the factory and the Tenant filter coercion. `TenantFactory` no longer stamps a clock. |
| AC-4 | The trial-expiry sweep is gone: `expireTrials`, its cron, its settings keys, `TrialExpiryReport`, `isTrialExpired`, `ENTITLEMENTS_TRIAL_EXPIRED_EVENT`. `triggerDowngrade` behaves exactly as before. |
| AC-5 | `POST admin/entitlements/trial-expiry/run` is no longer mounted (404). |
| AC-6 | The capabilities response no longer carries `trial` (subject to OQ-2). |
| AC-7 | The admin console offers only Starter / Pro / Enterprise when creating a tenant or changing a plan, shows no "Run trial expiry" button and no trial badge / countdown. |
| AC-8 | Seeds produce three plan-entitlement rows and three plan-fee rows. |
| AC-9 | A request that sends `plan: "TRIAL"` (create tenant, change plan, downgrade, plan route param) is rejected with 400 by the existing enum validation. |

### Out of scope

- The five generated API artifacts (route manifest, `openapi.json`, portal JSON, vox-node `gen:admin`). They are **owed** after merge (stage ③).
- Running the migration on the shared dev / test databases and running Playwright e2e (orchestrator, after merge).
- Pricing changes for STARTER, and TASK-1166's plan-limited models.
- Historical docs under `docs/archive/**` and other tickets' READMEs.

## Current State Evaluation

Inventory taken 2026-11-08 on `dev-2.3` @ `46d71c326` (grep for `TRIAL|trialEndsAt|[Tt]rial`, unrelated "trial run" / "clinical trial" / "trialling" hits excluded).

| Layer | Where | What it does today |
|---|---|---|
| Schema | `enums.prisma:38-45` | `enum TenantPlan { ENTERPRISE PRO TRIAL STARTER }` |
| Schema | `tenant.prisma:15-18` | `trialEndsAt DateTime?` + comment |
| Schema | `entitlement.prisma:89,125,205,217,439,444` | `PlanEntitlement.plan` (`@unique`), `TenantPlanHistory.plan/previousPlan`; comments name TRIAL |
| Schema | `usage-ledger.prisma:227` | `AiPriceBook.planTier TenantPlan?` |
| Seed | `00-constants.ts:840`, `15-entitlements.ts:11,210,216,256,355` | TRIAL plan-entitlement row = PRO values |
| Seed | `20-ai-price-book.ts:766-777` | $0 TRIAL plan-fee row |
| Seed test | `seed/__tests__/entitlements-seed.test.ts:207` | expects four plans |
| Domain | `enums/generated/TenantPlan.ts`, `models/generated/core/TenantModel.ts` | generated by `gen:model` |
| Domain | `TenantEntity.ts:17-18,26,40,75-81`, `TenantFactory.ts:15,26-27,33,49-52` | `trialEndsAt` field; factory stamps `createdAt + 7 days` on TRIAL |
| Domain tests | `TenantFactory.trial.task392.test.ts`, `TenantEntity.lifecycle-plan.test.ts:55`, `TenantPlanHistoryEntity.test.ts:40,45` | use TRIAL |
| Services | `entitlements-lifecycle.service.ts` (+ `.constants.ts`, `IEntitlementsLifecycleService.ts`) | `expireTrials`, self-scheduling cron off `entitlements.trial-expiry.{enabled,cron}` (no settings descriptor; read with defaults), `getConfig` |
| Services | `enforcement.ts:75-82` | `isTrialExpired` |
| Services | `capability.ts:33-50`, `entitlements.service.ts:40,307`, `dto/entitlement-capabilities.response.ts:5-20,105-106` | `computeTrialInfo` → `trial` on the capabilities response |
| Services | `entitlements.constants.ts:233,243,267,371,380,398,458` | `TRIAL: { ...PRO_VALUES }` + comments |
| Services | `tenant.service.ts:61,141-142`, `common/modelFilterTypes.ts:175` | comments; `trialEndsAt: 'date'` filter coercion |
| Services | `worker-session.ts:39`, `entitlements.service.module.ts:38,49`, `resolve-entitlements.ts:103`, `IEntitlementsService.ts:79`, `billing/invoice-math.ts:228`, `dto/plan-entitlement.dto.ts:273`, `dto/tenant-entitlement.dto.ts:280` | comments / descriptions naming TRIAL |
| Service tests | `entitlements-lifecycle.service.test.ts`, `…plan-history.task986.test.ts`, `enforcement.test.ts`, `entitlements.service.test.ts`, `resolve-entitlements.test.ts`, `plan-matrix-parity.test.ts`, `model-access.test.ts`, `price-book.service.test.ts`, `price-book.resolution.test.ts`, `invoice-math.test.ts`, `tenant.service.test.ts`, `tenant.service.reserved-and-plan.task986.test.ts`, `paginatedQueryParamConverters.test.ts` | use TRIAL / `trialEndsAt` |
| API | `entitlements-admin.controller.ts:10,183-187` (+ its test) | `POST trial-expiry/run` |
| API | `rate-limit-admin.controller.ts:220`, `dto/rate-limit.dto.ts:268` | literal `['STARTER','TRIAL','PRO','ENTERPRISE']` enums |
| API | `my-entitlements.controller.ts:41`, `entitlements.module.ts:9` | summary / comment mention the trial clock |
| API e2e | `tenant-data-model-contract.spec.ts:107-137`, `task-776-occ-tier-a.spec.ts:36,224-247`, `backend-residuals.spec.ts:135` | create / patch with TRIAL; expect TRIAL in an enum message |
| Console | `features/tenants/{api/types.ts:4, components/plan-badge.tsx:9, create-tenant-dialog.tsx:21, change-plan-dialog.tsx:15}` | TRIAL option + label |
| Console | `features/entitlements/{api/types.ts:88,101-105,152-156, api/client.ts:11,75-77, api/hooks.ts:12,80-83, components/entitlements-screen.tsx, components/tenant-override-panel.tsx:99,128-133, components/plan-meta.ts:8,12}` + tests | trial types, run-sweep hook + button, trial line |
| Console | `features/account/components/tenant-profile-screen.tsx:33,169-176` + test | TRIAL label, trial badge |
| Console | `features/rate-limits/api/types.ts:130` | plan union |
| Console e2e | `apps/admin-console/tests/e2e/entitlements.spec.ts:34,84-92` | "Run trial expiry" button |
| Generated | `apps/api/{openapi.json,route-manifest.json}`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`, `packages/vox-node/src/resources/admin/{schemas.ts,entitlement.ts,billing.ts}` | regenerated, not hand-edited (owed) |
| Docs | `docs/architecture/data-and-domain-model.md:43,62`, `api-controller-inventory.md:549,561`, `api-controller-groupings.md:185`, `docs/traceability/tenancy-provisioning.md:50`, `docs/instructions/admin-console-user-guide.md:773` | describe TRIAL / the sweep |

Not affected: the Python services, the browser SDK (`agentic-sdk-v2/src/core/constants.ts:518` is a historical comment about removed endpoints), `features/queues` test (uses `'trial-expiry'` only as an arbitrary scheduler-name string; left alone).

## Implementation Plan

Layer order per rule 01. TDD: each step first changes / adds the test and sees it RED, then the code.

### Step 1 — Database (`packages/database`)

1. `enums.prisma`: drop `TRIAL`, fix the comment. `tenant.prisma`: drop `trialEndsAt` + comment. `entitlement.prisma`: reword the TRIAL comments.
2. Migration `<timestamp>_task_1167_remove_trial_plan`, authored on a throwaway shadow DB per rule 02 §Migration Workflow (create `hope_shadow`, `db:migrate:deploy`, `db:migrate:create -n task_1167_remove_trial_plan`, deploy, `migrate diff` must print an empty migration, drop the shadow). **The real dev DB is NOT synced** (`db:push` is not run; the orchestrator does that after merge). Prisma's generated enum-recreate SQL is kept and the data steps are prepended, in one transaction:
   ```sql
   -- OD-2: TRIAL tenants become STARTER (bump _version so cached ETags go stale)
   UPDATE "core"."Tenant" SET "plan" = 'STARTER', "_version" = "_version" + 1, "updatedAt" = now() WHERE "plan" = 'TRIAL';
   -- OD-2: plan history
   UPDATE "core"."TenantPlanHistory" SET "plan" = 'STARTER' WHERE "plan" = 'TRIAL';
   UPDATE "core"."TenantPlanHistory" SET "previousPlan" = 'STARTER' WHERE "previousPlan" = 'TRIAL';
   -- OQ-1: price book TRIAL rows retagged + soft-deleted + window closed (recommended option)
   UPDATE "core"."AiPriceBook" SET "planTier" = 'STARTER', "resourceStatus" = 'DELETED', "resourceStatusUpdatedAt" = now(),
     "effectiveTo" = COALESCE("effectiveTo", GREATEST("effectiveFrom", now())),
     "_metadata" = COALESCE("_metadata", '{}'::jsonb) || '{"task1167":{"originalPlanTier":"TRIAL"}}'::jsonb,
     "_version" = "_version" + 1, "updatedAt" = now()
   WHERE "planTier" = 'TRIAL';
   -- OQ-1: the TRIAL plan-entitlement reference row (plan is @unique; STARTER exists)
   DELETE FROM "core"."PlanEntitlement" WHERE "plan" = 'TRIAL';
   -- OD-3: retire the sweep's settings rows, if any were ever written
   UPDATE "core"."GlobalSetting" SET "resourceStatus" = 'DELETED', "resourceStatusUpdatedAt" = now()
   WHERE "key" IN ('entitlements.trial-expiry.enabled', 'entitlements.trial-expiry.cron') AND "resourceStatus" <> 'DELETED';
   -- then: CREATE TYPE TenantPlan_new (ENTERPRISE, PRO, STARTER); ALTER the 5 columns USING ::text::TenantPlan_new;
   --       rename / drop the old type; ALTER TABLE "core"."Tenant" DROP COLUMN "trialEndsAt";
   ```
   The shadow DB is seeded with one TRIAL tenant, one TRIAL history row and the seeded TRIAL plan-entitlement + price-book rows **before** the new migration is applied, to prove the data steps (evidence pasted below).
3. Seeds: remove `SEED_PLAN_ENTITLEMENT_IDS.TRIAL`, the TRIAL plan-entitlement row and the TRIAL plan-fee row; fix comments. Seed test expects `['ENTERPRISE','PRO','STARTER']`.
4. `pnpm db:generate` (client only, worktree-local).

### Step 2 — Domain (`packages/domains`)

1. `pnpm gen:model` → `TenantPlan.ts` and `TenantModel.ts` lose TRIAL / `trialEndsAt`.
2. Hand-edit `TenantEntity` (drop field, getter/setter) and `TenantFactory` (drop prop, `TRIAL_PERIOD_MS`, stamping). `gen:entity` + `gen:factory` must report no drift and schema coverage OK.
3. Tests: delete `TenantFactory.trial.task392.test.ts`; add one RED-first assertion that a factory-built tenant has no `trialEndsAt` property; switch the TRIAL fixtures in `TenantEntity.lifecycle-plan.test.ts` and `TenantPlanHistoryEntity.test.ts` to STARTER / PRO.

### Step 3 — Services (`packages/applications`)

1. Lifecycle service: delete `expireTrials`, `getConfig`, `handleScheduledTrialExpiry`, the scheduler (`onModuleInit` / `onModuleDestroy` / `@OnEvent('app-settings.cache-refreshed')` / `replaceJob` / `stopJob`), and the now-unused `IAppSettingsService` + `SchedulerRegistry` constructor parameters. Delete `TrialExpiryReport` and `expireTrials` / `getConfig` from the interface, the four `TRIAL_EXPIRY_*` constants and `ENTITLEMENTS_TRIAL_EXPIRED_EVENT`. `triggerDowngrade` is unchanged.
2. `enforcement.ts`: delete `isTrialExpired`. `capability.ts`: delete `computeTrialInfo`. `entitlements.service.ts`: stop emitting `trial`. DTO: delete `TrialInfoResponse` and the `trial` property (OQ-2).
3. `entitlements.constants.ts`: delete the `TRIAL` matrix entry; reword comments. `modelFilterTypes.ts`: delete `trialEndsAt`. Comment cleanups in `tenant.service.ts`, `worker-session.ts`, `entitlements.service.module.ts`, `resolve-entitlements.ts`, `IEntitlementsService.ts`, `invoice-math.ts`, the two DTO descriptions.
4. Tests: RED-first — `resolve-entitlements.test.ts` asserts the plan matrix keys are exactly `STARTER, PRO, ENTERPRISE`; `entitlements.service.test.ts` asserts the capabilities object has no `trial` key; `entitlements-lifecycle.service.test.ts` asserts the service exposes no `expireTrials` and registers no cron. Then rewrite the TRIAL fixtures listed in Current State to STARTER / PRO and delete the trial-only cases (`isTrialExpired`, `expireTrials`, trial clock).

### Step 4 — API (`apps/api`)

1. `entitlements-admin.controller.ts`: delete `runTrialExpiry` and the `TrialExpiryReport` import; its unit test asserts the handler is gone (RED first).
2. `rate-limit-admin.controller.ts:220`, `dto/rate-limit.dto.ts:268`: drop `'TRIAL'` from the literal enums. Summary text in `my-entitlements.controller.ts`, comment in `entitlements.module.ts`.
3. E2E specs edited, **not run**: `tenant-data-model-contract.spec.ts` creates with STARTER and patches to PRO; `task-776-occ-tier-a.spec.ts` uses the STARTER plan row (the edit is value-preserving, so the seeded row is untouched); `backend-residuals.spec.ts` expects `STARTER` in the allowed-members message.

### Step 5 — Admin console (`apps/admin-console`)

1. Remove TRIAL from the `TenantPlan` / rate-limit unions, `PLAN_LABELS`, `PLAN_VALUES`, the create-tenant and change-plan options.
2. Remove `TrialInfo`, `TrialExpiryReport`, `runTrialExpiry`, `useRunTrialExpiry`, the "Run trial expiry" button + confirm dialog, the trial line in `tenant-override-panel.tsx` and the trial badge in `tenant-profile-screen.tsx`.
3. Tests (RED first): the entitlements screen renders no "Run trial expiry" button; the create-tenant / change-plan dialogs offer exactly Starter, Pro, Enterprise; fixtures drop `trial`. Console e2e `entitlements.spec.ts` drops the trial cases (edited, not run).

### Step 6 — Docs

Update `data-and-domain-model.md`, `api-controller-inventory.md`, `api-controller-groupings.md` (endpoint count 11 → 10), `traceability/tenancy-provisioning.md`, `admin-console-user-guide.md`. This README gets the Implementation Summary and evidence.

## Test List (new or changed, RED first)

| # | Test | Package |
|---|---|---|
| T-1 | Seed: plan-entitlement rows are exactly ENTERPRISE / PRO / STARTER; no TRIAL plan-fee row | database |
| T-2 | `TenantFactory.CreateTenant` sets no `trialEndsAt` for any plan | domains |
| T-3 | `PLAN_ENTITLEMENT_DEFAULTS` keys are exactly STARTER / PRO / ENTERPRISE (plan-matrix parity follows) | applications |
| T-4 | Capabilities response has no `trial` key | applications |
| T-5 | Lifecycle service has no `expireTrials` / `getConfig` and adds no cron job on init; `triggerDowngrade` cases still pass | applications |
| T-6 | Tenant filter coercion no longer knows `trialEndsAt` (filter test uses `createdAt`) | applications |
| T-7 | `EntitlementsAdminController` has no `runTrialExpiry` | api |
| T-8 | Entitlements screen has no "Run trial expiry"; create-tenant and change-plan dialogs list Starter / Pro / Enterprise only | admin-console |
| T-9 | Migration on a shadow DB holding TRIAL data: TRIAL → STARTER, column dropped, enum has 3 values, `migrate diff` empty | database (manual, evidence below) |

## Test-Impact Map

| Changed area | Suites that cover it | Gate |
|---|---|---|
| Prisma schema + migration | shadow-DB proof (T-9), `gen:model` / `gen:entity` / `gen:factory` checks | ② |
| Seeds | `packages/database` seed tests | ② |
| Domain entity / factory | `@arcaai/domains` related tests | ② |
| Entitlements / tenant / billing / price book services | `@arcaai/applications` related tests | ② |
| Entitlements + rate-limit controllers | `apps/api` related unit tests | ② |
| Console features | `@arcaai/admin-console` related tests | ② |
| Route removal, enum change in the HTTP contract | route-authz matrix, `tenant-data-model-contract`, `task-776-occ-tier-a`, `backend-residuals`, console `entitlements.spec.ts` | ③ (orchestrator) |
| Generated artifacts | `api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check`, route-manifest drift | ③ (orchestrator) |

## Gates

**Gate ② (this session, before commit):**
```bash
pnpm exec dotenv -e .env.test -- vitest related <changed files> --run
pnpm --filter @arcaai/database typecheck   # + lint
pnpm --filter @arcaai/domains typecheck     # + lint
pnpm --filter @arcaai/applications typecheck # + lint
pnpm --filter @arcaai/api typecheck          # + lint
pnpm --filter @arcaai/admin-console typecheck # + lint
pnpm gen:model:check && pnpm gen:entity:check && pnpm gen:factory:check
```

**Stage ③ (orchestrator, after merge into `dev-2.3`):**
1. `pnpm db:migrate:deploy` on dev (or `db:push` per local practice) and `pnpm test:db:reset` for the test DB.
2. Regenerate and commit the five artifacts together: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`; then `api:openapi:check`, `api:portal:check`, `gen:admin:check`.
3. Playwright: route-authz matrix, `tenant-data-model-contract.spec.ts`, `task-776-occ-tier-a.spec.ts`, `backend-residuals.spec.ts`, console `entitlements.spec.ts`.
4. Cluster: the migration runs in the `hope-db-migrate` job on promotion; nothing in `hope-v2-deployment` names TRIAL (to be re-checked at promotion).

## Implementation Summary

Not started.

## Change History

| Date | Change |
|---|---|
| 2026-11-08 | Ticket opened from TASK-1166 OD-3. OD-1..OD-3 recorded. Plan written; waiting for owner approval and answers to OQ-1 / OQ-2. |
