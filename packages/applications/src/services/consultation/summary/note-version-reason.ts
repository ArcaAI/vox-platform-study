import type { GoverningEngineMarker } from '../governing-engine';

/**
 * TASK-1068 (note-version contract) — why a stored version of the consultation's note exists.
 *
 *  - `initial` — the first version of the encounter's note (v1);
 *  - `retry` — re-drafted by the run that replaced a FAILED / TIMED_OUT governing run;
 *  - `resumed` — re-drafted by the supersede a resumed recording's stop started;
 *  - `regenerated` — re-drafted for an explicit regenerate, or a version no generator stamped (a
 *    clinician or section edit — the nearest reason);
 *  - `review_resolved` — the version written while the consultation waited for review, read once the
 *    wait is over (the version itself did not change).
 */
export type NoteVersionReason = 'initial' | 'retry' | 'resumed' | 'regenerated' | 'review_resolved';

export const NOTE_VERSION_REASONS: readonly NoteVersionReason[] = ['initial', 'retry', 'resumed', 'regenerated', 'review_resolved'];

/** The note row's `metaData` key the harness writes its stamp under. */
export const NOTE_VERSION_STAMP_KEY = 'noteVersionStamp';

/** What the harness records on the note row when it writes a version. */
export interface NoteVersionStamp {
  /** The `currentVersionNumber` this stamp describes; any other version is not explained by it. */
  version: number;
  reason: Exclude<NoteVersionReason, 'review_resolved'>;
  /** The consultation was (or was put) in AWAITING_REVIEW when this version was written. */
  reviewHeld?: true;
}

/** The note-version fields `GET consultations/:id/summary/latest` adds to its response. */
export interface NoteVersionFields {
  noteId: string;
  noteVersion: number;
  encounterSeq?: number;
  reason: NoteVersionReason;
}

const FAILED_RUN_STATUSES: ReadonlySet<string> = new Set(['FAILED', 'TIMED_OUT']);

/**
 * The reason for a version the harness is about to write, from the governing marker as it stands
 * (the claim that started this run is already on it). A regenerate's trigger id carries a fourth
 * segment — `refinalize:<itemId>:v<n>:<jobId>` — that a resumed stop's (`refinalize:<itemId>:v<n>`)
 * never does (`EncounterRefinalizeService.refinalizeGoverned`).
 */
export function draftVersionReason(versionNumber: number, marker: GoverningEngineMarker | null): NoteVersionStamp['reason'] {
  if (versionNumber <= 1) return 'initial';
  if (marker?.supersededRunStatus && FAILED_RUN_STATUSES.has(marker.supersededRunStatus)) return 'retry';
  if (marker?.supersedeTriggerId && marker.supersedeTriggerId.split(':').length >= 4) return 'regenerated';
  return 'resumed';
}

/** `metaData` with the stamp merged in, every other key preserved. */
export function withNoteVersionStamp(metaData: unknown, stamp: NoteVersionStamp): Record<string, unknown> {
  const base = typeof metaData === 'object' && metaData !== null && !Array.isArray(metaData) ? (metaData as Record<string, unknown>) : {};
  return { ...base, [NOTE_VERSION_STAMP_KEY]: { version: stamp.version, reason: stamp.reason, ...(stamp.reviewHeld ? { reviewHeld: true } : {}) } };
}

/** The stamp on a note row, or `null` when absent or malformed. */
export function readNoteVersionStamp(metaData: unknown): NoteVersionStamp | null {
  if (typeof metaData !== 'object' || metaData === null) return null;
  const raw = (metaData as Record<string, unknown>)[NOTE_VERSION_STAMP_KEY] as Record<string, unknown> | undefined;
  if (
    !raw ||
    typeof raw.version !== 'number' ||
    !NOTE_VERSION_REASONS.includes(raw.reason as NoteVersionReason) ||
    raw.reason === 'review_resolved'
  ) {
    return null;
  }
  return {
    version: raw.version,
    reason: raw.reason as NoteVersionStamp['reason'],
    ...(raw.reviewHeld === true ? { reviewHeld: true as const } : {}),
  };
}

/**
 * The note-version fields for a note row. `released` answers whether a review the version was written
 * under is over; it is asked only when the stamp says there was one.
 */
export async function noteVersionFieldsOf(
  row: { id: string; currentVersionNumber?: number | null; encounterSeq?: number | null; metaData?: unknown },
  released: () => Promise<boolean>,
): Promise<NoteVersionFields> {
  const noteVersion = typeof row.currentVersionNumber === 'number' && row.currentVersionNumber > 0 ? row.currentVersionNumber : 1;
  const stamp = readNoteVersionStamp(row.metaData);
  let reason: NoteVersionReason;
  if (stamp && stamp.version === noteVersion) {
    reason = stamp.reviewHeld && (await released()) ? 'review_resolved' : stamp.reason;
  } else {
    reason = noteVersion <= 1 ? 'initial' : 'regenerated';
  }
  return {
    noteId: row.id,
    noteVersion,
    ...(typeof row.encounterSeq === 'number' ? { encounterSeq: row.encounterSeq } : {}),
    reason,
  };
}
