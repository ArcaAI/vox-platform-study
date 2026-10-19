import { readingsStatedIn } from '../../note-composition/stated-vitals';

/**
 * TASK-1075 item 1 — a live EXAMINATION section keeps only the vital readings THIS encounter states.
 *
 * The prompt's "Vitals stated today" block (TASK-1074) is advice; e2e r4 live drafts still wrote
 * "General Exam: BP 100/80 mmHg, HR 74 bpm, RR 18 /min, Temp 97.8 °F, SpO2 97 %, Wt 78.7 KG, Ht 169 cm."
 * — the anaesthesia case sheet's set mixed with the clinic's Recent Vitals, which the D-GROUND guard
 * keeps because no SINGLE reference supports the whole sentence — and, in encounter 2, encounter 1's
 * BP as "Vitals recorded for this visit". This is the deterministic rule:
 *
 * - a reading (BP, pulse/HR/PR, RR, temperature, SpO2, weight, height) whose numbers this encounter's
 *   transcript (and the clinician's notes) never says is taken out of the sentence;
 * - one the same day's earlier visit states is written once, as `Earlier visit today: <reading>.`;
 * - what is left of the sentence stays when it still carries a reading or a finding of two words or
 *   more ("General Exam: Chest clear."), and is dropped when it is only a lead-in ("General Exam:").
 *
 * Lenient on purpose where it keeps: a reading is this encounter's when its numbers occur anywhere in
 * the transcript. Readings spoken only in words are not recognised (the finalizer still writes them).
 */

const EXAM_SECTION = /\b(?:exam|examinations?|vitals?)\b/;
const PRIOR_SECTION = /\b(?:previous|last|prior|past|history)\b/;

/** An examination / vitals section for THIS visit (a prior-visit section is not one). */
export function isExamSection(key: string, title: string): boolean {
  const words = ` ${`${key} ${title}`.toLowerCase().replace(/[_\-‐‑–]+/g, ' ')} `;
  return !PRIOR_SECTION.test(words) && EXAM_SECTION.test(words);
}

type Vital = 'BP' | 'HR' | 'RR' | 'Temp' | 'SpO2' | 'Wt' | 'Ht';

const BEFORE = '(?<![a-z0-9])';
const AFTER = '(?![a-z])';
/** Between a keyword and its value: no digit, no sentence end, no line break. */
const GAP = '[^.;!?\\d\\n]{0,24}?';

const READINGS: ReadonlyArray<{ vital: Vital; pattern: RegExp }> = [
  {
    vital: 'BP',
    pattern: new RegExp(
      `${BEFORE}(?:bp|b\\.p\\.?|blood pressure)${AFTER}${GAP}(\\d{2,3})\\s*(?:/|over|by)\\s*(\\d{2,3})(?!\\d)(?:\\s*mm\\s*hg${AFTER})?`,
      'gi',
    ),
  },
  {
    vital: 'HR',
    pattern: new RegExp(
      `${BEFORE}(?:hr|heart rate|pulse(?: rate)?|pr|p\\.r\\.?)${AFTER}(?!\\s*interval)${GAP}(\\d{2,3})(?!\\d|\\.\\d|\\s*/\\s*\\d)(?:\\s*(?:bpm|b/m|beats per minute|per minute|/min)${AFTER})?`,
      'gi',
    ),
  },
  {
    vital: 'RR',
    pattern: new RegExp(
      `${BEFORE}(?:rr|respiratory rate|respiration rate|resp rate)${AFTER}${GAP}(\\d{1,2})(?!\\d|\\.\\d)(?:\\s*(?:/min|breaths per minute|per minute)${AFTER})?`,
      'gi',
    ),
  },
  { vital: 'Temp', pattern: new RegExp(`${BEFORE}(?:temp|temperature)${AFTER}${GAP}(\\d{2,3}(?:\\.\\d+)?)(?!\\d)(?:\\s*°?\\s*[fc]${AFTER})?`, 'gi') },
  {
    vital: 'SpO2',
    pattern: new RegExp(
      `${BEFORE}(?:spo2|sp o2|spo₂|oxygen saturation|o2 sat(?:uration)?|saturation|sats?)${AFTER}${GAP}(\\d{2,3})(?!\\d|\\.\\d)(?:\\s*%)?`,
      'gi',
    ),
  },
  { vital: 'Wt', pattern: new RegExp(`${BEFORE}(?:wt|weight)${AFTER}${GAP}(\\d{2,3}(?:\\.\\d+)?)(?!\\d)(?:\\s*kgs?${AFTER})?`, 'gi') },
  { vital: 'Ht', pattern: new RegExp(`${BEFORE}(?:ht|height)${AFTER}${GAP}(\\d{2,3}(?:\\.\\d+)?)(?!\\d)(?:\\s*cms?${AFTER})?`, 'gi') },
];

