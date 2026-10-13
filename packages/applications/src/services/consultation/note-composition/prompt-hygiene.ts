import { readingsStatedIn, type StatedReading } from './stated-vitals';

/**
 * Payload hygiene for the note prompt: every fact is carried ONCE, history says it is history, and
 * nothing the model reads twice can disagree with itself by accident.
 *
 * Deterministic and deliberately narrow — text is only ever REMOVED when it is a word-for-word
 * repeat of text the prompt already carries (or a restatement of the dated clinic vitals line), and
 * each removal leaves a short marker so the reader knows something was there.
 */

/** Prefixed to the label of every earlier-record block (pre-summary, previous visits, prior summary, prequel). */
export const HISTORY_LABEL_PREFIX = 'History (not this consultation) — ';
export const PRE_SUMMARY_HISTORY_LABEL = `${HISTORY_LABEL_PREFIX}summary of earlier records`;
export const TODAY_BLOCK_KEY = 'today';
export const TODAY_BLOCK_LABEL =
  "Today — authoritative: this consultation's own allergies, medications and vitals (they supersede the history above)";

/** Left where a repeated passage of history was removed. */
export const REPEATED_HISTORY_MARKER = '(repeats history text given above — omitted)';

/**
 * When a repeated history passage counts as one. A short line ("Normal", "Non-Reactive", a drug
 * line under "To Continue") means something different under each heading it sits under, so it is
 * only dropped as part of a passage that carries its own context: three or more lines, one of them a
 * self-describing line of at least `LONG_LINE` characters — or one or two lines that are all long.
 */
const MIN_PASSAGE_LINES = 3;
const LONG_LINE = 40;
const LONG_SHORT_PASSAGE_LINE = 60;
/** A transcript repeat must span at least this many consecutive lines to be an ingest duplicate, not speech. */
const MIN_REPEATED_SEGMENTS = 3;

function normaliseLine(line: string): string {
  return line
    .toLowerCase()
    .replace(/^\s*[-*•]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,:]+$/, '');
}

export interface RepeatedRun {
  /** First index of the repeat (inclusive). */
  start: number;
  /** End of the repeat (exclusive). */
  end: number;
  /** Where the passage first appeared. */
  firstStart: number;
}

/**
 * Maximal runs of `keys` that repeat, in the same order, a passage that appeared EARLIER in the
 * list. `accept` decides whether a run is long enough to count; an unaccepted run is not a repeat
 * (its lines stay, and later lines may still start one). Empty keys never repeat.
 */
export function repeatedRuns(keys: readonly string[], accept: (start: number, end: number) => boolean): RepeatedRun[] {
  const positions = new Map<string, number[]>();
  const remember = (index: number) => {
    if (keys[index]) positions.set(keys[index], [...(positions.get(keys[index]) ?? []), index]);
  };
  const runs: RepeatedRun[] = [];
  let i = 0;
  while (i < keys.length) {
    const earlier = keys[i] ? positions.get(keys[i]) : undefined;
    if (!earlier) {
      remember(i);
      i += 1;
      continue;
    }
    let alignments = [...earlier];
    let end = i + 1;
    while (end < keys.length && keys[end]) {
      const next = alignments.map((p) => p + (end - i)).filter((p) => p < i && keys[p] === keys[end]);
      if (next.length === 0) break;
      alignments = alignments.filter((p) => next.includes(p + (end - i)));
      end += 1;
    }
    if (!accept(i, end)) {
      remember(i);
      i += 1;
      continue;
    }
    runs.push({ start: i, end, firstStart: alignments[0] });
    for (let k = i; k < end; k += 1) remember(k);
    i = end;
  }
  return runs;
}

/** The vital readings a line states, by their rendered text (`BP 110/60 mmHg`). */
function readingTexts(line: string): string[] {
  return readingsStatedIn([{ label: '', text: line }]).map((reading) => reading.text);
}

/**
 * A history line that only restates the dated clinic vitals set the results carry (the
 * pre-summary's "Recent vital signs (recorded …): BP 110/60 mmHg, HR 74 bpm …"): at least two
 * readings, every one of them the clinic line's.
 */
export function restatesReadings(line: string, reference: ReadonlySet<string>): boolean {
  if (reference.size === 0) return false;
  const stated = readingTexts(line);
  return stated.length >= 2 && stated.every((text) => reference.has(text));
}

export function clinicReadingTexts(clinicLines: readonly string[]): Set<string> {
  return new Set(clinicLines.flatMap(readingTexts));
}

/**
 * The history texts, in their prompt order, with every passage that repeats one already given
 * (in any of them) replaced by one marker, and every line restating the clinic vitals set dropped.
 * Blank-line runs left behind collapse to one.
 */
