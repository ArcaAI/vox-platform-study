-- TASK-1166 W0: AI Platform redesign schema (additive only; no data is changed or removed).
--   * AiProviderConnection: providerType label + persisted health (written by the probe job).
--   * AiModel.limitedToPlans: plan bound for a built-in model (D-3); empty = every tenant.
--   * TenantAiOptOut: a tenant's switch-off of one built-in model OR one built-in provider.
--   * AiProviderConnectionAction: append-only record of platform actions on a tenant endpoint (D-2).
--   * AiInferenceAttempt index for the cross-tenant request list (OD-8).

-- AlterEnum
ALTER TYPE "core"."ResourceType" ADD VALUE 'TenantAiOptOut';

-- AlterTable
ALTER TABLE "core"."AiModel" ADD COLUMN     "limitedToPlans" "core"."TenantPlan"[] DEFAULT ARRAY[]::"core"."TenantPlan"[];

-- AlterTable
ALTER TABLE "core"."AiProviderConnection" ADD COLUMN     "healthCheckedAt" TIMESTAMP(3),
ADD COLUMN     "healthDetail" JSONB,
ADD COLUMN     "healthStatus" TEXT NOT NULL DEFAULT 'NOT_TESTED',
ADD COLUMN     "providerType" TEXT;

-- CreateTable
CREATE TABLE "core"."AiProviderConnectionAction" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "connectionSlug" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL,
    "changedFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiProviderConnectionAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "core"."TenantAiOptOut" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "modelId" TEXT,
    "connectionId" TEXT,
    "optedOut" BOOLEAN NOT NULL DEFAULT true,
    "resourceStatus" "core"."ResourceStatusType" NOT NULL DEFAULT 'ENABLED',
    "resourceStatusUpdatedAt" TIMESTAMP(3),
    "resourceStatusUpdatedBy" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantAiOptOut_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiProviderConnectionAction_tenantId_idx" ON "core"."AiProviderConnectionAction"("tenantId");

-- CreateIndex
CREATE INDEX "AiProviderConnectionAction_tenant_connection_createdAt_idx" ON "core"."AiProviderConnectionAction"("tenantId", "connectionId", "createdAt");

-- CreateIndex
CREATE INDEX "TenantAiOptOut_tenantId_idx" ON "core"."TenantAiOptOut"("tenantId");

-- CreateIndex
CREATE INDEX "TenantAiOptOut_modelId_idx" ON "core"."TenantAiOptOut"("modelId");

-- CreateIndex
CREATE INDEX "TenantAiOptOut_connectionId_idx" ON "core"."TenantAiOptOut"("connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "TenantAiOptOut_tenant_model_key" ON "core"."TenantAiOptOut"("tenantId", "modelId");

-- CreateIndex
CREATE UNIQUE INDEX "TenantAiOptOut_tenant_connection_key" ON "core"."TenantAiOptOut"("tenantId", "connectionId");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_startedAt_tenant_request_idx" ON "core"."AiInferenceAttempt"("startedAt" DESC, "tenantId", "requestId");

-- AddForeignKey
ALTER TABLE "core"."TenantAiOptOut" ADD CONSTRAINT "TenantAiOptOut_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "core"."AiModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."TenantAiOptOut" ADD CONSTRAINT "TenantAiOptOut_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "core"."AiProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly one target per opt-out row. Prisma cannot declare a CHECK constraint
-- and does not diff one, so it lives here only.
ALTER TABLE "core"."TenantAiOptOut" ADD CONSTRAINT "TenantAiOptOut_exactly_one_target_check"
  CHECK (("modelId" IS NULL) <> ("connectionId" IS NULL));
