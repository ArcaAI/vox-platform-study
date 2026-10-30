import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { PipelinePolicyScope } from '@arcaai/domains';

/**
 * TASK-1102 AC-1 — create one document-template assignment.
 *
 * The key `(scope, scopeId, departmentId, visitTypeKey)` is the row's IDENTITY; only the slug is
 * editable afterwards (`PATCH`). The shape rules (TENANT carries no `scopeId`/`departmentId`,
 * `departmentId` is DOCTOR-only) are enforced in the service, where they can answer 400/404.
 */
export class CreateDocumentTemplateAssignmentRequest {
  @ApiProperty({ description: 'Tier of the assignment.', enum: PipelinePolicyScope, example: PipelinePolicyScope.DEPARTMENT })
  @IsEnum(PipelinePolicyScope)
  scope!: PipelinePolicyScope;

  @ApiPropertyOptional({
    description: 'DEPARTMENT: the department id. DOCTOR: the user id. TENANT: omit (or null).',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  scopeId?: string | null;

  @ApiPropertyOptional({
    description: 'DOCTOR rows only: one of the doctor’s own departments. Null / omitted = the doctor’s general row.',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  departmentId?: string | null;

  @ApiPropertyOptional({
    description: 'Visit-type catalogue key (`new-visit` | `revisit`), or empty / omitted for "any visit type".',
    example: 'new-visit',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  visitTypeKey?: string;

  @ApiProperty({
    description: 'Lineage slug of a SERVABLE document template of the caller tenant (else 400 `DOCUMENT_TEMPLATE_NOT_SERVABLE`).',
    example: 'consultation_note_new_visit',
  })
  @IsString()
  @MaxLength(128)
  documentTemplateSlug!: string;
}
