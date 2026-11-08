/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';
import * as Enums from '../../../enums';

/**
 * One attempt against an inference service, failed ones included (TASK-1150 C-6).
 * Ids, tokens and numbers only, never a prompt, completion, transcript or audio.
 * Append-only: no `resourceStatus`, no sys-events. The usage ledger stays the
 * only source of cost.
 */
export interface IAiInferenceAttemptEntity extends IBaseTenantEntity {
  idempotencyKey: string;
  requestId: string;
  tier: number;
  candidateKind: string;
  attempt: number;
  service: string;
  operation: string;
  provider: string;
  connectionId?: string | null;
  endpointHost?: string | null;
  model?: string | null;
  agentSlug?: string | null;
  deployment?: Enums.AiDeploymentKind | null;
  locality?: string | null;
  fundingTier?: string | null;
  startedAt: Date;
  queueMs?: number | null;
  ttftMs?: number | null;
  totalMs?: number | null;
  requestBytes?: bigint | null;
  responseBytes?: bigint | null;
  requestChars?: number | null;
  responseChars?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  status: string;
  errorClass?: string | null;
  httpStatus?: number | null;
  cpuSeconds?: number | null;
  cpuSource?: string | null;
  gpuSeconds?: number | null;
  gpuSource?: string | null;
  memoryMb?: number | null;
  memorySource?: string | null;
  traceId?: string | null;
  spanId?: string | null;
}

export class AiInferenceAttemptEntity extends BaseTenantEntity {
  private _metaData?: IAiInferenceAttemptEntity['metaData'];
  private _idempotencyKey: IAiInferenceAttemptEntity['idempotencyKey'];
  private _requestId: IAiInferenceAttemptEntity['requestId'];
  private _tier: IAiInferenceAttemptEntity['tier'];
  private _candidateKind: IAiInferenceAttemptEntity['candidateKind'];
  private _attempt: IAiInferenceAttemptEntity['attempt'];
  private _service: IAiInferenceAttemptEntity['service'];
  private _operation: IAiInferenceAttemptEntity['operation'];
  private _provider: IAiInferenceAttemptEntity['provider'];
  private _connectionId?: IAiInferenceAttemptEntity['connectionId'];
  private _endpointHost?: IAiInferenceAttemptEntity['endpointHost'];
  private _model?: IAiInferenceAttemptEntity['model'];
  private _agentSlug?: IAiInferenceAttemptEntity['agentSlug'];
  private _deployment?: IAiInferenceAttemptEntity['deployment'];
  private _locality?: IAiInferenceAttemptEntity['locality'];
  private _fundingTier?: IAiInferenceAttemptEntity['fundingTier'];
  private _startedAt: IAiInferenceAttemptEntity['startedAt'];
  private _queueMs?: IAiInferenceAttemptEntity['queueMs'];
  private _ttftMs?: IAiInferenceAttemptEntity['ttftMs'];
  private _totalMs?: IAiInferenceAttemptEntity['totalMs'];
  private _requestBytes?: IAiInferenceAttemptEntity['requestBytes'];
  private _responseBytes?: IAiInferenceAttemptEntity['responseBytes'];
  private _requestChars?: IAiInferenceAttemptEntity['requestChars'];
  private _responseChars?: IAiInferenceAttemptEntity['responseChars'];
  private _inputTokens?: IAiInferenceAttemptEntity['inputTokens'];
  private _outputTokens?: IAiInferenceAttemptEntity['outputTokens'];
  private _status: IAiInferenceAttemptEntity['status'];
  private _errorClass?: IAiInferenceAttemptEntity['errorClass'];
  private _httpStatus?: IAiInferenceAttemptEntity['httpStatus'];
  private _cpuSeconds?: IAiInferenceAttemptEntity['cpuSeconds'];
  private _cpuSource?: IAiInferenceAttemptEntity['cpuSource'];
  private _gpuSeconds?: IAiInferenceAttemptEntity['gpuSeconds'];
  private _gpuSource?: IAiInferenceAttemptEntity['gpuSource'];
  private _memoryMb?: IAiInferenceAttemptEntity['memoryMb'];
  private _memorySource?: IAiInferenceAttemptEntity['memorySource'];
  private _traceId?: IAiInferenceAttemptEntity['traceId'];
  private _spanId?: IAiInferenceAttemptEntity['spanId'];

  constructor(init: IAiInferenceAttemptEntity) {
    super(init);
    this._metaData = init.metaData;
    this._idempotencyKey = init.idempotencyKey;
    this._requestId = init.requestId;
    this._tier = init.tier;
    this._candidateKind = init.candidateKind;
    this._attempt = init.attempt;
    this._service = init.service;
    this._operation = init.operation;
    this._provider = init.provider;
    this._connectionId = init.connectionId;
    this._endpointHost = init.endpointHost;
    this._model = init.model;
    this._agentSlug = init.agentSlug;
    this._deployment = init.deployment;
    this._locality = init.locality;
    this._fundingTier = init.fundingTier;
    this._startedAt = init.startedAt;
    this._queueMs = init.queueMs;
    this._ttftMs = init.ttftMs;
    this._totalMs = init.totalMs;
    this._requestBytes = init.requestBytes;
    this._responseBytes = init.responseBytes;
    this._requestChars = init.requestChars;
    this._responseChars = init.responseChars;
    this._inputTokens = init.inputTokens;
    this._outputTokens = init.outputTokens;
    this._status = init.status;
    this._errorClass = init.errorClass;
    this._httpStatus = init.httpStatus;
    this._cpuSeconds = init.cpuSeconds;
    this._cpuSource = init.cpuSource;
    this._gpuSeconds = init.gpuSeconds;
    this._gpuSource = init.gpuSource;
    this._memoryMb = init.memoryMb;
    this._memorySource = init.memorySource;
    this._traceId = init.traceId;
    this._spanId = init.spanId;
  }

