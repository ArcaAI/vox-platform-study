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

/**
 * The platform's conservative token estimate, `ceil(utf8Bytes / 2)` (only ever over-counts) — the
 * same rule as `estimateTokens` in `text-token-count.client`, restated here so this pure module
 * imports nothing that reaches the HTTP client (that import closes a module cycle).
 */
export function estimatePromptTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 2);
}

/** The label of an earlier-record block: the block's own name, marked as not this consultation. */
export function historyLabel(label: string): string {
  return `${HISTORY_LABEL_PREFIX}${label}`;
}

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

/** The words a line that only reports a reading is made of, besides the reading itself. */
const READING_ONLY_WORDS: ReadonlySet<string> = new Set(
  (
    'bp b p blood pressure hr heart pulse rate rr respiratory respiration breathing temp temperature spo sp o oxygen ' +
    'saturation sats mmhg mm hg bpm min c f celsius fahrenheit degrees reading readings was were is are of the a ' +
    'recent latest last current today measured recorded vital vitals sign signs and with at'
  ).split(' '),
);

/**
 * TASK-1079 r10 (#3) — a line that only reports readings of the clinic vitals set, one or more ("Recent
 * blood pressure reading was 142/90 mmHg."): every number in it is one of those readings, and no other
 * word but the reading's own vocabulary is left.
 */
function onlyReportsClinicReadings(line: string, reference: ReadonlySet<string>): boolean {
  const stated = readingTexts(line);
  if (stated.length === 0 || !stated.every((text) => reference.has(text))) return false;
  const values = new Set(stated.flatMap((text) => text.match(/\d+(?:\.\d+)?(?:\/\d+)?/g) ?? []));
  const numbers = line.match(/\d+(?:\.\d+)?(?:\/\d+)?/g) ?? [];
  if (!numbers.every((number) => values.has(number))) return false;
  const words = line.toLowerCase().match(/[a-z]+/g) ?? [];
  return words.every((word) => READING_ONLY_WORDS.has(word));
}

const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;

/**
 * TASK-1079 r10 (#3) — the pre-summary without the lines that only restate the clinic vitals set the
 * results carry. The pre-summary is generated WITH that set as an input, yet sits in a block labelled
 * "History (not this consultation)": e2e r10 encounter 2's said "Recent blood pressure reading was
 * 142/90 mmHg" — the reading the clinic sent at that encounter's open — and the note wrote it as
 * "Earlier record: … 142/90 mmHg [R1]", or left the examination "Not discussed". The set is carried
 * once, as its cited result line. A heading the removal leaves with nothing under it goes too.
 * Unlike {@link restatesReadings} one reading is enough, so this applies to the pre-summary only: a
 * clinic sheet's lone "BP 142/90" is that sheet's own reading.
 */
export function withoutClinicReadingLines(text: string, reference: ReadonlySet<string>): string {
  if (reference.size === 0) return text;
  const lines = text.split('\n');
  const dropped = new Set(lines.flatMap((line, index) => (line.trim() && onlyReportsClinicReadings(line, reference) ? [index] : [])));
  if (dropped.size === 0) return text;
  const kept = (index: number) => !dropped.has(index) && lines[index]!.trim() !== '';
  // A heading ("- Diagnostics & Trends:") whose every child line was dropped.
  lines.forEach((line, index) => {
    if (dropped.has(index) || !/:\s*$/.test(line.trim())) return;
    let next = index + 1;
    let hadChild = false;
    while (next < lines.length && (!lines[next]!.trim() || indentOf(lines[next]!) > indentOf(line))) {
      if (lines[next]!.trim()) hadChild = true;
      if (kept(next)) return;
      next += 1;
    }
    if (hadChild) dropped.add(index);
  });
  const out: string[] = [];
  lines.forEach((line, index) => {
    if (dropped.has(index)) return;
    if (!line.trim() && (out.length === 0 || !out[out.length - 1]!.trim())) return;
    out.push(line);
  });
  return out.join('\n').trim();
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

/**
 * The client's previous visits as records, in their rendered order (newest first). A record starts
 * at its heading line (`<date> · <department> · <doctor> · <title>`, the shared reader's rendering)
 * after a blank line; a text with no such heading is one record.
 */
export function previousVisitRecords(text: string): string[] {
  const lines = text.split('\n');
  const records: string[][] = [];
  lines.forEach((line, index) => {
    const startsRecord = records.length === 0 || (line.includes(' · ') && index > 0 && !lines[index - 1].trim());
    if (startsRecord) records.push([line]);
    else records[records.length - 1].push(line);
  });
  return records.map((record) => record.join('\n').trim()).filter((record) => record.length > 0);
}

/**
 * The same-day earlier visits as records, in their rendered order (oldest first): one per `### Earlier
 * visit today` block, and one per `### Encounter <n> of this consultation` block the live lane adds
 * for the consultation's own earlier encounters (TASK-1068).
 */
export function sameDayPrequelRecords(text: string): string[] {
  const records: string[][] = [];
  for (const line of text.split('\n')) {
    if (records.length === 0 || /^###\s+(?:Earlier visit today|Encounter \d+ of this consultation)\b/i.test(line)) records.push([line]);
    else records[records.length - 1].push(line);
  }
  return records.map((record) => record.join('\n').trim()).filter((record) => record.length > 0);
}

/** Left in a history block that lost records to the prompt budget. */
export function historyOmittedMarker(count: number): string {
  return `(${count} older history record${count === 1 ? '' : 's'} omitted to fit the prompt budget)`;
}

export interface HistoryForBudget {
  previousVisits: string;
  sameDayPrequel: string;
}

/**
 * Remove whole history records, OLDEST first, until at least `excessTokens` (the platform estimate,
 * {@link estimatePromptTokens}) are gone: the previous visits from the oldest (rendered newest first, so
 * from the end), then the same-day earlier visits from the oldest (rendered oldest first, so from
 * the start). A block that lost records says how many in one marker line. Nothing but these two
 * history blocks is ever cut, and a record is never cut in half.
 */
export function trimHistoryOldestFirst(history: HistoryForBudget, excessTokens: number): HistoryForBudget & { omittedRecords: number } {
  const previous = previousVisitRecords(history.previousVisits);
  const prequel = sameDayPrequelRecords(history.sameDayPrequel);
  const size = (block: HistoryForBudget) => estimatePromptTokens(block.previousVisits) + estimatePromptTokens(block.sameDayPrequel);
  const before = size(history);
  let current: HistoryForBudget = { ...history };
  let droppedPrevious = 0;
  let droppedPrequel = 0;
  const render = (records: string[], dropped: number, keep: (records: string[]) => string[], original: string) => {
    if (dropped === 0) return original;
    return [...keep(records), historyOmittedMarker(dropped)].join('\n\n');
  };
  while (excessTokens > 0 && before - size(current) < excessTokens) {
    if (droppedPrevious < previous.length) droppedPrevious += 1;
    else if (droppedPrequel < prequel.length) droppedPrequel += 1;
    else break;
    current = {
      previousVisits: render(previous, droppedPrevious, (records) => records.slice(0, records.length - droppedPrevious), history.previousVisits),
      sameDayPrequel: render(prequel, droppedPrequel, (records) => records.slice(droppedPrequel), history.sameDayPrequel),
    };
  }
  return { ...current, omittedRecords: droppedPrevious + droppedPrequel };
}
