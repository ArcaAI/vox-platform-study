-- TASK-1182 Phase C (OD-11): in-app notification category for a version cascade that held a new agent
-- version unactivated (OD-8, eval verdict `warn` + failed) or could not move a lineage (P-20).
-- Additive enum value only.
-- AlterEnum
ALTER TYPE "core"."NotificationCategory" ADD VALUE 'VERSION_CASCADE_HELD';
