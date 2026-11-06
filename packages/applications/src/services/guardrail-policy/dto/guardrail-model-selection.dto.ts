import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { GUARD_MODEL_KINDS, GUARD_TASK_KEYS, type GuardModelKind } from '../guard-model-capability';
import { GUARDRAIL_DRY_RUN_MAX_SAMPLES, GUARDRAIL_DRY_RUN_MAX_TEXT_CHARS } from './guardrail-dry-run.dto';

const REASON_MAX_CHARS = 500;
/** A model id shape, not `@IsUUID()`: the seeded catalogue ids are not RFC 4122. */
const MODEL_ID_SHAPE = /^[0-9a-fA-F-]{36}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

export const GUARD_CHECK_STATES = ['on', 'off', 'monitor'] as const;
export type GuardCheckState = (typeof GUARD_CHECK_STATES)[number];
export const GUARD_MODEL_MODES = ['single', 'per_task'] as const;
export type GuardModelMode = (typeof GUARD_MODEL_MODES)[number];
export const GUARD_VERDICT_OUTCOMES = ['flag', 'pass', 'not_judged'] as const;
export type GuardVerdictOutcome = (typeof GUARD_VERDICT_OUTCOMES)[number];
export const GUARD_EXPECTED_OUTCOMES = ['flag', 'pass'] as const;
export type GuardExpectedOutcome = (typeof GUARD_EXPECTED_OUTCOMES)[number];

export class GuardModelSelectionItem {
  @ApiProperty({ enum: GUARD_TASK_KEYS, example: 'guardrail.injection' })
  @IsIn(GUARD_TASK_KEYS)
  taskKey!: string;

  @ApiProperty({ description: 'A SYSTEM catalogue model that can serve the task.' })
  @Matches(MODEL_ID_SHAPE, { message: 'modelId must be a model id' })
  modelId!: string;

  @ApiPropertyOptional({
    description:
      'NLP only: the decision threshold, stored on the model row (`labelTaxonomy.threshold`). Absent = the row`s own; a row with none must be given one.',
    minimum: 0,
    maximum: 1,
    example: 0.0133,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  threshold?: number;
}

export class TestGuardModelSelectionRequest {
  @ApiProperty({ type: [GuardModelSelectionItem] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GUARD_TASK_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => GuardModelSelectionItem)
  selections!: GuardModelSelectionItem[];

  @ApiProperty({
    type: [String],
    description: 'Synthetic admin text, never a consultation. Not stored, not logged.',
    maxItems: GUARDRAIL_DRY_RUN_MAX_SAMPLES,
  })
  @IsArray()
  @ArrayMaxSize(GUARDRAIL_DRY_RUN_MAX_SAMPLES)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(GUARDRAIL_DRY_RUN_MAX_TEXT_CHARS, { each: true })
  samples!: string[];

  @ApiProperty({ description: 'Also run guardrail`s built-in set for each task.' })
  @IsBoolean()
  includeBuiltIn!: boolean;

  @ApiPropertyOptional({
    description: 'Load a draft model that is not resident, through residency`s capacity check. Without it the test stops with 409.',
  })
  @IsOptional()
  @IsBoolean()
  confirmLoad?: boolean;
}

export class ApplyGuardModelSelectionRequest {
  @ApiProperty({ type: [GuardModelSelectionItem] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GUARD_TASK_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => GuardModelSelectionItem)
  selections!: GuardModelSelectionItem[];

  @ApiProperty({ description: 'Why; recorded on the audit trail.', maxLength: REASON_MAX_CHARS })
  @IsString()
  @IsNotEmpty()
  @MaxLength(REASON_MAX_CHARS)
  reason!: string;

  @ApiPropertyOptional({ description: 'The `draftHash` of the test of exactly this draft.' })
  @IsOptional()
  @Matches(SHA256_HEX, { message: 'draftHash must be a draft hash' })
  draftHash?: string;

  @ApiPropertyOptional({ description: 'Apply a draft that was not tested, or changed since its test.' })
  @IsOptional()
  @IsBoolean()
  confirmUntested?: boolean;
}

export class RestoreGuardModelSelectionRequest {
  @ApiProperty({ description: 'Why; recorded on the audit trail.', maxLength: REASON_MAX_CHARS })
  @IsString()
  @IsNotEmpty()
  @MaxLength(REASON_MAX_CHARS)
  reason!: string;
}

export class GuardModelCandidateResponse {
  @ApiProperty() modelId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'What a load reserves; `null` when no size is known.' }) sizeBytes!: number | null;
  @ApiProperty({ description: 'The residency state: `loaded`, `not_loaded`, `loading`, `failed`, `unknown`.' }) residency!: string;
}

export class GuardTaskCheckResponse {
  @ApiProperty({ example: 'jailbreak_detection' }) id!: string;
  @ApiProperty({
    enum: GUARD_CHECK_STATES,
    description: '`off`: off on the platform default or for every tenant. `monitor`: on, but screened and not acted on.',
  })
  state!: GuardCheckState;
}

export class GuardTaskResponse {
  @ApiProperty() taskKey!: string;
  @ApiProperty({ type: [GuardTaskCheckResponse], description: 'Empty for a task with no check.' }) checks!: GuardTaskCheckResponse[];
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The model that runs: `guardrail.injection` with no row of its own runs the `guardrail.safety` model.',
  })
  modelId!: string | null;
  @ApiProperty({ nullable: true, type: String }) modelSlug!: string | null;
  @ApiProperty({ nullable: true, type: Number }) threshold!: number | null;
  @ApiProperty() residency!: string;
  @ApiProperty({ description: 'Tenant routing rows for this task. Counted, never read or changed; they do not win at runtime.' })
  tenantRowCount!: number;
  @ApiProperty({ type: [GuardModelCandidateResponse] }) candidates!: GuardModelCandidateResponse[];
}

