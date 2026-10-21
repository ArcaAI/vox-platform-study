import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { RunCostEstimateResponse } from '../../run-metrics/run-metrics.response';
import { AGENT_RUN_GUARDRAIL_OUTCOMES, AGENT_RUN_HISTORY_KINDS, AGENT_RUN_SOURCES } from '../agent-run-ledger';

export const AGENT_RUN_HISTORY_STATUSES = Object.freeze(['RUNNING', 'COMPLETED', 'FAILED', 'CANCELED', 'TIMED_OUT'] as const);
export type AgentRunHistoryStatus = (typeof AGENT_RUN_HISTORY_STATUSES)[number];

/** `GET admin/agents/:slug/runs` — keyset page over the lineage's runs, newest first. */
export class ListAgentRunsQuery {
  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page’s `nextCursor`.' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ type: Number, description: 'Page size (1–100, default 20).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: AGENT_RUN_HISTORY_STATUSES, description: 'Narrow to one run status.' })
  @IsOptional()
  @IsIn(AGENT_RUN_HISTORY_STATUSES)
  status?: AgentRunHistoryStatus;

  @ApiPropertyOptional({ enum: AGENT_RUN_HISTORY_KINDS, description: '`test` — the console’s test panels; `real` — every other caller.' })
  @IsOptional()
  @IsIn(AGENT_RUN_HISTORY_KINDS)
  kind?: (typeof AGENT_RUN_HISTORY_KINDS)[number];
}

/** `GET admin/agents/:slug/runs/:runId` — `reveal=true` unmasks the input and output, and is audited. */
export class GetAgentRunQuery {
  @ApiPropertyOptional({
    type: Boolean,
    description: 'Return the input and output unmasked. Every reveal is written to the audit log.',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  reveal?: boolean;
}

export class AgentRunCallerResponse {
  @ApiProperty({ enum: ['user', 'apiKey', 'serviceAccount'], description: 'The credential class that started the run.' })
  type: 'user' | 'apiKey' | 'serviceAccount';

  @ApiProperty({ description: 'The user, API key or service account id.' })
  id: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The user’s name, the API key’s name, or the service account’s display name; null when unknown.',
  })
  displayName: string | null;
}

export class AgentRunTokensResponse {
  @ApiProperty({ type: Number, nullable: true })
  input: number | null;

  @ApiProperty({ type: Number, nullable: true })
  output: number | null;
}

/** One row of the agent run history. Carries NO input or output — those are on the detail, masked. */
export class AgentRunHistoryItemResponse {
  @ApiProperty()
  runId: string;

  @ApiProperty({ description: 'When the run started (ISO-8601).' })
  at: string;

  @ApiProperty({ type: String, nullable: true, description: 'When it ended (ISO-8601); null while running.' })
  endedAt: string | null;

  @ApiProperty({ enum: AGENT_RUN_HISTORY_KINDS })
  kind: 'test' | 'real';

  @ApiProperty({ enum: AGENT_RUN_SOURCES, description: '`run` — `POST /agents/{slug}/runs`; `invocation` — `POST /agents/{slug}/invocations`.' })
  source: 'run' | 'invocation';

  @ApiProperty({ type: String, nullable: true, enum: ['TEXT_GENERATION', 'NAMED_ENTITY_RECOGNITION'] })
  task: string | null;

  @ApiProperty({ description: 'The published version the run resolved.' })
  versionNumber: number;

  @ApiProperty({ enum: AGENT_RUN_HISTORY_STATUSES })
  status: AgentRunHistoryStatus;

  @ApiProperty({ type: String, nullable: true, description: 'The fixed error code of a failed run (`GUARDRAIL_BLOCKED`, `MODEL_ERROR`, …).' })
  errorCode: string | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Server-measured latency (TEXT’s own clock when reported, else the run’s duration).' })
  latencyMs: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Time to the first streamed token; null for a blocking call or when unmeasured.' })
  ttftMs: number | null;

  @ApiProperty({ type: AgentRunTokensResponse, nullable: true })
  tokens: AgentRunTokensResponse | null;

  @ApiProperty({ type: RunCostEstimateResponse, nullable: true, description: 'Price-book estimate — never an invoice line.' })
  costEstimate: RunCostEstimateResponse | null;

  @ApiProperty({ type: String, nullable: true })
  provider: string | null;

  @ApiProperty({ type: String, nullable: true })
  model: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    enum: AGENT_RUN_GUARDRAIL_OUTCOMES,
    description: 'Null for a task the guardrail does not screen, or a run recorded before TASK-1086.',
  })
  guardrailOutcome: 'passed' | 'warned' | 'blocked' | null;

  @ApiProperty({ type: AgentRunCallerResponse, nullable: true })
  caller: AgentRunCallerResponse | null;
}

export class AgentRunHistoryPageResponse {
  @ApiProperty({ type: [AgentRunHistoryItemResponse] })
  data: AgentRunHistoryItemResponse[];

  @ApiPropertyOptional({ type: String, nullable: true, description: 'Opaque cursor for the next page, or null at the end.' })
  nextCursor: string | null;

  @ApiProperty()
  hasMore: boolean;

  @ApiProperty()
  limit: number;
}

export class AgentRunGuardrailResponse {
  @ApiProperty({ enum: AGENT_RUN_GUARDRAIL_OUTCOMES })
  outcome: 'passed' | 'warned' | 'blocked';

  @ApiProperty({ type: String, nullable: true, description: 'The block’s fixed code (`CONTENT_BLOCKED…`).' })
  code: string | null;

  @ApiProperty({ type: [Object], description: 'PHI-free `GuardrailNotice` v1 objects (check ids, categories, fixed message keys).' })
  notices: Record<string, unknown>[];
}

export class AgentRunDetailResponse extends AgentRunHistoryItemResponse {
  @ApiProperty()
  agentVersionId: string;

  @ApiProperty({ description: 'True unless `reveal=true` was asked: the input and output are then structural placeholders.' })
  masked: boolean;

  @ApiProperty({
    enum: ['present', 'expired', 'absent'],
    description: '`expired` — removed by the result-retention window; `absent` — never recorded (a run older than the ledger).',
  })
  payload: 'present' | 'expired' | 'absent';

  @ApiProperty({ nullable: true, description: 'The request body (masked unless revealed).', type: Object })
  input: unknown;

  @ApiProperty({ nullable: true, description: 'The agent output (masked unless revealed); null while running or when the run failed.', type: Object })
  output: unknown;

  @ApiProperty({ type: AgentRunGuardrailResponse, nullable: true })
  guardrail: AgentRunGuardrailResponse | null;
}
