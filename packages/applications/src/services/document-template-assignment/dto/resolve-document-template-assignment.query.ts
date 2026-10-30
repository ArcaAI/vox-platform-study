import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** TASK-1102 AC-13 — inputs of the `resolve` dry run. Nothing is written. */
export class ResolveDocumentTemplateAssignmentQuery {
  @ApiPropertyOptional({ description: 'The doctor to resolve for; must be a user of the caller tenant.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  doctorId?: string;

  @ApiPropertyOptional({ description: 'The effective department; must be a department of the caller tenant.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Visit-type catalogue key (`new-visit` | `revisit`); omitted = "any".' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  visitTypeKey?: string;
}
