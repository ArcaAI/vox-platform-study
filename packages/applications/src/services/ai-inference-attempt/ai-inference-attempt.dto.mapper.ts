import { AiInferenceAttemptEntity } from '@arcaai/domains';

import { AiInferenceAttemptResponse } from './dto/inference-attempt.dto';

const toNumber = (value: bigint | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

export class AiInferenceAttemptDtoMapper {
  static toResponse(entity: AiInferenceAttemptEntity): AiInferenceAttemptResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      requestId: entity.requestId,
      tier: entity.tier,
      candidateKind: entity.candidateKind,
      attempt: entity.attempt,
      service: entity.service,
      operation: entity.operation,
      provider: entity.provider,
      connectionId: entity.connectionId ?? null,
      endpointHost: entity.endpointHost ?? null,
      model: entity.model ?? null,
      agentSlug: entity.agentSlug ?? null,
      deployment: entity.deployment ?? null,
      locality: entity.locality ?? null,
      fundingTier: entity.fundingTier ?? null,
      startedAt: entity.startedAt.toISOString(),
      queueMs: entity.queueMs ?? null,
      ttftMs: entity.ttftMs ?? null,
      totalMs: entity.totalMs ?? null,
      requestBytes: toNumber(entity.requestBytes),
      responseBytes: toNumber(entity.responseBytes),
      requestChars: entity.requestChars ?? null,
      responseChars: entity.responseChars ?? null,
      inputTokens: entity.inputTokens ?? null,
      outputTokens: entity.outputTokens ?? null,
      status: entity.status,
      errorClass: entity.errorClass ?? null,
      httpStatus: entity.httpStatus ?? null,
      cpuSeconds: entity.cpuSeconds ?? null,
      cpuSource: entity.cpuSource ?? null,
      gpuSeconds: entity.gpuSeconds ?? null,
      gpuSource: entity.gpuSource ?? null,
      memoryMb: entity.memoryMb ?? null,
      memorySource: entity.memorySource ?? null,
      traceId: entity.traceId ?? null,
      spanId: entity.spanId ?? null,
      usageEstimated: (entity.metaData as { usageEstimated?: unknown } | null | undefined)?.usageEstimated === true,
    };
  }
}
