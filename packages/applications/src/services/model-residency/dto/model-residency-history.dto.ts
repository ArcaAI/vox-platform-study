import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CursorPaginatedResponse } from '../../../common/dto/cursorPaginated.response';
import { RESIDENCY_CONTROLLED_SERVICES } from '../model-residency.types';

/**
 * The services a history entry can name: the residency agents, plus the vLLM pools (`vllm`, the pool in `device`) and the
 * services the workspace lists without an agent (TASK-1178 wave 3, so a service sheet reads its own entries).
 */
export const RESIDENCY_HISTORY_SERVICES = [...RESIDENCY_CONTROLLED_SERVICES, 'stt-worker', 'vllm', 'ollama'] as const;
export type ResidencyHistoryService = (typeof RESIDENCY_HISTORY_SERVICES)[number];

/**
 * TASK-1084 — `GET /api/v1/admin/model-residency/history`: the append-only trail of what the operator (and the
 * controller) did to a model's residency, read back from the audit log. Every field is declared: the global pipe
 * runs `whitelist + forbidNonWhitelisted`, so an undeclared query key is a 400.
 */
export class ModelResidencyHistoryQuery {
  @ApiPropertyOptional({ description: 'Only this model: the key the service holds it under (`modelRef` of the catalogue row).', maxLength: 512 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  modelKey?: string;

  @ApiPropertyOptional({ enum: RESIDENCY_HISTORY_SERVICES, description: 'Only commands for this service (`vllm` for the vLLM pools).' })
  @IsOptional()
  @IsIn(RESIDENCY_HISTORY_SERVICES)
  service?: ResidencyHistoryService;

  @ApiPropertyOptional({
    description: 'Only commands on this device: a card (`gpu0`) or, for `service=vllm`, the pool (`asr`).',
    maxLength: 64,
    example: 'asr',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  device?: string;

  @ApiPropertyOptional({ description: 'Inclusive lower bound on the time of the action (ISO 8601).', example: '2026-10-01T00:00:00Z' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Inclusive upper bound on the time of the action (ISO 8601).', example: '2026-10-21T23:59:59Z' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: "Opaque cursor token from the previous page's `nextCursor`. Omit for the first page." })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: 'Entries per page (clamped to 1-100).', example: 25, default: 10, minimum: 1, maximum: 100 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? parseInt(value, 10) : value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export type ModelResidencyHistoryActorKind = 'user' | 'service_account' | 'system';

export class ModelResidencyHistoryActor {
  @ApiProperty({
    enum: ['user', 'service_account', 'system'],
    description: '`system` = the residency controller acting on its own (policy enforcement), with no administrator behind it.',
  })
  kind!: ModelResidencyHistoryActorKind;
  @ApiProperty({ nullable: true, type: String, description: 'The user (or service account) id; `null` for `system`.' }) id!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'The user`s display name (profile name, else username) when it can be resolved.' })
  displayName!: string | null;
}

export class ModelResidencyHistoryEntry {
  @ApiProperty({ description: 'The audit record id.' }) id!: string;
  @ApiProperty({ description: 'When the action was taken (ISO).' }) at!: string;
  @ApiProperty({ type: ModelResidencyHistoryActor }) actor!: ModelResidencyHistoryActor;
  @ApiProperty({
    example: 'model-residency.unload',
    description:
      'What was done, as the audit record names it: `model-residency.load|replace|unload|pin|unpin|link|default-device|suggestion.dismiss`, ' +
      'the outcome of an asynchronous load as `model-residency.load.succeeded|failed` (and `replace.…`), the controller`s own `model-residency.policy.unload|pin|unpin`, ' +
      'and a residency policy write as `model-residency.policy.create|update|delete`.',
  })
  action!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: '`stt`, `nlp`, `lm-studio` or `tts`; `null` when the action names no service (a dismissed recommendation).',
  })
  service!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The model the action was about, as the service keys it; `null` when it cannot be named.',
  })
  modelKey!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'The device the action was aimed at (`gpu<N>`, `multi`, `cpu`).' }) device!:
    string | null;
  @ApiProperty({ nullable: true, type: String, description: 'The reason the operator gave, verbatim; `null` when none was given.' }) reason!:
    string | null;
  @ApiProperty({
    example: 'succeeded',
    description:
      'How it ended: `accepted` (a load was admitted and runs in the background), `succeeded`, `failed`, `unloaded`, `not_loaded`, `applied`, `linked`, `already_linked`, `dismissed`.',
  })
  outcome!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Why it failed, when it did (the engine`s own words); otherwise `null`.' }) detail!:
    string | null;
  @ApiProperty({ nullable: true, type: Number, description: 'How long a load took, in milliseconds (a finished load only).' }) durationMs!:
    number | null;
  @ApiProperty({ nullable: true, type: String, description: 'Joins the `load` record to its `…succeeded|failed` record.' }) operationId!:
    string | null;
}

export class ModelResidencyHistoryResponse extends CursorPaginatedResponse<ModelResidencyHistoryEntry> {
  @ApiProperty({ type: [ModelResidencyHistoryEntry], description: 'Newest first.' })
  override readonly data!: readonly ModelResidencyHistoryEntry[];
}
