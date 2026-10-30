import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PipelinePolicyScope } from '@arcaai/domains';

/** TASK-1102 (AC-8, AC-13) — author a department or tenant ("hospital") house style. Created inactive. */
export class CreateDnaHouseStyleRequest {
  @ApiProperty({
    enum: [PipelinePolicyScope.DEPARTMENT, PipelinePolicyScope.TENANT],
    description: 'Owner tier: DEPARTMENT (requires departmentId) or TENANT (the hospital style). DOCTOR is refused.',
  })
  @IsEnum(PipelinePolicyScope)
  scope!: PipelinePolicyScope;

  @ApiPropertyOptional({ description: 'The owning department. Required for DEPARTMENT scope, refused for TENANT.', format: 'uuid' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  departmentId?: string;

  @ApiProperty({ description: 'Display name, e.g. "Surgery house style".', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @ApiPropertyOptional({ description: 'Writing-style text injected into generation. Encrypted at rest; never returned unless `?include=content`.' })
  @IsOptional()
  @IsString()
  styleText?: string;

  @ApiPropertyOptional({
    description:
      'Structured redaction/rewrite rule set ({ rules: [{ id, type, match, pattern, replacement?, note? }] }). Validated on write; encrypted at rest.',
  })
  @IsOptional()
  @IsObject()
  redactionRules?: Record<string, unknown>;
}
