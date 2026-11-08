-- AlterTable
ALTER TABLE "core"."AiInferenceAttempt" ADD COLUMN     "agentSlug" TEXT;

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_agentSlug_startedAt_idx" ON "core"."AiInferenceAttempt"("agentSlug", "startedAt" DESC);
