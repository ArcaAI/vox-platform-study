import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

/** The values of the `consultation.summaryTrigger` registry key (mirrors its descriptor). */
export const SUMMARY_TRIGGER_MODES = ['manual', 'auto_on_stop'] as const;
export type SummaryTriggerSettingMode = (typeof SUMMARY_TRIGGER_MODES)[number];

/**
 * Body for `PUT admin/settings/summary-trigger` (TASK-1101 AC-12).
 *
 * Deliberately has NO `key` and NO `scope`: the route writes one constant key at tenant scope, so
 * neither another setting nor the platform row is reachable (`forbidNonWhitelisted` -> 400).
 */
export class PutSummaryTriggerSettingRequest {
  @ApiProperty({ enum: SUMMARY_TRIGGER_MODES, example: 'auto_on_stop' })
  @IsIn(SUMMARY_TRIGGER_MODES)
  mode!: SummaryTriggerSettingMode;

  @ApiPropertyOptional({ description: 'Version from the prior GET (the `If-Match` header wins). Required once a tenant row exists.', example: 3 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** Response of `GET`/`PUT admin/settings/summary-trigger`. `version` renders as the `ETag`. */
export class SummaryTriggerSettingResponse {
  @ApiProperty({ enum: SUMMARY_TRIGGER_MODES })
  mode!: SummaryTriggerSettingMode;

  @ApiProperty({ description: 'Which tier supplied the value.', example: 'system' })
  source!: string;

  @ApiProperty({ description: 'Version of the TENANT row (0 = none yet). Echo as `If-Match` on the next write.', example: 0 })
  version!: number;
}

/** Response of `DELETE admin/settings/summary-trigger`. */
export class ResetSummaryTriggerSettingResponse {
  @ApiProperty({ description: 'False when the tenant had no override.', example: true })
  removed!: boolean;
}
