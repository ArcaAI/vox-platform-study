import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ModelTaskType, TenantPlan } from '@arcaai/domains';
import { DeclaredModelCapabilitiesDto } from '../../ai-provider-connection/dto/declare-connection-models.request';
import { ModelResponse } from './model.response';

/** The most models one registration may carry. */
export const REGISTER_FROM_PROVIDER_MAX_MODELS = 50;

/** TASK-1166 AC-B2 — one model id to register from a platform provider. */
export class RegisterProviderModelEntry {
  @ApiProperty({
    description:
      'The provider-native model id that goes on the wire — as listed by `GET admin/providers/:service/:slug/discover`, ' +
      'or typed by hand when the provider has no `/v1/models` (AC-B3).',
    example: 'llama-3.1-8b-instruct',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  wireModelId!: string;

  @ApiPropertyOptional({ description: 'Display name. Defaults to the wire id.', example: 'Llama 3.1 8B (GPU pool)' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    description: 'Registry slug. Defaults to `<connection slug>-<wire id>` in slug form. A taken slug is a 409 with `suggestedSlug`.',
    example: 'llama-pool-llama-3-1-8b-instruct',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, { message: 'slug must be lowercase letters, digits, dots and hyphens' })
  slug?: string;

  @ApiPropertyOptional({
    description: 'What the model does. Defaults to the connection service’s main task (text generation, speech recognition, speech synthesis).',
    enum: ModelTaskType,
  })
  @IsOptional()
  @IsEnum(ModelTaskType)
  taskType?: ModelTaskType;

  @ApiPropertyOptional({
    description: 'Context window in tokens. REQUIRED when the provider type is Ollama or LM Studio (AC-B4): neither reports a usable one.',
    example: 32768,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  contextLength?: number;

  @ApiPropertyOptional({ description: 'Capability flags for authoring forms.', type: DeclaredModelCapabilitiesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeclaredModelCapabilitiesDto)
  capabilities?: DeclaredModelCapabilitiesDto;

  @ApiPropertyOptional({
    description:
      'D-3 — limit the model to these plans. Empty or omitted = every tenant. ' + '`TRIAL` is refused (OD-3: plans are STARTER, PRO and ENTERPRISE).',
    enum: TenantPlan,
    isArray: true,
    example: ['PRO', 'ENTERPRISE'],
  })
  @IsOptional()
  @IsArray()
  @IsEnum(TenantPlan, { each: true })
  limitedToPlans?: TenantPlan[];
}

/** TASK-1166 AC-B2 — `POST admin/ai-models/register-from-provider`. All rows or none. */
export class RegisterFromProviderRequest {
  @ApiPropertyOptional({
    description:
      'The platform (SYSTEM) self-hosted provider connection the models are served by. Required unless `engineSlug` is sent; ' +
      'when both are sent they must name the same connection.',
  })
  // 'loose': seeded platform rows use deterministic ids with no RFC version digit (TASK-1166).
  // TASK-1188 B1 — optional once `engineSlug` names the engine (whose connection it then is).
  @ValidateIf((request: RegisterFromProviderRequest) => request.engineSlug === undefined || request.connectionId !== undefined)
  @IsUUID('loose')
  connectionId?: string;

  @ApiPropertyOptional({
    description: 'TASK-1188 B1 — the registered inference engine serving these models; its own connection is used.',
    example: 'llama-pool',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,62}$/, { message: 'engineSlug must be a registered engine slug' })
  engineSlug?: string;

  @ApiProperty({ description: `The models to register, 1 to ${REGISTER_FROM_PROVIDER_MAX_MODELS}.`, type: [RegisterProviderModelEntry] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REGISTER_FROM_PROVIDER_MAX_MODELS)
  @ValidateNested({ each: true })
  @Type(() => RegisterProviderModelEntry)
  models!: RegisterProviderModelEntry[];
}

export class RegisterFromProviderResponse {
  @ApiProperty({ description: 'The connection the models were registered on.' })
  connectionId!: string;

  @ApiProperty({ description: 'The created platform models, in request order.', type: [ModelResponse] })
  models!: ModelResponse[];
}
