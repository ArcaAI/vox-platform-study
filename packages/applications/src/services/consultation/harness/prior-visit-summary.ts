/**
 * The PRIOR-VISIT note a re-visit consultation carries into its prompt.
 *
 * The carry-forward DECISION is the assigned graph's `carryForward` binding (TASK-882; read by
 * `ConfigResolver.resolveRevisitCarryForwardEnabled`). The content is carried whole: the note
 * composer's token budget decides what fits a model's window, and refuses rather than cut.
 *
 * TASK-1020 — this module also owns the ONE note-authority selection
 * ({@link selectAuthoritativeNoteText}) that both the prior-visit carry-forward and the same-day
 * prequel (`same-day-prequel.ts`) pick a consultation's note with, so the two can never disagree
 * about which of a visit's notes is "the" note.
 *
 * BUG-413 — a note CARRIED into another consultation's prompt goes through
 * {@link selectCarriedNoteText}, which drops its citation labels.
 */
import { ContextItemType } from '@arcaai/domains';
import { stripCitationLabels } from '@arcaai/types';

/** The one repository read {@link selectAuthoritativeNoteText} needs — `ContextItemRepository.findByType`. */
export interface AuthoritativeNoteReader {
  findByType(consultationId: string, type: ContextItemType): Promise<ReadonlyArray<{ content?: string | null; createdAt: Date }> | null | undefined>;
}

/**
 * The most authoritative note of `consultationId`, trimmed and whole, or `null`.
 *
 * Authority order is `SIGNED_NOTE` → `MODIFIED_SUMMARY` → `RAW_SUMMARY`: a note the clinician
 * signed outranks one they merely edited, which outranks a raw model draft. (Built inside the call,
 * not at module scope: several suites mock `@arcaai/domains` wholesale, and a module-scope enum read
 * would throw at import for every file that merely reaches this one.)
 *
 * Only the FIRST tier that yields a non-blank note is used —
 * mixing tiers would carry a superseded draft alongside the signed note. Within a tier the newest
 * row wins (`findByType` sorts ascending, so reduce rather than index). Content arrives already
 * decrypted (repository decrypt-on-read).
 *
 * Throws what the reader throws: each caller decides its own degrade posture.
 */
export async function selectAuthoritativeNoteText(reader: AuthoritativeNoteReader, consultationId: string): Promise<string | null> {
  for (const type of [ContextItemType.SIGNED_NOTE, ContextItemType.MODIFIED_SUMMARY, ContextItemType.RAW_SUMMARY]) {
    const items = (await reader.findByType(consultationId, type)) ?? [];
    const usable = items.filter((item) => item?.content?.trim());
    if (usable.length === 0) continue;
    const newest = usable.reduce((a, b) => (a.createdAt >= b.createdAt ? a : b));
    return newest.content!.trim();
  }
  return null;
}

/**
 * BUG-413 — {@link selectAuthoritativeNoteText} for a note carried into ANOTHER consultation's prompt
 * (prior-visit carry-forward, same-day prequel), with its citation labels removed.
 *
 * Labels are per consultation: the earlier visit's `[S4 E1]` names its own segment 4, which in the
 * later visit is a different utterance, and a model reuses the labels it is shown. Carried-over facts
 * are therefore uncited (owner decision OD-1, 2026-10-31); only the current consultation's transcript
 * is cited. The read model keeps the stored note as it is, so it reads {@link selectAuthoritativeNoteText}.
 */
export async function selectCarriedNoteText(reader: AuthoritativeNoteReader, consultationId: string): Promise<string | null> {
  const note = await selectAuthoritativeNoteText(reader, consultationId);
  return note ? stripCarriedCitations(note).trim() || null : null;
}

/** One label part of a stored citation: `S4`, `S71-S73`, `S8 E1 Doctor 00:41`, `R1`, `A2`, `E1-F4 dose_change`. */
const CARRIED_LABEL_PART = String.raw`(?:[SAR]\d+(?:[-–][SAR]?\d+)?|E\d+-F\d+)(?:[ \t][^\[\]\n,;]*)?`;
/** A bracket naming only labels, comma / semicolon separated — the forms the harness stores (`coverage.py`). */
const CARRIED_CITATION = String.raw`\[[ \t]*${CARRIED_LABEL_PART}(?:[ \t]*[,;][ \t]*${CARRIED_LABEL_PART})*[ \t]*\]`;

/**
 * BUG-413 — every citation a stored note can carry, removed: the export contract's labels
 * ({@link stripCitationLabels}) plus the forms the harness post-pass writes and that contract does not
 * strip — joined runs `[S2, S5]`, ledger-fact labels `[E1-F4 dose_change]`, and a ledger line quoted
 * as its citation (`[E1-F4 allergy: … [S7, S33]]`, removed inside-out). A bracket naming no label
 * (`[see attached]`) is kept. Spacing is handled as {@link stripCitationLabels} does.
 */
export function stripCarriedCitations(text: string): string {
  const leading = new RegExp(`^([ \\t]*)(?:${CARRIED_CITATION}[ \\t]*)+`, 'gm');
  const inline = new RegExp(`[ \\t]*${CARRIED_CITATION}`, 'g');
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(leading, '$1').replace(inline, '');
  } while (current !== previous);
  return stripCitationLabels(current);
}
