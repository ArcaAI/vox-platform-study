// The live monitor's silent-session threshold (TASK-1143 OD-6): how long a recording session may go
// without a stored transcript segment before the monitor lists it under needs attention. The server
// reports the value; the client derives "No transcript for N min" from it and `lastSegmentAt`.
//
// Tenant-scoped, resolved tenant -> SYSTEM -> this code default (rule 00 section 2).
import { SettingDescriptor } from '../registry.types';
import { CONSULTATION_PIPELINE_CATEGORY } from './consultation-gates.descriptors';

export const CONSULTATION_LIVE_SILENT_AFTER_KEY = 'consultation.live.silentAfterSeconds';
export const CONSULTATION_LIVE_SILENT_AFTER_DEFAULT_SECONDS = 180;
const SILENT_AFTER_MIN_SECONDS = 30;
const SILENT_AFTER_MAX_SECONDS = 3600;

/** The reason a value is not a usable threshold, or `undefined` when it is one. */
function silentAfterProblem(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < SILENT_AFTER_MIN_SECONDS || value > SILENT_AFTER_MAX_SECONDS) {
    return `must be a whole number of seconds from ${SILENT_AFTER_MIN_SECONDS} to ${SILENT_AFTER_MAX_SECONDS}`;
  }
  return undefined;
}

/** A resolved setting value in milliseconds; an unusable one serves the code default. */
export function resolveSilentAfterMs(value: unknown): number {
  const seconds = silentAfterProblem(value) === undefined ? (value as number) : CONSULTATION_LIVE_SILENT_AFTER_DEFAULT_SECONDS;
  return seconds * 1000;
}

export const CONSULTATION_LIVE_SETTINGS: SettingDescriptor[] = [
  {
    key: CONSULTATION_LIVE_SILENT_AFTER_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Live monitor: silent session after (seconds)',
    description:
      'How long a recording session may go without a stored transcript segment before the live monitor lists it under needs ' +
      'attention. It returns to in session when segments resume. Tenant admins set it for their tenant; the platform value is ' +
      'the default for every tenant that has not. Whole seconds, 30 to 3600. Default 180 (3 minutes).',
    default: CONSULTATION_LIVE_SILENT_AFTER_DEFAULT_SECONDS,
    validate: silentAfterProblem,
  },
];
