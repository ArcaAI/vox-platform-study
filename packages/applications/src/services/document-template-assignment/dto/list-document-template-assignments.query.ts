import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { PipelinePolicyScope } from '@arcaai/domains';

/** TASK-1102 AC-13 — filters for `GET admin/document-template-assignments`. All optional, AND-ed. */
export class ListDocumentTemplateAssignmentsQuery {
  @ApiPropertyOptional({ enum: PipelinePolicyScope })
  @IsOptional()
  @IsEnum(PipelinePolicyScope)
  scope?: PipelinePolicyScope;

  @ApiPropertyOptional({ description: 'Department id (DEPARTMENT rows) or user id (DOCTOR rows).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scopeId?: string;

  @ApiPropertyOptional({ description: 'DOCTOR rows bound to this department.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Visit-type key; an empty string selects the "any visit type" rows.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  visitTypeKey?: string;
}
