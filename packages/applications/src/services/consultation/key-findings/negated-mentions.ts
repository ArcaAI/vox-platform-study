/**
 * TASK-1092 w6c (R20-9) — a Key Finding is something the note states IS the case.
 *
 * Round 20 served "heart attack" (from "no signs of a heart attack") and "swelling" (from "No swelling in
 * legs") as findings: NER lifts the mention, and the served set only checked that the note carries it.
 * A mention whose every occurrence in the note is denied is dropped; where it is also asserted, the
 * asserted occurrence is the one located.
 *
 * Deliberately narrow and clause-bound: a cue reaches a few words forward and stops at a clause break, so
 * "No fever, but chest tightness" keeps the tightness. Context-only — with no note text nothing is judged.
 */

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A negation cue in the words BEFORE a mention. */
const NEGATION_CUE =
  /(?<![\p{L}\p{N}])(?:no|not|none|nil|never|without|den(?:y|ies|ied|ying)|negative for|absence of|absent|free of|ruled out|rules out)(?![\p{L}\p{N}])/iu;
/** Where a clause starts: punctuation, a line break, or a word that turns the sentence ("but …"). */
const CLAUSE_BREAK = /[.;:!?,()\n]|(?<![\p{L}\p{N}])(?:but|however|although|though|whereas|while|except)(?![\p{L}\p{N}])/giu;
/** How many words before a mention a negation cue still governs it. */
const NEGATION_REACH_WORDS = 6;
/** A word right after the mention, in its own clause, that denies it ("heart attack ruled out", "swelling absent"). */
const NEGATED_AFTER =
  /^(?:\s+[\p{L}-]+){0,2}?\s+(?:absent|ruled out|excluded|denied|negative|not (?:present|seen|noted|found|reported))(?![\p{L}\p{N}])/iu;

export interface MentionSpan {
  start: number;
  end: number;
}

/** True when the note states the mention at `at` as absent, not present. */
export function isNegatedAt(note: string, at: MentionSpan): boolean {
  const before = note.slice(0, at.start);
  let clauseStart = 0;
  for (const m of before.matchAll(CLAUSE_BREAK)) clauseStart = m.index! + m[0].length;
  const words = before.slice(clauseStart).split(/\s+/).filter(Boolean).slice(-NEGATION_REACH_WORDS).join(' ');
  if (NEGATION_CUE.test(words)) return true;
  const after = note.slice(at.end);
  const clauseEnd = after.search(/[.;:!?,()\n]/);
  return NEGATED_AFTER.test(clauseEnd < 0 ? after : after.slice(0, clauseEnd));
}

/** Every word-boundary occurrence of `text` in `note`, case-insensitive. */
export function mentionSpans(note: string, text: string): MentionSpan[] {
  const needle = (text ?? '').trim();
  if (!note || !needle) return [];
  return [...note.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'giu'))].map((m) => ({
    start: m.index!,
    end: m.index! + m[0].length,
  }));
}

/** True when `text` occurs in `note` and every occurrence is negated. */
export function onlyNegatedIn(note: string, text: string): boolean {
  const spans = mentionSpans(note, text);
  return spans.length > 0 && spans.every((at) => isNegatedAt(note, at));
}

/** The first occurrence the note asserts, else the first occurrence; `null` when the note does not carry the text. */
export function locateAsserted(note: string, text: string): MentionSpan | null {
  const spans = mentionSpans(note, text);
  return spans.find((at) => !isNegatedAt(note, at)) ?? spans[0] ?? null;
}
