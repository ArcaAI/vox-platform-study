// TASK-1153 — how long stored session audio is kept. A platform admin writes the default, and a
// tenant admin may set their own value in either direction, so this key is not in
// `TENANT_OVERRIDE_CLAMPS`. The sweep is `RecordingRetentionService`.

import { SettingDescriptor } from '../registry.types';

export const RECORDINGS_RETENTION_DAYS_KEY = 'recordings.retentionDays';

/** `keep` means no expiry. The floor stops a typo deleting a month of audio overnight. */
export const RECORDINGS_RETENTION_BOUNDS = { keep: 0, minDays: 30, maxDays: 3650 } as const;

export function isRecordingRetentionWindow(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return false;
  return value === RECORDINGS_RETENTION_BOUNDS.keep || (value >= RECORDINGS_RETENTION_BOUNDS.minDays && value <= RECORDINGS_RETENTION_BOUNDS.maxDays);
}

export const RECORDINGS_SETTINGS: SettingDescriptor[] = [
  {
    key: RECORDINGS_RETENTION_DAYS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    globalOnly: false,
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: 'Data retention',
    label: 'Recording retention (days)',
    description:
      'How many days stored session audio is kept after its consultation was last active. 0 keeps it with no expiry. ' +
      'A tenant value replaces the platform default for that tenant. Past the window the daily sweep permanently deletes the audio and its stored transcript file; ' +
      'the consultation, its transcript and its notes stay, and the recording answers 410.',
    default: RECORDINGS_RETENTION_BOUNDS.keep,
    validate: (value: unknown) => {
      if (!isRecordingRetentionWindow(value)) {
        return `Must be 0, or a whole number from ${RECORDINGS_RETENTION_BOUNDS.minDays} to ${RECORDINGS_RETENTION_BOUNDS.maxDays}.`;
      }
      return undefined;
    },
  },
];
