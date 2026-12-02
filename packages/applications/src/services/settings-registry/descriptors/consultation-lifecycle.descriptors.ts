// The consultation lifecycle settings: when an untouched consultation closes by itself, whether a
// signed one may be reopened, and how long a stop waits for the final transcript.
//
// ## One auto-close policy
//
// A consultation that nobody touches closes itself. `consultation.autoClose` says when, in one of
// two modes: `idle` closes it once `lastActivityAt` is older than `idleMinutes`; `daily` closes it
// once the tenant's clock passes `dailyAt` ("HH:mm", read in the tenant's appointment-day time zone,
// `consultation.appointmentDay.timeZone`) and the consultation was last touched before that moment.
// It replaces the open, review, session and completion clocks. It is tenant-scoped, resolved
// tenant -> SYSTEM -> this code default (rule 00 section 2), so a tenant that never set it follows
// the platform value, including later changes to it.
//
// The harness clinician gate SLA is derived from `idleMinutes` (see `HarnessPolicyService`).
import { SettingDescriptor } from '../registry.types';
import { CONSULTATION_PIPELINE_CATEGORY } from './consultation-gates.descriptors';

export const CONSULTATION_AUTO_CLOSE_KEY = 'consultation.autoClose';
export const CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_KEY = 'consultation.reopen.allowClosedComplete';
export const CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_KEY = 'consultation.stop.finalTranscriptTimeoutSeconds';
/** TASK-1105 (OD-2) — exclusive capture: a second live session's `start` is refused (409 CONSULTATION_CAPTURE_HELD). */
export const CONSULTATION_CAPTURE_EXCLUSIVE_KEY = 'consultation.capture.exclusive';
/** TASK-1105 (OD-1) — the capture lease TTL; the WS gateway renews every third of it. */
export const CONSULTATION_CAPTURE_LEASE_SECONDS_KEY = 'consultation.capture.leaseSeconds';
/** TASK-1105 (OD-6) — stop is final: `start` from STOPPED with no staged encounter is refused (409 CONSULTATION_STOP_FINAL). */
export const CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY = 'consultation.capture.stopIsFinal';

export type ConsultationAutoCloseMode = 'idle' | 'daily';

export interface ConsultationAutoClosePolicy {
  mode: ConsultationAutoCloseMode;
  idleMinutes: number;
  /** "HH:mm" in the tenant's appointment-day time zone; required (and only used) in `daily` mode. */
  dailyAt: string | null;
}

/** 12 hours idle. */
export const CONSULTATION_AUTO_CLOSE_DEFAULT: ConsultationAutoClosePolicy = { mode: 'idle', idleMinutes: 720, dailyAt: null };

export const CONSULTATION_AUTO_CLOSE_MIN_IDLE_MINUTES = 15;
export const CONSULTATION_AUTO_CLOSE_MAX_IDLE_MINUTES = 10_080;

export const CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_DEFAULT = false;

export const CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_DEFAULT_SECONDS = 30;
const STOP_TIMEOUT_MIN_SECONDS = 5;
const STOP_TIMEOUT_MAX_SECONDS = 120;

export const CONSULTATION_CAPTURE_EXCLUSIVE_DEFAULT = false;
export const CONSULTATION_CAPTURE_STOP_IS_FINAL_DEFAULT = false;
/** 3 × the default WS resume grace (60 s, TASK-1184 OD-W7-19a), so a reconnect inside the grace never loses the lease. */
export const CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT = 180;
export const CONSULTATION_CAPTURE_LEASE_SECONDS_MIN = 20;
export const CONSULTATION_CAPTURE_LEASE_SECONDS_MAX = 300;

/** The reason a value is not a usable lease length, or `undefined` when it is one. */
export function captureLeaseSecondsProblem(value: unknown): string | undefined {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < CONSULTATION_CAPTURE_LEASE_SECONDS_MIN ||
    value > CONSULTATION_CAPTURE_LEASE_SECONDS_MAX
  ) {
    return `must be a whole number of seconds from ${CONSULTATION_CAPTURE_LEASE_SECONDS_MIN} to ${CONSULTATION_CAPTURE_LEASE_SECONDS_MAX}`;
  }
  return undefined;
}

