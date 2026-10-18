/**
 * TASK-1073 — deterministic hygiene for the entities / findings the live lane publishes.
 *
 * Three defects reached the clinician's Key Findings from the same two producers (the NER
 * extraction tool and the LLM findings node): a whole note sentence as the "entity" text, repeated;
 * the same mention under case/space/punctuation variants; and a drug surfaced under a disease label.
 *
 *  - SPAN CAP — a span longer than {@link MAX_ENTITY_SPAN_CHARS} characters or
 *    {@link MAX_ENTITY_SPAN_WORDS} words is a sentence, not a mention: it cannot be a highlight and
 *    is dropped, never truncated (truncating would invent a different claim). The caps are
 *    structural bounds on what "a mention" is, not clinical policy; callers may override per call.
 *  - DEDUPE — per label, on a normalised surface form (case, whitespace, edge punctuation); first wins.
 *  - LABEL SANITY — {@link LabelRule}s are CONFIG: the caller supplies the term list and the
 *    labels it applies to (from the tenant's taxonomy / lexicon). This module owns no drug list and
 *    no label names; with no rules it never changes a label.
 *
 * TASK-1075 (round-4 evidence: the same text under two labels, "four weeks" beside "4 weeks",
 * "climb" / "stairs" / "when I climb the stairs", "blood" as a disease, highlights cut mid-word):
 *  - SENTENCE SHAPE — a "Label: value" line or a span holding a sentence boundary is a sentence
 *    whatever its length, and is dropped like one.
 *  - ONE ENTRY PER TEXT — the dedupe key is the normalised text alone (number words read as digits:
 *    "four weeks" = "4 weeks"); the surviving LABEL is decided deterministically: a lexicon-labelled
 *    entry first, then the caller's `labelPrecedence` (config), then the first one seen.
 *  - CONTAINMENT — a span whose words lie inside another kept span is a fragment of it and is
 *    dropped ("chest" under "chest tightness"); and vice versa, a span that only ADDS filler words
 *    (config `fillerWords`) to a kept span collapses to that span ("mostly when I climb the stairs"). A
 *    lexicon-labelled span is never dropped as a fragment.
 *  - STOPLIST / MIN LENGTH — config (`labelTaxonomy.stoplist` / `fillerWords` / `minChars` on the
 *    selected NER row): a generic single token ("blood", "hard") is not a finding unless the lexicon
 *    labels it; a span holding a digit is never too short.
 *  - OFFSETS — {@link locateMention} finds a mention on word boundaries only, so a highlight never
 *    starts or ends inside a word.
 */
import type { LiveSummaryEntityDto } from '../dto';

export const MAX_ENTITY_SPAN_CHARS = 80;
export const MAX_ENTITY_SPAN_WORDS = 8;

/** Move a mention whose normalised text is in `terms` from a label in `from` (any, when absent) to `to`. */
export interface LabelRule {
  terms: readonly string[];
  from?: readonly string[];
  to: string;
}

export interface EntityHygieneOptions {
  maxChars?: number;
  maxWords?: number;
  labelRules?: readonly LabelRule[];
  /** TASK-1075 — normalised surface forms that are never a finding on their own (unless lexicon-labelled). */
  stoplist?: readonly string[];
  /**
   * TASK-1075 — words that add nothing clinical to a span ("mostly", "when", "the"): a span that only
   * adds these to a kept span collapses to it, and one made of them alone is no finding.
   */
  fillerWords?: readonly string[];
  /** TASK-1075 — a span with no digit shorter than this is dropped (unless lexicon-labelled). */
  minChars?: number;
  /** TASK-1075 — which label a text keeps when it arrives under several; earlier wins, unlisted after listed. */
  labelPrecedence?: readonly string[];
}

/**
 * The entity-hygiene settings a NER model row declares on `_metadata.labelTaxonomy`
 * (`lexicon` → `labelRules`, `stoplist`, `fillerWords`, `minChars`, `labelPrecedence`).
 */
export type EntityHygieneConfig = Pick<EntityHygieneOptions, 'labelRules' | 'stoplist' | 'fillerWords' | 'minChars' | 'labelPrecedence'>;

const NUMBER_UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const NUMBER_TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const isNumberWord = (word: string): boolean => word in NUMBER_UNITS || word in NUMBER_TENS || word === 'hundred' || word === 'thousand';

/** English number words → digits, word by word ("five hundred" → "500", "ninety-five" → "95"). Only for comparison keys. */
function numberWordsToDigits(text: string): string {
  const words = text
    .split(' ')
    .flatMap((word) => (word.includes('-') && word.split('-').every((part) => isNumberWord(part)) ? word.split('-') : [word]));
  const out: string[] = [];
  let total = 0;
  let current = 0;
  let active = false;
  const flush = () => {
    if (active) out.push(String(total + current));
    total = 0;
    current = 0;
    active = false;
  };
  for (const word of words) {
    if (word in NUMBER_UNITS) {
      const unit = NUMBER_UNITS[word];
      const rest = current % 100;
      if (active && !(rest === 0 || (rest >= 20 && rest % 10 === 0 && unit < 10))) flush();
      current += unit;
      active = true;
    } else if (word in NUMBER_TENS) {
      if (active && current % 100 !== 0) flush();
      current += NUMBER_TENS[word];
      active = true;
    } else if (word === 'hundred' && active && current > 0 && current < 100) {
      current *= 100;
    } else if (word === 'thousand' && active && total === 0 && current > 0) {
      total = current * 1000;
      current = 0;
    } else {
      flush();
      out.push(word);
    }
  }
  flush();
  return out.join(' ');
}

