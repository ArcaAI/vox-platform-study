import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * TASK-1182 Phase C (P-21) — whether the approval or activation handed a version cascade to the
 * queue. `queued: false` means the write committed but the cascade did not start; the stale-move
 * report (`task-1182-prompt-policy-report.ts`) finds what it would have moved.
 */
export class VersionCascadeOutcomeResponse {
  @ApiProperty({ description: 'Whether the version cascade was queued.' })
  queued: boolean;

  @ApiPropertyOptional({ description: 'The queued job id (the trigger key), when queued.' })
  jobId?: string;
}
