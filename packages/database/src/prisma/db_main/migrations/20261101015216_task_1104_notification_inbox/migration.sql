-- CreateEnum
CREATE TYPE "core"."NotificationCategory" AS ENUM ('GENERAL', 'NOTE_READY', 'NOTE_FAILED', 'GATE_ABANDONED');

-- AlterTable
ALTER TABLE "core"."Notification" ADD COLUMN     "category" "core"."NotificationCategory" NOT NULL DEFAULT 'GENERAL',
ADD COLUMN     "dedupeKey" TEXT,
ADD COLUMN     "readAt" TIMESTAMP(3),
ADD COLUMN     "subjectId" TEXT,
ADD COLUMN     "subjectType" TEXT;

-- CreateIndex
CREATE INDEX "Notification_inbox_idx" ON "core"."Notification"("tenantId", "targetUserId", "read", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_subject_idx" ON "core"."Notification"("tenantId", "subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_tenant_target_dedupe_key" ON "core"."Notification"("tenantId", "targetUserId", "dedupeKey");

