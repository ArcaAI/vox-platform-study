-- TASK-1188 Phase 2 C-1 (P2-OD-1): SYSTEM-only engine registration table; each row owns one
-- SYSTEM self-hosted AiProviderConnection (1:1, ON DELETE RESTRICT). Additive only.
-- AlterEnum (G5: audit rows for engine mutations)
ALTER TYPE "core"."ResourceType" ADD VALUE 'InferenceEngine';

-- CreateTable
CREATE TABLE "core"."InferenceEngine" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT,
    "engineType" TEXT NOT NULL,
    "servedTasks" TEXT[],
    "acceptedFormats" "core"."AiModelFormat"[],
    "mode" TEXT NOT NULL,
    "healthProbe" JSONB,
    "status" TEXT NOT NULL DEFAULT 'REGISTERED',
    "statusChangedAt" TIMESTAMP(3),
    "statusDetail" JSONB,
    "connectionId" TEXT NOT NULL,
    "resourceStatus" "core"."ResourceStatusType" NOT NULL DEFAULT 'ENABLED',
    "resourceStatusUpdatedAt" TIMESTAMP(3),
    "resourceStatusUpdatedBy" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InferenceEngine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InferenceEngine_connectionId_key" ON "core"."InferenceEngine"("connectionId");

-- CreateIndex
CREATE INDEX "InferenceEngine_tenantId_idx" ON "core"."InferenceEngine"("tenantId");

-- CreateIndex
CREATE INDEX "InferenceEngine_engineType_idx" ON "core"."InferenceEngine"("engineType");

-- CreateIndex
CREATE UNIQUE INDEX "InferenceEngine_tenant_slug_key" ON "core"."InferenceEngine"("tenantId", "slug");

-- AddForeignKey
ALTER TABLE "core"."InferenceEngine" ADD CONSTRAINT "InferenceEngine_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "core"."AiProviderConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

