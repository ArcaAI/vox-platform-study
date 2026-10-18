/**
 * TASK-1077 item 5 — the last transcript line of an encounter that Stop cut off.
 *
 * e2e r6 L3 B: the doctor said "Your sugars are high, so I am increasing Metformin to 1000 milligrams
 * twice daily" some thirty times; the recording stopped during the next repetition, and its final line
 * was "… increasing Metformin to 1.5". Read as the latest statement, the fragment became the current
 * metformin dose. A last line that an earlier line of the same encounter opens with — every word of it
 * but its last — and then goes on, is a repetition cut short, not a new statement.
 *
 * Shared by the note composer (which marks the line and leaves its facts out of the Today block and the
 * critical facts) and "Today's Recorded Facts". The harness reads the marker (`may be cut off`) and
 * applies the same rule (`coverage.py` `cut_off_labels`).
 */

/** Appended to the cut-off line in the note prompt; the harness keys on "may be cut off". */
export const CUT_OFF_NOTE = '(recording stopped here — this line may be cut off)';

/** A cut-off line has at least this many words: "Yes" or "Okay, Dr." is never one. */
const MIN_WORDS = 5;

function words(text: string): string[] {
  return text.toLowerCase().match(/\d+(?:\.\d+)?|[a-z]+/g) ?? [];
}

/** The id of the last line (by `order`) when Stop cut it off; `null` otherwise. */
export function cutOffLineId(lines: ReadonlyArray<{ id: string; order: number; text: string | null | undefined }>): string | null {
  const ordered = lines.filter((line) => !!line.text?.trim()).sort((a, b) => a.order - b.order);
  if (ordered.length < 2) return null;
  const last = ordered[ordered.length - 1]!;
  const tail = words(last.text!);
  if (tail.length < MIN_WORDS) return null;
  const head = tail.slice(0, -1);
  const extended = ordered.slice(0, -1).some((line) => {
    const other = words(line.text!);
    return other.length > tail.length && head.every((word, index) => other[index] === word) && other.join(' ') !== tail.join(' ');
  });
  return extended ? last.id : null;
}
