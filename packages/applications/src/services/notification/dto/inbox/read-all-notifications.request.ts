import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsOptional, IsUUID } from 'class-validator';
import { NotificationCategory } from '@arcaai/domains';

/** TASK-1104 AC-4 — `POST notifications/read-all`. */
export class ReadAllNotificationsRequest {
  @ApiPropertyOptional({ description: 'Only notifications created at or before this instant (ISO-8601).' })
  @IsOptional()
  @IsISO8601()
  before?: string;

  @ApiPropertyOptional({ description: 'Only this category.', enum: NotificationCategory })
  @IsOptional()
  @IsEnum(NotificationCategory)
  category?: NotificationCategory;

  @ApiPropertyOptional({ description: 'Only notifications about this consultation.' })
  @IsOptional()
  @IsUUID()
  consultationId?: string;

  @ApiPropertyOptional({ description: 'The clinician whose inbox to update. REQUIRED for a service account.' })
  @IsOptional()
  @IsUUID()
  clinicianUserId?: string;
}
