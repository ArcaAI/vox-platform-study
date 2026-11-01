// TASK-1100 — the multi-microphone capture-group settings (README Design §6).
//
// A capture group is N unmixed per-mic STT sessions bound to one consultation (owner decision
// OD-2). Four knobs govern it, all `global-kv` / `open-to-default`, so an absent row degrades to
// the code default and never to an outage:
//
//  - `stt.captureGroup.maxMicrophones` — how many member sessions one `start { sessionIds }` may
//    bind (400 `CAPTURE_GROUP_TOO_LARGE` above it). Tenant-scoped, bounded by the protocol ceiling
//    `CAPTURE_GROUP_MAX_MICROPHONES_CEILING` (4); each member is still one `maxConcurrentSessions`
//    slot of the tenant entitlement (OD-5), which this does not raise.
//  - `consultation.speakerRoles.displayLabels` — the TEXT shown for each `SpeakerRole` (OD-3). The
//    role is protocol vocabulary; the label is configuration. A tenant may call `ATTENDANT`
//    "Nurse" — that never makes the nurse a clinician for turn rules. Default text for ATTENDANT is
//    "Attendant" (PB-2).
//  - `consultation.transcript.crossMicDedup` — when two mics of one group heard the same words,
//    render them once (AC-8): `overlapRatio` of time overlap AND `similarity` of text, both (0, 1].
//  - `stt.clock.maxSkewMs` — how far a client `clock` frame may sit from the gateway's own clock
//    before it is ignored with `CLOCK_INVALID` (OD-6). PLATFORM-only: it is an abuse bound on a
//    platform clock comparison, not a clinical preference (README Design §6).
//
// Resolution is tenant → SYSTEM → this code default (rule 00 §2). There is no department tier.
// None of these is `consumedBy` a Python service: the gateway reads all four, and `apps/stt`
// never learns that a session belongs to a group.
import { CAPTURE_GROUP_MAX_MICROPHONES_CEILING, SPEAKER_ROLES, type SpeakerRole } from '@arcaai/types';
import { normaliseDisplayText } from '../../../common/display-text';
import { SettingDescriptor } from '../registry.types';
import { CONSULTATION_PIPELINE_CATEGORY } from './consultation-gates.descriptors';

export const STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY = 'stt.captureGroup.maxMicrophones';
export const CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY = 'consultation.speakerRoles.displayLabels';
export const CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY = 'consultation.transcript.crossMicDedup';
export const STT_CLOCK_MAX_SKEW_MS_KEY = 'stt.clock.maxSkewMs';

export const STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT = 3;

/** Display text per role. Every role key is present. */
export type SpeakerRoleDisplayLabels = Record<SpeakerRole, string>;

export const CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT: Readonly<SpeakerRoleDisplayLabels> = Object.freeze({
  CLINICIAN: 'Doctor',
  PATIENT: 'Patient',
  ATTENDANT: 'Attendant',
  OTHER: 'Speaker',
});

export const SPEAKER_ROLE_DISPLAY_LABEL_MAX_LENGTH = 32;

export interface CrossMicDedupPolicy {
  enabled: boolean;
  /** Share of the shorter segment's time that must overlap the other's, (0, 1]. */
  overlapRatio: number;
  /** Text similarity the two segments must reach, (0, 1]. */
  similarity: number;
}

export const CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT: Readonly<CrossMicDedupPolicy> = Object.freeze({
  enabled: true,
  overlapRatio: 0.6,
  similarity: 0.8,
});

export const STT_CLOCK_MAX_SKEW_MS_DEFAULT = 120_000;
const CLOCK_SKEW_MIN_MS = 1_000;
const CLOCK_SKEW_MAX_MS = 600_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function maxMicrophonesProblem(value: unknown): string | undefined {
  if (!isWholeNumberIn(value, 1, CAPTURE_GROUP_MAX_MICROPHONES_CEILING)) {
    return `must be a whole number of microphones from 1 to ${CAPTURE_GROUP_MAX_MICROPHONES_CEILING}`;
  }
  return undefined;
}

function displayLabelsProblem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return `must be an object with a label for each role: ${SPEAKER_ROLES.join(', ')}`;
  const unknown = Object.keys(value).filter((key) => !(SPEAKER_ROLES as readonly string[]).includes(key));
  if (unknown.length > 0) return `unknown role(s) ${unknown.join(', ')}; the roles are ${SPEAKER_ROLES.join(', ')}`;
  for (const role of SPEAKER_ROLES) {
    const label = value[role];
    if (typeof label !== 'string' || label.trim().length === 0 || label.length > SPEAKER_ROLE_DISPLAY_LABEL_MAX_LENGTH) {
      return `${role} needs a label of 1 to ${SPEAKER_ROLE_DISPLAY_LABEL_MAX_LENGTH} characters`;
    }
    // W3 review — the same display-text rule as a clinician's name (`common/display-text.ts`), plus
    // no markup: a label is rendered beside every transcript turn.
    if ('problem' in normaliseDisplayText(label, { refuseMarkup: true })) {
      return `${role} label must not contain markup, control, bidirectional or invisible characters, and needs a letter or digit`;
    }
  }
  return undefined;
}

