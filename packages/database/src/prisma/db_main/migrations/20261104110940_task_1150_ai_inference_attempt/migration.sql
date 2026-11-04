-- CreateTable
CREATE TABLE "core"."AiInferenceAttempt" (
    "_metadata" JSONB,
    "_version" INTEGER NOT NULL DEFAULT 1,
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "tier" INTEGER NOT NULL,
    "candidateKind" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "service" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "connectionId" TEXT,
    "endpointHost" TEXT,
    "model" TEXT,
    "deployment" "core"."AiDeploymentKind",
    "locality" TEXT,
    "fundingTier" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "queueMs" INTEGER,
    "ttftMs" INTEGER,
    "totalMs" INTEGER,
    "requestBytes" BIGINT,
    "responseBytes" BIGINT,
    "requestChars" INTEGER,
    "responseChars" INTEGER,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "status" TEXT NOT NULL,
    "errorClass" TEXT,
    "httpStatus" INTEGER,
    "cpuSeconds" DOUBLE PRECISION,
    "cpuSource" TEXT,
    "gpuSeconds" DOUBLE PRECISION,
    "gpuSource" TEXT,
    "memoryMb" DOUBLE PRECISION,
    "memorySource" TEXT,
    "traceId" TEXT,
    "spanId" TEXT,
    "createdBy" TEXT DEFAULT '60000000-0000-0000-0000-000000000000',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiInferenceAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiInferenceAttempt_idempotencyKey_key" ON "core"."AiInferenceAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_tenantId_idx" ON "core"."AiInferenceAttempt"("tenantId");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_tenant_startedAt_idx" ON "core"."AiInferenceAttempt"("tenantId", "startedAt");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_startedAt_idx" ON "core"."AiInferenceAttempt"("startedAt");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_requestId_idx" ON "core"."AiInferenceAttempt"("requestId");

-- CreateIndex
CREATE INDEX "AiInferenceAttempt_connectionId_idx" ON "core"."AiInferenceAttempt"("connectionId");
