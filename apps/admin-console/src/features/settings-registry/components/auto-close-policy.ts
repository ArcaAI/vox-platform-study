/**
 * `consultation.autoClose` — the console's view of the tenant auto-close policy.
 *
 * The gateway descriptor (`consultation-lifecycle.descriptors.ts`) is the authority and validates
 * every write; these rules mirror it so the editor can say what is wrong next to the field and keep
 * Save disabled, instead of waiting for a 400. The editor speaks HOURS; the stored value is minutes.
 */

export const AUTO_CLOSE_SETTING_KEY = 'consultation.autoClose';
export const APPOINTMENT_DAY_TIME_ZONE_SETTING_KEY = 'consultation.appointmentDay.timeZone';

export type AutoCloseMode = 'idle' | 'daily';

export interface AutoClosePolicy {
  mode: AutoCloseMode;
  /** Whole minutes, 15 to 10080; `null` while the hours field holds something unusable. */
  idleMinutes: number | null;
  /** "HH:mm" in the tenant's consultation-day time zone; required in daily mode. */
  dailyAt: string | null;
}

/** The platform code default: idle after 12 hours. */
export const AUTO_CLOSE_DEFAULT: AutoClosePolicy = { mode: 'idle', idleMinutes: 720, dailyAt: null };

export const AUTO_CLOSE_MIN_IDLE_MINUTES = 15;
export const AUTO_CLOSE_MAX_IDLE_MINUTES = 10_080;

const DAILY_AT = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The policy in a draft, or the platform default when the draft is empty or unreadable. */
export function readAutoClosePolicy(draft: string): AutoClosePolicy {
  let value: unknown;
  try {
    value = draft.trim() === '' ? undefined : JSON.parse(draft);
  } catch {
    value = undefined;
  }
  if (!isPlainObject(value) || (value.mode !== 'idle' && value.mode !== 'daily')) return { ...AUTO_CLOSE_DEFAULT };
  return {
    mode: value.mode,
    idleMinutes: typeof value.idleMinutes === 'number' && Number.isFinite(value.idleMinutes) ? value.idleMinutes : null,
    dailyAt: typeof value.dailyAt === 'string' && value.dailyAt !== '' ? value.dailyAt : null,
  };
}

export function writeAutoClosePolicy(policy: AutoClosePolicy): string {
  return JSON.stringify({ mode: policy.mode, idleMinutes: policy.idleMinutes, dailyAt: policy.dailyAt }, null, 2);
}

/** Minutes for an hours entry, or `null` when it is not a number. */
export function minutesFromHours(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const hours = Number(trimmed);
  return Number.isFinite(hours) ? Math.round(hours * 60) : null;
}

/** Hours for display: whole hours plainly, fractions to two decimals at most. */
export function hoursFromMinutes(minutes: number | null): string {
  if (minutes === null) return '';
  return String(Math.round((minutes / 60) * 100) / 100);
}

export const IDLE_HOURS_PROBLEM = 'Enter a number of hours from 0.25 to 168 hours (7 days).';
export const DAILY_AT_PROBLEM = 'Choose the time of day to close at.';

/** Why `value` is not a usable policy, or `undefined` when it is one. */
export function autoClosePolicyProblem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'The policy is not readable.';
  if (value.mode !== 'idle' && value.mode !== 'daily') return 'Choose when consultations close.';
  const minutes = value.idleMinutes;
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < AUTO_CLOSE_MIN_IDLE_MINUTES || minutes > AUTO_CLOSE_MAX_IDLE_MINUTES) {
    return IDLE_HOURS_PROBLEM;
  }
  if (value.mode === 'daily' && (typeof value.dailyAt !== 'string' || !DAILY_AT.test(value.dailyAt))) return DAILY_AT_PROBLEM;
  return undefined;
}
