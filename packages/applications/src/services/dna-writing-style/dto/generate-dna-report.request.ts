import { IsString, IsOptional, IsArray, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class GenerateDnaReportRequest {
  @ApiPropertyOptional({ description: 'Text samples for analysis (if not provided, gathered from ContextItems)', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  textSamples?: string[];

  @ApiPropertyOptional({ description: 'Prompt template ID for DNA generation' })
  @IsOptional()
  @IsUUID()
  promptTemplateId?: string;

  @ApiPropertyOptional({ description: 'Edited summary text to use as input for DNA analysis' })
  @IsOptional()
  @IsString()
  editedSummary?: string;

  // IDs of historical source items the doctor selected to seed a
  // fresh generation (generate-from-history). Persisted for explainability.
  @ApiPropertyOptional({ description: 'Source item IDs selected from history to seed this generation', type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sourceIds?: string[];

  // TASK-1102 (OD-8, OD-9) — which of the doctor's profiles this generation refreshes. Omitted =
  // the doctor's GENERAL profile (every department without a profile of its own).
  @ApiPropertyOptional({
    description:
      "TASK-1102 — build the doctor's profile for this department (one of the doctor's departments, else 400 DEPARTMENT_NOT_ASSIGNED). Omit for the general profile.",
    format: 'uuid',
  })
  @IsOptional()
  @IsString()
  departmentId?: string;
}
