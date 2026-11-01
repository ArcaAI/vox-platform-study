// TASK-1104 AC-12 / OD-4 — the clinician notification INBOX.
//
// Two knobs, both tenant-overridable and resolved tenant → SYSTEM → this code default (rule 00 §2):
//
//  - `notifications.consultationNote.enabled` — whether a consultation's note outcome (NOTE_READY /
//    NOTE_FAILED) writes a notification for the consultation's clinician. Off ⇒ the producer writes
//    nothing; the note itself is unaffected (the producer is best-effort).
//  - `notifications.inbox.retentionDays` — how long an inbox row lives before the daily sweep
//    soft-deletes it (`resourceStatus = DELETED`; hard delete needs an owner decision, rule 02).
import { SettingDescriptor } from '../registry.types';

export const NOTIFICATIONS_CATEGORY = 'Notifications';

export const NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY = 'notifications.consultationNote.enabled';
export const NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY = 'notifications.inbox.retentionDays';

export const NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_DEFAULT = true;
/** OD-4 (owner, 2026-10-31): 90 days. */
export const NOTIFICATIONS_INBOX_RETENTION_DAYS_DEFAULT = 90;
const RETENTION_MIN_DAYS = 1;
const RETENTION_MAX_DAYS = 365;

function retentionProblem(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < RETENTION_MIN_DAYS || value > RETENTION_MAX_DAYS) {
    return `must be a whole number of days from ${RETENTION_MIN_DAYS} to ${RETENTION_MAX_DAYS}`;
  }
  return undefined;
}

/** `open-to-default`: anything that is not a valid window serves the platform code default. */
export function resolveNotificationRetentionDays(value: unknown): number {
  return retentionProblem(value) === undefined ? (value as number) : NOTIFICATIONS_INBOX_RETENTION_DAYS_DEFAULT;
}

/** `open-to-default`: anything that is not a boolean serves the platform code default. */
export function resolveConsultationNoteNotificationsEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_DEFAULT;
}

const common = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  category: NOTIFICATIONS_CATEGORY,
} as const;

export const NOTIFICATION_SETTINGS: SettingDescriptor[] = [
  {
    ...common,
    key: NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY,
    dataType: 'boolean',
    label: 'Notify the clinician when a case note is ready or failed',
    description:
      'Writes a notification to the consultation clinician`s inbox when the case note is ready to review, or could not be ' +
      'generated. Off: no notification is written; the note itself is unaffected. Tenant admins set it for their tenant; the ' +
      'platform value is the default. Default on.',
    default: NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_DEFAULT,
  },
  {
    ...common,
    key: NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY,
    dataType: 'number',
    label: 'Notification inbox retention (days)',
    description:
      'Days a notification stays in a clinician`s inbox. A daily sweep removes older ones (soft delete). Whole days, 1 to 365. ' +
      'Tenant admins set it for their tenant; the platform value is the default. Default 90.',
    default: NOTIFICATIONS_INBOX_RETENTION_DAYS_DEFAULT,
    validate: retentionProblem,
  },
];
