import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, ValidateNested, IsInt, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { AgentFallbackEntryRequest } from './create-agent.request';

/** PATCH is a versioned, OCC-enforced write on a DRAFT/VALIDATED row only (`assertMutable`). */
export class UpdateAgentRequest {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: 'Re-bind the backing model (same task).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  modelId?: string;

  @ApiPropertyOptional({
    description:
      'TASK-890 §3.4 — pin (or, with `null`, unpin) one of THIS tenant’s consultation context schemas. Frozen into `compiledConfig.contextSchema` at publish.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  contextSchemaId?: string | null;

  @ApiPropertyOptional({ description: 'Pin a specific published version of that schema; `null` ⇒ follow the schema’s own pin.', nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  contextSchemaVersionNumber?: number | null;

  @ApiPropertyOptional({
    description:
      'Ordered fallback chain with a per-entry on/off switch (priority = array position); replaces the whole chain. Mutually exclusive with `fallbackModelIds`.',
    type: () => [AgentFallbackEntryRequest],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AgentFallbackEntryRequest)
  fallbacks?: AgentFallbackEntryRequest[];

  @ApiPropertyOptional({
    description:
      'DEPRECATED (removed next release) — use `fallbacks`. Replaces the whole fallback chain. Every entry is enabled. Mutually exclusive with `fallbacks`.',
    deprecated: true,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  fallbackModelIds?: string[];

  @ApiPropertyOptional({
    description:
      'Task-specific instruction, REPLACED wholesale. TEXT_GENERATION binds exactly ONE of three forms: ' +
      '`{ promptTemplateId, promptVersionNumber?, promptVersionPolicy?, variables?, evalGate? }`, `{ systemPrompt }`, or ' +
      '`{ fragments: [{ key, promptTemplateId | systemPrompt, promptVersionNumber?, promptVersionPolicy?, when? }], variables?, evalGate? }` (composite). ' +
      "A template binding may set `promptVersionPolicy`: `latest-approved` re-stamps `promptVersionNumber` to the template's approved version on every save; `pinned` keeps the number. Absent: `pinned` when a number is set, else a new binding, written as `latest-approved` (TASK-1182).",
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  instruction?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  parameters?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  outputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'array', items: { type: 'object', additionalProperties: true } })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  tools?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({ description: 'Optimistic-concurrency version; the `If-Match` header overrides it when both are present.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
