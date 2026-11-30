import { ApiProperty } from '@nestjs/swagger';

/** TASK-1188 G1 — what one Alertmanager delivery did. */
export class PlatformAlertIngestResponse {
  @ApiProperty({ description: 'Alerts in the payload' })
  received!: number;

  @ApiProperty({ description: 'Inbox items created (one per platform admin per new firing episode)' })
  created!: number;

  @ApiProperty({ description: 'Inbox items marked resolved' })
  resolved!: number;

  @ApiProperty({ description: 'Alerts that create nothing: `info` / unknown severity, or no fingerprint' })
  ignored!: number;
}
