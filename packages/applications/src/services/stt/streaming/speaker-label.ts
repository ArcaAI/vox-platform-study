/**
 * Canonical speaker-id → display-label mapping.
 *
 * This is the SINGLE place the streaming pipeline turns a raw diarizer
 * `speaker_id` into the human-readable `speakerLabel` that rides the wire
 * ({@link StreamingTranscriptMessage.speakerLabel}). The streaming bridge calls
 * it ONCE, so every downstream consumer (the @arcaai/vox SDK client, the admin
 * console live-transcription hook) reads the derived label off the wire instead
 * of re-deriving its own — closing the fragmented-derivation gap that used to
 * exist across consumers.
 *
 * Label semantics:
 * - the streaming diarizer emits only ANONYMOUS ids — `"Speaker 0"`,
 *   `"Speaker 1"`, … (`speaker_tracker.py`) — plus the `"unknown"` sentinel
 *   stamped when diarization ran but produced no confident match
 *   (`inference.py`).
 * - anonymous ids are already human-readable and pass through verbatim; role
 *   labels ("Clinician"/"Patient") and preseeded clinician NAMES (PHI-gated)
 *   are layered on later — this seam is where they will be injected.
 *
 * PHI posture: this mapping NEVER fabricates or surfaces a raw clinician/patient
 * name. It only reshapes the anonymous ids / sentinel the streaming path emits
 * today; name preseed is out of scope and off here.
 *
 * TASK-1100 AC-5 — it is also the ONE place the speaker PRECEDENCE is decided
 * ({@link resolveSpeakerAttribution}), for the caption, live-note and transcript
 * record paths alike: declared `speakerRole` (as the tenant display label) →
 * declared `metadata.speaker_label` → diarizer label → none. A declaration is an
 * assertion about WHO is at a microphone; the diarizer's "Speaker N" is anonymous,
 * so the declaration wins wherever there is one (owner decision OD-2 / PB-3).
 */
import { isSpeakerRole, SPEAKER_LABEL_METADATA_KEY, SPEAKER_ROLE_METADATA_KEY, type SpeakerRole } from '@arcaai/types';
import {
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT,
  type SpeakerRoleDisplayLabels,
} from '../../settings-registry/descriptors/stt-capture-group.descriptors';

/** stt's no-confident-match sentinel, stamped on the wire as `speaker_id`. */
const UNKNOWN_SPEAKER_SENTINEL = 'unknown';

/** Neutral, clinician-facing placeholder for the `"unknown"` sentinel. */
const UNKNOWN_SPEAKER_LABEL = 'Unknown speaker';

/**
 * Derive the canonical `speakerLabel` for a diarizer `speaker_id`.
 *
 * @param speakerId - the raw diarizer id from the wire (`speaker_id`), or
 *   `undefined`/`null`/empty when the segment carries no speaker attribution
 *   (partials, or diarization off).
 * @returns the display label, or `undefined` when there is no speaker to label.
 */
export function deriveSpeakerLabel(speakerId?: string | null): string | undefined {
  if (typeof speakerId !== 'string') return undefined;
  const id = speakerId.trim();
  if (!id) return undefined;
  if (id.toLowerCase() === UNKNOWN_SPEAKER_SENTINEL) return UNKNOWN_SPEAKER_LABEL;
  return id;
}

/**
 * TASK-1100 PB-1 — the role a client declared with `setMetadata({ speaker_role })`. Only a
 * {@link SpeakerRole} counts (case-sensitive); anything else is IGNORED, never fatal — the metadata
 * object is whatever the integration sent.
 */
export function declaredSpeakerRole(metadata: Record<string, unknown> | undefined): SpeakerRole | undefined {
  const role = metadata?.[SPEAKER_ROLE_METADATA_KEY];
  return isSpeakerRole(role) ? role : undefined;
}

/** The `speaker_label` a client declared, trimmed; a blank or non-string one is no declaration. */
export function declaredSpeakerText(metadata: Record<string, unknown> | undefined): string | undefined {
  const label = metadata?.[SPEAKER_LABEL_METADATA_KEY];
  return typeof label === 'string' && label.trim().length > 0 ? label.trim() : undefined;
}

/** Who spoke an utterance, after {@link resolveSpeakerAttribution}. Both absent = unattributed. */
export interface SpeakerAttribution {
  speakerLabel?: string;
  speakerRole?: SpeakerRole;
}

export interface SpeakerAttributionInput {
  /** The metadata in force over the utterance's audio (`setMetadata`), verbatim. */
  metadata?: Record<string, unknown>;
  /** The role the SESSION declared at create (a capture-group member's `speakerRole`). */
  sessionRole?: SpeakerRole;
  /** The diarizer's label (already through {@link deriveSpeakerLabel}), when there is one. */
  diarizerLabel?: string;
  /** The tenant's `consultation.speakerRoles.displayLabels`; the descriptor default when absent. */
  displayLabels?: Readonly<SpeakerRoleDisplayLabels>;
}

/**
 * TASK-1100 AC-5 — the speaker of one utterance: declared role → declared label → diarizer → none.
 *
 * The time-synced declaration (`metadata.speaker_role`, in force over THIS audio) is read before the
 * session's static one. A role is shown as its tenant display label, never as the enum value.
 */
export function resolveSpeakerAttribution(input: SpeakerAttributionInput): SpeakerAttribution {
  const speakerRole = declaredSpeakerRole(input.metadata) ?? input.sessionRole;
  if (speakerRole) {
    const labels = input.displayLabels ?? CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_DEFAULT;
    return { speakerLabel: labels[speakerRole], speakerRole };
  }
  const speakerLabel = declaredSpeakerText(input.metadata) ?? (input.diarizerLabel?.trim() ? input.diarizerLabel : undefined);
  return speakerLabel ? { speakerLabel } : {};
}
