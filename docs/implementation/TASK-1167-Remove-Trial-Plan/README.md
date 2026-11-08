# TASK-1167: Remove the TRIAL plan (plans are STARTER / PRO / ENTERPRISE)

| Field | Value |
|---|---|
| Status | Review (merged into `dev-2.3` at `feb8e6c40` on 2026-11-08 by owner instruction; not pushed) |
| Type | refactor (removal) |
| Tier | Major. Risk flags: tenancy / billing, DB schema + enum migration, public API / SDK contract |
| Base branch | `dev-2.3` |
| Work branch | `agent/task-1167-remove-trial-1851ea` (worktree `.claude/worktrees/task-1167-remove-trial-1851ea`) |
| Parent | `TASK-1166` OD-3 (AI Platform redesign, plan approved 2026-11-08) |
| Ticket number | Confirmed by the owner, 2026-11-08 |

## Summary

Remove `TenantPlan.TRIAL` and the whole trial clock. TRIAL tenants and TRIAL plan-history rows become STARTER; `Tenant.trialEndsAt`, the 7-day factory default, the trial-expiry sweep, its admin route and the console hints all go.
One migration rewrites the Postgres enum and drops the column. Status: implemented and committed on the work branch to gate ② (one pre-existing, unrelated failure); not merged.
Next step: orchestrator merges into `dev-2.3`, regenerates the five API artifacts, applies the migration and runs the e2e specs (stage ③).

## Owner Decisions

Taken by the owner (Tap Huynh) in chat on 2026-11-08.

| # | Decision |
|---|---|
| OD-1 | TRIAL removal is its own ticket, **TASK-1167** (number confirmed), split out of TASK-1166 OD-3. |
| OD-2 | Tenants on TRIAL today **and** `TenantPlanHistory` rows that say TRIAL (in `plan` or `previousPlan`) become **STARTER**. The migration records this. |
| OD-3 | The trial clock is removed: `Tenant.trialEndsAt`, the 7-day default in `TenantFactory`, the trial-expiry sweep and its manual admin route (`POST admin/entitlements/trial-expiry/run`), and the console hints. |
| OD-4 | (answers OQ-1, plan approval 2026-11-08) Rows that cannot become STARTER are **deleted**: the `PlanEntitlement` TRIAL row (`plan` is `@unique`, STARTER has its row) and the `AiPriceBook` TRIAL plan-fee row(s). Owner: "we are still in development, no Production for now so, feel free to drop data if needed." The sweep's `entitlements.trial-expiry.*` `GlobalSetting` rows, if any exist, are deleted on the same basis. |
| OD-5 | (answers OQ-2) The `trial` object is **removed** from the capabilities response (`GET entitlements/me`, `GET admin/entitlements/tenants/:tenantId/capabilities`). Breaking for readers of `trial`; in-repo readers are the two console screens this ticket edits and vox-node's generated types. |

### Consequences of OD-2 (recorded for the owner)

- A TRIAL tenant was PRO-entitled. As STARTER it gets STARTER limits (5 seats, no agentic loop, no own cloud-ASR quota). The migration is a plain relabel: nothing is soft-disabled. With enforcement ON, rows above the STARTER limits are grandfathered and only new creates are blocked (the Q10 rule).
- A closed TRIAL plan-history segment becomes a STARTER segment. TRIAL's plan fee was $0 and STARTER's is $50/month, so **re-computing** an invoice for a period that included a trial now bills the STARTER fee for those days. Issued invoices are stored snapshots and do not change.
- A tenant whose trial already expired has history `TRIAL → STARTER`; after the rewrite it reads `STARTER → STARTER` (`previousPlan = plan`). Proration reads `plan` + window only, so billing is unaffected.

## Requirement Analysis

### Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | `TenantPlan` has exactly `ENTERPRISE`, `PRO`, `STARTER` in Prisma, the domain enum, every DTO / `@ApiProperty` enum and every console union. |
| AC-2 | After the migration no row in `Tenant.plan`, `TenantPlanHistory.plan/previousPlan`, `PlanEntitlement.plan`, `AiPriceBook.planTier` or `AiModel.limitedToPlans` (TASK-1166 W0) holds TRIAL; former TRIAL tenants and history rows read STARTER (OD-2); the TRIAL plan-entitlement and plan-fee rows are gone (OD-4). |
| AC-3 | `Tenant.trialEndsAt` is gone from the schema, the model, the entity, the factory and the Tenant filter coercion. `TenantFactory` no longer stamps a clock. |
| AC-4 | The trial-expiry sweep is gone: `expireTrials`, its cron, its settings keys, `TrialExpiryReport`, `isTrialExpired`, `ENTITLEMENTS_TRIAL_EXPIRED_EVENT`. `triggerDowngrade` behaves exactly as before. |
| AC-5 | `POST admin/entitlements/trial-expiry/run` is no longer mounted (404). |
| AC-6 | The capabilities response no longer carries `trial` (OD-5). |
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
   -- OD-4: rows that cannot become STARTER are deleted
   DELETE FROM "core"."AiPriceBook" WHERE "planTier" = 'TRIAL';
   DELETE FROM "core"."PlanEntitlement" WHERE "plan" = 'TRIAL';
   DELETE FROM "core"."GlobalSetting" WHERE "key" IN ('entitlements.trial-expiry.enabled', 'entitlements.trial-expiry.cron');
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
2. `enforcement.ts`: delete `isTrialExpired`. `capability.ts`: delete `computeTrialInfo`. `entitlements.service.ts`: stop emitting `trial`. DTO: delete `TrialInfoResponse` and the `trial` property (OD-5).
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

