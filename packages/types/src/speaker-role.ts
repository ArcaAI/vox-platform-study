/**
 * TASK-1100 — the multi-microphone capture-group contract (owner decisions OD-2, OD-3, OD-6, PB-1).
 *
 * A CAPTURE GROUP is N unmixed per-microphone STT streaming sessions bound to ONE consultation.
 * Each member declares the mic it carries (`micId`) and who speaks into it (`speakerRole`); the
 * members share one `captureGroupId`, align on a common client capture clock (`clock` frames),
 * and merge into one ordered transcript. A session that declares no group behaves exactly as it
 * did before this contract existed.
 *
 * Shared by the gateway, `@arcaai/applications`, `@arcaai/vox-node` and `@arcaai/vox`. Types and
 * string constants only — no behaviour beyond two type guards.
 */

/**
 * Who speaks into a microphone (OD-3). PROTOCOL vocabulary, like `ConsultationStatus`: the set is
 * fixed and travels on the wire. The TEXT a UI shows for each role is configuration — the tenant
 * setting `consultation.speakerRoles.displayLabels` — never this value.
 *
 * A nurse is `ATTENDANT`, NOT `CLINICIAN`: turn rules ("the clinician advised", "the clinician
 * asked") judge `CLINICIAN` only. A tenant that wants the text "Nurse" sets the `ATTENDANT` label;
 * that never makes the nurse a clinician.
 */
export const SPEAKER_ROLES = ['CLINICIAN', 'PATIENT', 'ATTENDANT', 'OTHER'] as const;
export type SpeakerRole = (typeof SPEAKER_ROLES)[number];

/** Narrow an unknown value to a {@link SpeakerRole}. Case-sensitive: `'clinician'` is not a role. */
export function isSpeakerRole(value: unknown): value is SpeakerRole {
  return typeof value === 'string' && (SPEAKER_ROLES as readonly string[]).includes(value);
}

/** Longest accepted `micId`. */
export const MIC_ID_MAX_LENGTH = 64;

/**
 * `micId` grammar: 1–64 characters of `[A-Za-z0-9._-]`, the FIRST a letter or digit (so `.` / `..`
 * and other path-shaped ids are refused). A device label, never free text.
 */
export const MIC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Hard ceiling on a group's size. The tenant setting `stt.captureGroup.maxMicrophones` (default 3)
 * may be at most this, and `POST consultations/:id/start { sessionIds }` accepts at most this many
 * ids. Each member is also one `maxConcurrentSessions` slot (OD-5).
 */
export const CAPTURE_GROUP_MAX_MICROPHONES_CEILING = 4;

/**
 * The metadata keys a single-session (Option C) client declares the active speaker with, through
 * the WS `metadata` frame (`RealtimeSttSocket.setMetadata`). `speaker_role` (PB-1) carries a
 * {@link SpeakerRole}; `speaker_label` carries free display text. Speaker precedence on every path
 * (AC-5): declared `speakerRole` → declared `speaker_label` → diarizer label → none.
 */
export const SPEAKER_ROLE_METADATA_KEY = 'speaker_role';
export const SPEAKER_LABEL_METADATA_KEY = 'speaker_label';

/** One member of a capture group, as declared at session create. */
export interface CaptureMember {
  /** Platform id (8-4-4-4-12 hex) shared by every member session of the group. */
  captureGroupId: string;
  /** The physical input this session carries; distinct within a group. {@link MIC_ID_PATTERN}. */
  micId: string;
  speakerRole?: SpeakerRole;
}

/**
 * Client → gateway, in band on the audio socket (OD-6): "the audio I send next was captured at
 * `captureMs`". Sent immediately before the first audio frame and after each resume (optionally
 * every 10 s). A frame with `|captureMs − gateway now| > stt.clock.maxSkewMs` is IGNORED with the
 * non-fatal error `CLOCK_INVALID`; the gateway's own marks are the fallback.
 */
export interface SttClockFrame {
  type: 'clock';
  /** Client capture clock, epoch milliseconds (UTC). One clock for every mic of the group. */
  captureMs: number;
}

/** Narrow an unknown parsed WS text frame to a well-formed {@link SttClockFrame}. */
export function isClockFrame(value: unknown): value is SttClockFrame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  return frame.type === 'clock' && typeof frame.captureMs === 'number' && Number.isFinite(frame.captureMs);
}

/** Who placed a {@link ClockMark}: the client's `clock` frame, or the gateway's fallback stamp. */
export type ClockMarkSource = 'client' | 'gateway';

/**
 * One point of a session's audio-to-wall-clock map, stored on the session marks record. The
 * gateway places a `client` mark per accepted `clock` frame, and a `gateway` mark at the first
 * forwarded byte and at each resume. A segment's wall time comes from the nearest mark at or
 * before its audio offset.
 */
export interface ClockMark {
  /** Session audio offset in seconds (bytes forwarded / (sampleRate × 2)). */
  audioSec: number;
  /** Epoch milliseconds at that offset. */
  wallMs: number;
  source: ClockMarkSource;
}

/**
 * The additive fields a transcript frame (and a stored segment's `metaData`) of a GROUPED session
 * carries. Every field is absent on an ungrouped session, except `speakerRole` (present when an
 * ungrouped session declared one, AC-5) and `levelDbfs` (on every live final STT reported a level for).
 */
export interface CaptureTranscriptFields {
  speakerRole?: SpeakerRole;
  micId?: string;
  captureGroupId?: string;
  /** Wall-clock epoch ms of the segment start, from the nearest earlier {@link ClockMark}. */
  wallStartMs?: number;
  wallEndMs?: number;
  /** Raw RMS level of the utterance window before normalization, in dBFS (≤ 0). */
  levelDbfs?: number;
}

/** What `POST consultations/:id/start { sessionIds }` echoes beside the capture state. */
export interface CaptureGroupStartEcho {
  sessionIds: string[];
  /** The group the started sessions share. */
  captureGroupId?: string;
}

/**
 * Error codes of the capture-group contract.
 *
 * | Code | Where | HTTP |
 * |---|---|---|
 * | `START_SESSION_TARGET_CONFLICT` | `start` names both `sessionId` and `sessionIds` | 400 |
 * | `CAPTURE_GROUP_INVALID` | session create: `micId` and `captureGroupId` not declared together, or `captureGroupId` on a `workflowSlug` session; `start`: the ids do not share one group, or repeat a `micId` | 400 |
 * | `CAPTURE_GROUP_TOO_LARGE` | `start` names more sessions than `stt.captureGroup.maxMicrophones` | 400 |
 * | `CLOCK_INVALID` | WS `clock` frame malformed or outside `stt.clock.maxSkewMs` — non-fatal, the frame is ignored | WS `error` frame |
 */
export const CAPTURE_GROUP_ERROR_CODES = {
  START_SESSION_TARGET_CONFLICT: 'START_SESSION_TARGET_CONFLICT',
  CAPTURE_GROUP_INVALID: 'CAPTURE_GROUP_INVALID',
  CAPTURE_GROUP_TOO_LARGE: 'CAPTURE_GROUP_TOO_LARGE',
  CLOCK_INVALID: 'CLOCK_INVALID',
} as const;
export type CaptureGroupErrorCode = (typeof CAPTURE_GROUP_ERROR_CODES)[keyof typeof CAPTURE_GROUP_ERROR_CODES];
