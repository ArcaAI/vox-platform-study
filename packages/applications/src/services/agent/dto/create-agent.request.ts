import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  ValidateNested,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { AgentTask } from '@arcaai/domains';
import { WORKFLOW_DEFINITION_SLUG_PATTERN } from '@arcaai/workflow-contract';

/** TASK-1087 — one entry of the ordered fallback chain. */
export class AgentFallbackEntryRequest {
  @ApiProperty({ description: 'Fallback model id (same task as the agent).' })
  @IsString()
  @IsNotEmpty()
  modelId!: string;

  @ApiProperty({ description: 'false keeps the entry in the chain (and its order) but the resolver skips it.' })
  @IsBoolean()
  enabled!: boolean;
}

/**
 * `tenantId` is NEVER a field here — read from CLS. Server-owned columns
 * (`status`/`isActive`/`versionNumber`/`compiledConfig`/`compiledConfigChecksum`/
 * `validationReport`/`publishedAt`) are declared on NO request DTO: the DTO whitelist is what
 * makes the immutability guard real (the WorkflowDefinition precedent).
 */
export class CreateAgentRequest {
  @ApiProperty({ description: 'Stable lineage key, unique per (tenant, slug, versionNumber).', example: 'clinic-summarizer' })
  @IsString()
  @Matches(WORKFLOW_DEFINITION_SLUG_PATTERN, { message: 'slug must be 2-80 lowercase alphanumerics, - or _, starting and ending alphanumeric' })
  slug!: string;

  @ApiProperty({ description: 'Human-readable name.' })
  @IsString()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional({ description: 'Free-text description.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ description: 'The ONE task this agent performs.', enum: AgentTask, example: AgentTask.TEXT_GENERATION })
  @IsEnum(AgentTask)
  task!: AgentTask;

  @ApiProperty({ description: 'The registry `AiModel` id backing this agent; its `taskType` must match `task`.' })
  @IsString()
  @MaxLength(64)
  modelId!: string;

  @ApiPropertyOptional({
    description:
      'TASK-890 §3.4 — pin one of THIS tenant’s consultation context schemas. Its derived payload schema is FROZEN into `compiledConfig.contextSchema` at publish, so `{{context.*}}` resolves against the declaration that was in force then and the runtime never re-reads the row. A SYSTEM or foreign id is not resolvable: a schema is cloned into a tenant, never shared from the platform tier.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  contextSchemaId?: string | null;

  @ApiPropertyOptional({ description: 'Pin a specific published version of that schema. Omitted ⇒ the schema’s own pinned version.', nullable: true })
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
      'DEPRECATED (removed next release) — use `fallbacks`. Ordered fallback model ids of the same task (priority = array position). Every entry is enabled. Mutually exclusive with `fallbacks`.',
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
      'Task-specific instruction. TEXT_GENERATION binds exactly ONE of three forms: ' +
      '`{ promptTemplateId, promptVersionNumber?, promptVersionPolicy?, variables?, evalGate? }` (a single approved template), ' +
      '`{ systemPrompt }` (an inline body), or ' +
      '`{ fragments: [{ key, promptTemplateId | systemPrompt, promptVersionNumber?, promptVersionPolicy?, when? }], variables?, evalGate? }` (composite — an ordered list ' +
      'of 1–16 fragments, each optionally guarded by a CEL `when` over the render scope; at least one fragment must be unconditional, and the ' +
      'selected ones are rendered separately and joined with a blank line). ' +
      "A template binding may set `promptVersionPolicy`: `latest-approved` re-stamps `promptVersionNumber` to the template's approved version on every save; `pinned` keeps the number. Absent: `pinned` when a number is set, else a new binding, written as `latest-approved` (TASK-1182). " +
      '`{ initialPrompt?, hotwords? }` (SPEECH_TO_TEXT); none (TEXT_TO_SPEECH).',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  instruction?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Task-specific hyper-parameters, validated against AGENT_PARAMETER_SCHEMAS[task].',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  parameters?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Authorable JSON-Schema subset for the invocation input; defaults per task.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  inputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'Authorable JSON-Schema subset for the invocation output; defaults per task.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  outputSchema?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: '`[{ mcpServerId, toolName }]` — TEXT_GENERATION only.',
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(32)
  tools?: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}
