/**
 * TASK-1092 lane DT — the stored note follows its Document template EXACTLY (owner directive
 * 2026-10-22: "the summary case-note is generated following exactly and strictly the Document
 * template, depending on context department and visit-type").
 *
 * One deterministic pass, applied to the note on every write path that stores one (the harness
 * delivery — first finalize, section regenerate, whole regenerate — the correction splice and the
 * clinician save). Given the template's sections (in order), the stored note is:
 *
 *  - **the template's section set, in the template's order, under the template's exact headings**
 *    (`## <title>`). A heading that differs only in case, spacing or punctuation
 *    (`Plan of Care - Current:` for `Plan of Care – Current`) is that section, renamed;
 *  - **never short of text**: what was written under a heading the template does not have is MOVED
 *    into the template section it matches — by name (`Presenting Complaints` → `Presenting
 *    Complaints & Updates`), else by meaning (`Assessment`/`Diagnosis` → a findings/diagnosis
 *    section; the label is kept as the text's lead) — else kept with the section before it, labelled,
 *    and reported. Nothing is dropped;
 *  - **never short of a section**: a template section nothing was written under carries the
 *    empty-section marker (`Not discussed`, the platform's one marker — the same literal the harness
 *    merge and the finalizer write);
 *  - **free of stray headings**: a body line the client would read as a heading (`**General Exam:**`,
 *    the corpus's own sub-item spelling) that is not a template heading is demoted to plain text —
 *    its words kept, the bold markers removed — so the reader's section split is the template's.
 *
 * The code-built recorded-facts block (`Today's Recorded Facts`) is NOT a template section: it is a
 * platform addition, kept verbatim AFTER the template's sections, and reported in `trailers` (an open
 * owner decision — see the ticket README).
 *
 * A note whose headings are mostly NOT this template's (`Subjective/Objective/Assessment/Plan` on a
 * BREN revisit, or the new-visit sections on a revisit) was written against ANOTHER template:
 * `templateMismatch` is set, and {@link templateConformanceGaps} turns it into a safety-review gap —
 * the note is conformed, never silently accepted.
 *
 * Pure: no I/O, no model. A note already in the template's shape is returned byte-identical.
 */
import { RECORDED_FACTS_HEADING } from '../harness/recorded-facts';
import { NOTE_COVERAGE_SCHEMA, type CoverageResultV1 } from '../note-composition/note-plan.types';
import { splitHeadedNote } from './final-note-sections';

/** One template section: its stable key and its exact heading text. */
export interface TemplateSection {
  readonly key: string;
  readonly title: string;
}

/** How text under a non-template heading found its section. */
export type ConformanceMoveHow = 'name' | 'synonym' | 'adjacent' | 'leading';

export interface ConformanceMove {
  /** The heading the text was written under (`Subjective`), or `''` for text before any heading. */
  fromTitle: string;
  toKey: string;
  how: ConformanceMoveHow;
}

export interface NoteTemplateConformance {
  /** The note as it is stored. Byte-identical to the input when `changed` is false. */
  content: string;
  changed: boolean;
  /** Headings that were a template section under another spelling. */
  renamed: Array<{ from: string; to: string }>;
  /** Text moved from a non-template heading into a template section. */
  moved: ConformanceMove[];
  /** Template sections the note did not carry (now the empty-section marker). */
  added: string[];
  /** The template's sections were present in another order. */
  reordered: boolean;
  /** Bold body lines the reader would split on, demoted to plain text. */
  demoted: string[];
  /** Section headings the template does not have, in note order. */
  foreignHeadings: string[];
  /** Platform blocks kept after the template's sections (`Today's Recorded Facts`). */
  trailers: string[];
  /** Most of the note's headings are not this template's: it was written against another one. */
  templateMismatch: boolean;
  /** `key → title` of the template the note was conformed to. */
  templateTitles: Record<string, string>;
}

/** The literal body of a template section nothing was written under (platform-wide, never paraphrased). */
export const EMPTY_SECTION_MARKER = 'Not discussed';

/** Platform blocks that follow the template's sections and are never a template section. */
const TRAILER_TITLES: readonly string[] = [RECORDED_FACTS_HEADING];

const squash = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const isTrailer = (title: string): boolean => TRAILER_TITLES.some((trailer) => squash(title).startsWith(squash(trailer)));
const isEmptyMarker = (body: string): boolean => squash(body) === squash(EMPTY_SECTION_MARKER);

