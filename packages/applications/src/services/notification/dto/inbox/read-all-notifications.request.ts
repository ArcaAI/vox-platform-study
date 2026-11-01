import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsISO8601, IsOptional, IsString, Matches } from 'class-validator';
import { INBOX_PLATFORM_ID_PATTERN } from './inbox-id';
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
  @IsString()
  @Matches(INBOX_PLATFORM_ID_PATTERN, { message: 'consultationId must be a 36-character hyphenated hex id' })
  consultationId?: string;

  @ApiPropertyOptional({ description: 'The clinician whose inbox to update. REQUIRED for a service account.' })
  @IsOptional()
  @IsString()
  @Matches(INBOX_PLATFORM_ID_PATTERN, { message: 'clinicianUserId must be a 36-character hyphenated hex id' })
  clinicianUserId?: string;
}
