// BUG-412 (owner decision OD-1, 2026-10-31: "wait, bounded") — how long an explicit note request
// (`POST consultations/:id/summary/async`) that arrives before the stop's session final waits for
// that final. It is recorded as pending and runs exactly once when the final lands; past this bound
// it runs on the live segments instead, and the note reports its coverage `unchecked` (TASK-1092 N3).
// Tenant -> SYSTEM -> this code default; anything unusable serves the default (`open-to-default`).
import { SettingDescriptor } from '../registry.types';
import { CONSULTATION_PIPELINE_CATEGORY } from './consultation-gates.descriptors';

export const CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY = 'consultation.noteRequest.finalTranscriptWaitSeconds';

export const CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS = 90;
export const CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MIN_SECONDS = 15;
export const CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MAX_SECONDS = 900;

function finalWaitProblem(value: unknown): string | undefined {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MIN_SECONDS ||
    value > CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MAX_SECONDS
  ) {
    return `must be a whole number of seconds from ${CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MIN_SECONDS} to ${CONSULTATION_NOTE_REQUEST_FINAL_WAIT_MAX_SECONDS}`;
  }
  return undefined;
}

/** `open-to-default`: anything that is not a valid wait serves the platform code default. */
export function resolveNoteRequestFinalWaitSeconds(value: unknown): number {
  return finalWaitProblem(value) === undefined ? (value as number) : CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS;
}

export const CONSULTATION_NOTE_REQUEST_SETTINGS: SettingDescriptor[] = [
  {
    key: CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Generate before the final transcript: wait (seconds)',
    description:
      'Seconds a Generate clicked after Stop, but before the speech service delivered the final transcript, waits for that ' +
      'final. The request runs once, as soon as the final arrives. If it has not arrived within this time the note is ' +
      'written from the live transcript instead, and its coverage is reported as unchecked. Whole seconds, 15 to 900. ' +
      'Tenant admins set it for their tenant; the platform value is the default. Default 90.',
    default: CONSULTATION_NOTE_REQUEST_FINAL_WAIT_DEFAULT_SECONDS,
    validate: finalWaitProblem,
  },
];
