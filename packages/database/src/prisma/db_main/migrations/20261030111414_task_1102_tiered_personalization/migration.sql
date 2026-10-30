-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "core"."ResourceType" ADD VALUE 'DocumentTemplateAssignment';
ALTER TYPE "core"."ResourceType" ADD VALUE 'DnaHouseStyle';

-- DropIndex
DROP INDEX "core"."WorkflowAssignment_scope_palette_selector_unique";

-- AlterTable
ALTER TABLE "core"."DnaWritingStyleReport" ADD COLUMN     "departmentId" TEXT;

-- AlterTable
ALTER TABLE "core"."SummaryMeta" ADD COLUMN     "documentTemplateResolvedFrom" TEXT,
ADD COLUMN     "documentTemplateResolvedVia" TEXT,
ADD COLUMN     "documentTemplateSlug" TEXT,
ADD COLUMN     "documentTemplateVersionId" TEXT,
ADD COLUMN     "documentTemplateVisitTypeKey" TEXT,
ADD COLUMN     "writingStyleProfileId" TEXT,
ADD COLUMN     "writingStyleResolvedFrom" TEXT,
ADD COLUMN     "writingStyleRulesOnly" BOOLEAN;

-- AlterTable
ALTER TABLE "core"."WorkflowAssignment" ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "core"."DnaHouseStyle" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scope" "core"."PipelinePolicyScope" NOT NULL,
    "departmentId" TEXT,
    "name" TEXT NOT NULL,
    "encryptedStyleText" BYTEA,
    "encryptedRedactionRules" BYTEA,
    "keyVersion" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "resourceStatus" "core"."ResourceStatusType" NOT NULL DEFAULT 'ENABLED',
    "resourceStatusUpdatedAt" TIMESTAMP(3),
    "resourceStatusUpdatedBy" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DnaHouseStyle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core"."DocumentTemplateAssignment" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scope" "core"."PipelinePolicyScope" NOT NULL,
    "scopeId" TEXT,
    "departmentId" TEXT,
    "visitTypeKey" TEXT NOT NULL DEFAULT '',
    "documentTemplateSlug" TEXT NOT NULL,
    "resourceStatus" "core"."ResourceStatusType" NOT NULL DEFAULT 'ENABLED',
    "resourceStatusUpdatedAt" TIMESTAMP(3),
    "resourceStatusUpdatedBy" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentTemplateAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DnaHouseStyle_tenantId_idx" ON "core"."DnaHouseStyle"("tenantId");

-- CreateIndex
CREATE INDEX "DnaHouseStyle_tenant_scope_dept_idx" ON "core"."DnaHouseStyle"("tenantId", "scope", "departmentId");

-- CreateIndex
CREATE INDEX "DocumentTemplateAssignment_tenantId_idx" ON "core"."DocumentTemplateAssignment"("tenantId");

-- CreateIndex
CREATE INDEX "DocumentTemplateAssignment_tenant_scope_idx" ON "core"."DocumentTemplateAssignment"("tenantId", "scope", "scopeId");

-- CreateIndex
CREATE INDEX "DnaWritingStyleReport_tenant_doctor_dept_idx" ON "core"."DnaWritingStyleReport"("tenantId", "doctorId", "departmentId");

-- ---------------------------------------------------------------------------
-- TASK-1102: hand-written partial unique indexes. Prisma cannot express a
-- partial or expression index, so these are invisible to `migrate diff`
-- (precedent: 20261009124500_task_1050_guardrail_violation_partial_index).
-- "Live" = resourceStatus <> 'DELETED', so a soft-deleted row never blocks a
-- re-create, and COALESCE closes the NULL-distinct hole on nullable keys.
-- The DnaWritingStyleReport "one latest per owner" index is created in the
-- follow-up backfill migration, after duplicates are demoted.
-- ---------------------------------------------------------------------------

-- (a) One live binding per (tenant, scope, scopeId, doctor department, visit type) — AC-1.
CREATE UNIQUE INDEX IF NOT EXISTS "DocumentTemplateAssignment_live_key_unique"
  ON "core"."DocumentTemplateAssignment" ("tenantId", "scope", COALESCE("scopeId", ''), COALESCE("departmentId", ''), "visitTypeKey")
  WHERE "resourceStatus" <> 'DELETED';

-- (b) One active house style per owner (tenant, or tenant + department) — AC-8.
CREATE UNIQUE INDEX IF NOT EXISTS "DnaHouseStyle_one_active_per_owner_unique"
  ON "core"."DnaHouseStyle" ("tenantId", "scope", COALESCE("departmentId", ''))
  WHERE "isActive" AND "resourceStatus" <> 'DELETED';

-- (d) A workflow appears at most once in a scope's set for one palette + selector — AC-11.
--     Replaces the dropped WorkflowAssignment_scope_palette_selector_unique.
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowAssignment_set_member_unique"
  ON "core"."WorkflowAssignment" ("tenantId", "scope", COALESCE("scopeId", ''), "paletteKey", "selectorKey", "workflowDefinitionSlug")
  WHERE "resourceStatus" <> 'DELETED';

-- (e) Exactly one default per (tenant, scope, scopeId, palette, selector) — AC-11, OD-6.
--     Existing rows were unique per key and take isDefault = true from the column default.
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowAssignment_one_default_unique"
  ON "core"."WorkflowAssignment" ("tenantId", "scope", COALESCE("scopeId", ''), "paletteKey", "selectorKey")
  WHERE "isDefault" AND "resourceStatus" <> 'DELETED';
