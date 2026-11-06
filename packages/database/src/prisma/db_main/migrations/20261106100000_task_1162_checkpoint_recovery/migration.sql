-- TASK-1162: all-tenants checkpoint runs, scheduled checkpoints and audit history restore.
-- Expand only: two enum values and one nullable column. The previous release ignores all three.

-- AlterEnum
ALTER TYPE "core"."TenantCheckpointKind" ADD VALUE IF NOT EXISTS 'SCHEDULED';

-- AlterEnum
ALTER TYPE "core"."TenantCheckpointCategory" ADD VALUE IF NOT EXISTS 'LOGS';

-- AlterTable
ALTER TABLE "core"."TenantCheckpoint" ADD COLUMN "bulkRunId" TEXT;

-- CreateIndex
CREATE INDEX "TenantCheckpoint_bulkRunId_idx" ON "core"."TenantCheckpoint"("bulkRunId");
