import type { FactLedgerV1, LedgerFact } from '../fact-ledger/fact-ledger.schema';

/**
 * BUG-068 (owner, 2026-11-06) — today's complaint or stated result that the note appears to leave
 * out. Neither is a critical fact, so the harness's coverage never checks them. This runs on the
 * coverage READ only: nothing is stored, and the restorer never sees it, because these are
 * extractor statements and unverified wording must not be written into a note.
 *
 * Deliberately cautious, since a false warning costs a clinician's attention: a sentence citing the
 * fact's own transcript line counts as stating it, and a word matches on its first letters.
 */

const WORD_PREFIX_LENGTH = 4;
const MIN_WORD_LENGTH = 3;

const words = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? [];

/** `complaint:knee_swelling` → knee, swelling: the extractor's own short name for the fact. */
const keyWords = (key: string): string[] => words(key.slice(key.indexOf(':') + 1)).filter((word) => word.length >= MIN_WORD_LENGTH);

const statedNumbers = (fact: LedgerFact): string[] =>
  fact.numbers.length > 0 ? fact.numbers.map((number) => number.value) : (fact.statement.match(/\d+(?:\.\d+)?/g) ?? []);

const notePrefixes = (note: string): Set<string> => new Set(words(note).map((word) => word.slice(0, WORD_PREFIX_LENGTH)));

function statesNumber(note: string, value: string): boolean {
  return new RegExp(`(?<![\\d.])${value.replace(/\./g, '\\.')}(?![\\d]|\\.\\d)`).test(note);
}

function citesFact(note: string, fact: LedgerFact, ledger: FactLedgerV1): boolean {
  return ledger.sources.some((source) => fact.citations.includes(source.segmentId) && new RegExp(`\\b${source.label}\\b`).test(note));
}

function isUnstated(fact: LedgerFact, note: string, prefixes: ReadonlySet<string>, ledger: FactLedgerV1): boolean {
  if (fact.kind === 'result') {
    const numbers = statedNumbers(fact);
    return numbers.length > 0 && !numbers.some((value) => statesNumber(note, value));
  }
  const named = keyWords(fact.key);
  return named.length > 0 && !named.every((word) => prefixes.has(word.slice(0, WORD_PREFIX_LENGTH))) && !citesFact(note, fact, ledger);
}

/** The non-critical complaints and numeric results of the note's encounter that the note does not state. */
export function unstatedFacts(ledger: FactLedgerV1, note: string): LedgerFact[] {
  const prefixes = notePrefixes(note);
  return ledger.facts.filter(
    (fact) =>
      (fact.kind === 'complaint' || fact.kind === 'result') && !fact.critical && !fact.supersededBy && isUnstated(fact, note, prefixes, ledger),
  );
}
