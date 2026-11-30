import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AiModelFormat } from '@arcaai/domains';
import { PROVIDER_TYPE_IDS, type ProviderTypeId } from '@arcaai/types';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PROVIDER_SERVICES, type ProviderService } from '../../ai-provider-connection/constants';
import {
  ENGINE_CONNECTION_SERVICES,
  INFERENCE_ENGINE_MODES,
  INFERENCE_ENGINE_STATUSES,
  INFERENCE_ENGINE_TYPES,
  type InferenceEngineMode,
  type InferenceEngineType,
} from '../inference-engine.constants';

const ENGINE_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const PROBE_PATH = /^\/[A-Za-z0-9._~\-/]*$/;

/** `{ path, expectStatus }` only — never a credential, never a host. The probe uses the connection's address. */
export class InferenceEngineHealthProbe {
  @ApiProperty({ description: 'Path probed on the engine connection `baseUrl` (absolute path, no host).', example: '/v1/models' })
  @IsString()
  @Matches(PROBE_PATH, { message: 'healthProbe.path must be an absolute path such as /health' })
  @MaxLength(200)
  path!: string;

  @ApiProperty({ description: 'HTTP status a healthy engine answers with.', example: 200 })
  @IsInt()
  @Min(100)
  @Max(599)
  expectStatus!: number;
}

/**
 * The SYSTEM self-hosted connection an engine registration CREATES (TASK-1166 row:
 * `openai-compatible` + `providerType`). Validated again by the connection plane's own
 * create path (endpoint egress, vendor-host acknowledgement, auth mode).
 */
export class RegisterInferenceEngineConnectionRequest {
  @ApiProperty({ description: 'Capability the connection serves.', enum: ENGINE_CONNECTION_SERVICES, example: 'llm' })
  @IsIn(ENGINE_CONNECTION_SERVICES as readonly string[])
  service!: ProviderService;

  @ApiPropertyOptional({ description: 'Connection slug. Defaults to the engine slug.', example: 'lmstudio-gpu-2' })
  @IsOptional()
  @IsString()
  @Matches(ENGINE_SLUG, { message: 'connection.slug must be 2-63 lowercase letters, digits or hyphens' })
  slug?: string;

