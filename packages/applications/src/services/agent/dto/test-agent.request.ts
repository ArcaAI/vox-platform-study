import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';

/**
 * TASK-1114 OD-13 / AC-17 — test-only overrides for a non-text draft test. They apply to THIS run
 * only and are never written to the agent version. `voice` / `speed` steer a TEXT_TO_SPEECH test;
 * `language` / `languageMode` a SPEECH_TO_TEXT one. A NER threshold is a client-side re-filter.
 */
export class AgentTestOverridesRequest {
  @ApiPropertyOptional({ description: 'TTS — a voice the agent’s bound model declares (an unknown one is refused by the TTS service).' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  voice?: string;

  @ApiPropertyOptional({ description: 'TTS — speaking rate, 0.25–4.', minimum: 0.25, maximum: 4 })
  @IsOptional()
  @IsNumber()
  @Min(0.25)
  @Max(4)
  speed?: number;

  @ApiPropertyOptional({ description: 'ASR — the spoken language (legacy alias of `languageMode`).' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  language?: string;

  @ApiPropertyOptional({ description: 'ASR — the spoken-language mode for this test run.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  languageMode?: string;
}

/**
 * TASK-890 §3.8 — run a DRAFT agent once, without publishing it.
 *
 * The three payload halves mirror the §3.3 namespace exactly, so a prompt that works on the bench
 * works unchanged from `POST /agents/:slug/invocations`: `input` is validated against the agent's
 * `inputSchema` (`input.*`), `context` against its bound context schema (`context.*`), and
 * `variables` overlays the agent's own `instruction.variables` bindings as the caller's turn of
 * the bare-name namespace.
 */
export class TestAgentRequest {
  @ApiPropertyOptional({ description: 'The invocation body — validated against the agent’s `inputSchema`; reachable as `input.*`.', type: Object })
  @IsOptional()
  @IsObject()
  input?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'Bare-name variable overrides. Overlays the agent’s own `instruction.variables` bindings — the caller wins, as it does at invocation.',
    type: Object,
  })
  @IsOptional()
  @IsObject()
  variables?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'Consultation context — validated against the agent’s bound context schema when it pins one; reachable as `context.*` and `trigger.*`.',
    type: Object,
  })
  @IsOptional()
  @IsObject()
  context?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Override the resolved provider. Must be supplied together with `model`.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  provider?: string;

  @ApiPropertyOptional({ description: 'Override the resolved provider-native model id. Must be supplied together with `provider`.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  model?: string;

  @ApiPropertyOptional({
    description:
      'Default TRUE. A dry run assembles and returns the prompts and the resolved target and generates NOTHING — no job, no tokens, no quota. Pass `false` to actually run it.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'TASK-1114 — SPEECH_TO_TEXT only: the uploaded media a non-dry test transcribes.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  mediaId?: string;

  @ApiPropertyOptional({ type: AgentTestOverridesRequest, description: 'TASK-1114 — test-only overrides; never saved to the agent.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => AgentTestOverridesRequest)
  overrides?: AgentTestOverridesRequest;
}

/** The second half of the two-call bench: read the finished generation back by task id. */
export class FinalizeAgentTestRequest {
  @ApiProperty({ description: 'The `taskId` the stream acknowledgement returned.' })
  @IsString()
  @IsNotEmpty()
  taskId!: string;
}
