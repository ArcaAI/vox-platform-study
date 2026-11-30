import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * TASK-1188 G3 — latency and errors per (tenant, provider) from the per-call attempt record
 * (P3-OD-6). Milliseconds, rounded to whole ms; `null` when no attempt in the group reported the
 * figure. Ids and numbers only — never a prompt, completion or transcript.
 */
export class ProviderLatencyRowResponse {
  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ description: 'Ledger provider slug of the attempts (e.g. openai, lm-studio, openai-compatible).' })
  provider!: string;

  @ApiProperty({ description: 'Attempts in the window, failed ones included (a retried call is several attempts).' })
  attempts!: number;

  @ApiProperty({ description: "Attempts whose status is 'error' or 'timeout'." })
  errors!: number;

  @ApiProperty({ type: Number, nullable: true, description: 'errors / attempts × 100, one decimal; null with no attempts.' })
  errorRatePct!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Median total attempt latency (ms).' })
  p50LatencyMs!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: '95th percentile total attempt latency (ms).' })
  p95LatencyMs!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Median time to first token (ms); streaming attempts only.' })
  p50TtftMs!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: '95th percentile time to first token (ms); streaming attempts only.' })
  p95TtftMs!: number | null;
}

export class ProviderLatencyResponse {
  @ApiProperty({ description: 'Window start (inclusive), ISO.' })
  from!: string;

  @ApiProperty({ description: 'Window end (exclusive), ISO.' })
  to!: string;

  @ApiProperty({ type: ProviderLatencyRowResponse, isArray: true, description: 'Busiest first (attempts desc).' })
  rows!: ProviderLatencyRowResponse[];

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  offset!: number;

  @ApiProperty({ description: 'True when another page follows at `offset + limit`.' })
  hasMore!: boolean;
}

/**
 * TASK-1188 H6 — one tenant-funded (BYO) inference attempt with the guardrail verdicts of its
 * request: the activity the platform captures for a BYO call exactly as for a platform provider.
 */
export class ByoActivityItemResponse {
  @ApiProperty({ description: 'Attempt id.' })
  id!: string;

  @ApiProperty({ description: 'Request id the attempt and its guardrail evaluations share.' })
  requestId!: string;

  @ApiProperty()
  startedAt!: string;

  @ApiProperty({ description: 'Service that made the call (text, stt, tts, nlp, guardrail).' })
  service!: string;

  @ApiProperty()
  operation!: string;

  @ApiProperty()
  provider!: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'The tenant connection that was spent.' })
  connectionId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  model!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'The agent the call ran for, when known.' })
  agentSlug!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  deployment!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'local | cloud.' })
  locality!: string | null;

  @ApiProperty({ description: 'ok | error | timeout | …' })
  status!: string;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Error class name, never a message.' })
  errorClass!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  totalMs!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  ttftMs!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  inputTokens!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  outputTokens!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Bytes sent to the endpoint (platform network).' })
  requestBytes!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Bytes received from the endpoint (platform network).' })
  responseBytes!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Platform CPU seconds the service reported for the attempt.' })
  cpuSeconds!: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Latest INBOUND guardrail decision of the request (ALLOW | WARN | BLOCK | UNVERIFIED); null when none was recorded.',
  })
  inboundDecision!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Latest OUTBOUND guardrail decision of the request; null when none was recorded.',
  })
  outboundDecision!: string | null;

  @ApiProperty({ type: [String], description: 'GuardrailEvaluation ids of the request, oldest first.' })
  evaluationIds!: string[];
}

export class ByoActivityPageResponse {
  @ApiProperty()
  from!: string;

  @ApiProperty()
  to!: string;

  @ApiProperty({ type: ByoActivityItemResponse, isArray: true, description: 'Newest first.' })
  data!: ByoActivityItemResponse[];

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Opaque keyset cursor for the next page.' })
  nextCursor!: string | null;

  @ApiProperty()
  hasMore!: boolean;

  @ApiProperty()
  limit!: number;
}
