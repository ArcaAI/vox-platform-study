import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

import { MAX_CURSOR_LIMIT } from '../../../common/cursorPagination';
import {
  INFERENCE_AGENT_SLUG_PATTERN,
  INFERENCE_ATTEMPT_STATUSES,
  INFERENCE_CANDIDATE_KINDS,
  INFERENCE_COMPUTE_SOURCES,
  INFERENCE_IDENTIFIER_PATTERN,
  INFERENCE_MODEL_PATTERN,
  INFERENCE_TOKEN_PATTERN,
} from '../inference-attempt.constants';

/*
 * TASK-1166 AC-D1…D6: the inference activity read plane. Requests are grouped from attempts at query
 * time over a window of at most 7 days (OD-8). Ids, names and numbers only: like the attempt row,
 * nothing here can carry a prompt, completion, transcript or audio.
 */

const pattern = (source: string): RegExp => new RegExp(source);

/** An agent slug, or `-` for "no agent" (`INFERENCE_NO_AGENT_FILTER`; a slug never starts with `-`). */
const AGENT_FILTER_PATTERN = new RegExp(`^(?:-|${INFERENCE_AGENT_SLUG_PATTERN.slice(1, -1)})$`);
const AGENT_FILTER_DESCRIPTION = 'Only work an agent ran, by agent slug; `-` keeps only work no agent made.';

/** The scope and window every activity read takes. */
export class InferenceActivityWindowQuery {
  @ApiPropertyOptional({
    description:
      'The tenant to read. A platform admin with no working tenant reads every tenant when this is omitted; a tenant admin reads its own. An unknown or foreign tenant is a 404.',
  })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  tenantId?: string;

  @ApiProperty({ description: 'Start of the window (ISO 8601), inclusive. Required; the window is at most 7 days.' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ description: 'End of the window (ISO 8601), exclusive. Required; the window is at most 7 days.' })
  @IsISO8601({ strict: true })
  to!: string;
}

