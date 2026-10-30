import { IsString, IsOptional, IsInt, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateDepartmentPromptConfigRequest {
  @ApiPropertyOptional({ description: 'Prompt template ID for pre-summary generation' })
  @IsOptional()
  @IsString()
  preSummaryPromptId?: string;

  @ApiPropertyOptional({ description: 'Prompt template ID for new patients' })
  @IsOptional()
  @IsString()
  newPatientPromptId?: string;

  @ApiPropertyOptional({ description: 'Prompt template ID for revisits' })
  @IsOptional()
  @IsString()
  revisitPromptId?: string;

  // Default DNA writing-style prompt template id for the
  // department. Loose string ref (parity with the sibling *PromptId slots).
  //
  // TASK-1102 (OD-10, AC-16 migration 3) — DEPRECATED. Nothing reads it at runtime: a department's
  // writing style is its DnaHouseStyle (`admin/dna-writing-styles/house-styles`). Still accepted
  // and stored for one release, then removed with the column (deprecation register).
  /** @deprecated TASK-1102 — use a DEPARTMENT `DnaHouseStyle`; removed after one release. */
  @ApiPropertyOptional({
    description:
      'DEPRECATED (TASK-1102): never read at runtime. A department writing style is now a department house style (`admin/dna-writing-styles/house-styles`). Accepted for one release, then removed.',
    deprecated: true,
  })
  @IsOptional()
  @IsString()
  dnaWritingStylePromptId?: string;

  /**
   * Optimistic-concurrency token.
   *
   * Required. The client must read the row first, then echo back the
   * `version` it observed. The service issues a Compare-And-Set
   * (`departmentRepository.updateWithVersion`) and fails with
   * `OptimisticConcurrencyException` → HTTP 412 Precondition Failed
   * if `_version` has drifted under the client between read and write.
   */
  @ApiProperty({
    description: 'Current version of the row (from the prior GET). The PATCH fails with 412 if the version drifted.',
    example: 7,
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