/** Lower-case, collapse whitespace, trim surrounding punctuation, read number words as digits. */
export function normalizeEntityText(text: string): string {
  const plain = (text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?"'()[\]-]+|[\s.,;:!?"'()[\]-]+$/g, '');
  return numberWordsToDigits(plain);
}

export function entityDedupeKey(entity: { text: string; type: string }): string {
  return `${normalizeEntityText(entity.text)}\0${(entity.type ?? '').trim().toLowerCase()}`;
}

/** A "Label: value" line, or a span holding a sentence boundary, is a sentence — never a mention. */
function isSentenceShaped(text: string): boolean {
  if (text.split(/\s+/).length < 2) return false;
  return /:\s/.test(text) || /[.!?;]\s+\S/.test(text);
}

function containsRun(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0 || needle.length > haystack.length) return -1;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (needle.every((word, j) => haystack[i + j] === word)) return i;
  }
  return -1;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The first case-insensitive occurrence of `text` in `note` that starts AND ends on a word boundary. */
export function locateMention(note: string, text: string): { start: number; end: number } | null {
  const needle = (text ?? '').trim();
  if (!note || !needle) return null;
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'iu').exec(note);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

interface Candidate<T> {
  entity: T;
  index: number;
  norm: string;
  words: string[];
  lexicon: boolean;
}

export function sanitizeLiveEntities<T extends Pick<LiveSummaryEntityDto, 'text' | 'type'>>(
  entities: readonly T[],
  options: EntityHygieneOptions = {},
): T[] {
  const maxChars = options.maxChars ?? MAX_ENTITY_SPAN_CHARS;
  const maxWords = options.maxWords ?? MAX_ENTITY_SPAN_WORDS;
  const minChars = options.minChars ?? 0;
  const filler = new Set((options.fillerWords ?? []).map(normalizeEntityText));
  const stop = new Set([...(options.stoplist ?? []).map(normalizeEntityText), ...filler]);
  const precedence = (options.labelPrecedence ?? []).map((label) => label.trim().toLowerCase());
  const rank = (type: string): number => {
    const at = precedence.indexOf(type.trim().toLowerCase());
    return at < 0 ? precedence.length : at;
  };
  const rules = (options.labelRules ?? []).map((rule) => ({
    terms: new Set(rule.terms.map(normalizeEntityText)),
    from: rule.from ? new Set(rule.from.map((label) => label.trim().toLowerCase())) : null,
    to: rule.to,
  }));

  // 1. per entry: span cap, sentence shape, label rules, stoplist / min length.
  const candidates: Candidate<T>[] = [];
  entities.forEach((entity, index) => {
    const text = (entity.text ?? '').trim();
    if (!text || !entity.type?.trim()) return;
    if (text.length > maxChars || text.split(/\s+/).length > maxWords) return;
    if (isSentenceShaped(text)) return;

    const norm = normalizeEntityText(text);
    if (!norm) return;
    const rule = rules.find((r) => r.terms.has(norm) && (!r.from || r.from.has(entity.type.trim().toLowerCase())));
    const next = rule && rule.to !== entity.type ? { ...entity, type: rule.to } : entity;
    const lexicon = rules.some((r) => r.terms.has(norm) && r.to === next.type);
    const allFiller = filler.size > 0 && norm.split(' ').every((word) => filler.has(word));
    if (!lexicon && (stop.has(norm) || allFiller || (norm.length < minChars && !/\d/.test(norm)))) return;
    candidates.push({ entity: next, index, norm, words: norm.split(' '), lexicon });
  });

  // 2. one entry, one label per normalised text: lexicon, then precedence, then first seen.
  const winners = new Map<string, Candidate<T>>();
  const firstSeen = new Map<string, number>();
  for (const candidate of candidates) {
    if (!firstSeen.has(candidate.norm)) firstSeen.set(candidate.norm, candidate.index);
    const held = winners.get(candidate.norm);
    const better =
      !held || (candidate.lexicon && !held.lexicon) || (candidate.lexicon === held.lexicon && rank(candidate.entity.type) < rank(held.entity.type));
    if (better) winners.set(candidate.norm, candidate);
  }
  const unique = [...winners.values()].sort((a, b) => firstSeen.get(a.norm)! - firstSeen.get(b.norm)!);

  // 3. containment: drop fragments of a kept span; a span that only adds stoplisted words to a kept one collapses to it.
  const dropped = new Set<Candidate<T>>();
  for (const outer of unique) {
    for (const inner of unique) {
      if (inner === outer || inner.words.length >= outer.words.length) continue;
      const at = containsRun(outer.words, inner.words);
      if (at < 0) continue;
      const extras = [...outer.words.slice(0, at), ...outer.words.slice(at + inner.words.length)];
      if (filler.size > 0 && !outer.lexicon && extras.every((word) => filler.has(word))) dropped.add(outer);
      else if (!inner.lexicon) dropped.add(inner);
    }
  }
  return unique.filter((candidate) => !dropped.has(candidate)).map((candidate) => candidate.entity);
}

/**
 * TASK-1075 — the live union (prior flushes + this one) grounded in the rendered note: each mention
 * located on word boundaries (dropped when the note does not carry it), then the same one-text /
 * one-label / containment collapse, so the live view never shows "rash" twice or "chest" beside
 * "chest tightness". First seen wins a label tie — the label a clinician already saw does not flip.
 */
export function groundEntitiesInNote<T extends Pick<LiveSummaryEntityDto, 'text' | 'type'> & { start?: number; end?: number }>(
  entities: readonly T[],
  note: string,
): T[] {
  if (!note) return [];
  const located: T[] = [];
  for (const entity of entities) {
    const at = locateMention(note, entity.text ?? '');
    if (at) located.push({ ...entity, start: at.start, end: at.end });
  }
  return sanitizeLiveEntities(located);
}
