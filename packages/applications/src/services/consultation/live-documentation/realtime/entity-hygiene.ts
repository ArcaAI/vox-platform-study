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
 *
 * TASK-1076 (round-5 evidence: "150/95" beside "one-fifty over ninety-five", "1000mg" beside "one
 * thousand milligrams", a bare "12", five overlapping "climb" / "stairs" phrases, and more chips on
 * a reopened encounter than in session):
 *  - SPOKEN NUMBERS — "one fifty" = 150, "N over M" = "N/M", unit names read as their abbreviation
 *    ("milligrams" = "mg", "1000mg" = "1000 mg"); comparison keys only, the served text is untouched.
 *  - BARE NUMBERS — a span that is only a number (no unit, no ratio) is no finding unless lexicon-labelled.
 *  - NEAR-DUPLICATES — containment compares CONTENT words (filler removed, light stemming, any
 *    order), so "climbing stairs" = "climb the stairs" and "stairs" is a fragment of either.
 *  - ONE FUNCTION, BOTH PATHS — the live grounding ({@link groundEntitiesInNote}) and the served Key
 *    Findings (`buildKeyFindings`) both call {@link sanitizeLiveEntities} and take the same row config.
 *
 * TASK-1077 (round-6 evidence: "climb the stairs" served as DETAILED_DESCRIPTION, a bare "1.5"
 * DOSAGE, "150/95" as a bare LAB_VALUE, "penicillin" stated as an allergy served as MEDICATION):
 *  - DROP LABELS — config `dropLabels`: a label that describes rather than finds (DETAILED_DESCRIPTION,
 *    HISTORY) is no finding unless its span holds a lexicon term. The same text under another label survives.
 *  - BARE VALUES — a bare decimal ("1.5") is a bare number and is dropped. A bare ratio ("150/95") is
 *    kept only WITH CONTEXT when a context text is given (the note being grounded in / served with)
 *    and config `valueContextCues` is set: a cue ("BP", "blood pressure") must precede it in the
 *    context, separated only by spaces / `-` / `=` / filler words; the served text is then the
 *    context's own span from the cue to the value ("BP 150/95", "blood pressure is 150/95"), so it
 *    stays locatable. After a colon ("BP: 150/95") the ratio is kept bare — "Label: value" is
 *    sentence-shaped. No cue ⇒ dropped. Without a context text (the live NER tool, which sees no
 *    note) a ratio is kept as before, so the stored entity survives to be decided at serve time.
 *  - ALLERGY — config `allergyLabel` + `allergyCues` (+ optional `allergyFrom`): a mention the
 *    context states as an allergy is relabelled `allergyLabel`. "Stated as an allergy" = some
 *    occurrence of the mention is preceded by a cue ("allergic to penicillin", "Allergies: penicillin,
 *    sulfa") with only spaces / `:` / `-` / filler words / other mentions' words between (a comma
 *    only inside such a list), or directly followed by one ("penicillin allergy"). A drug merely in
 *    the same sentence ("No known allergies, takes metformin") is not relabelled.
 *
 * TASK-1079 r15 lane V (f) (e2e r15: "Penicillin" served as DIAGNOSTIC_PROCEDURE, "pulse" as one, the
 * chips "second" / "time" / "years", Malayalam-script chips in an English note):
 *  - A DRUG IS NEVER A PROCEDURE — a span that IS a lexicon term (the row's own drug list) under a
 *    procedure label (`*_PROCEDURE`, the NER label family for what is performed) takes the lexicon's
 *    label; the allergy relabel then reads it like any medication. With no lexicon nothing changes.
 *  - BARE UNIT / TIME / MEASUREMENT WORDS — a span with no digit made only of unit, time or measurement
 *    names ("years", "second", "time", "pulse") carries no value and is no finding (unless lexicon-labelled).
 *  - SCRIPT — per call, `latinScriptOnly` (set while the note's output language is English, the owner's
 *    English-only rule): a span carrying a letter outside the Latin script is no chip.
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
  /**
   * TASK-1079 r14 lane V (e) — a mention whose NER `confidence` is below this is no chip (unless
   * lexicon-labelled); a mention with no score is kept. Config (`consultation.realtime.entities.minConfidence`).
   */
  minConfidence?: number;
  /** TASK-1075 — which label a text keeps when it arrives under several; earlier wins, unlisted after listed. */
  labelPrecedence?: readonly string[];
  /** TASK-1077 — labels that are no finding unless the span holds a lexicon term (DETAILED_DESCRIPTION, HISTORY). */
  dropLabels?: readonly string[];
  /** TASK-1077 — the label a mention the context states as an allergy is given; absent ⇒ no allergy relabel. */
  allergyLabel?: string;
  /** TASK-1077 — phrases that state an allergy ("allergic to", "allergies", "allergy"). */
  allergyCues?: readonly string[];
  /** TASK-1077 — labels the allergy relabel applies to (any label when absent). */
  allergyFrom?: readonly string[];
  /** TASK-1077 — words that name a bare ratio's measurement ("bp", "blood pressure"); see BARE VALUES. */
  valueContextCues?: readonly string[];
  /**
   * TASK-1078 — a blood pressure (a span holding a `valueContextCues` cue and one ratio, or a bare
   * ratio the context names with a cue) is served as `"<vitalPrefix> N/M"` under `vitalLabel`.
   * Both must be set; absent ⇒ the span is left as it was.
   */
  vitalLabel?: string;
  vitalPrefix?: string;
  /** TASK-1077 — per call, never config: the text the mentions are read in (the note). Enables ALLERGY and BARE VALUES context. */
  contextText?: string;
  /**
   * TASK-1079 r15 lane V (f) — per call, never config: the note is written in a Latin-script language
   * (English, the owner's rule), so a span carrying another script's letters is no chip.
   */
  latinScriptOnly?: boolean;
}

