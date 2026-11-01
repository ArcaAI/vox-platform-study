import { IsEnum, IsInt, IsOptional, Min, ValidateIf } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SummaryTriggerMode } from '@arcaai/domains';

/**
 * TASK-1101 (AC-12) — single-field body of `PATCH admin/departments/:id/summary-trigger`.
 * Deliberately NOT an extension of `UpdateDepartmentRequest`: the narrow route admits writers
 * (agent / workflow authors) who may not edit any other Department field.
 */
export class UpdateDepartmentSummaryTriggerRequest {
  @ApiProperty({
    description: 'Department opinion on the note-generation trigger. `null` clears it (the tenant / SYSTEM value applies).',
    enum: SummaryTriggerMode,
    nullable: true,
    example: SummaryTriggerMode.AUTO_ON_STOP,
  })
  @ValidateIf((_o, value) => value !== null)
  @IsEnum(SummaryTriggerMode)
  summaryTrigger!: SummaryTriggerMode | null;

  /** OCC token. The `If-Match` header (REQUIRED, 428 when missing) is folded over it and wins. */
  @ApiPropertyOptional({
    description:
      'Current version of the row (from the prior GET). The `If-Match` header wins and is the supported carrier; the PATCH fails with 412 if the version drifted.',
    example: 7,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
