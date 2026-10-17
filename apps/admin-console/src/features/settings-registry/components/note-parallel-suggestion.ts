import type { NoteParallelSuggestion, NoteParallelValues } from '../api/types';

/** TASK-1069 P-11 — the platform keys the note-parallelism suggestion speaks to. */
export const NOTE_PARALLEL_KEYS = {
  'notePlan.parallel.enabled': 'enabled',
  'notePlan.parallel.maxGroups': 'maxGroups',
  'notePlan.parallel.maxConcurrentNotes': 'maxConcurrentNotes',
} as const satisfies Record<string, keyof NoteParallelValues>;

export type NoteParallelKey = keyof typeof NOTE_PARALLEL_KEYS;

export function isNoteParallelKey(key: string | null | undefined): key is NoteParallelKey {
  return typeof key === 'string' && key in NOTE_PARALLEL_KEYS;
}

/** The suggested value for one key, or `null` when there is no LM Studio node to suggest from. */
export function suggestedValueFor(key: NoteParallelKey, suggestion: NoteParallelSuggestion | undefined): boolean | number | null {
  const recommended = suggestion?.recommended;
  return recommended ? recommended[NOTE_PARALLEL_KEYS[key]] : null;
}
