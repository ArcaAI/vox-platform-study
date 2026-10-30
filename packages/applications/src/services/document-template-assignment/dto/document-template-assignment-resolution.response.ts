import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** TASK-1102 AC-13 — what the `resolve` dry run would pick. Provenance only; no compiled artifacts. */
export class DocumentTemplateAssignmentResolutionResponse {
  @ApiProperty() slug!: string;
  @ApiPropertyOptional({ nullable: true }) name?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'Null when the built-in SOAP floor answered.' }) templateId?: string | null;
  @ApiPropertyOptional({ nullable: true }) versionNumber?: number | null;
  @ApiProperty({ enum: ['explicit', 'doctor', 'department', 'tenant', 'default', 'none'] }) resolvedFrom!: string;
  @ApiProperty({ enum: ['choice', 'binding', 'workflow', 'tenant-default', 'builtin', 'profile'] }) resolvedVia!: string;
  @ApiPropertyOptional({ nullable: true, description: '`""` when an "any visit type" row matched; null for non-row sources.' })
  matchedVisitTypeKey?: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      "The department of the row that matched: set for the doctor's department binding and the department row; null for a doctor's general row, a tenant row or a non-row source.",
  })
  matchedDepartmentId?: string | null;
  @ApiProperty() visitTypeKey!: string;
  @ApiProperty({ description: 'AC-6: conformance would be enforced for this source.' }) enforced!: boolean;
}
