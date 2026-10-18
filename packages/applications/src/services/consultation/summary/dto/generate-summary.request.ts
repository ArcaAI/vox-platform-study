import { ArrayMaxSize, IsString, IsOptional, IsBoolean, IsObject, IsArray } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class GenerateSummaryRequest {
  @ApiPropertyOptional({ description: 'Transcription text (if not provided, uses existing transcriptions)' })
  @IsOptional()
  @IsString()
  transcription?: string;

  @ApiPropertyOptional({ description: 'DNA Style ID for summarization' })
  @IsOptional()
  @IsString()
  dnaStyleId?: string;

  @ApiPropertyOptional({ description: 'Template to use for summarization' })
  @IsOptional()
  @IsString()
  template?: string;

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