Implemented on `agent/task-1167-remove-trial-1851ea` (based on `dev-2.3` @ `46d71c326`), 2026-11-08. Not merged, not pushed.

### What changed, by layer

| Layer | Change |
|---|---|
| Schema | `TenantPlan` = `ENTERPRISE, PRO, STARTER`; `Tenant.trialEndsAt` dropped; TRIAL comments reworded (`enums.prisma`, `tenant.prisma`, `entitlement.prisma`) |
| Migration | `20261108140000_task_1167_remove_trial_plan` (sorts after TASK-1166 W0) — data steps (OD-2 relabel incl. `AiModel.limitedToPlans`, OD-4 deletes), Prisma's enum recreate, `DROP COLUMN "trialEndsAt"`, one transaction. Written from `prisma migrate diff` output because `migrate dev --create-only` refuses to run non-interactively on a data-loss warning; the SQL is Prisma's own, with the data steps prepended |
| Seeds | TRIAL plan-entitlement row + id, TRIAL $0 plan-fee row removed (the retired id `B1000000-…-0001-000000000001` is noted, not reused) |
| Domain | `gen:model` regenerated `TenantPlan.ts` + `TenantModel.ts`; `TenantEntity` / `TenantFactory` hand-edited (no `trialEndsAt`, no 7-day stamp) |
| Services | Lifecycle service keeps only `triggerDowngrade` (sweep, cron, `getConfig`, `IAppSettingsService` + `SchedulerRegistry` deps removed); `TrialExpiryReport`, `isTrialExpired`, `computeTrialInfo`, `TrialInfoResponse`, the `trial` capabilities field, the `TRIAL_EXPIRY_*` constants, `ENTITLEMENTS_TRIAL_EXPIRED_EVENT`, the `TRIAL` matrix entry and the `trialEndsAt` filter coercion removed; comments reworded |
| API | `POST admin/entitlements/trial-expiry/run` removed; rate-limit `plan` enums are STARTER / PRO / ENTERPRISE; summaries reworded |
| Console | TRIAL removed from every plan union, label map and plan picker; "Run trial expiry" button + dialog, `runTrialExpiry` / `useRunTrialExpiry`, `TrialInfo` / `TrialExpiryReport`, the trial line and trial badge removed |
| E2E (edited, NOT run) | `tenant-data-model-contract.spec.ts`, `task-776-occ-tier-a.spec.ts`, `backend-residuals.spec.ts` (also asserts TRIAL is no longer an allowed member), console `entitlements.spec.ts` |
| Docs | `data-and-domain-model.md`, `api-controller-inventory.md` (handler total 569 → 568), `api-controller-groupings.md` (11 → 10), `tenancy-provisioning.md`, `admin-console-user-guide.md` |

### TDD evidence (RED before GREEN)

| Test | RED (before the code change) |
|---|---|
| T-1 seed (`no-trial-plan.task1167.test.ts`, `entitlements-seed.test.ts`) | 5 failed — `expected [ 'STARTER', 'TRIAL', 'PRO', …(1) ] to not include 'TRIAL'` |
| T-2 `TenantFactory.no-trial.task1167.test.ts` | 5 failed — `expected true to be false` (`'trialEndsAt' in tenant`) |
| T-3..T-6 applications | 8 failed — `expected [ Array(4) ] to deeply equal [ 'ENTERPRISE', 'PRO', 'STARTER' ]`, `expected [AsyncFunction expireTrials] to be undefined`, `to not have property "trial"`, `to not have property "trialEndsAt"` |
| T-7 api (`rate-limit-plan-enum.task1167.test.ts`, controller test) | 3 failed — `expected [Function runTrialExpiry] to be undefined`, rate-limit enum `expected [ Array(4) ]` |
| T-8 console | failed — `PLAN_VALUES` `expected [ Array(4) ]`, Trial radio present, `Cannot read properties of undefined (reading 'isTrial')` |

