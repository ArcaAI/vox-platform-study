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

/**
 * TASK-1079 lane L (M5) — the WHOLE interval string, one formatter for the live and the final note:
 * `less than a minute`, `90 minutes` (under two hours), `3 hours` (under two days), `3 days`.
 */
export function formatElapsed(ms: number): string {
  const minutes = elapsedMinutes(ms);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}
