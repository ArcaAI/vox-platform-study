import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min, ValidateNested } from 'class-validator';
import { AiRoutingPolicyResponse } from './ai-routing-policy.response';

/** TASK-1166 OD-5 — the two tiers a task default lives on. */
export const TASK_DEFAULT_TIERS = ['tenant', 'system'] as const;
export type TaskDefaultTier = (typeof TASK_DEFAULT_TIERS)[number];

/** One model of an ordered task default. Position in the array is the serving order. */
export class TaskDefaultCandidateRequest {
  @ApiProperty({ description: 'AiModel id (the tenant catalogue or the platform catalogue).' })
  @IsString()
  @IsNotEmpty()
  modelId!: string;

  @ApiPropertyOptional({
    description: "The tenant's own provider connection to serve it through. Omit to reach the provider through the tenant → platform cascade.",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  providerConnectionId?: string | null;

  @ApiPropertyOptional({ description: 'Label stored on the routing row, e.g. "model · provider".', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string;
}

/**
 * TASK-1166 — `PUT admin/routing-policies/tasks/:taskKey/defaults`: replace one tier's ordered
 * defaults in ONE transaction. The first candidate becomes the elected default.
 */
export class ReplaceTaskDefaultsRequest {
  @ApiProperty({
    enum: TASK_DEFAULT_TIERS,
    description: '`system` writes the platform default (platform admins only); `tenant` writes the target tenant.',
  })
  @IsIn(TASK_DEFAULT_TIERS as unknown as string[])
  tier!: TaskDefaultTier;

  @ApiProperty({ type: [TaskDefaultCandidateRequest], minItems: 1, maxItems: 3, description: 'Primary first, then up to two fallbacks.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => TaskDefaultCandidateRequest)
  candidates!: TaskDefaultCandidateRequest[];

  @ApiPropertyOptional({ description: 'The tier version read from the GET. The `If-Match` header overrides it.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** One tier's ordered defaults for one task, with the OCC token for the replace. */
export class TaskDefaultsResponse {
  @ApiProperty() tenantId!: string;
  @ApiProperty() taskKey!: string;
  @ApiProperty({ enum: TASK_DEFAULT_TIERS }) tier!: TaskDefaultTier;

  @ApiProperty({
    description:
      'The tier version: 1 + the sum of `_version` over every row of (tenant, taskKey), deleted rows included. Every write to any of them raises it, so it is the `If-Match` token for the replace.',
  })
  version!: number;

  @ApiProperty({ type: [AiRoutingPolicyResponse], description: 'The live rows, in serving order (elected default first).' })
  candidates!: AiRoutingPolicyResponse[];
}

/** One platform default as a tenant may see it: names only, never a connection id, URL or key. */
export class PlatformTaskDefaultModel {
  @ApiProperty({ description: '0 = primary.' }) position!: number;
  @ApiProperty() modelId!: string;
  @ApiProperty() modelSlug!: string;
  @ApiProperty() modelName!: string;
  @ApiProperty({ nullable: true, description: 'Provider type, e.g. `azure`.' }) provider!: string | null;
  @ApiProperty({ nullable: true, description: "Display name of the provider: the row's connection, else the model's own connection, else the provider's SYSTEM connection; 'HOPE' for a model HOPE runs in-process; the provider id only when none exists." }) providerName!: string | null;
}

export class PlatformTaskDefaultsResponse {
  @ApiProperty() taskKey!: string;
  @ApiProperty({ type: [PlatformTaskDefaultModel] }) models!: PlatformTaskDefaultModel[];
}

export class TaskDefaultOverrideCountResponse {
  @ApiProperty() taskKey!: string;
  @ApiProperty({ description: 'Customer tenants with at least one live default of their own for this task.' }) tenantCount!: number;
  @ApiProperty({ type: [String] }) tenantIds!: string[];
}

export class PlatformDefaultsOffTenant {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class PlatformDefaultsOffResponse {
  @ApiProperty() taskKey!: string;
  @ApiProperty({ description: 'Customer tenants whose effective "follow platform defaults" is off for this task.' }) count!: number;
  @ApiProperty({ type: [PlatformDefaultsOffTenant] }) tenants!: PlatformDefaultsOffTenant[];
}
