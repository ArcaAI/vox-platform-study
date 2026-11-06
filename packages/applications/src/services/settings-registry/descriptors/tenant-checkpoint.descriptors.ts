// Tenant checkpoint tunables. Tenant-overridable (a tenant admin owns its own
// retention and lock window), fail-open to the defaults below, and BOUNDED so a
// nonsense value is refused at write time. Tuning knobs only — none of these
// gates a privilege check.

import { SettingDescriptor } from '../registry.types';

export const TENANT_CHECKPOINT_RETENTION_DAYS_KEY = 'tenantCheckpoint.retentionDays';
export const TENANT_CHECKPOINT_MAX_RETAINED_KEY = 'tenantCheckpoint.maxRetained';
export const TENANT_CHECKPOINT_MAX_UPLOAD_GB_KEY = 'tenantCheckpoint.maxUploadSizeGb';
export const TENANT_CHECKPOINT_MAX_LOCK_MINUTES_KEY = 'tenantCheckpoint.maxLockMinutes';

export const TENANT_CHECKPOINT_SCHEDULE_ENABLED_KEY = 'tenantCheckpoint.schedule.enabled';
export const TENANT_CHECKPOINT_SCHEDULE_INTERVAL_DAYS_KEY = 'tenantCheckpoint.schedule.intervalDays';
export const TENANT_CHECKPOINT_SCHEDULE_HOUR_UTC_KEY = 'tenantCheckpoint.schedule.hourUtc';
export const TENANT_CHECKPOINT_SCHEDULE_INCLUDES_MEDIA_KEY = 'tenantCheckpoint.schedule.includesMedia';
export const TENANT_CHECKPOINT_SCHEDULE_INCLUDE_TENANT_KEY = 'tenantCheckpoint.schedule.includeTenant';

export const TENANT_CHECKPOINT_DEFAULTS = {
  retentionDays: 30,
  maxRetained: 10,
  maxUploadSizeGb: 50,
  maxLockMinutes: 60,
  // TASK-1162 OD-2, OD-7: on by default, weekly, media included. 01:00 UTC finishes ahead of the
  // 02:30 UTC pgBackRest backup on a small estate.
  scheduleEnabled: true,
  scheduleIntervalDays: 7,
  scheduleHourUtc: 1,
  scheduleIncludesMedia: true,
  scheduleIncludeTenant: true,
} as const;

const MAX_UPLOAD_GB = 500;
const MAX_LOCK_MINUTES = 240;

function wholeNumber(max?: number) {
  return (value: unknown): string | undefined => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      return 'Must be a whole number of at least 1.';
    }
    if (max !== undefined && value > max) return `Must not exceed ${max}.`;
    return undefined;
  };
}

const TENANT_KNOB = {
  tier: 'global-kv',
  dataType: 'number',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  globalOnly: false,
  failMode: 'open-to-default',
  category: 'Checkpoints',
} as const satisfies Partial<SettingDescriptor>;

/** Platform-wide schedule knobs: one run covers every tenant, so a tenant cannot own these. */
const PLATFORM_SCHEDULE_KNOB = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'all',
  globalOnly: true,
  failMode: 'open-to-default',
  category: 'Checkpoints',
} as const satisfies Partial<SettingDescriptor>;

function boolean(value: unknown): string | undefined {
  return typeof value === 'boolean' ? undefined : 'Must be true or false.';
}

function hourOfDay(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23 ? undefined : 'Must be a whole hour from 0 to 23.';
}

export const TENANT_CHECKPOINT_SETTINGS: SettingDescriptor[] = [
  {
    ...PLATFORM_SCHEDULE_KNOB,
    dataType: 'boolean',
    key: TENANT_CHECKPOINT_SCHEDULE_ENABLED_KEY,
    label: 'Scheduled checkpoints',
    description: 'Create a checkpoint of every tenant on a schedule. Off stops all scheduled runs.',
    default: TENANT_CHECKPOINT_DEFAULTS.scheduleEnabled,
    validate: boolean,
  },
  {
    ...PLATFORM_SCHEDULE_KNOB,
    dataType: 'number',
    key: TENANT_CHECKPOINT_SCHEDULE_INTERVAL_DAYS_KEY,
    label: 'Days between scheduled checkpoints',
    description: 'How many days pass between scheduled runs. 7 is weekly.',
    default: TENANT_CHECKPOINT_DEFAULTS.scheduleIntervalDays,
    validate: wholeNumber(),
  },
  {
    ...PLATFORM_SCHEDULE_KNOB,
    dataType: 'number',
    key: TENANT_CHECKPOINT_SCHEDULE_HOUR_UTC_KEY,
    label: 'Scheduled checkpoint hour (UTC)',
    description: 'The hour of the day, in UTC, a due run starts. A run does not start at any other hour.',
    default: TENANT_CHECKPOINT_DEFAULTS.scheduleHourUtc,
    validate: hourOfDay,
  },
  {
    ...PLATFORM_SCHEDULE_KNOB,
    dataType: 'boolean',
    key: TENANT_CHECKPOINT_SCHEDULE_INCLUDES_MEDIA_KEY,
    label: 'Include media in scheduled checkpoints',
    description: 'Capture audio and documents as well as database rows. This takes more time and storage.',
    default: TENANT_CHECKPOINT_DEFAULTS.scheduleIncludesMedia,
    validate: boolean,
  },
  {
    ...TENANT_KNOB,
    dataType: 'boolean',
    key: TENANT_CHECKPOINT_SCHEDULE_INCLUDE_TENANT_KEY,
    label: 'Include this tenant in scheduled checkpoints',
    description: 'Off leaves this tenant out of scheduled runs. Runs a platform administrator starts by hand still include it.',
    default: TENANT_CHECKPOINT_DEFAULTS.scheduleIncludeTenant,
    validate: boolean,
  },
  {
    ...TENANT_KNOB,
    key: TENANT_CHECKPOINT_RETENTION_DAYS_KEY,
    label: 'Checkpoint retention (days)',
    description: 'How many days a tenant checkpoint is kept before it expires and its archive is deleted.',
    default: TENANT_CHECKPOINT_DEFAULTS.retentionDays,
    validate: wholeNumber(),
  },
  {
    ...TENANT_KNOB,
    key: TENANT_CHECKPOINT_MAX_RETAINED_KEY,
    label: 'Checkpoints retained per tenant',
    description:
      'How many READY checkpoints retention keeps per tenant: the newest this many are kept and older ones are deleted by the retention sweep (the newest is never auto-deleted). Creating a checkpoint is not refused when a tenant is at the limit.',
    default: TENANT_CHECKPOINT_DEFAULTS.maxRetained,
    validate: wholeNumber(),
  },
  {
    ...TENANT_KNOB,
    key: TENANT_CHECKPOINT_MAX_UPLOAD_GB_KEY,
    label: 'Checkpoint upload size limit (GB)',
    description: 'The largest checkpoint archive that may be uploaded for import, in gigabytes (up to 500).',
    default: TENANT_CHECKPOINT_DEFAULTS.maxUploadSizeGb,
    validate: wholeNumber(MAX_UPLOAD_GB),
  },
  {
    ...TENANT_KNOB,
    key: TENANT_CHECKPOINT_MAX_LOCK_MINUTES_KEY,
    label: 'Restore lock limit (minutes)',
    description: 'The longest a tenant stays locked while a restore runs, in minutes (up to 240).',
    default: TENANT_CHECKPOINT_DEFAULTS.maxLockMinutes,
    validate: wholeNumber(MAX_LOCK_MINUTES),
  },
];