const DAILY_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The reason a value is not a usable auto-close policy, or `undefined` when it is one. */
function autoCloseProblem(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'must be an object { mode, idleMinutes, dailyAt }';
  }
  const { mode, idleMinutes, dailyAt } = value as Record<string, unknown>;
  if (mode !== 'idle' && mode !== 'daily') return "mode must be 'idle' or 'daily'";
  if (
    typeof idleMinutes !== 'number' ||
    !Number.isInteger(idleMinutes) ||
    idleMinutes < CONSULTATION_AUTO_CLOSE_MIN_IDLE_MINUTES ||
    idleMinutes > CONSULTATION_AUTO_CLOSE_MAX_IDLE_MINUTES
  ) {
    return `idleMinutes must be a whole number from ${CONSULTATION_AUTO_CLOSE_MIN_IDLE_MINUTES} to ${CONSULTATION_AUTO_CLOSE_MAX_IDLE_MINUTES} (7 days)`;
  }
  if (dailyAt !== null && dailyAt !== undefined && (typeof dailyAt !== 'string' || !DAILY_AT_PATTERN.test(dailyAt))) {
    return 'dailyAt must be null or a 24-hour "HH:mm" time such as "23:30"';
  }
  if (mode === 'daily' && (dailyAt === null || dailyAt === undefined)) return "dailyAt is required when mode is 'daily'";
  return undefined;
}

/** `open-to-default`: anything that is not a valid policy serves the platform code default. */
export function resolveAutoClosePolicy(value: unknown): ConsultationAutoClosePolicy {
  if (autoCloseProblem(value) !== undefined) return { ...CONSULTATION_AUTO_CLOSE_DEFAULT };
  const { mode, idleMinutes, dailyAt } = value as ConsultationAutoClosePolicy;
  return { mode, idleMinutes, dailyAt: dailyAt ?? null };
}

export const CONSULTATION_LIFECYCLE_SETTINGS: SettingDescriptor[] = [
  {
    key: CONSULTATION_AUTO_CLOSE_KEY,
    tier: 'global-kv',
    dataType: 'json',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Consultation auto-close',
    description:
      'When an untouched consultation closes by itself. mode "idle" closes it once nothing has happened on it for idleMinutes ' +
      '(15 to 10080). mode "daily" closes it once the tenant clock passes dailyAt ("HH:mm", read in the consultation day time ' +
      'zone) and it was last touched before that moment. An approved consultation closes as complete, any other as incomplete. ' +
      'The clinician gate wait on the harness is derived from idleMinutes. Tenant admins set it for their tenant; the platform ' +
      'value is the default for every tenant that has not. Default: idle after 720 minutes (12 hours).',
    default: CONSULTATION_AUTO_CLOSE_DEFAULT,
    validate: autoCloseProblem,
  },
  {
    key: CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_KEY,
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Allow reopening a completed consultation',
    description:
      'Whether a consultation that was closed as complete (approved) may be reopened. Off by default: an approved record is ' +
      'final. A consultation closed as incomplete can always be reopened.',
    default: CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_DEFAULT,
  },
  {
    key: CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Stop: final transcript wait (seconds)',
    description:
      'Seconds a stop waits for the speech service to deliver the final transcript before answering with the transcript still ' +
      'pending. The final transcript is still stored when it arrives later. Whole seconds, 5 to 120. Default 30.',
    default: CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_DEFAULT_SECONDS,
    validate: (value: unknown) => {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < STOP_TIMEOUT_MIN_SECONDS || value > STOP_TIMEOUT_MAX_SECONDS) {
        return `must be a whole number of seconds from ${STOP_TIMEOUT_MIN_SECONDS} to ${STOP_TIMEOUT_MAX_SECONDS}`;
      }
    },
  },
  {
    key: CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Exclusive capture (one recording device at a time)',
    description:
      'When on, only one live recording session (or one multi-microphone capture group) may capture a consultation at a time. ' +
      'A start from another tab or device is refused with 409 CONSULTATION_CAPTURE_HELD until the holder stops, closes or ' +
      'approves, its lease lapses, or the caller retries with takeover. Pause, stop and close are never refused. Off by ' +
      'default: the newest recording session simply replaces the previous one.',
    default: CONSULTATION_CAPTURE_EXCLUSIVE_DEFAULT,
  },
  {
    key: CONSULTATION_CAPTURE_LEASE_SECONDS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Exclusive capture: lease length (seconds)',
    description:
      'How long the exclusive capture lease outlives its last renewal. The recording socket renews it every third of this ' +
      'while it is open or reconnecting, so a crashed tab frees the consultation after at most this long. Keep it at least ' +
      'twice the STT WS resume grace window (sttStreaming.resumeGraceMs), or a reconnecting holder can lose the capture. ' +
      'Whole seconds, 20 to 300. Default 180.',
    default: CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT,
    validate: captureLeaseSecondsProblem,
  },
  {
    key: CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY,
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Stop is final',
    description:
      'When on, a stopped recording cannot be started again for the same encounter: start answers 409 ' +
      'CONSULTATION_STOP_FINAL. Opening the consultation again (the next encounter) or reopening a closed consultation are ' +
      'still allowed. Off by default: start after stop continues the same encounter.',
    default: CONSULTATION_CAPTURE_STOP_IS_FINAL_DEFAULT,
  },
];