/** Request filters. Provider, connection and model match a request when ANY of its attempts used them. */
export class InferenceRequestFilterQuery extends InferenceActivityWindowQuery {
  @ApiPropertyOptional({ description: 'Requests with an attempt against this provider id.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  provider?: string;

  @ApiPropertyOptional({ description: 'Requests with an attempt on this provider connection.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  connectionId?: string;

  @ApiPropertyOptional({ description: 'Requests with an attempt on this model id.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_MODEL_PATTERN))
  model?: string;

  @ApiPropertyOptional({ description: 'Task, first half: the inference service (text, stt, tts, nlp, guardrail, harness).' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  service?: string;

  @ApiPropertyOptional({ description: 'Task, second half: the operation, for example generate or transcribe.stream.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  operation?: string;

  @ApiPropertyOptional({
    enum: INFERENCE_CANDIDATE_KINDS,
    description: 'Requests served by this serving tier (the candidate kind of the last successful attempt).',
  })
  @IsOptional()
  @IsIn(INFERENCE_CANDIDATE_KINDS)
  tier?: string;

  @ApiPropertyOptional({
    enum: INFERENCE_ATTEMPT_STATUSES,
    description: 'Requests whose final status is this: `ok` when any attempt succeeded, otherwise the last attempt`s status.',
  })
  @IsOptional()
  @IsIn(INFERENCE_ATTEMPT_STATUSES)
  status?: string;

  @ApiPropertyOptional({ description: `${AGENT_FILTER_DESCRIPTION} A request matches when any of its attempts ran for the agent.` })
  @IsOptional()
  @Matches(AGENT_FILTER_PATTERN)
  agentSlug?: string;
}

export class ListInferenceRequestsQuery extends InferenceRequestFilterQuery {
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

export class InferenceActivitySummaryQuery extends InferenceRequestFilterQuery {}

export class InferenceActivityProvidersQuery extends InferenceActivityWindowQuery {}

/** TASK-1166 L3 — the flat attempts list (the Attempts tab). Every filter matches the attempt itself. */
export class ListInferenceAttemptsActivityQuery extends InferenceActivityWindowQuery {
  @ApiPropertyOptional({ description: 'Attempts against this provider id.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  provider?: string;

  @ApiPropertyOptional({ description: 'Attempts on this provider connection.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  connectionId?: string;

  @ApiPropertyOptional({ description: 'Attempts on this model id.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_MODEL_PATTERN))
  model?: string;

  @ApiPropertyOptional({ description: 'Task, first half: the inference service.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  service?: string;

  @ApiPropertyOptional({ description: 'Task, second half: the operation.' })
  @IsOptional()
  @Matches(pattern(INFERENCE_TOKEN_PATTERN))
  operation?: string;

  @ApiPropertyOptional({ description: AGENT_FILTER_DESCRIPTION })
  @IsOptional()
  @Matches(AGENT_FILTER_PATTERN)
  agentSlug?: string;

  @ApiPropertyOptional({ enum: INFERENCE_CANDIDATE_KINDS, description: 'Attempts at this chain position (candidate kind).' })
  @IsOptional()
  @IsIn(INFERENCE_CANDIDATE_KINDS)
  tier?: string;

  @ApiPropertyOptional({ enum: INFERENCE_ATTEMPT_STATUSES, description: 'Attempts that ended this way.' })
  @IsOptional()
  @IsIn(INFERENCE_ATTEMPT_STATUSES)
  status?: string;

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

export class GetInferenceRequestQuery {
  @ApiPropertyOptional({
    description: 'The tenant the request belongs to. Needed by a cross-tenant reader only when one request id spans several tenants.',
  })
  @IsOptional()
  @IsString()
  @Matches(pattern(INFERENCE_IDENTIFIER_PATTERN))
  tenantId?: string;
}

export class InferenceRequestResponse {
  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Null when the tenant has since been deleted.' })
  tenantName!: string | null;

  @ApiProperty({ description: 'Shared by every attempt of the request.' })
  requestId!: string;

  @ApiProperty({ description: 'When the first attempt started (ISO 8601).' })
  startedAt!: string;

  @ApiProperty({ description: 'Task, first half: the inference service.' })
  service!: string;

  @ApiProperty({ description: 'Task, second half: the operation.' })
  operation!: string;

  @ApiProperty({ enum: INFERENCE_ATTEMPT_STATUSES, description: '`ok` when any attempt succeeded, otherwise the last attempt`s status.' })
  status!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: INFERENCE_CANDIDATE_KINDS,
    description: 'The candidate kind of the last successful attempt; null when nothing succeeded.',
  })
  servingTier!: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'The chain position of the serving attempt.' })
  servingTierIndex!: number | null;

  @ApiProperty({ description: 'Attempts across every tier, retries included.' })
  attemptCount!: number;

  @ApiProperty({ description: 'From the first attempt`s start to the last attempt`s end, backoff included.' })
  totalLatencyMs!: number;

  @ApiProperty({ type: String, nullable: true, description: 'The provider that served the request.' })
  provider!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The connection that served the request.' })
  connectionId!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The model that served the request.' })
  model!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The agent the request ran for, by slug (the first slug its attempts carried). Null when no agent made it.',
  })
  agentSlug!: string | null;
}

export class InferenceRequestPageResponse {
  @ApiProperty({ type: [InferenceRequestResponse] })
  data!: InferenceRequestResponse[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty()
  limit!: number;
}

export class InferenceAttemptComputeResponse {
  @ApiProperty({ type: Number, nullable: true })
  cpuSeconds!: number | null;

  @ApiProperty({ type: String, nullable: true, enum: INFERENCE_COMPUTE_SOURCES })
  cpuSource!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  gpuSeconds!: number | null;

  @ApiProperty({ type: String, nullable: true, enum: INFERENCE_COMPUTE_SOURCES })
  gpuSource!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  memoryMb!: number | null;

  @ApiProperty({ type: String, nullable: true, enum: INFERENCE_COMPUTE_SOURCES })
  memorySource!: string | null;
}

export class InferenceRequestAttemptResponse {
  @ApiProperty()
  id!: string;

  @ApiProperty({ description: 'Retry number within the tier, from 0.' })
  attempt!: number;

  @ApiProperty()
  startedAt!: string;

  @ApiProperty({ enum: INFERENCE_ATTEMPT_STATUSES })
  status!: string;

  @ApiProperty({ type: String, nullable: true, description: 'An exception class name, never its message.' })
  errorClass!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  httpStatus!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  queueMs!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  ttftMs!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  totalMs!: number | null;

  @ApiProperty({ type: String, nullable: true, description: '`local` or `cloud`.' })
  locality!: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Derived from `locality = cloud`: a cloud call sends pseudonymized text. Null when the attempt named no locality.',
  })
  pseudonymized!: boolean | null;

  @ApiProperty({ type: String, nullable: true })
  deployment!: string | null;

  @ApiProperty({ type: String, nullable: true, description: '`tenant` or `platform`.' })
  fundingTier!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'A bare host, never a URL.' })
  endpointHost!: string | null;

  @ApiProperty({ type: String, nullable: true })
  traceId!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The agent the attempt ran for, by slug.' })
  agentSlug!: string | null;

  @ApiProperty({ type: InferenceAttemptComputeResponse, description: 'Each figure with the label that says where it came from.' })
  compute!: InferenceAttemptComputeResponse;
}

export class InferenceRequestTierResponse {
  @ApiProperty({ description: 'Position in the fallback chain.' })
  tier!: number;

  @ApiProperty({ enum: INFERENCE_CANDIDATE_KINDS })
  candidateKind!: string;

  @ApiProperty()
  provider!: string;

  @ApiProperty({ type: String, nullable: true })
  connectionId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  model!: string | null;

  @ApiProperty({ description: 'Attempts in this tier after the first.' })
  retries!: number;

  @ApiProperty({ type: [InferenceRequestAttemptResponse] })
  attempts!: InferenceRequestAttemptResponse[];
}

export class InferenceRequestDetailResponse extends InferenceRequestResponse {
  @ApiProperty({ type: [InferenceRequestTierResponse], description: 'The attempts, tier by tier, in chain order.' })
  tiers!: InferenceRequestTierResponse[];
}

/** TASK-1166 L3 — one attempt on the Attempts tab. Ids, names and numbers only. */
export class InferenceAttemptActivityResponse {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ type: String, nullable: true, description: 'Null when the tenant has since been deleted.' })
  tenantName!: string | null;

  @ApiProperty({ description: 'The request this attempt belongs to.' })
  requestId!: string;

  @ApiProperty()
  startedAt!: string;

  @ApiProperty({ description: 'Position in the fallback chain.' })
  tier!: number;

  @ApiProperty({ enum: INFERENCE_CANDIDATE_KINDS })
  candidateKind!: string;

  @ApiProperty({ description: 'Retry number within the tier, from 0.' })
  attempt!: number;

  @ApiProperty()
  service!: string;

  @ApiProperty()
  operation!: string;

  @ApiProperty()
  provider!: string;

  @ApiProperty({ type: String, nullable: true })
  connectionId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  model!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'The agent the attempt ran for, by slug.' })
  agentSlug!: string | null;

  @ApiProperty({ enum: INFERENCE_ATTEMPT_STATUSES })
  status!: string;

  @ApiProperty({ type: String, nullable: true, description: 'An exception class name, never its message.' })
  errorClass!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  httpStatus!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  ttftMs!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  totalMs!: number | null;

  @ApiProperty({ type: String, nullable: true, description: '`local` or `cloud`.' })
  locality!: string | null;

  @ApiProperty({ type: Boolean, nullable: true, description: 'Derived from `locality = cloud`. Null when the attempt named no locality.' })
  pseudonymized!: boolean | null;
}

export class InferenceAttemptActivityPageResponse {
  @ApiProperty({ type: [InferenceAttemptActivityResponse] })
  data!: InferenceAttemptActivityResponse[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty()
  limit!: number;
}

export class InferenceActivityBucketResponse {
  @ApiProperty({ description: 'Bucket start (ISO 8601); buckets are aligned on `from`.' })
  bucketStart!: string;

  @ApiProperty()
  requests!: number;

  @ApiProperty()
  attempts!: number;

  @ApiProperty({ description: 'Requests whose final status is `error` or `timeout`.' })
  failedRequests!: number;

  @ApiProperty({ description: 'Requests served by a candidate other than `primary`.' })
  fallbackServed!: number;

  @ApiProperty({ type: Number, nullable: true })
  p95LatencyMs!: number | null;
}

export class InferenceActivitySummaryResponse {
  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty({ description: 'Bucket width: 5 minutes up to a 6-hour window, 1 hour up to 48 hours, 6 hours beyond.' })
  bucketSeconds!: number;

  @ApiProperty()
  requests!: number;

  @ApiProperty()
  attempts!: number;

  @ApiProperty({ description: 'Requests whose final status is `error` or `timeout`. A cancelled request is not a failure.' })
  failedRequests!: number;

  @ApiProperty({ type: Number, nullable: true, description: 'failedRequests / requests × 100, one decimal. Null with no requests.' })
  failurePct!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Share of SERVED requests that a fallback served, × 100, one decimal. Null with nothing served.',
  })
  fallbackServedPct!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'p95 of request total latency, in ms.' })
  p95LatencyMs!: number | null;

  @ApiProperty({ type: [InferenceActivityBucketResponse], description: 'Every bucket of the window, empty ones included.' })
  buckets!: InferenceActivityBucketResponse[];
}

export const INFERENCE_CONNECTION_KINDS = ['built-in', 'tenant'] as const;

export class InferenceActivityProviderResponse {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for attempts that named no connection (a platform engine call), grouped per provider.',
  })
  connectionId!: string | null;

  @ApiProperty()
  provider!: string;

  @ApiProperty({ type: String, nullable: true, description: 'The connection`s service, while the connection row exists.' })
  service!: string | null;

  @ApiProperty({ type: String, nullable: true })
  slug!: string | null;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({
    enum: INFERENCE_CONNECTION_KINDS,
    description: '`built-in` for a platform connection or engine, `tenant` for a tenant`s own endpoint.',
  })
  kind!: (typeof INFERENCE_CONNECTION_KINDS)[number];

  @ApiProperty({ type: String, nullable: true, description: 'The tenant that owns the connection.' })
  tenantId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  tenantName!: string | null;

  @ApiProperty()
  attempts!: number;

  @ApiProperty({ description: 'Attempts with status `error` or `timeout`.' })
  errors!: number;

  @ApiProperty({ description: 'errors / attempts × 100, one decimal.' })
  errorRatePct!: number;

  @ApiProperty({ type: Number, nullable: true, description: 'p95 of attempt latency, in ms.' })
  p95LatencyMs!: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: ['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_TESTED'],
    description: 'TASK-1166 AC-D7 — the last scheduled probe result. Null when no connection row exists (an engine call, or a deleted connection).',
  })
  healthStatus!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'When the probe last ran (ISO 8601). Null when never.' })
  healthCheckedAt!: string | null;

  @ApiProperty({ type: Boolean, nullable: true, description: 'The connection`s enabled flag. Null with no connection row.' })
  enabled!: boolean | null;

  @ApiProperty({ description: 'The platform suspended this connection.' })
  suspended!: boolean;
}

export class InferenceActivityProvidersResponse {
  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty({
    type: [InferenceActivityProviderResponse],
    description: 'Busiest first. Connections in scope with no attempts in the window follow, with zero attempts, so their health still shows.',
  })
  data!: InferenceActivityProviderResponse[];

  @ApiProperty({ description: 'True when more connections had attempts than the response holds (500).' })
  truncated!: boolean;
}
