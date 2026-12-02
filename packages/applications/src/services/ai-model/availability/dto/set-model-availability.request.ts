import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';
import { TenantPlan } from '@arcaai/domains';

/** The most tenants one publish list may name. */
export const PUBLISH_LIST_MAX_TENANTS = 1000;

/**
 * TASK-1188 C-3 — the tenants a SYSTEM row is published to. Empty = every tenant. The SYSTEM tenant is
 * 400 `TENANT_NOT_PUBLISHABLE`; an id that is no tenant is 400 `TENANT_NOT_FOUND`.
 */
const LIMITED_TO_TENANTS_DOC = {
  description:
    'The tenants this row is published to. Empty = every tenant; a tenant outside a non-empty list never sees the model in its catalogue ' +
    'or pickers and is never served it at any inference tier (`NOT_PUBLISHED`). Omitted = unchanged. SYSTEM is 400 ' +
    '`TENANT_NOT_PUBLISHABLE`; an unknown id is 400 `TENANT_NOT_FOUND`.',
  isArray: true,
  type: String,
  example: ['11111111-1111-1111-1111-111111111111'],
} as const;

/** TASK-1166 (D-3) — `PATCH admin/ai-models/:id/availability`. TASK-1188 C-3 — plus `limitedToTenants`. */
export class SetModelAvailabilityRequest {
  @ApiPropertyOptional({
    description:
      'The plans this built-in model is limited to. Empty = every plan. Omitted = unchanged. Any value outside the plans is 400 `PLAN_NOT_OFFERED`.',
    enum: TenantPlan,
    isArray: true,
    example: ['PRO', 'ENTERPRISE'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  limitedToPlans?: TenantPlan[];

  @ApiPropertyOptional(LIMITED_TO_TENANTS_DOC)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PUBLISH_LIST_MAX_TENANTS)
  @IsUUID('all', { each: true })
  limitedToTenants?: string[];

  @ApiPropertyOptional({ description: 'Return the impact (tenants and agents that lose the model) without writing.', default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'The row version the client read. The `If-Match` header overrides it.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** TASK-1188 C-3 — `PATCH admin/ai-models/connections/:connectionId/availability` (a SYSTEM connection). */
export class SetConnectionAvailabilityRequest {
  @ApiProperty(LIMITED_TO_TENANTS_DOC)
  @IsArray()
  @ArrayMaxSize(PUBLISH_LIST_MAX_TENANTS)
  @IsUUID('all', { each: true })
  limitedToTenants!: string[];

  @ApiPropertyOptional({ description: 'Return the impact (tenants, agents and workflows that lose the models) without writing.', default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'The row version the client read. The `If-Match` header overrides it.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
