import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Matches, Max, Min, ValidateNested } from 'class-validator';
import { AiDeploymentKind } from '@arcaai/domains';

import { MAX_CURSOR_LIMIT } from '../../../common/cursorPagination';
import {
  INFERENCE_AGENT_SLUG_PATTERN,
  INFERENCE_ATTEMPT_MAX_BATCH,
  INFERENCE_ATTEMPT_STATUSES,
  INFERENCE_CANDIDATE_KINDS,
  INFERENCE_COMPUTE_SOURCES,
  INFERENCE_ERROR_CLASS_PATTERN,
  INFERENCE_FUNDING_TIERS,
  INFERENCE_HOST_PATTERN,
  INFERENCE_IDENTIFIER_PATTERN,
  INFERENCE_INT_MAX,
  INFERENCE_LOCALITIES,
  INFERENCE_MODEL_PATTERN,
  INFERENCE_SPAN_ID_PATTERN,
  INFERENCE_TOKEN_PATTERN,
  INFERENCE_TRACE_ID_PATTERN,
} from '../inference-attempt.constants';

const pattern = (source: string): RegExp => new RegExp(source);

/**
 * One attempt on the wire. These decorators are the row's whole validation, for the gateway's
 * global pipe and for `AiInferenceAttemptService.recordBatch` alike. Ids, tokens and numbers only:
 * no field here can hold a prompt, a completion, a transcript or audio (AC-30).
 */
export class InferenceAttemptItemRequest {
  @ApiProperty({ description: 'Minted once per attempt, so a re-delivered batch converges on the same row.' })
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  idempotencyKey!: string;

  @ApiProperty({ description: 'Shared by every attempt of one request.' })
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  requestId!: string;

  @ApiProperty({ description: 'Position in the fallback chain.' })
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  tier!: number;

  @ApiProperty({ description: 'What kind of candidate this attempt called.' })
  @IsIn(INFERENCE_CANDIDATE_KINDS)
  candidateKind!: string;

  @ApiProperty({ description: 'Retry number within the candidate, from 0.' })
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  attempt!: number;

  @ApiProperty({ description: 'The inference service: text, stt, tts, nlp, guardrail, harness.' })
  @IsString()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  service!: string;

  @ApiProperty({ description: 'The bounded operation, for example generate or transcribe.stream.' })
  @IsString()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  operation!: string;

  @ApiProperty({ description: 'The provider id.' })
  @IsString()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  provider!: string;