interface Reading {
  readonly start: number;
  readonly end: number;
  readonly vital: Vital;
  readonly numbers: readonly string[];
}

function readingsIn(sentence: string): Reading[] {
  const found: Reading[] = [];
  for (const { vital, pattern } of READINGS) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(sentence); match; match = pattern.exec(sentence)) {
      found.push({ start: match.index, end: match.index + match[0].length, vital, numbers: match.slice(1).filter((n): n is string => !!n) });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Reading[] = [];
  for (const reading of found) if (!kept.some((other) => reading.start < other.end && other.start < reading.end)) kept.push(reading);
  return kept;
}

const NUMBER = /\d+(?:\.\d+)?/g;
const numbersOf = (text: string): Set<string> => new Set(text.match(NUMBER) ?? []);

/** Words a lead-in is made of: what is left of "General Exam: BP …" without its reading says nothing. */
const LEAD_IN_WORDS: ReadonlySet<string> = new Set(
  (
    'general exam examination examinations vitals vital signs sign recorded measured noted taken stated documented visit today current ' +
    'were was are the this for and with today findings parameters shows showed revealed reading readings his her their patient'
  ).split(' '),
);

function saysSomething(residue: string): boolean {
  const words = (residue.toLowerCase().match(/\d+(?:\.\d+)?|[a-z]+/g) ?? []).filter(
    (word) => /^\d/.test(word) || (word.length >= 3 && !LEAD_IN_WORDS.has(word)),
  );
  return words.length >= 2;
}

function tidy(text: string): string {
  return text
    .replace(/\(\s*\)/g, ' ')
    .replace(/[ \t]+,/g, ',')
    .replace(/,(?:\s*,)+/g, ',')
    .replace(/:\s*(?:,|and\b)\s*/gi, ': ')
    .replace(/(?:,|\band)\s*(?=[.;!?]|$)/gi, '')
    .replace(/,\s*and\s*,/gi, ',')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.;!?])/g, '$1')
    .trim();
}

export interface ExamVitalsGrounding {
  /** This encounter's whole transcript so far, plus the clinician's notes. */
  readonly transcript: string;
  /** The same day's earlier visit(s) block, when the encounter has one. */
  readonly sameDayPrequel?: string;
}

export interface GuardedExamText {
  readonly text: string;
  /** Sentences dropped whole (a lead-in left with no reading of today's). */
  readonly dropped: number;
  readonly changed: boolean;
}