/**
 * The entity-hygiene settings a NER model row declares on `_metadata.labelTaxonomy`
 * (`lexicon` → `labelRules`, `stoplist`, `fillerWords`, `minChars`, `labelPrecedence`).
 */
export type EntityHygieneConfig = Pick<
  EntityHygieneOptions,
  | 'labelRules'
  | 'stoplist'
  | 'fillerWords'
  | 'minChars'
  | 'labelPrecedence'
  | 'dropLabels'
  | 'allergyLabel'
  | 'allergyCues'
  | 'allergyFrom'
  | 'valueContextCues'
  | 'vitalLabel'
  | 'vitalPrefix'
>;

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
  // TASK-1076 — the number so far is ONE unit word ("one" of "one-fifty"): a spoken reading such as
  // "one fifty" (150) or "two twenty" (220), as blood pressures and doses are said aloud.
  let singleUnit = false;
  const flush = () => {
    if (active) out.push(String(total + current));
    total = 0;
    current = 0;
    active = false;
    singleUnit = false;
  };
  for (const word of words) {
    if (word in NUMBER_UNITS) {
      const unit = NUMBER_UNITS[word];
      const rest = current % 100;
      if (active && singleUnit && total === 0 && current > 0 && unit >= 10) {
        current = current * 100 + unit;
        singleUnit = false;
        continue;
      }
      if (active && !(rest === 0 || (rest >= 20 && rest % 10 === 0 && unit < 10))) flush();
      singleUnit = !active;
      current += unit;
      active = true;
    } else if (word in NUMBER_TENS) {
      if (active && singleUnit && total === 0 && current > 0) current *= 100;
      else if (active && current % 100 !== 0) flush();
      current += NUMBER_TENS[word];
      singleUnit = false;
      active = true;
    } else if (word === 'hundred' && active && current > 0 && current < 100) {
      current *= 100;
      singleUnit = false;
    } else if (word === 'thousand' && active && total === 0 && current > 0) {
      total = current * 1000;
      current = 0;
      singleUnit = false;
    } else {
      flush();
      out.push(word);
    }
  }
  flush();
  return out.join(' ');
}

/**
 * TASK-1076 — spoken unit names read as their abbreviation, for comparison keys only
 * ("one thousand milligrams" = "1000mg"). Unit spellings, not clinical vocabulary.
 */
const UNIT_ALIASES: Record<string, string> = {
  milligram: 'mg',
  milligrams: 'mg',
  mgs: 'mg',
  microgram: 'mcg',
  micrograms: 'mcg',
  gram: 'g',
  grams: 'g',
  gm: 'g',
  gms: 'g',
  kilogram: 'kg',
  kilograms: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kgs: 'kg',
  millilitre: 'ml',
  millilitres: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millimole: 'mmol',
  millimoles: 'mmol',
  unit: 'units',
};

