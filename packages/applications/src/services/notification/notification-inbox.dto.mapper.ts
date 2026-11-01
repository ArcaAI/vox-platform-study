import { NotificationEntity, type NotificationPlaintext } from '@arcaai/domains';
import { NotificationInboxItemResponse } from './dto';

/** Longest patient display name a notification carries (the scribe schema's own `maxLength`). */
export const NOTIFICATION_PATIENT_DISPLAY_NAME_MAX = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `messageContent.patient.displayName`, trimmed and bounded, or `undefined`. */
export function patientDisplayNameOf(messageContent: unknown): string | undefined {
  if (!isRecord(messageContent) || !isRecord(messageContent.patient)) return undefined;
  const name = messageContent.patient.displayName;
  if (typeof name !== 'string') return undefined;
  const trimmed = name.trim().slice(0, NOTIFICATION_PATIENT_DISPLAY_NAME_MAX);
  return trimmed.length > 0 ? trimmed : undefined;
}

/** `metaData.data` — the non-secret structured payload — or `null`. */
export function notificationDataOf(entity: NotificationEntity): Record<string, unknown> | null {
  const meta = entity.metaData;
  return isRecord(meta) && isRecord(meta.data) ? meta.data : null;
}

export class NotificationInboxDtoMapper {
  /** One inbox row. `plaintext` is the decrypted body, or `null` when it could not be read. */
  static toItem(
    entity: NotificationEntity,
    plaintext: Pick<NotificationPlaintext, 'messageText' | 'messageContent'> | null,
  ): NotificationInboxItemResponse {
    const displayName = patientDisplayNameOf(plaintext?.messageContent);
    return {
      id: entity.id,
      category: entity.category,
      type: entity.type,
      title: entity.title,
      ...(plaintext?.messageText ? { message: plaintext.messageText } : {}),
      read: entity.read,
      readAt: entity.readAt ? new Date(entity.readAt).toISOString() : null,
      createdAt: new Date(entity.createdAt).toISOString(),
      data: notificationDataOf(entity),
      ...(displayName ? { patient: { displayName } } : {}),
    };
  }
}
