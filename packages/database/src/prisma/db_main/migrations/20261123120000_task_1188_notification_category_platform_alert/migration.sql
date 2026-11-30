-- TASK-1188 Phase 1 G1 (P1-OD-4): in-app notification category for an Alertmanager `page`/`ticket`
-- alert, addressed to every platform admin. Additive enum value only.
-- AlterEnum
ALTER TYPE "core"."NotificationCategory" ADD VALUE 'PLATFORM_ALERT';
