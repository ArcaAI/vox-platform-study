-- AlterEnum
ALTER TYPE "core"."BillingLineKind" ADD VALUE 'OVERHEAD';

-- AlterEnum
ALTER TYPE "core"."ResourceType" ADD VALUE 'ProviderSpendCap';

-- AlterTable
ALTER TABLE "core"."AiModel" ADD COLUMN     "limitedToTenants" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "core"."AiProviderConnection" ADD COLUMN     "limitedToTenants" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "core"."ProviderSpendCap" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "connectionId" TEXT,
    "monthlyCapMicros" BIGINT NOT NULL,
    "notifyAtPct" INTEGER[] DEFAULT ARRAY[80, 100]::INTEGER[],
    "lastNotifiedPct" INTEGER,
    "lastNotifiedPeriod" TEXT,
    "resourceStatus" "core"."ResourceStatusType" NOT NULL DEFAULT 'ENABLED',
    "resourceStatusUpdatedAt" TIMESTAMP(3),
    "resourceStatusUpdatedBy" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSpendCap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProviderSpendCap_tenantId_idx" ON "core"."ProviderSpendCap"("tenantId");

-- CreateIndex
CREATE INDEX "ProviderSpendCap_connectionId_idx" ON "core"."ProviderSpendCap"("connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderSpendCap_tenant_service_provider_connection_key" ON "core"."ProviderSpendCap"("tenantId", "service", "provider", "connectionId");

-- AddForeignKey
ALTER TABLE "core"."ProviderSpendCap" ADD CONSTRAINT "ProviderSpendCap_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "core"."AiProviderConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

