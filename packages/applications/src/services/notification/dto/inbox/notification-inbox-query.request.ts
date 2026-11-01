import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsISO8601, IsOptional, IsString, Max, Min, Matches } from 'class-validator';
import { INBOX_PLATFORM_ID_PATTERN } from './inbox-id';
import { NotificationCategory, NOTIFICATION_INBOX_MAX_LIMIT } from '@arcaai/domains';

const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' || value === true ? true : value === 'false' || value === false ? false : value;

/** TASK-1104 AC-1 — `GET notifications`. Newest first, keyset-paged. */
export class NotificationInboxQueryRequest {
  @ApiPropertyOptional({ description: 'The clinician whose inbox to read. REQUIRED for a service account; a human may name only themselves.' })
  @IsOptional()
  @IsString()
  @Matches(INBOX_PLATFORM_ID_PATTERN, { message: 'clinicianUserId must be a 36-character hyphenated hex id' })
  clinicianUserId?: string;

  @ApiPropertyOptional({ description: 'Only read (`true`) or unread (`false`) notifications.', type: Boolean })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  read?: boolean;

  @ApiPropertyOptional({ description: 'Only this category.', enum: NotificationCategory })
  @IsOptional()
  @IsEnum(NotificationCategory)
  category?: NotificationCategory;

  @ApiPropertyOptional({ description: 'Only notifications about this consultation.' })
  @IsOptional()
  @IsString()
  @Matches(INBOX_PLATFORM_ID_PATTERN, { message: 'consultationId must be a 36-character hyphenated hex id' })
  consultationId?: string;

  @ApiPropertyOptional({
    description: 'Only notifications created at or after this instant (ISO-8601). A reconnecting client passes its last-seen `createdAt`.',
  })
  @IsOptional()
  @IsISO8601()
  since?: string;

  @ApiPropertyOptional({ description: 'The opaque `nextCursor` of the previous page.' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: `Page size, 1 to ${NOTIFICATION_INBOX_MAX_LIMIT}. Default 20.`, type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NOTIFICATION_INBOX_MAX_LIMIT)
  limit?: number;
}
