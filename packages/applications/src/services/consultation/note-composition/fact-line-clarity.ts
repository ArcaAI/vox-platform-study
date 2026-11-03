import { isQuestionStatement } from '../fact-ledger/fact-statement-question';

/**
 * Whether a ledger line can be stated as a fact (TASK-1119 OD-2). A ledger statement is a model's reading
 * of an ASR transcript, so a garbled line ("Set a glipid 10 after.") arrives looking like any other. Shared
 * by the note's code-built "Today's Recorded Facts" block and the prompt's Today block, so the model is not
 * handed as fact what the block calls unclear. No drug lexicon: a drug is what the patient's earlier
 * records bind to a dose or form, or what the NER found on the cited line. Nothing is deleted on this
 * verdict; the line moves under an "unclear" mark, with its citation.
 */

export interface FactLineEvidence {
  /** Lower-case drug names the dated earlier records bind to a dose or a form. */
  knownDrugs: ReadonlySet<string>;
  /** The NER's MEDICATION spans of this consultation. */
  medicationSpans: readonly string[];
}

/**
 * No earlier record and no NER span: there is nothing to check a line against, so the check does not run.
 * Every line of a first-time patient's visit would otherwise read as unclear, and the model would be told
 * not to state any of them.
 */
export function hasEvidence(evidence: FactLineEvidence): boolean {
  return evidence.knownDrugs.size > 0 || evidence.medicationSpans.length > 0;
}

const READABLE_DOSE =
  /(?:\d[\d,.]*|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand))\s*-?\s*(?:mg|mcg|micrograms?|milligrams?|grams?|g|iu|units?|ml)\b/i;
const ALLERGY_WORD = /\ballerg|\bnkda\b|\bnkfa\b|\banaphyla|\bintoleran/i;

function names(text: string, name: string): boolean {
  const at = text.indexOf(name);
  if (at < 0) return false;
  const before = at > 0 ? text[at - 1]! : ' ';
  const after = text[at + name.length] ?? ' ';
  return !/[a-z0-9-]/.test(before) && !/[a-z0-9-]/.test(after);
}

/** A medication line is clear when a word of it is a drug the records name or an NER span on its cited line, and it carries a readable dose. */
export function medicationLineIsClear(statement: string, citedLines: readonly string[], evidence: FactLineEvidence): boolean {
  if (!READABLE_DOSE.test(statement)) return false;
  const text = statement.toLowerCase();
  if ([...evidence.knownDrugs].some((drug) => names(text, drug))) return true;
  const lines = citedLines.map((line) => line.toLowerCase());
  return evidence.medicationSpans.some((span) => {
    const name = span.trim().toLowerCase();
    return !!name && names(text, name) && lines.some((line) => names(line, name));
  });
}

/** An allergy line is clear when a cited line is no question and states an allergy word. */
export function allergyLineIsClear(citedLines: readonly string[]): boolean {
  return citedLines.some((line) => !line.includes('?') && !isQuestionStatement(line) && ALLERGY_WORD.test(line));
}
