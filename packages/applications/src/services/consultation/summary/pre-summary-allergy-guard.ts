import { allergenName } from '../note-composition/medication-currency';

/**
 * TASK-1079 r15 (lane K, item 4) — SAFETY: a pre-summary never says "no known allergies" over a prior
 * record that states one.
 *
 * e2e r15 (real ALaaS UI): the "Before this visit" panel read "No known allergies documented" although
 * the 2025-11-14 case sheet says "Allergy: penicillin (rash)." The pre-summary instruction tells the
 * model to write that line when it finds no allergy; a small model can miss one, and a department
 * pre-summary is generated from that department's records only. Code owns the rule over the records a
 * pre-summary was generated FROM:
 *
 *  - every allergy a record states ("Allergy: penicillin (rash)", "allergic to sulfa drugs") is read,
 *    with the record's date; a negated one ("No known allergies", "NKDA", "Allergies: nil") is not;
 *  - a "no known allergies" claim in the output is replaced by the recorded allergy lines — the whole
 *    line (keeping its bullet) when the claim is all the line says, else the claim in place;
 *  - a recorded allergen the output never names is added as a final "Recorded allergies" line.
 *
 * Nothing is invented: each line is the record's own clause, with the record's own date.
 */

export interface PriorRecord {
  text?: string | null;
  date?: string;
}

export interface RecordedAllergy {
  allergen: string;
  /** The record's own clause, e.g. "Allergy: penicillin (rash)". */
  text: string;
  date: string | undefined;
}

/** "Allergy: penicillin (rash)" / "Allergies - sulfa". */
const ALLERGY_HEADED = /\ballerg(?:y|ies)\s*[:\-–]\s*(\S.*)$/i;
/** "allergic to sulfa drugs, with hives". */
const ALLERGIC_TO = /\ballergic\s+to\s+\S.*$/i;
/** A value that says there is none. */
const NONE_VALUE = /^(?:nil|none|no\b|not\s+known|unknown|nkda|nka|n\/?a\b|not\s+(?:documented|recorded|stated))/i;
/** A sentence that negates an allergy ("No known allergies", "denies drug allergies", "NKDA"). */
const NEGATED = /\b(?:no|denies|denied|without|nil)\b[^.;]*\ballerg|\bnkda\b|\bnka\b/i;

function sentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.;])\s+/)
    .map((sentence) => sentence.trim().replace(/[.;\s]+$/, ''))
    .filter(Boolean);
}

/** The allergy clause one sentence states, or `null`. */
function allergyClause(sentence: string): string | null {
  if (NEGATED.test(sentence)) return null;
  const headed = ALLERGY_HEADED.exec(sentence);
  if (headed) {
    if (NONE_VALUE.test(headed[1]!.trim())) return null;
    return sentence.slice(headed.index);
  }
  const to = ALLERGIC_TO.exec(sentence);
  if (to) return `${to[0].charAt(0).toUpperCase()}${to[0].slice(1)}`;
  return null;
}

/** Every allergy the records state, once per allergen, in record order. */
export function recordedAllergies(records: readonly PriorRecord[]): RecordedAllergy[] {
  const out: RecordedAllergy[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    for (const sentence of sentences(record.text ?? '')) {
      const clause = allergyClause(sentence);
      if (!clause) continue;
      const allergen = allergenName({ key: '', statement: clause, aliases: [] });
      if (!allergen || seen.has(allergen)) continue;
      seen.add(allergen);
      out.push({ allergen, text: clause, date: record.date?.trim() || undefined });
    }
  }
  return out;
}

/** "No known (drug) allergies [documented]", "NKDA", "No allergies recorded". */
const NO_KNOWN_CLAIM =
  /\bno\s+known\s+(?:drug\s+|medication\s+|food\s+)?allerg(?:y|ies)\b(?:\s+(?:were\s+|are\s+)?(?:documented|recorded|reported|noted|stated))?(?:\s*\((?:NKDA|NKA)\))?|\bNKDA\b|\bNKA\b|\bno\s+(?:drug\s+)?allerg(?:y|ies)\s+(?:were\s+|are\s+)?(?:documented|recorded|reported|noted|known|stated)\b/gi;
/** "Allergies: none known" — the claim is the value after an allergy label. */
const NONE_AFTER_LABEL =
  /(\ballerg(?:y|ies)(?:\s*(?:&|and)\s*contraindications)?\s*[:\-–]\s*)(?:none(?:\s+known)?|nil(?:\s+known)?|not\s+known|unknown|not\s+(?:documented|recorded))\b/gi;

const BULLET = /^(\s*(?:[-*•]|\d+[.)])?\s*)/;

function recordedLine(allergy: RecordedAllergy): string {
  return allergy.date ? `${allergy.text} (recorded ${allergy.date})` : allergy.text;
}

function namesAllergen(text: string, allergen: string): boolean {
  return new RegExp(`\\b${allergen.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text);
}

/**
 * TASK-1091 — one LINE of a pre-summary with its "no known allergies" claim replaced by `allergies`: the
 * whole line (one line per allergy, keeping its bullet) when the claim is all the line says, else the
 * claim in place. A line without a claim, or an empty `allergies`, is returned unchanged. The result may
 * span several lines; it never depends on any other line, which is what lets `?mode=stream` release a
 * pre-summary line by line.
 */
export function guardLine(line: string, allergies: readonly RecordedAllergy[]): string {
  if (allergies.length === 0) return line;
  const prefix = BULLET.exec(line)![1]!;
  const rest = line.slice(prefix.length);
  const claimFree = rest.replace(NO_KNOWN_CLAIM, '').replace(NONE_AFTER_LABEL, '$1');
  if (claimFree === rest) return line;
  // The claim is all the line says: one line per recorded allergy, under the same bullet.
  if (!/[a-z0-9]/i.test(rest.replace(NO_KNOWN_CLAIM, ''))) return allergies.map((allergy) => `${prefix}${recordedLine(allergy)}`).join('\n');
  const inline = allergies.map(recordedLine).join('; ');
  return `${prefix}${rest.replace(NO_KNOWN_CLAIM, () => inline).replace(NONE_AFTER_LABEL, (_match, label: string) => `${label}${inline}`)}`;
}

/**
 * TASK-1091 — the "Recorded allergies (prior record)" append for every recorded allergen `guarded` (the
 * whole guarded text) never names, or `null` when it names them all. It REPLACES the trailing whitespace
 * of `guarded`: the full output is `guarded.trimEnd() + tail`.
 */
export function missingAllergiesTail(guarded: string, allergies: readonly RecordedAllergy[]): string | null {
  const missing = allergies.filter((allergy) => !namesAllergen(guarded, allergy.allergen));
  if (missing.length === 0) return null;
  return `\n\nRecorded allergies (prior record): ${missing.map(recordedLine).join('; ')}`;
}

/**
 * `summary` with every "no known allergies" claim replaced by the allergies `records` state, and any
 * recorded allergen it never names added. Unchanged when the records state no allergy. The composition of
 * `guardLine` over every line and `missingAllergiesTail` (TASK-1091).
 */
export function guardPreSummaryAllergies(summary: string, records: readonly PriorRecord[]): string {
  const allergies = recordedAllergies(records);
  if (allergies.length === 0) return summary;
  const guarded = summary
    .split('\n')
    .map((line) => guardLine(line, allergies))
    .join('\n');
  const tail = missingAllergiesTail(guarded, allergies);
  return tail === null ? guarded : `${guarded.trimEnd()}${tail}`;
}
