import { IsString, IsOptional, IsObject, IsArray, ArrayMaxSize } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class GeneratePreSummaryRequest {
  @ApiPropertyOptional({
    deprecated: true,
    description:
      'DEPRECATED (TASK-1102) — ignored. The writing style is chosen by the tier chain (doctor, department, tenant, default); see GET consultations/:id/writing-style.',
  })
  @IsOptional()
  @IsString()
  dnaStyleId?: string;

  @ApiPropertyOptional({ description: 'Specific case note IDs to use (if not provided, uses all case notes)' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  caseNoteIds?: string[];

  @ApiPropertyOptional({
    description:
      'Previous consultations (same patient, at most 5) whose notes feed THIS pre-summary. Omit to use the visits named when the consultation was opened; send [] to use no previous visit.',
    type: [String],
    maxItems: 5,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  previousConsultationIds?: string[];

  @ApiPropertyOptional({
    description:
      'Additional options for pre-summarization. Engine-selecting keys (`provider`, `textProvider`, `model`, `textModel`) are ignored — the model is the tenant`s TEXT_GENERATION agent.',
  })
  @IsOptional()
  @IsObject()
  options?: Record<string, unknown>;

  /** Idempotency-Key for safe POST retries / double-clicks. */
  @ApiPropertyOptional({ description: 'Idempotency key (UUID) — duplicate POSTs return the prior jobId.' })
  @IsOptional()
  @IsString()
  idempotencyKey?: string;
}