export function dedupeHistoryTexts(texts: readonly string[], clinicReadings: ReadonlySet<string> = new Set()): string[] {
  const refs: Array<{ text: number; line: number; key: string }> = [];
  const split = texts.map((text) => text.split('\n'));
  split.forEach((lines, text) =>
    lines.forEach((line, index) => {
      if (line.trim()) refs.push({ text, line: index, key: normaliseLine(line) });
    }),
  );
  const keys = refs.map((ref) => ref.key);
  const runs = repeatedRuns(keys, (start, end) => {
    const passage = keys.slice(start, end);
    return passage.length >= MIN_PASSAGE_LINES
      ? passage.some((key) => key.length >= LONG_LINE)
      : passage.every((key) => key.length >= LONG_SHORT_PASSAGE_LINE);
  });
  const dropped = new Set<string>();
  const markerAt = new Set<string>();
  for (const run of runs) {
    markerAt.add(`${refs[run.start].text}:${refs[run.start].line}`);
    for (let k = run.start; k < run.end; k += 1) dropped.add(`${refs[k].text}:${refs[k].line}`);
  }
  return split.map((lines, text) => {
    const out: string[] = [];
    lines.forEach((line, index) => {
      const at = `${text}:${index}`;
      if (markerAt.has(at)) {
        // Two adjacent markers (blank lines between) say the same thing once.
        const last = [...out].reverse().find((l) => l.trim());
        if (last !== REPEATED_HISTORY_MARKER) out.push(REPEATED_HISTORY_MARKER);
        return;
      }
      if (dropped.has(at)) return;
      if (line.trim() && restatesReadings(line, clinicReadings)) return;
      if (!line.trim() && out.length > 0 && !out[out.length - 1].trim()) return;
      out.push(line);
    });
    return out.join('\n').trim();
  });
}

export interface CollapsedSegments {
  /** Indices of the segments that stay. */
  kept: Set<number>;
  /** A marker line to put where each omitted run started, keyed by that index. */
  markers: Map<number, string>;
}

/**
 * Within ONE encounter: a run of at least three consecutive lines that repeats, word for word, an
 * earlier run of the same encounter is an ingest duplicate (the live replay re-sent S1–S5 as
 * S25–S29), carried once. A line a ledger fact cites is never omitted.
 */
export function collapseRepeatedSegments(
  segments: ReadonlyArray<{ segmentSeq: number; text: string }>,
  encounterSeq: number,
  isCited: (index: number) => boolean,
): CollapsedSegments {
  const keys = segments.map((segment) => normaliseLine(segment.text));
  const runs = repeatedRuns(keys, (start, end) => {
    if (end - start < MIN_REPEATED_SEGMENTS) return false;
    for (let k = start; k < end; k += 1) if (isCited(k)) return false;
    return true;
  });
  const kept = new Set(segments.map((_, index) => index));
  const markers = new Map<number, string>();
  for (const run of runs) {
    for (let k = run.start; k < run.end; k += 1) kept.delete(k);
    const span = (from: number, to: number) => `S${segments[from].segmentSeq}–S${segments[to].segmentSeq}`;
    const length = run.end - run.start;
    markers.set(
      run.start,
      `(${span(run.start, run.end - 1)} E${encounterSeq} repeat ${span(run.firstStart, run.firstStart + length - 1)} word for word — omitted)`,
    );
  }
  return { kept, markers };
}

/** `BP 152/94 mmHg [S17 E1], HR 88 bpm [S17 E1]` — the visit's spoken readings, each cited. */
export function renderTodayVitals(readings: readonly StatedReading[]): string | null {
  if (readings.length === 0) return null;
  return `Vitals stated in this consultation: ${readings.map((reading) => `${reading.text} [${reading.label}]`).join(', ')}`;
}

/**
 * The deterministic facts section the platform appends to every stored final note, after the
 * model's own sections. It restates the transcript's facts, so a stored note fed back into a prompt
 * (the draft blocks, a prior visit's note in the history) drops it — the Today block is the one
 * place those facts are carried.
 */
export const RECORDED_FACTS_SECTION_TITLE = "Today's Recorded Facts";

/** The note heading rule (`## Title`, `**Title**`, `**Title:**`), as `splitHeadedNote` reads one. */
const RECORDED_FACTS_HEADING = /^\s{0,3}(?:#{1,6}\s+|\*\*)today['’]s recorded facts(?:\*\*)?\s*:?\s*(?:\*\*)?\s*$/i;
const ANY_HEADING = /^\s{0,3}(?:#{1,6}\s+\S|\*\*[^*].{0,78}\*\*\s*:?\s*$)/;

export function isRecordedFactsTitle(title: string): boolean {
  return title.replace(/[’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase() === RECORDED_FACTS_SECTION_TITLE.toLowerCase();
}

/** The text with a `## Today's Recorded Facts` section (up to the next heading) removed. */
export function withoutRecordedFactsSection(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (RECORDED_FACTS_HEADING.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && ANY_HEADING.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.length === lines.length ? text : out.join('\n').trim();
}
