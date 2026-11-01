import { IsEnum, IsInt, Min, ValidateIf } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SummaryTriggerMode } from '@arcaai/domains';

/**
 * TASK-1101 (AC-12) — single-field body of `PATCH admin/departments/:id/summary-trigger`.
 * Deliberately NOT an extension of `UpdateDepartmentRequest`: the narrow route admits writers
 * (agent / workflow authors) who may not edit any other Department field.
 */
export class UpdateDepartmentSummaryTriggerRequest {
  @ApiProperty({
    description: "Department opinion on the note-generation trigger. `null` clears it (the tenant / SYSTEM value applies).",
    enum: SummaryTriggerMode,
    nullable: true,
    example: SummaryTriggerMode.AUTO_ON_STOP,
  })
  @ValidateIf((_o, value) => value !== null)
  @IsEnum(SummaryTriggerMode)
  summaryTrigger!: SummaryTriggerMode | null;

  /** OCC token (a `@RequiresIfMatch()` route folds the `If-Match` header over it). */
  @ApiProperty({
    description: 'Current version of the row (from the prior GET). The PATCH fails with 412 if the version drifted.',
    example: 7,
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
