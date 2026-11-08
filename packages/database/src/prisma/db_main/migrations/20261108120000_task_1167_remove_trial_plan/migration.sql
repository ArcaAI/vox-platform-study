-- TASK-1167: remove the TRIAL plan. Plans are STARTER / PRO / ENTERPRISE.
-- Owner decisions (2026-11-08, docs/implementation/TASK-1167-Remove-Trial-Plan/README.md):
--   OD-2  tenants on TRIAL and TenantPlanHistory rows that say TRIAL become STARTER.
--   OD-3  the trial clock goes: Tenant."trialEndsAt" is dropped.
--   OD-4  rows that cannot become STARTER are deleted: the TRIAL PlanEntitlement row
--         ("plan" is unique and STARTER already has a row), the TRIAL AiPriceBook
--         plan-fee row(s), and the retired trial-expiry sweep's GlobalSetting rows.
-- The data steps run first so that no row holds TRIAL when the enum is recreated.

BEGIN;

-- OD-2: TRIAL tenants become STARTER. Bump the version so cached ETags go stale.
UPDATE "core"."Tenant"
SET "plan" = 'STARTER', "_version" = "_version" + 1, "updatedAt" = now()
WHERE "plan" = 'TRIAL';

-- OD-2: plan history.
UPDATE "core"."TenantPlanHistory" SET "plan" = 'STARTER', "updatedAt" = now() WHERE "plan" = 'TRIAL';
UPDATE "core"."TenantPlanHistory" SET "previousPlan" = 'STARTER', "updatedAt" = now() WHERE "previousPlan" = 'TRIAL';

-- OD-4: rows that cannot become STARTER.
DELETE FROM "core"."AiPriceBook" WHERE "planTier" = 'TRIAL';
DELETE FROM "core"."PlanEntitlement" WHERE "plan" = 'TRIAL';
DELETE FROM "core"."GlobalSetting" WHERE "key" IN ('entitlements.trial-expiry.enabled', 'entitlements.trial-expiry.cron');

-- AlterEnum: recreate TenantPlan without TRIAL.
CREATE TYPE "core"."TenantPlan_new" AS ENUM ('ENTERPRISE', 'PRO', 'STARTER');
ALTER TABLE "core"."PlanEntitlement" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."TenantPlanHistory" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."TenantPlanHistory" ALTER COLUMN "previousPlan" TYPE "core"."TenantPlan_new" USING ("previousPlan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."Tenant" ALTER COLUMN "plan" TYPE "core"."TenantPlan_new" USING ("plan"::text::"core"."TenantPlan_new");
ALTER TABLE "core"."AiPriceBook" ALTER COLUMN "planTier" TYPE "core"."TenantPlan_new" USING ("planTier"::text::"core"."TenantPlan_new");
ALTER TYPE "core"."TenantPlan" RENAME TO "TenantPlan_old";
ALTER TYPE "core"."TenantPlan_new" RENAME TO "TenantPlan";
DROP TYPE "core"."TenantPlan_old";

-- OD-3: drop the trial clock.
ALTER TABLE "core"."Tenant" DROP COLUMN "trialEndsAt";

COMMIT;