/** Lower-case, collapse whitespace, trim surrounding punctuation, read number words as digits. */
export function normalizeEntityText(text: string): string {
  const plain = (text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?"'()[\]-]+|[\s.,;:!?"'()[\]-]+$/g, '')
    // TASK-1076 — "1000mg" reads as "1000 mg", "150 / 95" as "150/95".
    .replace(/(\d)([a-z]+)\b/g, '$1 $2')
    .replace(/(\d) ?\/ ?(\d)/g, '$1/$2');
  return (
    numberWordsToDigits(plain)
      .split(' ')
      .map((word) => UNIT_ALIASES[word] ?? word)
      .join(' ')
      // TASK-1076 — a spoken ratio ("150 over 95", a blood pressure) is the written one.
      .replace(/(^|\s)(\d+) over (\d+)(?=\s|$)/g, '$1$2/$3')
  );
}

/** TASK-1076 — a comparison form of a word: "climbing" = "climb", "stairs" = "stair". Never served. */
function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** TASK-1076 — `inner`'s words all occur in `outer` (as a multiset, any order). */
function isSubBag(inner: readonly string[], outer: readonly string[]): boolean {
  if (inner.length === 0 || inner.length > outer.length) return false;
  const pool = new Map<string, number>();
  for (const word of outer) pool.set(word, (pool.get(word) ?? 0) + 1);
  for (const word of inner) {
    const left = pool.get(word) ?? 0;
    if (left === 0) return false;
    pool.set(word, left - 1);
  }
  return true;
}

export function entityDedupeKey(entity: { text: string; type: string }): string {
  return `${normalizeEntityText(entity.text)}\0${(entity.type ?? '').trim().toLowerCase()}`;
}

/** A "Label: value" line, or a span holding a sentence boundary, is a sentence — never a mention. */
function isSentenceShaped(text: string): boolean {
  if (text.split(/\s+/).length < 2) return false;
  return /:\s/.test(text) || /[.!?;]\s+\S/.test(text);
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The first case-insensitive occurrence of `text` in `note` that starts AND ends on a word boundary. */
export function locateMention(note: string, text: string): { start: number; end: number } | null {
  const needle = (text ?? '').trim();
  if (!note || !needle) return null;
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'iu').exec(note);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

/** A phrase as a regex source: escaped, any whitespace run between its words. */
const phraseSource = (phrase: string): string => phrase.trim().split(/\s+/).map(escapeRegExp).join('\\s+');
const NOT_WORD_BEFORE = '(?<![\\p{L}\\p{N}])';
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}])';

