-- TASK-1167: remove the TRIAL plan. Plans are STARTER / PRO / ENTERPRISE.
-- Owner decisions (2026-11-08, docs/implementation/TASK-1167-Remove-Trial-Plan/README.md):
--   OD-2  tenants on TRIAL and TenantPlanHistory rows that say TRIAL become STARTER.
--   OD-3  the trial clock goes: Tenant."trialEndsAt" is dropped.
--   OD-4  rows that cannot become STARTER are deleted: the TRIAL PlanEntitlement row
--         ("plan" is unique and STARTER already has a row), the TRIAL AiPriceBook
--         plan-fee row(s), and the retired trial-expiry sweep's GlobalSetting rows.
-- The data steps run first so that no row holds TRIAL when the enum is recreated.
-- Ordered AFTER 20261108122802_task_1166_ai_platform_providers_availability_governance,
-- which added AiModel."limitedToPlans" ("core"."TenantPlan"[]); that column is converted too.

BEGIN;

-- OD-2: TRIAL tenants become STARTER. Bump the version so cached ETags go stale.
UPDATE "core"."Tenant"
SET "plan" = 'STARTER', "_version" = "_version" + 1, "updatedAt" = now()
WHERE "plan" = 'TRIAL';

-- OD-2: plan history.
UPDATE "core"."TenantPlanHistory" SET "plan" = 'STARTER', "updatedAt" = now() WHERE "plan" = 'TRIAL';
UPDATE "core"."TenantPlanHistory" SET "previousPlan" = 'STARTER', "updatedAt" = now() WHERE "previousPlan" = 'TRIAL';

-- OD-2: a model limited to TRIAL is limited to STARTER instead (de-duplicated, so a
-- list that already named STARTER keeps it once).
UPDATE "core"."AiModel"
SET "limitedToPlans" = ARRAY(
      SELECT DISTINCT CASE WHEN p = 'TRIAL' THEN 'STARTER'::"core"."TenantPlan" ELSE p END
      FROM unnest("limitedToPlans") AS p
      ORDER BY 1
    ),
    "_version" = "_version" + 1,
    "updatedAt" = now()
WHERE 'TRIAL' = ANY ("limitedToPlans");

-- OD-4: rows that cannot become STARTER.
DELETE FROM "core"."AiPriceBook" WHERE "planTier" = 'TRIAL';
DELETE FROM "core"."PlanEntitlement" WHERE "plan" = 'TRIAL';
DELETE FROM "core"."GlobalSetting" WHERE "key" IN ('entitlements.trial-expiry.enabled', 'entitlements.trial-expiry.cron');

-- AlterEnum: recreate TenantPlan without TRIAL.
CREATE TYPE "core"."TenantPlan_new" AS ENUM ('ENTERPRISE', 'PRO', 'STARTER');
ALTER TABLE "core"."AiModel" ALTER COLUMN "limitedToPlans" DROP DEFAULT;
ALTER TABLE "core"."AiModel" ALTER COLUMN "limitedToPlans" TYPE "core"."TenantPlan_new"[] USING ("limitedToPlans"::text::"core"."TenantPlan_new"[]);
ALTER TABLE "core"."PlanEntitlement" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."TenantPlanHistory" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."TenantPlanHistory" ALTER COLUMN "previousPlan" TYPE "core"."TenantPlan_new" USING ("previousPlan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."Tenant" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."AiPriceBook" ALTER COLUMN "planTier" TYPE "core"."TenantPlan_new" USING ("planTier"::text::"core"."TenantPlan_new");
ALTER TYPE "core"."TenantPlan" RENAME TO "TenantPlan_old";
ALTER TYPE "core"."TenantPlan_new" RENAME TO "TenantPlan";
DROP TYPE "core"."TenantPlan_old";
ALTER TABLE "core"."AiModel" ALTER COLUMN "limitedToPlans" SET DEFAULT ARRAY[]::"core"."TenantPlan"[];

-- OD-3: drop the trial clock.
ALTER TABLE "core"."Tenant" DROP COLUMN "trialEndsAt";

COMMIT;
