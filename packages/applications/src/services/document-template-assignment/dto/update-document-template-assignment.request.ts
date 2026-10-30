import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

/** TASK-1102 AC-1 — only the slug is editable; the key fields are the row's identity. */
export class UpdateDocumentTemplateAssignmentRequest {
  @ApiProperty({
    description: 'Lineage slug of a SERVABLE document template of the caller tenant (else 400 `DOCUMENT_TEMPLATE_NOT_SERVABLE`).',
    example: 'consultation_note_revisit',
  })
  @IsString()
  @MaxLength(128)
  documentTemplateSlug!: string;
}
