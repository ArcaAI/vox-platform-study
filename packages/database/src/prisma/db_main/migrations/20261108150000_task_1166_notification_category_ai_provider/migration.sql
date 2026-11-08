-- TASK-1166 AC-E4 (D-2, OD-9): in-app notification category for a platform action on a tenant's own AI endpoint.
-- Additive enum value only; nothing reads or writes it until the governance notifier ships.
-- AlterEnum
ALTER TYPE "core"."NotificationCategory" ADD VALUE 'AI_PROVIDER';
