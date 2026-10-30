import { ArrayMaxSize, IsString, IsOptional, IsBoolean, IsObject, IsArray, Matches, ValidateIf } from 'class-validator';
import { DOCUMENT_TEMPLATE_SLUG_PATTERN } from '@arcaai/domains';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class GenerateSummaryRequest {
  @ApiPropertyOptional({ description: 'Transcription text (if not provided, uses existing transcriptions)' })
  @IsOptional()
  @IsString()
  transcription?: string;

  @ApiPropertyOptional({
    description:
      'Deprecated (TASK-1102 AC-9): accepted and ignored. The writing-style profile is chosen by tier (doctor, department house style, hospital style); `GET consultations/:id/writing-style` reports which.',
    deprecated: true,
  })
  @IsOptional()
  @IsString()
  dnaStyleId?: string;

  @ApiPropertyOptional({
    description: 'Deprecated (TASK-1102 AC-7): accepted and ignored. Use `documentTemplateSlug`.',
    deprecated: true,
  })
  @IsOptional()
  @IsString()
  template?: string;

  /**
   * TASK-1102 AC-7 (OD-5) — the explicit, STICKY document-template choice. String sets, `null`
   * clears, absent leaves it. Locked while the consultation is approved (409); with
   * `sectionKeys`, a template other than the note's own is 409
   * `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE`.
   */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "Explicit document template for this consultation, kept for every later write (sticky). `null` clears an earlier choice; omit to leave it. Must be one of `GET consultations/:id/document-templates/selectable` (400 `TEMPLATE_NOT_SELECTABLE`). Refused while the consultation is approved (409 `CONSULTATION_APPROVED`). With `sectionKeys`, naming a template other than the note's own is 409 `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE`.",
    example: 'surg_soap_new_visit',
  })
  @ValidateIf((_object, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(DOCUMENT_TEMPLATE_SLUG_PATTERN, { message: 'documentTemplateSlug must be 2-48 lowercase alphanumerics or _' })
  documentTemplateSlug?: string | null;

  @ApiPropertyOptional({ description: 'Include Named Entity Recognition' })
  @IsOptional()
  @IsBoolean()
  includeNER?: boolean;

  @ApiPropertyOptional({ description: 'Specific context item IDs to use for summarization' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  contextItemIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Regenerate only these sections of the written note (section keys from the note); the rest is carried over into the new version. Omit for the whole note. A note waiting for review is superseded and returns to review.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  sectionKeys?: string[];

  @ApiPropertyOptional({ description: 'Additional options for summarization' })
  @IsOptional()
  @IsObject()
  options?: Record<string, unknown>;

  /**
   * Idempotency-Key for safe POST retries / double-clicks.
   * When supplied, the backend Redis-dedupes by `(tenantId, userId, key)`
   * and returns the prior `jobId` on collision (HTTP 200).
   */
  @ApiPropertyOptional({ description: 'Idempotency key (UUID) — duplicate POSTs return the prior jobId.' })
  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}
