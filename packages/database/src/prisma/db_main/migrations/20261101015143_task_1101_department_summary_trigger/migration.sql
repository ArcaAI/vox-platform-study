-- CreateEnum
CREATE TYPE "core"."SummaryTriggerMode" AS ENUM ('MANUAL', 'AUTO_ON_STOP');

-- AlterTable
ALTER TABLE "core"."Department" ADD COLUMN     "summaryTrigger" "core"."SummaryTriggerMode";