/** `text` (an examination section's addition or revision) under the module's rule. */
export function withTodaysReadingsOnly(text: string, grounding: ExamVitalsGrounding): GuardedExamText {
  const spoken = numbersOf(grounding.transcript);
  const earlierToday = readingsStatedIn([{ label: 'earlier visit today', text: grounding.sameDayPrequel ?? '' }]).map((reading) => ({
    vital: reading.vital as Vital,
    numbers: [...(reading.text.match(NUMBER) ?? [])] as string[],
  }));
  const isEarlierToday = (reading: Reading) =>
    earlierToday.some((stated) => stated.vital === reading.vital && reading.numbers.every((number) => stated.numbers.includes(number)));

  let dropped = 0;
  let changed = false;
  const relabelled: string[] = [];
  const lines = text.split('\n').map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+(?=\S)/);
    const kept = sentences.flatMap((sentence) => {
      const readings = readingsIn(sentence);
      const foreign = readings.filter((reading) => !reading.numbers.every((number) => spoken.has(number)));
      if (foreign.length === 0) return [sentence];
      changed = true;
      for (const reading of foreign) {
        if (!isEarlierToday(reading)) continue;
        const written = sentence.slice(reading.start, reading.end).trim();
        if (!relabelled.includes(written)) relabelled.push(written);
      }
      let residue = sentence;
      for (const reading of [...foreign].reverse()) residue = `${residue.slice(0, reading.start)} ${residue.slice(reading.end)}`;
      residue = tidy(residue);
      const keepsAReading = readings.length > foreign.length;
      if (keepsAReading || saysSomething(residue.replace(/[.!?]+$/, ''))) {
        return [/[.!?]$/.test(residue) || !/[.!?]$/.test(sentence.trim()) ? residue : `${residue}.`];
      }
      dropped += 1;
      return [];
    });
    return kept.join(' ');
  });
  if (!changed) return { text, dropped: 0, changed: false };
  const body = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const earlier = relabelled.length > 0 ? `Earlier visit today: ${relabelled.join(', ')}.` : '';
  return { text: [body, earlier].filter((part) => part.length > 0).join(body && !body.includes('\n') ? ' ' : '\n'), dropped, changed: true };
}

// =================================================================================================
// TASK-1079 r13 lane V (b, d) — today's readings are never "Earlier record", and never written twice
// =================================================================================================

/** The `vital:numbers` keys of the readings `text` states (`BP:150/95`, `HR:84`). */
export function readingKeysOf(text: string): Set<string> {
  return new Set(readingsIn(text).map((reading) => `${reading.vital}:${reading.numbers.join('/')}`));
}

/** An "Earlier record" mark on a sentence: a lead label, or a parenthesised provenance. */
const EARLIER_RECORD_MARK =
  /\s*\((?:from |per |in )?(?:the )?(?:earlier|prior|previous|clinic|old) records?(?:[^)]*)?\)|^\s*(?:from the clinic record|clinic record|earlier record)(?:\s*\([^)]*\))?\s*[:\-–—]\s*/gi;

/**
 * e2e r13 (encounter 1): "General Exam: BP 150/95 mmHg (Earlier record)." — the BP the doctor read out
 * that morning (and the clinic measured at open), labelled as the clinic's earlier record. A sentence
 * whose every reading is today's (`today`: the numbers the transcript says or the visit measured) and
 * NOT the earlier record's (`record`: the numbers the record carries) loses the mark; a reading the
 * record does carry keeps it, however the transcript refers to it.
 */
export function withoutEarlierRecordOnTodaysReadings(text: string, today: ReadonlySet<string>, record: ReadonlySet<string>): string {
  if (!/\brecords?\b/i.test(text)) return text;
  return text
    .split('\n')
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+(?=\S)/)
        .map((sentence) => {
          const readings = readingsIn(sentence);
          if (readings.length === 0) return sentence;
          const todays = readings.every((reading) => reading.numbers.every((n) => today.has(n)) && !reading.numbers.every((n) => record.has(n)));
          if (!todays) return sentence;
          const cleaned = sentence.replace(EARLIER_RECORD_MARK, '').trim();
          return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
        })
        .join(' '),
    )
    .join('\n');
}

/**
 * e2e r13: the measured set written once, then "BP 150/95 mmHg." again on the next turn. A sentence that
 * only states readings (and lead-in words) the section already states is not written again.
 */
export function withoutRestatedReadings(text: string, held: string): string {
  const heldKeys = readingKeysOf(held);
  if (heldKeys.size === 0) return text;
  let changed = false;
  const lines = text.split('\n').map((line) =>
    line
      .split(/(?<=[.!?])\s+(?=\S)/)
      .filter((sentence) => {
        const readings = readingsIn(sentence);
        if (readings.length === 0 || !readings.every((reading) => heldKeys.has(`${reading.vital}:${reading.numbers.join('/')}`))) return true;
        let residue = sentence;
        for (const reading of [...readings].reverse()) residue = `${residue.slice(0, reading.start)} ${residue.slice(reading.end)}`;
        if (saysSomething(tidy(residue).replace(/[.!?]+$/, ''))) return true;
        changed = true;
        return false;
      })
      .join(' '),
  );
  if (!changed) return text;
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