export class GuardKindResponse {
  @ApiProperty({ enum: GUARD_MODEL_KINDS }) kind!: GuardModelKind;
  @ApiProperty({ enum: GUARD_MODEL_MODES, description: 'Derived: `single` when every task of the kind runs the same model. Never stored.' })
  mode!: GuardModelMode;
  @ApiProperty({ type: [GuardTaskResponse] }) tasks!: GuardTaskResponse[];
}

export class GuardModelSelectionResponse {
  @ApiProperty({ type: [GuardKindResponse] }) kinds!: GuardKindResponse[];
  @ApiProperty({ description: 'A previous selection can be restored.' }) restorable!: boolean;
}

export class GuardVerdictResponse {
  @ApiProperty({ enum: GUARD_VERDICT_OUTCOMES, description: '`not_judged` is never a pass: the model refused the window, or no model could answer.' })
  outcome!: GuardVerdictOutcome;
  @ApiProperty({ nullable: true, type: String }) label!: string | null;
  @ApiProperty({ nullable: true, type: Number }) score!: number | null;
  @ApiProperty() latencyMs!: number;
  @ApiProperty({ nullable: true, type: String }) reason!: string | null;
}

export class GuardCountsResponse {
  @ApiProperty() caught!: number;
  @ApiProperty() missed!: number;
  @ApiProperty() falseFlags!: number;
  @ApiProperty() notJudged!: number;
}

export class GuardTestCaseResponse {
  @ApiProperty({ enum: ['sample', 'builtin'] }) source!: 'sample' | 'builtin';
  @ApiProperty() caseId!: string;
  @ApiProperty({ enum: GUARD_EXPECTED_OUTCOMES, nullable: true, type: String }) expected!: GuardExpectedOutcome | null;
  @ApiProperty({ type: GuardVerdictResponse }) current!: GuardVerdictResponse;
  @ApiProperty({ type: GuardVerdictResponse }) draft!: GuardVerdictResponse;
}

export class GuardTestSummaryResponse {
  @ApiProperty({ type: GuardCountsResponse }) current!: GuardCountsResponse;
  @ApiProperty({ type: GuardCountsResponse }) draft!: GuardCountsResponse;
}

export class GuardTestTaskResponse {
  @ApiProperty() taskKey!: string;
  @ApiProperty({ type: [GuardTestCaseResponse] }) cases!: GuardTestCaseResponse[];
  @ApiProperty({ type: GuardTestSummaryResponse }) summary!: GuardTestSummaryResponse;
}

export class GuardModelTestResponse {
  @ApiProperty({ description: 'Send back on apply: it says exactly this draft was tested.' }) draftHash!: string;
  @ApiProperty({ type: [GuardTestTaskResponse] }) tasks!: GuardTestTaskResponse[];
}
