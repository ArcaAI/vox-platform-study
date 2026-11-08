import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { TenantPlan } from '@arcaai/domains';

/** TASK-1166 (D-3) — `PATCH admin/ai-models/:id/availability`. */
export class SetModelAvailabilityRequest {
  @ApiProperty({
    description: 'The plans this built-in model is limited to. Empty = every tenant. Any value outside the plans is 400 `PLAN_NOT_OFFERED`.',
    enum: TenantPlan,
    isArray: true,
    example: ['PRO', 'ENTERPRISE'],
  })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  limitedToPlans!: TenantPlan[];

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