/** Words that qualify a heading without naming its content (`… & Updates`, `… – Current`). */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'to',
  'for',
  'with',
  'in',
  'on',
  'by',
  'since',
  'last',
  'current',
  'update',
  'updates',
  'compared',
  'response',
  'strategy',
  'details',
  'detail',
  'note',
  'notes',
  'new',
  'previous',
  'today',
  'todays',
  'visit',
]);
/** Words too common across headings to identify one (`… History`, `Patient …`). */
const WEAK_WORDS: ReadonlySet<string> = new Set(['history', 'patient', 'clinical', 'care', 'general', 'review', 'and']);

/**
 * What a heading MEANS when no template heading shares a word with it: each concept names, in
 * preference order, a word the template section to receive it carries. Generic clinical-note
 * vocabulary (SOAP and its usual spellings) — never one department's.
 */
const CONCEPTS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['subjective', ['complaint', 'illness', 'history']],
  ['objective', ['examination', 'exam', 'vital', 'physical']],
  ['exam', ['examination', 'exam', 'physical']],
  ['vitals', ['vital', 'examination', 'exam']],
  ['assessment', ['diagnosis', 'assessment', 'impression', 'finding']],
  ['impression', ['diagnosis', 'assessment', 'impression', 'finding']],
  ['diagnosis', ['diagnosis', 'assessment', 'impression', 'finding']],
  ['illness', ['illness', 'complaint']],
  ['hpi', ['illness', 'complaint']],
  ['complaint', ['complaint', 'illness']],
  ['medication', ['medication', 'treatment', 'drug']],
  ['medicine', ['medication', 'treatment', 'drug']],
  ['drug', ['medication', 'treatment', 'drug']],
  ['prescription', ['medication', 'treatment', 'plan']],
  ['allergy', ['allergies', 'allergy', 'medication', 'treatment']],
  ['allergies', ['allergies', 'allergy', 'medication', 'treatment']],
  ['lab', ['investigation', 'result', 'lab']],
  ['labs', ['investigation', 'result', 'lab']],
  ['results', ['investigation', 'result', 'lab']],
  ['tests', ['investigation', 'result', 'lab']],
  ['investigation', ['investigation', 'result', 'lab']],
  ['plan', ['plan', 'management']],
  ['management', ['plan', 'management']],
  ['followup', ['follow', 'monitoring']],
  ['follow', ['follow', 'monitoring']],
  ['counselling', ['education', 'counsel', 'advice']],
  ['counseling', ['education', 'counsel', 'advice']],
  ['advice', ['education', 'counsel', 'advice']],
  ['demographics', ['demographic', 'identifier', 'identifiers']],
  ['identifiers', ['identifier', 'demographic']],
];

const words = (title: string): string[] =>
  title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0 && !STOP_WORDS.has(word));
const strongWords = (title: string): string[] => words(title).filter((word) => !WEAK_WORDS.has(word));

/** The same word, plural/derived forms included (`exam`/`examination`, `complaint`/`complaints`). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a));
}

interface SectionMatch {
  key: string;
  how: 'exact' | 'name' | 'synonym';
}

function matchSection(title: string, sections: readonly TemplateSection[]): SectionMatch | null {
  const target = squash(title);
  if (!target) return null;
  const exact = sections.find((section) => squash(section.title) === target || squash(section.key) === target);
  if (exact) return { key: exact.key, how: 'exact' };

  // By name: the template section sharing the most identifying words with the heading; on a tie,
  // the one with the fewest words of its own (`Plan` → `Plan of Care – Current`, not `Review of
  // Previous Plan & Adherence`).
  const own = strongWords(title);
  let best: { key: string; score: number; size: number } | null = null;
  for (const section of sections) {
    const theirs = strongWords(section.title);
    const score = own.filter((word) => theirs.some((other) => sameWord(word, other))).length;
    if (score > 0 && (!best || score > best.score || (score === best.score && theirs.length < best.size))) {
      best = { key: section.key, score, size: theirs.length };
    }
  }
  if (best) return { key: best.key, how: 'name' };

  // By meaning.
  for (const word of words(title)) {
    const concept = CONCEPTS.find(([name]) => sameWord(word, name));
    if (!concept) continue;
    for (const wanted of concept[1]) {
      const section = sections.find((candidate) => words(candidate.title).some((other) => sameWord(wanted, other)));
      if (section) return { key: section.key, how: 'synonym' };
    }
  }
  return null;
}

interface Segment {
  title: string;
  /** The heading line as written. */
  line: string;
  trailer: boolean;
  body: string[];
}