  get metaData(): IAiInferenceAttemptEntity['metaData'] {
    return this._metaData;
  }

  set metaData(value: IAiInferenceAttemptEntity['metaData']) {
    this.setProperty('metaData', value);
  }

  get idempotencyKey(): IAiInferenceAttemptEntity['idempotencyKey'] {
    return this._idempotencyKey;
  }

  set idempotencyKey(value: IAiInferenceAttemptEntity['idempotencyKey']) {
    this.setProperty('idempotencyKey', value);
  }

  get requestId(): IAiInferenceAttemptEntity['requestId'] {
    return this._requestId;
  }

  set requestId(value: IAiInferenceAttemptEntity['requestId']) {
    this.setProperty('requestId', value);
  }

  get tier(): IAiInferenceAttemptEntity['tier'] {
    return this._tier;
  }

  set tier(value: IAiInferenceAttemptEntity['tier']) {
    this.setProperty('tier', value);
  }

  get candidateKind(): IAiInferenceAttemptEntity['candidateKind'] {
    return this._candidateKind;
  }

  set candidateKind(value: IAiInferenceAttemptEntity['candidateKind']) {
    this.setProperty('candidateKind', value);
  }

  get attempt(): IAiInferenceAttemptEntity['attempt'] {
    return this._attempt;
  }

  set attempt(value: IAiInferenceAttemptEntity['attempt']) {
    this.setProperty('attempt', value);
  }

  get service(): IAiInferenceAttemptEntity['service'] {
    return this._service;
  }

  set service(value: IAiInferenceAttemptEntity['service']) {
    this.setProperty('service', value);
  }

  get operation(): IAiInferenceAttemptEntity['operation'] {
    return this._operation;
  }

  set operation(value: IAiInferenceAttemptEntity['operation']) {
    this.setProperty('operation', value);
  }

  get provider(): IAiInferenceAttemptEntity['provider'] {
    return this._provider;
  }

  set provider(value: IAiInferenceAttemptEntity['provider']) {
    this.setProperty('provider', value);
  }

  get connectionId(): IAiInferenceAttemptEntity['connectionId'] {
    return this._connectionId;
  }

  set connectionId(value: IAiInferenceAttemptEntity['connectionId']) {
    this.setProperty('connectionId', value);
  }

  get endpointHost(): IAiInferenceAttemptEntity['endpointHost'] {
    return this._endpointHost;
  }

  set endpointHost(value: IAiInferenceAttemptEntity['endpointHost']) {
    this.setProperty('endpointHost', value);
  }

  get model(): IAiInferenceAttemptEntity['model'] {
    return this._model;
  }

  set model(value: IAiInferenceAttemptEntity['model']) {
    this.setProperty('model', value);
  }

  get agentSlug(): IAiInferenceAttemptEntity['agentSlug'] {
    return this._agentSlug;
  }

  set agentSlug(value: IAiInferenceAttemptEntity['agentSlug']) {
    this.setProperty('agentSlug', value);
  }

  get deployment(): IAiInferenceAttemptEntity['deployment'] {
    return this._deployment;
  }

  set deployment(value: IAiInferenceAttemptEntity['deployment']) {
    this.setProperty('deployment', value);
  }

  get locality(): IAiInferenceAttemptEntity['locality'] {
    return this._locality;
  }

  set locality(value: IAiInferenceAttemptEntity['locality']) {
    this.setProperty('locality', value);
  }

  get fundingTier(): IAiInferenceAttemptEntity['fundingTier'] {
    return this._fundingTier;
  }

  set fundingTier(value: IAiInferenceAttemptEntity['fundingTier']) {
    this.setProperty('fundingTier', value);
  }

  get startedAt(): IAiInferenceAttemptEntity['startedAt'] {
    return this._startedAt;
  }

  set startedAt(value: IAiInferenceAttemptEntity['startedAt']) {
    this.setProperty('startedAt', value);
  }

  get queueMs(): IAiInferenceAttemptEntity['queueMs'] {
    return this._queueMs;
  }

  set queueMs(value: IAiInferenceAttemptEntity['queueMs']) {
    this.setProperty('queueMs', value);
  }

  get ttftMs(): IAiInferenceAttemptEntity['ttftMs'] {
    return this._ttftMs;
  }

  set ttftMs(value: IAiInferenceAttemptEntity['ttftMs']) {
    this.setProperty('ttftMs', value);
  }

