/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class AiInferenceAttempt extends BaseTenantDataModel {
  public idempotencyKey: string;
  public requestId: string;
  public tier: number;
  public candidateKind: string;
  public attempt: number;
  public service: string;
  public operation: string;
  public provider: string;
  public connectionId: string | null;
  public endpointHost: string | null;
  public model: string | null;
  public agentSlug: string | null;
  public deployment: Enums.AiDeploymentKind | null;
  public locality: string | null;
  public fundingTier: string | null;
  public startedAt: Date;
  public queueMs: number | null;
  public ttftMs: number | null;
  public totalMs: number | null;
  public requestBytes: bigint | null;
  public responseBytes: bigint | null;
  public requestChars: number | null;
  public responseChars: number | null;
  public inputTokens: number | null;
  public outputTokens: number | null;
  public status: string;
  public errorClass: string | null;
  public httpStatus: number | null;
  public cpuSeconds: number | null;
  public cpuSource: string | null;
  public gpuSeconds: number | null;
  public gpuSource: string | null;
  public memoryMb: number | null;
  public memorySource: string | null;
  public traceId: string | null;
  public spanId: string | null;

  constructor(data: AiInferenceAttempt & BaseTenantDataModel) {
    super(data);
    this.idempotencyKey = data.idempotencyKey;
    this.requestId = data.requestId;
    this.tier = data.tier;
    this.candidateKind = data.candidateKind;
    this.attempt = data.attempt;
    this.service = data.service;
    this.operation = data.operation;
    this.provider = data.provider;
    this.connectionId = data.connectionId;
    this.endpointHost = data.endpointHost;
    this.model = data.model;
    this.agentSlug = data.agentSlug;
    this.deployment = data.deployment;
    this.locality = data.locality;
    this.fundingTier = data.fundingTier;
    this.startedAt = data.startedAt;
    this.queueMs = data.queueMs;
    this.ttftMs = data.ttftMs;
    this.totalMs = data.totalMs;
    this.requestBytes = data.requestBytes;
    this.responseBytes = data.responseBytes;
    this.requestChars = data.requestChars;
    this.responseChars = data.responseChars;
    this.inputTokens = data.inputTokens;
    this.outputTokens = data.outputTokens;
    this.status = data.status;
    this.errorClass = data.errorClass;
    this.httpStatus = data.httpStatus;
    this.cpuSeconds = data.cpuSeconds;
    this.cpuSource = data.cpuSource;
    this.gpuSeconds = data.gpuSeconds;
    this.gpuSource = data.gpuSource;
    this.memoryMb = data.memoryMb;
    this.memorySource = data.memorySource;
    this.traceId = data.traceId;
    this.spanId = data.spanId;
  }
}
