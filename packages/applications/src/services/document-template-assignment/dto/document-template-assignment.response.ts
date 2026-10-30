import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PipelinePolicyScope } from '@arcaai/domains';

export class DocumentTemplateAssignmentResponse {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: PipelinePolicyScope }) scope!: PipelinePolicyScope;
  @ApiPropertyOptional({ nullable: true }) scopeId?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'DOCTOR rows only; null = the doctor’s general row.' }) departmentId?: string | null;
  @ApiProperty({ description: '`new-visit` | `revisit`, or an empty string for "any visit type".' }) visitTypeKey!: string;
  @ApiProperty() documentTemplateSlug!: string;
  @ApiProperty({ description: 'ISO timestamp' }) createdAt!: string;
  @ApiProperty({ description: 'ISO timestamp' }) updatedAt!: string;
  /** `_version` — echo back via `If-Match: "<version>"` on the next write. */
  @ApiProperty() version!: number;
}