/** Every word-boundary occurrence of `text` in `context` (case-insensitive). */
function occurrences(context: string, text: string): Array<{ start: number; end: number }> {
  const needle = text.trim();
  if (!context || !needle) return [];
  const re = new RegExp(`${NOT_WORD_BEFORE}${escapeRegExp(needle)}${NOT_WORD_AFTER}`, 'giu');
  return [...context.matchAll(re)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
}

/** `(?:a|b|c)` of the given words, longest first, or `null` when there are none. */
function wordAlternation(words: Iterable<string>): string | null {
  const list = [...new Set([...words].map((w) => w.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  return list.length > 0 ? `(?:${list.map(phraseSource).join('|')})` : null;
}

/**
 * TASK-1077 — BARE VALUES: how `value` reads in `context`. `expand` = a cue precedes it with only
 * spaces / `-` / `=` / filler words between (served text = the context span cue..value); `bare` = the
 * gap holds a colon; `null` = no occurrence is preceded by a cue.
 */
function valueInContext(context: string, value: string, cues: readonly string[], filler: ReadonlySet<string>): { text: string } | 'bare' | null {
  const cueAlt = wordAlternation(cues);
  if (!cueAlt) return null;
  const fillerAlt = wordAlternation(filler);
  const gap = `(?:[\\s:=-]${fillerAlt ? `|${fillerAlt}${NOT_WORD_AFTER}` : ''})*`;
  const re = new RegExp(`${NOT_WORD_BEFORE}${cueAlt}${NOT_WORD_AFTER}(${gap})$`, 'iu');
  let bare = false;
  for (const at of occurrences(context, value)) {
    const match = re.exec(context.slice(0, at.start));
    if (!match) continue;
    if (match[1].includes(':')) {
      bare = true;
      continue;
    }
    return { text: context.slice(match.index, at.end) };
  }
  return bare ? 'bare' : null;
}

/** TASK-1077 — ALLERGY: some occurrence of `text` in `context` is stated as an allergy (see the module doc). */
function statedAsAllergy(
  context: string,
  text: string,
  cues: readonly string[],
  filler: ReadonlySet<string>,
  mentionWords: ReadonlySet<string>,
): boolean {
  const cueAlt = wordAlternation(cues);
  if (!cueAlt) return false;
  const own = new Set(normalizeEntityText(text).split(' '));
  const others = [...mentionWords].filter((word) => !own.has(word));
  const fillerAlt = wordAlternation(filler);
  const otherAlt = wordAlternation(others);
  const word = [fillerAlt, otherAlt].filter(Boolean).join('|');
  // TASK-1078 — a cue binds only across its OWN line: "takes metformin\n\nALLERGY\n..." is a drug
  // above an allergy heading, not an allergy. The one cross-line reading is a heading list
  // ("Allergies:\npenicillin"): the cue's colon, then a line break.
  const gap = `(?:[ \\t:,-]${word ? `|(?:${word})${NOT_WORD_AFTER}` : ''})*`;
  const before = new RegExp(`(?:${NOT_WORD_BEFORE}${cueAlt}${NOT_WORD_AFTER}(${gap})|${NOT_WORD_BEFORE}${cueAlt}:[ \\t]*\\r?\\n\\s*)$`, 'iu');
  const after = new RegExp(`^[ \\t-]*${cueAlt}(?![\\p{L}\\p{N}:])`, 'iu');
  const listWord = otherAlt ? new RegExp(`${NOT_WORD_BEFORE}${otherAlt}${NOT_WORD_AFTER}`, 'iu') : null;
  return occurrences(context, text).some((at) => {
    if (after.test(context.slice(at.end))) return true;
    const match = before.exec(context.slice(0, at.start));
    if (!match) return false;
    // A comma is a list separator only inside a list of other mentions ("Allergies: penicillin, sulfa").
    const between = match[1] ?? '';
    return !between.includes(',') || (listWord?.test(between) ?? false);
  });
}

/**
 * TASK-1079 r15 lane V (f) — words that name a unit, a span of time or a measurement and say nothing
 * without their number (after {@link normalizeEntityText}, so unit spellings are already abbreviated).
 * Spelling vocabulary of the rule, not clinical config: "5 years" and "pulse 88" keep their digit.
 */
const BARE_VALUE_WORDS: ReadonlySet<string> = new Set(
  'second seconds minute minutes min mins hour hours hr hrs day days week weeks month months year years yr yrs time times moment while mg mcg g kg ml mmol units iu mmhg bpm percent'.split(
    ' ',
  ),
);
/**
 * A measurement named by ONE word ("pulse") and no value. A two-word name ("blood pressure", "heart
 * rate") stays a finding, as TASK-1075 decided.
 */
const BARE_MEASUREMENT_NAMES: ReadonlySet<string> = new Set('pulse bp temperature temp weight height spo2 saturation vitals'.split(' '));

function isBareValueWord(norm: string, filler: ReadonlySet<string>): boolean {
  if (/\d/.test(norm)) return false;
  const words = norm.split(' ').filter((word) => !filler.has(word));
  if (words.length === 0) return false;
  return words.every((word) => BARE_VALUE_WORDS.has(word)) || (words.length === 1 && BARE_MEASUREMENT_NAMES.has(words[0]!));
}

/** TASK-1079 r15 lane V (f) — a letter (or combining mark) of a script other than Latin. */
const NON_LATIN_LETTER = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])[\p{L}\p{M}]/u;
/** TASK-1079 r15 lane V (f) — the NER label family for what is PERFORMED (DIAGNOSTIC_PROCEDURE, THERAPEUTIC_PROCEDURE). */
const PROCEDURE_LABEL = /(?:^|_)procedures?$/i;

/** Dose-unit spellings (after {@link normalizeEntityText}) a drug span may carry beside its number. */
const DOSE_UNITS: ReadonlySet<string> = new Set(['mg', 'mcg', 'g', 'kg', 'ml', 'mmol', 'units', 'iu', '%']);

/**
 * TASK-1078 — the ratio of a blood-pressure span: exactly one `N/M` plus, beside it, only the config
 * cue words, filler and the unit `mmhg` (at least one cue word unless `bareOk`: the context already
 * named the cue). `null` otherwise.
 */
function vitalRatio(norm: string, cueWords: ReadonlySet<string>, filler: ReadonlySet<string>, bareOk: boolean): string | null {
  const words = norm.split(' ');
  const ratios = words.filter((word) => /^\d+\/\d+$/.test(word));
  if (ratios.length !== 1) return null;
  const rest = words.filter((word) => word !== ratios[0]);
  if (!rest.every((word) => cueWords.has(word) || filler.has(word) || word === 'mmhg')) return null;
  if (!bareOk && !rest.some((word) => cueWords.has(word))) return null;
  return ratios[0];
}

interface Candidate<T> {
  entity: T;
  index: number;
  norm: string;
  words: string[];
  /** TASK-1076 — the span's non-filler words, stemmed: what it says, for near-duplicate collapse. */
  content: string[];
  lexicon: boolean;
  /** TASK-1078 — relabelled to the allergy label because the context states it: beats every other label of its text. */
  allergy: boolean;
  /** TASK-1078 — the lexicon term (of a rule whose label this entry carries) the span is built on, with its dose words alone beside it. */
  drug?: { term: string; dosed: boolean };
}

export function sanitizeLiveEntities<T extends Pick<LiveSummaryEntityDto, 'text' | 'type'>>(
  entities: readonly T[],
  options: EntityHygieneOptions = {},
): T[] {
  const maxChars = options.maxChars ?? MAX_ENTITY_SPAN_CHARS;
  const maxWords = options.maxWords ?? MAX_ENTITY_SPAN_WORDS;
  const minChars = options.minChars ?? 0;
  const minConfidence = options.minConfidence;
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
  const lower = (label: string): string => label.trim().toLowerCase();
  // TASK-1077 — config: description labels, the allergy relabel, the bare-ratio cues; context per call.
  const dropLabels = new Set((options.dropLabels ?? []).map(lower));
  const lexiconTerms = rules.flatMap((rule) => [...rule.terms]);
  const holdsLexiconTerm = (norm: string): boolean => lexiconTerms.some((term) => ` ${norm} `.includes(` ${term} `));
  const context = options.contextText ?? '';
  const allergyLabel = options.allergyLabel?.trim();
  const allergyCues = options.allergyCues ?? [];
  const allergyFrom = options.allergyFrom ? new Set(options.allergyFrom.map(lower)) : null;
  const mentionWords = new Set(
    entities.flatMap((entity) =>
      normalizeEntityText(entity.text ?? '')
        .split(' ')
        .filter(Boolean),
    ),
  );
  const valueCues = options.valueContextCues ?? [];
  const vitalLabel = options.vitalLabel?.trim();
  const vitalPrefix = options.vitalPrefix?.trim();
  const vitalCueWords = new Set(valueCues.flatMap((cue) => normalizeEntityText(cue).split(' ')).filter(Boolean));

  // 1. per entry: span cap, sentence shape, label rules, stoplist / min length.
  const candidates: Candidate<T>[] = [];
  entities.forEach((entity, index) => {
    const text = (entity.text ?? '').trim();
    if (!text || !entity.type?.trim()) return;
    if (text.length > maxChars || text.split(/\s+/).length > maxWords) return;
    if (isSentenceShaped(text)) return;

    // TASK-1079 r15 lane V (f) — an English note shows no other script's chip.
    if (options.latinScriptOnly && NON_LATIN_LETTER.test(text)) return;
    let norm = normalizeEntityText(text);
    if (!norm) return;
    // TASK-1079 r15 lane V (f) — a lexicon drug under a procedure label is the lexicon's, whatever `from` lists.
    const rule = rules.find(
      (r) => r.terms.has(norm) && (!r.from || r.from.has(entity.type.trim().toLowerCase()) || PROCEDURE_LABEL.test(entity.type.trim())),
    );
    let next = rule && rule.to !== entity.type ? { ...entity, type: rule.to } : entity;
    let allergy = false;
    const lexicon = rules.some((r) => r.terms.has(norm) && r.to === next.type);
    // TASK-1077 — ALLERGY: a mention the context states as an allergy takes the configured label.
    if (
      context &&
      allergyLabel &&
      next.type !== allergyLabel &&
      (!allergyFrom || allergyFrom.has(lower(next.type))) &&
      statedAsAllergy(context, text, allergyCues, filler, mentionWords)
    ) {
      next = { ...next, type: allergyLabel };
      allergy = true;
    }
    // TASK-1077 — DROP LABELS: a description label is no finding unless it holds a lexicon term.
    if (dropLabels.has(lower(next.type)) && !holdsLexiconTerm(norm)) return;
    // TASK-1076 — a bare number ("12") carries no unit or ratio: it cannot be read as a finding.
    // TASK-1077 — a bare decimal ("1.5") neither.
    const bareNumber = /^\d+(?:\.\d+)?$/.test(norm);
    let expanded = false;
    // TASK-1077 — BARE VALUES: with a context and cues, a bare ratio is kept only with its cue.
    if (!lexicon && context && valueCues.length > 0 && /^\d+\/\d+$/.test(norm)) {
      const read = valueInContext(context, text, valueCues, filler);
      if (!read) return;
      if (read !== 'bare') {
        expanded = true;
        next = { ...next, text: read.text };
        norm = normalizeEntityText(read.text);
      }
    }
    // TASK-1078 — a blood pressure is one chip, "BP N/M", a vital: the sentence NER lifted
    // ("Blood pressure today is 150/95") and the bare ratio the context names read the same.
    if (vitalPrefix && vitalLabel && valueCues.length > 0 && !lexicon) {
      const ratio = vitalRatio(norm, vitalCueWords, filler, expanded);
      if (ratio) {
        next = { ...next, text: `${vitalPrefix} ${ratio}`, type: vitalLabel };
        norm = normalizeEntityText(next.text);
      }
    }
    // TASK-1079 r14 lane V (e) — below the configured NER confidence floor ("traffic" at 0.096).
    const confidence = (entity as { confidence?: unknown }).confidence;
    if (!lexicon && minConfidence !== undefined && typeof confidence === 'number' && confidence < minConfidence) return;
    const allFiller = filler.size > 0 && norm.split(' ').every((word) => filler.has(word));
    if (!lexicon && (stop.has(norm) || allFiller || bareNumber || (norm.length < minChars && !/\d/.test(norm)))) return;
    // TASK-1079 r15 lane V (f) — "years", "second", "time", "pulse": a unit / time / measurement word without its value.
    if (!lexicon && isBareValueWord(norm, filler)) return;
    const words = norm.split(' ');
    const content = words.filter((word) => !filler.has(word)).map(stem);
    // TASK-1078 — a drug span is the drug's lexicon term plus dose words only ("metformin 500 mg").
    let drug: Candidate<T>['drug'];
    for (const r of rules) {
      if (r.to !== next.type) continue;
      const term = [...r.terms].find((t) => t === norm || norm.startsWith(`${t} `));
      if (!term) continue;
      const rest = norm.slice(term.length).trim();
      if (rest === '' || rest.split(' ').every((w) => /^\d+(?:[./]\d+)?$/.test(w) || DOSE_UNITS.has(w) || filler.has(w))) {
        drug = { term: `${term}\0${next.type.toLowerCase()}`, dosed: rest !== '' };
        break;
      }
    }
    candidates.push({ entity: next, index, norm, words, content: content.length > 0 ? content : words.map(stem), lexicon, allergy, drug });
  });

  // 2. one entry, one label per normalised text: lexicon, then precedence, then first seen.
  const winners = new Map<string, Candidate<T>>();
  const firstSeen = new Map<string, number>();
  for (const candidate of candidates) {
    if (!firstSeen.has(candidate.norm)) firstSeen.set(candidate.norm, candidate.index);
    const held = winners.get(candidate.norm);
    const better =
      !held ||
      (candidate.allergy && !held.allergy) ||
      (candidate.allergy === held.allergy && candidate.lexicon && !held.lexicon) ||
      (candidate.allergy === held.allergy && candidate.lexicon === held.lexicon && rank(candidate.entity.type) < rank(held.entity.type));
    if (better) winners.set(candidate.norm, candidate);
  }
  let unique = [...winners.values()].sort((a, b) => firstSeen.get(a.norm)! - firstSeen.get(b.norm)!);

  // 2b. TASK-1078 — dose variants of one drug ("metformin 500 mg" / "850 mg" / "1000 mg", or the bare
  //     name beside a dosed one) are ONE finding: the latest dosed variant stays.
  const byDrug = new Map<string, Candidate<T>[]>();
  for (const candidate of unique) {
    if (candidate.drug) byDrug.set(candidate.drug.term, [...(byDrug.get(candidate.drug.term) ?? []), candidate]);
  }
  const doseLosers = new Set<Candidate<T>>();
  for (const group of byDrug.values()) {
    const dosed = group.filter((candidate) => candidate.drug!.dosed);
    if (group.length < 2 || dosed.length === 0) continue;
    const latest = dosed.reduce((a, b) => (b.index > a.index ? b : a));
    for (const candidate of group) if (candidate !== latest) doseLosers.add(candidate);
  }
  unique = unique.filter((candidate) => !doseLosers.has(candidate));

  // 3. containment (TASK-1075) and near-duplicates (TASK-1076), on the spans' CONTENT words (filler
  //    removed, stemmed, any order): a span whose content lies inside a kept span's is a fragment and
  //    is dropped ("stairs" under "climbing up stairs"); spans with the SAME content are one finding
  //    and the shortest (then the first seen) stays ("climb the stairs" for "when I climb the stairs",
  //    "climbing stairs"). A lexicon-labelled span is never dropped this way.
  const dropped = new Set<Candidate<T>>();
  for (const outer of unique) {
    for (const inner of unique) {
      if (inner === outer || dropped.has(inner) || dropped.has(outer) || !isSubBag(inner.content, outer.content)) continue;
      if (inner.content.length < outer.content.length) {
        if (!inner.lexicon) dropped.add(inner);
        continue;
      }
      // Same content: keep the shorter span, then the earlier one.
      const innerFirst =
        inner.words.length < outer.words.length ||
        (inner.words.length === outer.words.length && firstSeen.get(inner.norm)! < firstSeen.get(outer.norm)!);
      const loser = innerFirst ? outer : inner;
      if (!loser.lexicon) dropped.add(loser);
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
  options: EntityHygieneOptions = {},
): T[] {
  if (!note) return [];
  const located: T[] = [];
  for (const entity of entities) {
    const at = locateMention(note, entity.text ?? '');
    if (at) located.push({ ...entity, start: at.start, end: at.end });
  }
  // TASK-1077 — the note is the context (allergy, bare values); a served text the context expanded
  // ("BP 150/95") is re-located so its offsets cover what is shown.
  return sanitizeLiveEntities(located, { contextText: note, ...options }).map((entity) => {
    const at = locateMention(note, entity.text ?? '');
    return at ? { ...entity, start: at.start, end: at.end } : entity;
  });
}

/**
 * TASK-1079 item 5 (e2e r8) — the live payload carries TWO chip lists from two producers: the NER
 * tool's `entities` and the findings node's `findings`. Each passed the hygiene alone, so one mention
 * could stand in both ("penicillin" MEDICATION beside "penicillin" ALLERGY, "BP 150/95" twice). The
 * served Key Findings pass the whole union through one hygiene; this does the same for the two live
 * lists: one `sanitizeLiveEntities` over `[...findings, ...entities]` (the tenant's own findings node
 * wins a tie), then each survivor goes back to the list it came from. Offsets and every other field of
 * a survivor are carried as the hygiene returns them; `note` is the context (allergy, bare values).
 */
export function reconcileLiveEntitySets<T extends Pick<LiveSummaryEntityDto, 'text' | 'type'>>(
  entities: readonly T[],
  findings: readonly T[],
  note: string,
  options: EntityHygieneOptions = {},
): { entities: T[]; findings: T[] } {
  type Tagged = T & { __list: 'entities' | 'findings' };
  const tagged: Tagged[] = [
    ...findings.map((entry) => ({ ...entry, __list: 'findings' as const })),
    ...entities.map((entry) => ({ ...entry, __list: 'entities' as const })),
  ];
  const survivors = sanitizeLiveEntities(tagged, { contextText: note, ...options });
  const take = (list: 'entities' | 'findings'): T[] =>
    survivors.filter((entry) => entry.__list === list).map(({ __list: _list, ...rest }) => rest as unknown as T);
  return { entities: take('entities'), findings: take('findings') };
}
