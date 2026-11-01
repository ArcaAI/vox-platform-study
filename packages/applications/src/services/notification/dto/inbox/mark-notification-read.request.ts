import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';

/** TASK-1104 AC-3 — `PATCH notifications/:id`. Idempotent: re-marking a row is a 200 with no event. */
export class MarkNotificationReadRequest {
  @ApiProperty({ description: 'The read flag to set.' })
  @IsBoolean()
  read!: boolean;

  @ApiPropertyOptional({ description: 'The clinician whose inbox holds the row. REQUIRED for a service account.' })
  @IsOptional()
  @IsUUID()
  clinicianUserId?: string;
}
