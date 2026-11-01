import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NotificationCategory, NotificationType } from '@arcaai/domains';

/** The optional patient display name (OD-2 revised), decrypted from the notification body. */
export class NotificationPatientResponse {
  @ApiProperty({ description: "The patient's display name as the client submitted it in the consultation context." })
  displayName!: string;
}

/** One inbox row. `title` and `message` are fixed catalogue copy; `data` carries ids only. */
export class NotificationInboxItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: NotificationCategory }) category!: NotificationCategory;
  @ApiProperty({ enum: NotificationType }) type!: NotificationType;
  @ApiProperty({ description: 'Fixed product copy for the category (no PHI).' }) title!: string;
  @ApiPropertyOptional({ description: 'Fixed body copy (no PHI).' }) message?: string;
  @ApiProperty() read!: boolean;
  @ApiProperty({ type: String, nullable: true, description: 'ISO-8601; null while unread.' }) readAt!: string | null;
  @ApiProperty({ description: 'ISO-8601.' }) createdAt!: string;
  @ApiProperty({
    type: Object,
    nullable: true,
    description:
      'Structured payload, ids only: `{ consultationId, encounterSeq, patientId, lifecycleVersion, processingReason }` for a note notification.',
  })
  data!: Record<string, unknown> | null;
  @ApiPropertyOptional({ type: NotificationPatientResponse, description: 'Present only when the client submitted a patient display name.' })
  patient?: NotificationPatientResponse;
}

export class NotificationInboxPageResponse {
  @ApiProperty({ type: [NotificationInboxItemResponse] }) data!: NotificationInboxItemResponse[];
  @ApiProperty({ type: String, nullable: true, description: 'Pass as `cursor` for the next page; null when there is none.' }) nextCursor!:
    string | null;
  @ApiProperty() hasMore!: boolean;
}

export class NotificationUnreadCountResponse {
  @ApiProperty({ description: 'Unread, non-deleted notifications in the inbox.' }) unread!: number;
}

export class NotificationReadAllResponse {
  @ApiProperty({ description: 'Notifications flipped to read.' }) updated!: number;
}