### T-9 — migration on a throwaway shadow DB

Re-proven 2026-11-08 after merging `dev-2.3` (TASK-1166 W0, `725bbab72` + `ffae523fc`) and renaming the migration to `20261108140000_task_1167_remove_trial_plan`, so it sorts after W0's `20261108122802_task_1166_ai_platform_providers_availability_governance`, which added `AiModel."limitedToPlans" "core"."TenantPlan"[]`. A private container (`timescale/timescaledb-ha:pg18-all`, the HOPE compose image, on 127.0.0.1:55432) was used and removed afterwards; the shared dev / test databases were not touched.

Ledger replayed through W0 with `db:migrate:deploy`, TRIAL fixtures inserted (including four `AiModel` rows), then the TASK-1167 migration applied:

```
== BEFORE
tenant | t-pro | PRO | 1
tenant | t-starter | STARTER | 1
tenant | t-trial | TRIAL | 1
history | h-1 | TRIAL | -
history | h-2 | TRIAL | -
history | h-3 | STARTER | TRIAL
planEnt | PRO
planEnt | STARTER
planEnt | TRIAL
priceBook | B1000000-0000-0000-0001-000000000001 | TRIAL
priceBook | B1000000-0000-0000-0001-000000000002 | STARTER
setting | entitlements.enabled
setting | entitlements.trial-expiry.enabled
enum | ENTERPRISE,PRO,TRIAL,STARTER
trialEndsAt column | 1
aiModel | m-all | {} | 1
aiModel | m-pro | {PRO,ENTERPRISE} | 1
aiModel | m-trial-only | {TRIAL} | 1
aiModel | m-trial-start | {STARTER,TRIAL,PRO} | 1
limitedToPlans default | ARRAY[]::core."TenantPlan"[]
== db:migrate:deploy
Applying migration `20261108140000_task_1167_remove_trial_plan`
All migrations have been successfully applied.
== AFTER
tenant | t-pro | PRO | 1
tenant | t-starter | STARTER | 1
tenant | t-trial | STARTER | 2
history | h-1 | STARTER | -
history | h-2 | STARTER | -
history | h-3 | STARTER | STARTER
planEnt | PRO
planEnt | STARTER
priceBook | B1000000-0000-0000-0001-000000000002 | STARTER
setting | entitlements.enabled
enum | ENTERPRISE,PRO,STARTER
trialEndsAt column | 0
aiModel | m-all | {} | 1
aiModel | m-pro | {PRO,ENTERPRISE} | 1
aiModel | m-trial-only | {STARTER} | 2
aiModel | m-trial-start | {PRO,STARTER} | 2
limitedToPlans default | ARRAY[]::core."TenantPlan"[]
== prisma migrate diff --from-config-datasource --to-schema src/prisma/db_main --script
-- This is an empty migration.
```

