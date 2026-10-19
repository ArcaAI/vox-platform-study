/**
 * TASK-1079 item 6 — the whole minutes between two encounters, counted ONE way for both notes.
 *
 * The final note (`elapsedBetween`, note-input-composer) and the live note (`duration`, same-day-prequel)
 * each did their own arithmetic — one rounded, one floored — so the same 6 min 42 s read "7 minutes" in
 * the final note and "6 minutes" in the live one. The nearest minute is the final note's, and now both.
 */
export function elapsedMinutes(ms: number): number {
  return Math.round(ms / 60_000);
}