  @ApiPropertyOptional({ description: 'The provider connection that served the attempt, when one did.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  connectionId?: string | null;

  @ApiPropertyOptional({ description: 'The host called. A host, never a URL.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_HOST_PATTERN))
  endpointHost?: string | null;

  @ApiPropertyOptional({ description: 'The model id.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_MODEL_PATTERN))
  model?: string | null;

  @ApiPropertyOptional({ description: 'The agent the attempt ran for, by slug. Absent for a call no agent made.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_AGENT_SLUG_PATTERN))
  agentSlug?: string | null;

  @ApiPropertyOptional({ description: 'How the model is deployed.' })
  @IsOptional()
  @IsEnum(AiDeploymentKind)
  deployment?: AiDeploymentKind | null;

  @ApiPropertyOptional({ description: 'The egress locality the attempt was stamped with.' })
  @IsOptional()
  @IsIn(INFERENCE_LOCALITIES)
  locality?: string | null;

  @ApiPropertyOptional({ description: 'Who pays the provider: the tenant or the platform.' })
  @IsOptional()
  @IsIn(INFERENCE_FUNDING_TIERS)
  fundingTier?: string | null;

  @ApiProperty({ description: 'When the attempt started (ISO 8601).' })
  @IsISO8601({ strict: true })
  startedAt!: string;

  @ApiPropertyOptional({ description: 'Time spent queued, in milliseconds.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  queueMs?: number | null;

  @ApiPropertyOptional({ description: 'Time to the first token, in milliseconds.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  ttftMs?: number | null;

  @ApiPropertyOptional({ description: 'Total duration, in milliseconds.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  totalMs?: number | null;

  @ApiPropertyOptional({ description: 'Request size in bytes.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  requestBytes?: number | null;

  @ApiPropertyOptional({ description: 'Response size in bytes.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  responseBytes?: number | null;

  @ApiPropertyOptional({ description: 'Request message length in characters. The length only, never the text.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  requestChars?: number | null;

  @ApiPropertyOptional({ description: 'Response message length in characters. The length only, never the text.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  responseChars?: number | null;

  @ApiPropertyOptional({ description: 'Input tokens the provider reported.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  inputTokens?: number | null;

  @ApiPropertyOptional({ description: 'Output tokens the provider reported.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(INFERENCE_INT_MAX)
  outputTokens?: number | null;

  @ApiProperty({ description: 'How the attempt ended.' })
  @IsIn(INFERENCE_ATTEMPT_STATUSES)
  status!: string;

  @ApiPropertyOptional({ description: 'The exception class name, never its message.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_ERROR_CLASS_PATTERN))
  errorClass?: string | null;

  @ApiPropertyOptional({ description: 'The HTTP status the endpoint answered.' })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(599)
  httpStatus?: number | null;

  @ApiPropertyOptional({ description: 'CPU seconds. Needs a `cpuSource` other than unavailable.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  cpuSeconds?: number | null;

  @ApiPropertyOptional({ description: 'Where `cpuSeconds` came from.' })
  @IsOptional()
  @IsIn(INFERENCE_COMPUTE_SOURCES)
  cpuSource?: string | null;

  @ApiPropertyOptional({ description: 'GPU seconds. Needs a `gpuSource` other than unavailable.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  gpuSeconds?: number | null;

  @ApiPropertyOptional({ description: 'Where `gpuSeconds` came from.' })
  @IsOptional()
  @IsIn(INFERENCE_COMPUTE_SOURCES)
  gpuSource?: string | null;

  @ApiPropertyOptional({ description: 'Memory in MB. Needs a `memorySource` other than unavailable.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  memoryMb?: number | null;

  @ApiPropertyOptional({ description: 'Where `memoryMb` came from.' })
  @IsOptional()
  @IsIn(INFERENCE_COMPUTE_SOURCES)
  memorySource?: string | null;

  @ApiPropertyOptional({ description: 'The W3C trace id.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_TRACE_ID_PATTERN))
  traceId?: string | null;

  @ApiPropertyOptional({ description: 'The W3C span id.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_SPAN_ID_PATTERN))
  spanId?: string | null;

  @ApiPropertyOptional({ description: 'The token counts are an estimate: the engine reported no usage. Kept in the row metadata.' })
  @IsOptional()
  @IsBoolean()
  usageEstimated?: boolean | null;
}

/** The body of `POST internal/inference-attempts`. The tenant is the `X-Tenant-Id` header, never the body. */
export class RecordInferenceAttemptsRequest {
  @ApiProperty({ type: [InferenceAttemptItemRequest], maxItems: INFERENCE_ATTEMPT_MAX_BATCH })
  @IsArray()
  @ArrayMaxSize(INFERENCE_ATTEMPT_MAX_BATCH)
  @ValidateNested({ each: true })
  @Type(() => InferenceAttemptItemRequest)
  items!: InferenceAttemptItemRequest[];
}

export class RecordInferenceAttemptsResponse {
  @ApiProperty({ description: 'Rows in the batch.' })
  received!: number;

  @ApiProperty({ description: 'Rows newly written.' })
  inserted!: number;

  @ApiProperty({ description: 'Rows already on file: a re-delivery, not an error.' })
  duplicates!: number;
}

/** The filters of `GET admin/inference-attempts`. */
export class ListInferenceAttemptsQuery {
  @ApiPropertyOptional({ description: 'The tenant to read. Platform admins only; a tenant admin reads its own.' })
  @IsOptional()
  @IsString()
  tenantId?: string;

  @ApiPropertyOptional({ description: 'Only attempts started at or after this time (ISO 8601).' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'Only attempts started before this time (ISO 8601).' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ description: 'Only attempts against this inference service.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  service?: string;

  @ApiPropertyOptional({ enum: INFERENCE_ATTEMPT_STATUSES, description: 'Only attempts that ended this way.' })
  @IsOptional()
  @IsIn(INFERENCE_ATTEMPT_STATUSES)
  status?: string;

  @ApiPropertyOptional({ description: 'Only attempts served by this provider connection.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  connectionId?: string;

  @ApiPropertyOptional({ description: 'Only the attempts of this request.' })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  requestId?: string;

  @ApiPropertyOptional({ description: 'The `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: 'Page size.', minimum: 1, maximum: MAX_CURSOR_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CURSOR_LIMIT)
  limit?: number;
}

/** One attempt as an admin reads it. */
export class AiInferenceAttemptResponse {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ description: 'Shared by every attempt of one request.' })
  requestId!: string;

  @ApiProperty({ description: 'Position in the fallback chain.' })
  tier!: number;

  @ApiProperty({ description: 'What kind of candidate this attempt called.' })
  candidateKind!: string;

  @ApiProperty({ description: 'Retry number within the candidate, from 0.' })
  attempt!: number;

  @ApiProperty({ description: 'The inference service: text, stt, tts, nlp, guardrail, harness.' })
  service!: string;

  @ApiProperty({ description: 'The bounded operation, for example generate or transcribe.stream.' })
  operation!: string;

  @ApiProperty({ description: 'The provider id.' })
  provider!: string;

  @ApiPropertyOptional({ description: 'The provider connection that served the attempt, when one did.', nullable: true })
  connectionId!: string | null;

  @ApiPropertyOptional({ description: 'The host called. A host, never a URL.', nullable: true })
  endpointHost!: string | null;

  @ApiPropertyOptional({ description: 'The model id.', nullable: true })
  model!: string | null;

  @ApiPropertyOptional({ description: 'The agent the attempt ran for, by slug. Null for a call no agent made.', nullable: true })
  agentSlug!: string | null;

  @ApiPropertyOptional({ description: 'How the model is deployed.', nullable: true })
  deployment!: AiDeploymentKind | null;

  @ApiPropertyOptional({ description: 'The egress locality the attempt was stamped with.', nullable: true })
  locality!: string | null;

  @ApiPropertyOptional({ description: 'Who pays the provider: the tenant or the platform.', nullable: true })
  fundingTier!: string | null;

  @ApiProperty({ description: 'When the attempt started (ISO 8601).' })
  startedAt!: string;

  @ApiPropertyOptional({ description: 'Time spent queued, in milliseconds.', nullable: true })
  queueMs!: number | null;

  @ApiPropertyOptional({ description: 'Time to the first token, in milliseconds.', nullable: true })
  ttftMs!: number | null;

  @ApiPropertyOptional({ description: 'Total duration, in milliseconds.', nullable: true })
  totalMs!: number | null;

  @ApiPropertyOptional({ description: 'Request size in bytes.', nullable: true })
  requestBytes!: number | null;

  @ApiPropertyOptional({ description: 'Response size in bytes.', nullable: true })
  responseBytes!: number | null;

  @ApiPropertyOptional({ description: 'Request message length in characters. The length only, never the text.', nullable: true })
  requestChars!: number | null;

  @ApiPropertyOptional({ description: 'Response message length in characters. The length only, never the text.', nullable: true })
  responseChars!: number | null;

  @ApiPropertyOptional({ description: 'Input tokens the provider reported.', nullable: true })
  inputTokens!: number | null;

  @ApiPropertyOptional({ description: 'Output tokens the provider reported.', nullable: true })
  outputTokens!: number | null;

  @ApiProperty({ description: 'How the attempt ended.' })
  status!: string;

  @ApiPropertyOptional({ description: 'The exception class name, never its message.', nullable: true })
  errorClass!: string | null;

  @ApiPropertyOptional({ description: 'The HTTP status the endpoint answered.', nullable: true })
  httpStatus!: number | null;

  @ApiPropertyOptional({ description: 'CPU seconds. Needs a `cpuSource` other than unavailable.', nullable: true })
  cpuSeconds!: number | null;

  @ApiPropertyOptional({ description: 'Where `cpuSeconds` came from.', nullable: true })
  cpuSource!: string | null;

  @ApiPropertyOptional({ description: 'GPU seconds. Needs a `gpuSource` other than unavailable.', nullable: true })
  gpuSeconds!: number | null;

  @ApiPropertyOptional({ description: 'Where `gpuSeconds` came from.', nullable: true })
  gpuSource!: string | null;

  @ApiPropertyOptional({ description: 'Memory in MB. Needs a `memorySource` other than unavailable.', nullable: true })
  memoryMb!: number | null;

  @ApiPropertyOptional({ description: 'Where `memoryMb` came from.', nullable: true })
  memorySource!: string | null;

  @ApiPropertyOptional({ description: 'The W3C trace id.', nullable: true })
  traceId!: string | null;

  @ApiPropertyOptional({ description: 'The W3C span id.', nullable: true })
  spanId!: string | null;

  @ApiProperty({ description: 'The token counts are an estimate: the engine reported no usage.' })
  usageEstimated!: boolean;
}

export class AiInferenceAttemptPageResponse {
  @ApiProperty({ type: [AiInferenceAttemptResponse] })
  data!: AiInferenceAttemptResponse[];

  @ApiPropertyOptional({ nullable: true, description: 'Pass as `cursor` for the next page.' })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty()
  limit!: number;
}
