/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateId } from '../../../utils';
import { BaseEntityFactoryCreateProps } from '../../../common';
import { AiInferenceAttemptEntity, IAiInferenceAttemptEntity } from '../../../entities';

export interface CreateAiInferenceAttemptProps extends BaseEntityFactoryCreateProps {
  tenantId: IAiInferenceAttemptEntity['tenantId'];
  idempotencyKey: IAiInferenceAttemptEntity['idempotencyKey'];
  requestId: IAiInferenceAttemptEntity['requestId'];
  tier: IAiInferenceAttemptEntity['tier'];
  candidateKind: IAiInferenceAttemptEntity['candidateKind'];
  attempt: IAiInferenceAttemptEntity['attempt'];
  service: IAiInferenceAttemptEntity['service'];
  operation: IAiInferenceAttemptEntity['operation'];
  provider: IAiInferenceAttemptEntity['provider'];
  connectionId?: IAiInferenceAttemptEntity['connectionId'];
  endpointHost?: IAiInferenceAttemptEntity['endpointHost'];
  model?: IAiInferenceAttemptEntity['model'];
  agentSlug?: IAiInferenceAttemptEntity['agentSlug'];
  deployment?: IAiInferenceAttemptEntity['deployment'];
  locality?: IAiInferenceAttemptEntity['locality'];
  fundingTier?: IAiInferenceAttemptEntity['fundingTier'];
  startedAt: IAiInferenceAttemptEntity['startedAt'];
  queueMs?: IAiInferenceAttemptEntity['queueMs'];
  ttftMs?: IAiInferenceAttemptEntity['ttftMs'];
  totalMs?: IAiInferenceAttemptEntity['totalMs'];
  requestBytes?: IAiInferenceAttemptEntity['requestBytes'];
  responseBytes?: IAiInferenceAttemptEntity['responseBytes'];
  requestChars?: IAiInferenceAttemptEntity['requestChars'];
  responseChars?: IAiInferenceAttemptEntity['responseChars'];
  inputTokens?: IAiInferenceAttemptEntity['inputTokens'];
  outputTokens?: IAiInferenceAttemptEntity['outputTokens'];
  status: IAiInferenceAttemptEntity['status'];
  errorClass?: IAiInferenceAttemptEntity['errorClass'];
  httpStatus?: IAiInferenceAttemptEntity['httpStatus'];
  cpuSeconds?: IAiInferenceAttemptEntity['cpuSeconds'];
  cpuSource?: IAiInferenceAttemptEntity['cpuSource'];
  gpuSeconds?: IAiInferenceAttemptEntity['gpuSeconds'];
  gpuSource?: IAiInferenceAttemptEntity['gpuSource'];
  memoryMb?: IAiInferenceAttemptEntity['memoryMb'];
  memorySource?: IAiInferenceAttemptEntity['memorySource'];
  traceId?: IAiInferenceAttemptEntity['traceId'];
  spanId?: IAiInferenceAttemptEntity['spanId'];
  metaData?: IAiInferenceAttemptEntity['metaData'];
  createdAt?: IAiInferenceAttemptEntity['createdAt'];
  createdBy?: IAiInferenceAttemptEntity['createdBy'];
}

export class AiInferenceAttemptFactory {
  /**
   * Create one attempt record. Persist it with `AiInferenceAttemptRepository.appendMany`.
   */
  static CreateAiInferenceAttempt(props: CreateAiInferenceAttemptProps): AiInferenceAttemptEntity {
    const id = generateId();
    const now = new Date();

    return new AiInferenceAttemptEntity({
      id,
      createdAt: props.createdAt || now,
      updatedAt: now,
      createdBy: props.createdBy ?? null,
      updatedBy: null,
      metaData: props.metaData,
      tenantId: props.tenantId,
      idempotencyKey: props.idempotencyKey,
      requestId: props.requestId,
      tier: props.tier,
      candidateKind: props.candidateKind,
      attempt: props.attempt,
      service: props.service,
      operation: props.operation,
      provider: props.provider,
      connectionId: props.connectionId ?? null,
      endpointHost: props.endpointHost ?? null,
      model: props.model ?? null,
      agentSlug: props.agentSlug ?? null,
      deployment: props.deployment ?? null,
      locality: props.locality ?? null,
      fundingTier: props.fundingTier ?? null,
      startedAt: props.startedAt,
      queueMs: props.queueMs ?? null,
      ttftMs: props.ttftMs ?? null,
      totalMs: props.totalMs ?? null,
      requestBytes: props.requestBytes ?? null,
      responseBytes: props.responseBytes ?? null,
      requestChars: props.requestChars ?? null,
      responseChars: props.responseChars ?? null,
      inputTokens: props.inputTokens ?? null,
      outputTokens: props.outputTokens ?? null,
      status: props.status,
      errorClass: props.errorClass ?? null,
      httpStatus: props.httpStatus ?? null,
      cpuSeconds: props.cpuSeconds ?? null,
      cpuSource: props.cpuSource ?? null,
      gpuSeconds: props.gpuSeconds ?? null,
      gpuSource: props.gpuSource ?? null,
      memoryMb: props.memoryMb ?? null,
      memorySource: props.memorySource ?? null,
      traceId: props.traceId ?? null,
      spanId: props.spanId ?? null,
    });
  }
}