  get totalMs(): IAiInferenceAttemptEntity['totalMs'] {
    return this._totalMs;
  }

  set totalMs(value: IAiInferenceAttemptEntity['totalMs']) {
    this.setProperty('totalMs', value);
  }

  get requestBytes(): IAiInferenceAttemptEntity['requestBytes'] {
    return this._requestBytes;
  }

  set requestBytes(value: IAiInferenceAttemptEntity['requestBytes']) {
    this.setProperty('requestBytes', value);
  }

  get responseBytes(): IAiInferenceAttemptEntity['responseBytes'] {
    return this._responseBytes;
  }

  set responseBytes(value: IAiInferenceAttemptEntity['responseBytes']) {
    this.setProperty('responseBytes', value);
  }

  get requestChars(): IAiInferenceAttemptEntity['requestChars'] {
    return this._requestChars;
  }

  set requestChars(value: IAiInferenceAttemptEntity['requestChars']) {
    this.setProperty('requestChars', value);
  }

  get responseChars(): IAiInferenceAttemptEntity['responseChars'] {
    return this._responseChars;
  }

  set responseChars(value: IAiInferenceAttemptEntity['responseChars']) {
    this.setProperty('responseChars', value);
  }

  get inputTokens(): IAiInferenceAttemptEntity['inputTokens'] {
    return this._inputTokens;
  }

  set inputTokens(value: IAiInferenceAttemptEntity['inputTokens']) {
    this.setProperty('inputTokens', value);
  }

  get outputTokens(): IAiInferenceAttemptEntity['outputTokens'] {
    return this._outputTokens;
  }

  set outputTokens(value: IAiInferenceAttemptEntity['outputTokens']) {
    this.setProperty('outputTokens', value);
  }

  get status(): IAiInferenceAttemptEntity['status'] {
    return this._status;
  }

  set status(value: IAiInferenceAttemptEntity['status']) {
    this.setProperty('status', value);
  }

  get errorClass(): IAiInferenceAttemptEntity['errorClass'] {
    return this._errorClass;
  }

  set errorClass(value: IAiInferenceAttemptEntity['errorClass']) {
    this.setProperty('errorClass', value);
  }

  get httpStatus(): IAiInferenceAttemptEntity['httpStatus'] {
    return this._httpStatus;
  }

  set httpStatus(value: IAiInferenceAttemptEntity['httpStatus']) {
    this.setProperty('httpStatus', value);
  }

  get cpuSeconds(): IAiInferenceAttemptEntity['cpuSeconds'] {
    return this._cpuSeconds;
  }

  set cpuSeconds(value: IAiInferenceAttemptEntity['cpuSeconds']) {
    this.setProperty('cpuSeconds', value);
  }

  get cpuSource(): IAiInferenceAttemptEntity['cpuSource'] {
    return this._cpuSource;
  }

  set cpuSource(value: IAiInferenceAttemptEntity['cpuSource']) {
    this.setProperty('cpuSource', value);
  }

  get gpuSeconds(): IAiInferenceAttemptEntity['gpuSeconds'] {
    return this._gpuSeconds;
  }

  set gpuSeconds(value: IAiInferenceAttemptEntity['gpuSeconds']) {
    this.setProperty('gpuSeconds', value);
  }

  get gpuSource(): IAiInferenceAttemptEntity['gpuSource'] {
    return this._gpuSource;
  }

  set gpuSource(value: IAiInferenceAttemptEntity['gpuSource']) {
    this.setProperty('gpuSource', value);
  }

  get memoryMb(): IAiInferenceAttemptEntity['memoryMb'] {
    return this._memoryMb;
  }

  set memoryMb(value: IAiInferenceAttemptEntity['memoryMb']) {
    this.setProperty('memoryMb', value);
  }

  get memorySource(): IAiInferenceAttemptEntity['memorySource'] {
    return this._memorySource;
  }

  set memorySource(value: IAiInferenceAttemptEntity['memorySource']) {
    this.setProperty('memorySource', value);
  }

  get traceId(): IAiInferenceAttemptEntity['traceId'] {
    return this._traceId;
  }

  set traceId(value: IAiInferenceAttemptEntity['traceId']) {
    this.setProperty('traceId', value);
  }

  get spanId(): IAiInferenceAttemptEntity['spanId'] {
    return this._spanId;
  }

  set spanId(value: IAiInferenceAttemptEntity['spanId']) {
    this.setProperty('spanId', value);
  }

  public override validate(): void {
    super.validate();
    if (!this._idempotencyKey) {
      throw new BusinessException('idempotencyKey is required');
    }
    if (!this._requestId) {
      throw new BusinessException('requestId is required');
    }
    if (!this._candidateKind) {
      throw new BusinessException('candidateKind is required');
    }
    if (!this._service) {
      throw new BusinessException('service is required');
    }
    if (!this._operation) {
      throw new BusinessException('operation is required');
    }
    if (!this._provider) {
      throw new BusinessException('provider is required');
    }
    if (!this._startedAt) {
      throw new BusinessException('startedAt is required');
    }
    if (!this._status) {
      throw new BusinessException('status is required');
    }
  }
}