`limitedToPlans`: TRIAL becomes STARTER and the list is de-duplicated (`{STARTER,TRIAL,PRO}` → `{PRO,STARTER}`); rows without TRIAL keep their `_version`; the column default `ARRAY[]::"core"."TenantPlan"[]` is dropped before the type swap and restored after it (Prisma's own generated order).

Full replay of every migration (84) on a second, empty database: `All migrations have been successfully applied.` (W0 then TASK-1167 last), and `migrate diff` again printed `-- This is an empty migration.`

### Gate ②

`pnpm exec dotenv -e .env.test -- vitest related <67 changed .ts/.tsx files> --run` (repo root):

```
 Test Files  1 failed | 1811 passed (1812)
      Tests  1 failed | 23210 passed | 1 skipped (23212)
   Duration  724.25s
 FAIL  packages/database/src/prisma/db_main/seed/__tests__/config-plane-seed.test.ts > AiProviderConnection SYSTEM seed rows >
       enables the built-in-local llm rows, the in-process TTS engine and the weight-fetch plane Day-1 (seed-authoritative)
```

The one failure is **pre-existing and unrelated**: `expected [ 'embeddings:tei-embed', …(9) ] to deeply equal [ 'deployment:gitlab', …(10) ]` (TASK-1165's GitLab connection, `6ff46fa91`). Re-run with the three TASK-1167 seed files restored to their `dev-2.3` versions it still fails (`Tests  1 failed | 29 passed (30)`).

Re-run for database + domains after merging `dev-2.3` (W0) and the migration change (`vitest related` over the 12 changed `.ts` files in those two packages):

```
 Test Files  1 failed | 367 passed (368)
      Tests  1 failed | 4429 passed (4430)
 FAIL  packages/database/src/prisma/db_main/seed/__tests__/config-plane-seed.test.ts > … (the same pre-existing failure)
```

database + domains typecheck exit 0 (0 errors), lint exit 0 (0 errors, no warning on a changed file); `gen:model:check` / `gen:entity:check` / `gen:factory:check` no drift, schema coverage OK (122 models, W0 included).

Typecheck (`pnpm --filter <pkg> typecheck`): database, domains, applications, api, admin-console — all exit 0, 0 `error TS`.
Lint (`pnpm --filter <pkg> lint`): all five exit 0, 0 errors; admin-console runs with `--max-warnings 0`. The only warnings on changed files are on lines this ticket did not touch (prettier quote style in `plan-entitlement.dto.ts` / `tenant-entitlement.dto.ts` lines 10-19 and 92-94, `no-silent-catch` at `entitlements.service.ts:453`).
Domain drift: `gen:model:check`, `gen:entity:check`, `gen:factory:check` — "no drift", "Schema coverage OK".

### Owed after merge (stage ③, orchestrator)

1. The five generated artifacts, regenerated and committed together: `apps/api/route-manifest.json`, `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{admin,business}.json`, `packages/vox-node/src/resources/admin/**` (still carry TRIAL, `TrialInfoResponse` and `runTrialExpiry`).
2. Apply the migration to the shared dev DB and reset the test DB.
3. Playwright: route-authz matrix, the three API specs and the console spec above.

### Not run

Playwright e2e (by instruction); migration against the shared dev / test DB (by instruction); `pnpm --filter @arcaai/admin-console build`; the full (non-related) monorepo suites; the `next dev` runtime check from rule 13 (console change is removal-only, covered by unit tests; to be seen in stage ③ e2e).

### Merge into `dev-2.3` (TASK-1166 orchestrator, 2026-11-08)

The owner said "Merge TASK-1167". Merge `feb8e6c40` of `refs/heads/agent/task-1167-remove-trial-1851ea` @ `bf524af93`, merged with no conflicts. Post-merge gates on the merged tree (W0 of TASK-1166 included):
- **Migration chain on a throwaway DB** (`timescale/timescaledb-ha:pg18-all`, port 55432, removed afterwards). Everything up to and including TASK-1166 W0 was applied first. Seeded then: a TRIAL tenant with `trialEndsAt`, a TRIAL `TenantPlanHistory` row, and a SYSTEM `AiModel` with `limitedToPlans = {TRIAL,STARTER,PRO}`. Then this migration. Result: tenant `STARTER`, history `STARTER`, model `{PRO,STARTER}`, `TenantPlan` = `ENTERPRISE,PRO,STARTER`, `trialEndsAt` gone. A clean replay of every migration on an empty DB, then `prisma migrate diff`, printed `-- This is an empty migration.`
- `gen:model:check`, `generate-data-entity --check`, `generate-factory --check` → no drift, coverage OK.
- `@arcaai/domains` test → 2303 passed. `@arcaai/database` test → 1 failed | 2784 passed. The failure is the pre-existing `config-plane-seed.test.ts` (TASK-1165 GitLab row).
- applications `entitlements` / `tenant` / `billing` / `ai-model` / `tenant-checkpoint` / `common` → 2708 passed. api `entitlements` / `admin-rate-limit` / `tenant` / `bootstrap` → 612 passed. admin-console `entitlements` / `tenants` / `rate-limits` / `account` → 147 passed.
- Typecheck of applications, api and admin-console → 0. `api:lint` → 0 errors.

Still owed: the five API artifacts, applying the migration to the shared dev DB (local Postgres is down), the Playwright specs listed above, and the push.

## Change History

| Date | Change |
|---|---|
| 2026-11-08 | Ticket opened from TASK-1166 OD-3. OD-1..OD-3 recorded. Plan written. |
| 2026-11-08 | Owner approved the plan; OD-4 (delete the TRIAL plan-entitlement / price-book / settings rows) and OD-5 (remove `trial` from the capabilities response) recorded. Status In Progress. |
| 2026-11-08 | Implemented layer by layer (TDD); migration `20261108120000_task_1167_remove_trial_plan` proven on a shadow DB; gate ② evidence recorded. Status Review. |
| 2026-11-08 | Merged `dev-2.3` (TASK-1166 W0). Migration renamed `20261108120000_…` → `20261108140000_task_1167_remove_trial_plan` so it sorts after W0, and now also converts `AiModel.limitedToPlans` (TRIAL → STARTER, de-duplicated; default dropped and restored). Re-proven on a shadow DB (fixtures + full 84-migration replay, empty diff); gate ② re-run for database + domains. |
| 2026-11-08 | Merged into `dev-2.3` (`feb8e6c40`) by owner instruction; post-merge gates recorded. |