function isRatio(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;
}

function crossMicDedupProblem(value: unknown): string | undefined {
  if (!isPlainObject(value)) return 'must be an object { enabled, overlapRatio, similarity }';
  if (typeof value.enabled !== 'boolean') return 'enabled must be true or false';
  if (!isRatio(value.overlapRatio)) return 'overlapRatio must be a number greater than 0 and at most 1';
  if (!isRatio(value.similarity)) return 'similarity must be a number greater than 0 and at most 1';
  return undefined;
}

function clockSkewProblem(value: unknown): string | undefined {
  if (!isWholeNumberIn(value, CLOCK_SKEW_MIN_MS, CLOCK_SKEW_MAX_MS)) {
    return `must be a whole number of milliseconds from ${CLOCK_SKEW_MIN_MS} to ${CLOCK_SKEW_MAX_MS}`;
  }
  return undefined;
}

/** `open-to-default`: anything that is not a full, valid label map serves the code default (a copy). */
export function resolveSpeakerRoleDisplayLabels(value: unknown): SpeakerRoleDisplayLabels {
  if (displayLabelsProblem(value) !== undefined) return { ...CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT };
  const labels = value as SpeakerRoleDisplayLabels;
  return { CLINICIAN: labels.CLINICIAN, PATIENT: labels.PATIENT, ATTENDANT: labels.ATTENDANT, OTHER: labels.OTHER };
}

/** `open-to-default`: anything that is not a valid policy serves the code default (a copy). */
export function resolveCrossMicDedupPolicy(value: unknown): CrossMicDedupPolicy {
  if (crossMicDedupProblem(value) !== undefined) return { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT };
  const { enabled, overlapRatio, similarity } = value as CrossMicDedupPolicy;
  return { enabled, overlapRatio, similarity };
}

export const STT_CAPTURE_GROUP_SETTINGS: SettingDescriptor[] = [
  {
    key: STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: 'STT Streaming',
    label: 'Capture group: microphones per consultation',
    description:
      'How many microphone sessions one consultation start may bind as a capture group (one unmixed session per microphone). ' +
      'A start naming more is refused (CAPTURE_GROUP_TOO_LARGE). Each microphone is also one live-session slot of the tenant ' +
      'plan, which this does not raise. Whole number, 1 to 4. Default 3.',
    default: STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT,
    validate: maxMicrophonesProblem,
  },
  {
    key: CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
    tier: 'global-kv',
    dataType: 'json',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Speaker role labels',
    description:
      'The text shown for each speaker role on live captions and in the transcript: CLINICIAN, PATIENT, ATTENDANT, OTHER, ' +
      '1 to 32 characters each, every role present. Only the text changes: a nurse is the ATTENDANT role and is never counted ' +
      'as the clinician, whatever its label says. Default: Doctor, Patient, Attendant, Speaker.',
    default: CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT,
    validate: displayLabelsProblem,
  },
  {
    key: CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
    tier: 'global-kv',
    dataType: 'json',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    failMode: 'open-to-default',
    category: CONSULTATION_PIPELINE_CATEGORY,
    label: 'Transcript: cross-microphone duplicate removal',
    description:
      'When two microphones of one consultation pick up the same words, show them once, under the louder microphone. ' +
      'Two segments count as one when they overlap in time by at least overlapRatio and their text matches by at least ' +
      'similarity (both greater than 0 and at most 1). The hidden copy is kept in storage. Default: enabled, overlap 0.6, similarity 0.8.',
    default: CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT,
    validate: crossMicDedupProblem,
  },
  {
    key: STT_CLOCK_MAX_SKEW_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'STT Streaming',
    label: 'Capture clock: largest accepted skew (ms)',
    description:
      'How far a client capture-clock mark may differ from the gateway clock before the gateway ignores it (CLOCK_INVALID) ' +
      'and aligns that microphone on its own receipt time instead. The marks only order the transcript; they never ' +
      'authorise anything. Whole milliseconds, 1000 to 600000. Default 120000.',
    default: STT_CLOCK_MAX_SKEW_MS_DEFAULT,
    validate: clockSkewProblem,
  },
];