/** The heading a line reads as under the client's split, or `null`. */
function headingOf(line: string): string | null {
  const spans = splitHeadedNote(line.replace(/\r$/, ''));
  return spans.length === 1 ? spans[0]!.title : null;
}

const isHashHeading = (line: string): boolean => /^\s{0,3}#{1,6}\s+\S/.test(line);

/** `**General Exam:**` → `General Exam:` — the words kept, the heading markup removed. */
const demote = (line: string): string =>
  line
    .replace(/\*\*/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .trimEnd();

const labelled = (label: string, body: string): string =>
  !label ? body : body.includes('\n') || /^\s*[-*•]\s/.test(body) ? `${label}:\n${body}` : `${label}: ${body}`;

/**
 * The note conformed to `sections` (the template's sections, in order). See the module header for
 * the rules. `sections` empty ⇒ the note is returned unchanged (no template to conform to).
 */
export function conformNoteToTemplate(note: string, sections: readonly TemplateSection[]): NoteTemplateConformance {
  const templateTitles = Object.fromEntries(sections.map((section) => [section.key, section.title]));
  const result: NoteTemplateConformance = {
    content: note,
    changed: false,
    renamed: [],
    moved: [],
    added: [],
    reordered: false,
    demoted: [],
    foreignHeadings: [],
    trailers: [],
    templateMismatch: false,
    templateTitles,
  };
  if (!note.trim() || sections.length === 0) return result;

  // 1. Segment the note at the headings the reader splits on.
  const preamble: string[] = [];
  const segments: Segment[] = [];
  for (const line of note.split('\n')) {
    const title = headingOf(line);
    const current = segments[segments.length - 1];
    if (title !== null && !(current?.trailer && !isHashHeading(line))) {
      if (isTrailer(title)) {
        segments.push({ title, line: line.replace(/\r$/, ''), trailer: true, body: [] });
        continue;
      }
      // A bold line is a section boundary only when it IS a template heading; otherwise it is a
      // sub-item the reader would still split on, demoted in place.
      if (isHashHeading(line) || matchSection(title, sections)?.how === 'exact') {
        segments.push({ title, line: line.replace(/\r$/, ''), trailer: false, body: [] });
        continue;
      }
      result.demoted.push(title);
      (current ? current.body : preamble).push(demote(line));
      continue;
    }
    (current ? current.body : preamble).push(line.replace(/\r$/, ''));
  }

  // 2. Place every segment's text in a template section.
  const bodies = new Map<string, string[]>(sections.map((section) => [section.key, []]));
  const seenOrder: string[] = [];
  const trailers: Segment[] = [];
  let lastKey: string | null = null;
  let exactCount = 0;
  let headedCount = 0;
  const leading = preamble.join('\n').trim();

  for (const segment of segments) {
    if (segment.trailer) {
      trailers.push(segment);
      result.trailers.push(segment.title);
      continue;
    }
    headedCount += 1;
    const body = segment.body.join('\n').trim();
    const match = matchSection(segment.title, sections);
    if (match?.how === 'exact') {
      exactCount += 1;
      const title = templateTitles[match.key]!;
      if (segment.title !== title) result.renamed.push({ from: segment.title, to: title });
      seenOrder.push(match.key);
      bodies.get(match.key)!.push(body);
      lastKey = match.key;
      continue;
    }
    result.foreignHeadings.push(segment.title);
    const key = match?.key ?? lastKey ?? sections[0]!.key;
    const how: ConformanceMoveHow = match ? (match.how === 'name' ? 'name' : 'synonym') : 'adjacent';
    if (body && !isEmptyMarker(body)) {
      // A same-name heading is the section under another name; any other placement keeps the
      // heading as the text's lead, so the moved text still says what it was written as.
      bodies.get(key)!.push(how === 'name' ? body : labelled(segment.title, body));
      result.moved.push({ fromTitle: segment.title, toKey: key, how });
    } else if (!body && how === 'adjacent') {
      // The heading may itself be the content (`Encounter 1 (2026-10-22 07:20 UTC)`).
      bodies.get(key)!.push(segment.title);
      result.moved.push({ fromTitle: segment.title, toKey: key, how });
    }
    if (match) lastKey = key;
  }
  if (leading) {
    bodies.get(sections[0]!.key)!.unshift(leading);
    result.moved.push({ fromTitle: '', toKey: sections[0]!.key, how: 'leading' });
  }

  const present = new Set(seenOrder);
  result.added = sections.filter((section) => !present.has(section.key)).map((section) => section.key);
  const templateOrder = sections.map((section) => section.key).filter((key) => present.has(key));
  const firstSeen = seenOrder.filter((key, index) => seenOrder.indexOf(key) === index);
  result.reordered = firstSeen.join('|') !== templateOrder.join('|');
  result.templateMismatch = headedCount > 0 ? exactCount * 2 < headedCount : Boolean(leading);

  // 3. Rebuild, unless the note already IS the template's shape (byte-identical is the contract).
  const alreadyConformant =
    !leading &&
    result.renamed.length === 0 &&
    result.moved.length === 0 &&
    result.foreignHeadings.length === 0 &&
    result.added.length === 0 &&
    result.demoted.length === 0 &&
    !result.reordered &&
    seenOrder.length === present.size &&
    segments.every((segment) => segment.trailer || segment.line === `## ${segment.title}`) &&
    segments.every((segment, index) => !segment.trailer || segments.slice(index).every((later) => later.trailer));
  if (alreadyConformant) return result;

  const parts = sections.map((section) => {
    const written = bodies
      .get(section.key)!
      .map((text) => text.trim())
      .filter((text) => text.length > 0);
    const kept = written.filter((text) => !isEmptyMarker(text));
    return `## ${section.title}\n${kept.length > 0 ? kept.join('\n') : EMPTY_SECTION_MARKER}`;
  });
  for (const trailer of trailers) {
    const body = trailer.body.join('\n').trim();
    parts.push(body ? `${trailer.line}\n${body}` : trailer.line);
  }
  const rebuilt = parts.join('\n\n') + (note.endsWith('\n') ? '\n' : '');
  result.content = rebuilt;
  result.changed = rebuilt !== note;
  return result;
}

/** A coverage gap in the `hope.note_coverage.v1` shape (`kind: 'template_conformance'`). */
export interface TemplateConformanceGap {
  kind: 'template_conformance';
  sectionKey?: string;
  detail: string;
}

/** Detail of the template-mismatch gap — `note-coverage-gaps` reads it as safety-critical. */
export const TEMPLATE_MISMATCH_DETAIL = /\bwas not written in this consultation's document template\b/;

/**
 * The review gaps a conformance raises: one safety gap when the note was written against another
 * template, else one per text block that matched no template section by name or meaning (kept with
 * the section before it). Renames, reorders, added markers and same-name moves are corrections, not
 * gaps.
 */
export function templateConformanceGaps(
  conformance: NoteTemplateConformance,
  template: { templateSlug: string; visitType?: string | null },
): TemplateConformanceGap[] {
  const which = template.visitType ? `${template.templateSlug}, ${template.visitType}` : template.templateSlug;
  if (conformance.templateMismatch) {
    return [
      {
        kind: 'template_conformance',
        detail:
          `The note was not written in this consultation's document template (${which}): it carried the headings ` +
          `${conformance.foreignHeadings.join(', ') || '(none)'}. Its text was moved under the template's headings — ` +
          'review every section before signing.',
      },
    ];
  }
  return conformance.moved
    .filter((move) => move.how === 'adjacent' || move.how === 'leading')
    .map((move) => ({
      kind: 'template_conformance' as const,
      sectionKey: move.toKey,
      detail: move.fromTitle
        ? `Text written under "${move.fromTitle}", which is not a heading of the document template ${which}, was kept in ` +
          `${conformance.templateTitles[move.toKey] ?? move.toKey} — check it belongs there.`
        : `Text before the note's first heading was kept in ${conformance.templateTitles[move.toKey] ?? move.toKey} — check it belongs there.`,
    }));
}

/**
 * `coverage` with the conformance gaps added: status `gaps` (the note waits for review), the
 * harness's own gaps kept. With no harness coverage (a run without a plan) a minimal report carries
 * them. No gaps ⇒ `coverage` unchanged.
 */
export function withTemplateConformanceGaps(coverage: CoverageResultV1 | null, gaps: readonly TemplateConformanceGap[]): CoverageResultV1 | null {
  if (gaps.length === 0) return coverage;
  const base: CoverageResultV1 = coverage ?? {
    schema: NOTE_COVERAGE_SCHEMA,
    status: 'gaps',
    repairPasses: 0,
    criticalFacts: { total: 0, present: 0, missing: [] },
    numbers: { total: 0, matched: 0, unsupported: 0 },
    citations: { total: 0, resolved: 0, unresolved: [] },
    gaps: [],
  };
  return { ...base, status: 'gaps', gaps: [...base.gaps, ...gaps.map((gap) => ({ ...gap }))] };
}