  @ApiPropertyOptional({ description: 'Display name of the connection. Defaults to the engine name.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiProperty({ description: 'Address of the engine (OpenAI-compatible base URL).', example: 'http://hope-lmstudio-2:1234/v1' })
  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  baseUrl!: string;

  @ApiPropertyOptional({
    description: 'Adapter type of the connection. Defaults from `engineType` (vllm → hope-vllm, lmstudio → lm-studio, ...).',
    enum: PROVIDER_TYPE_IDS,
  })
  @IsOptional()
  @IsIn(PROVIDER_TYPE_IDS as readonly string[])
  providerType?: ProviderTypeId;

  @ApiPropertyOptional({ description: 'Bearer key, when the engine requires one. Stored encrypted; never echoed.' })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  apiKey?: string;

  @ApiPropertyOptional({ description: 'Non-secret extras (`authMode`, ...), as on `PUT admin/providers/:service/:slug`.', type: Object })
  @IsOptional()
  @IsObject()
  extraJson?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Whether the connection serves once created. Default true.', default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: 'Per-request timeout in seconds.', minimum: 1, maximum: 3600 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3600)
  timeoutS?: number;

  @ApiPropertyOptional({ description: 'Concurrent requests the platform may keep open against the engine.', minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  maxConcurrent?: number;
}

/** `POST admin/inference-engines`. Exactly one of `connectionId` (link) or `connection` (create). */
export class RegisterInferenceEngineRequest {
  @ApiProperty({ description: 'Engine identity, immutable. 2-63 lowercase letters, digits, hyphens.', example: 'lmstudio-gpu-2' })
  @IsString()
  @Matches(ENGINE_SLUG, { message: 'slug must be 2-63 lowercase letters, digits or hyphens, starting with a letter or digit' })
  slug!: string;

  @ApiPropertyOptional({ description: 'Display name.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiProperty({ description: 'Engine kind.', enum: INFERENCE_ENGINE_TYPES })
  @IsIn(INFERENCE_ENGINE_TYPES as readonly string[])
  engineType!: InferenceEngineType;

  @ApiProperty({ description: 'Capability keys the engine serves.', enum: PROVIDER_SERVICES, isArray: true, example: ['llm'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PROVIDER_SERVICES.length)
  @ArrayUnique()
  @IsIn(PROVIDER_SERVICES as readonly string[], { each: true })
  servedTasks!: ProviderService[];

  @ApiProperty({
    description: 'Artifact formats the engine can load. A registration outside this list is refused.',
    enum: AiModelFormat,
    isArray: true,
  })
  @IsArray()
  @ArrayUnique()
  @IsEnum(AiModelFormat, { each: true })
  acceptedFormats!: AiModelFormat[];

  @ApiProperty({
    description: '`placed` = platform-deployed workload; `external` = an endpoint the platform does not deploy.',
    enum: INFERENCE_ENGINE_MODES,
  })
  @IsIn(INFERENCE_ENGINE_MODES as readonly string[])
  mode!: InferenceEngineMode;

  @ApiPropertyOptional({ type: InferenceEngineHealthProbe })
  @IsOptional()
  @ValidateNested()
  @Type(() => InferenceEngineHealthProbe)
  healthProbe?: InferenceEngineHealthProbe;

  @ApiPropertyOptional({ description: 'Link an EXISTING SYSTEM self-hosted connection instead of creating one.', format: 'uuid' })
  @IsOptional()
  // 'loose': the seeded SYSTEM connection ids are reserved-prefix UUIDs (`87000000-…`, version nibble 0), not RFC ones.
  @IsUUID('loose')
  connectionId?: string;

  @ApiPropertyOptional({
    description: 'The SYSTEM self-hosted connection to create with the engine, in the same transaction.',
    type: RegisterInferenceEngineConnectionRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RegisterInferenceEngineConnectionRequest)
  connection?: RegisterInferenceEngineConnectionRequest;
}

/** `PATCH admin/inference-engines/:id` (If-Match). Slug, type, mode and connection are immutable. */
export class UpdateInferenceEngineRequest {
  @ApiPropertyOptional({ description: 'Display name; `null` clears it.', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string | null;

  @ApiPropertyOptional({ enum: PROVIDER_SERVICES, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(PROVIDER_SERVICES.length)
  @ArrayUnique()
  @IsIn(PROVIDER_SERVICES as readonly string[], { each: true })
  servedTasks?: ProviderService[];

  @ApiPropertyOptional({ enum: AiModelFormat, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(AiModelFormat, { each: true })
  acceptedFormats?: AiModelFormat[];

  @ApiPropertyOptional({ type: InferenceEngineHealthProbe, nullable: true, description: '`null` clears it.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => InferenceEngineHealthProbe)
  healthProbe?: InferenceEngineHealthProbe | null;

  @ApiPropertyOptional({ description: 'Expected `_version` when no If-Match header is sent.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

export class InferenceEngineResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Always the SYSTEM tenant.' }) tenantId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
  @ApiProperty({ enum: INFERENCE_ENGINE_TYPES }) engineType!: string;
  @ApiProperty({ isArray: true, type: String }) servedTasks!: string[];
  @ApiProperty({ enum: AiModelFormat, isArray: true }) acceptedFormats!: AiModelFormat[];
  @ApiProperty({ enum: INFERENCE_ENGINE_MODES }) mode!: string;
  @ApiProperty({ type: InferenceEngineHealthProbe, nullable: true }) healthProbe!: InferenceEngineHealthProbe | null;
  @ApiProperty({ enum: INFERENCE_ENGINE_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String, description: 'ISO timestamp of the last status transition.' }) statusChangedAt!: string | null;
  @ApiProperty({ nullable: true, type: Object, description: '`{ errorClass, httpStatus, consecutiveFailures }` only.' })
  statusDetail!: Record<string, unknown> | null;
  @ApiProperty({ description: 'The SYSTEM self-hosted connection this engine owns.' }) connectionId!: string;
  @ApiProperty({ description: 'Optimistic-concurrency version; send it back as If-Match.' }) version!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}
