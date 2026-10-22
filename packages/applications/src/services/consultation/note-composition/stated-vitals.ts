import { temperatureUnitOf } from '../context/client-clinical-context';

/**
 * The vital readings an encounter's transcript STATES ("your blood pressure today is 152/94 and your
 * pulse is 88"), each with the transcript line that states it.
 *
 * Used to mark the clinic's typed vitals set as superseded for the encounter: a reading the doctor
 * reads out in the room is today's, a set the clinic sent at open may be a year old. Deterministic
 * and deliberately narrow — a vital keyword followed, within a short clause, by its value — so a
 * number that is not a reading is never mistaken for one.
 */

export type StatedVital = 'BP' | 'HR' | 'RR' | 'Temp' | 'SpO2';

export interface StatedReading {
  vital: StatedVital;
  /** As the clinic line prints it: `BP 152/94 mmHg`, `HR 88 bpm`, `Temp 98.6 °F`. */
  text: string;
  /** The citation label of the line that states it: `S17 E1`. */
  label: string;
  /** The encounter whose transcript states it, when the caller read more than one. */
  encounterSeq?: number;
}

const NO_LETTER_BEFORE = '(?<![a-z])';
const NO_LETTER_AFTER = '(?![a-z])';
/** The clause between the keyword and its value: no sentence end, no other number. */
const GAP = '[^.;!?\\d]{0,30}?';

const PATTERNS: ReadonlyArray<{ vital: StatedVital; pattern: RegExp; render: (match: RegExpExecArray) => string | null }> = [
  {
    vital: 'BP',
    pattern: new RegExp(
      `${NO_LETTER_BEFORE}(?:bp|b\\.p\\.?|blood pressure)${NO_LETTER_AFTER}${GAP}(\\d{2,3})\\s*(?:/|over|by)\\s*(\\d{2,3})(?!\\d)`,
      'g',
    ),
    render: (m) => `BP ${m[1]}/${m[2]} mmHg`,
  },
  {
    vital: 'HR',
    pattern: new RegExp(`${NO_LETTER_BEFORE}(?:pulse(?: rate)?|heart rate|hr)${NO_LETTER_AFTER}${GAP}(\\d{2,3})(?!\\d|\\.\\d|\\s*/)`, 'g'),
    render: (m) => `HR ${m[1]} bpm`,
  },
  {
    vital: 'RR',
    pattern: new RegExp(
      `${NO_LETTER_BEFORE}(?:respiratory rate|respiration rate|breathing rate|rr)${NO_LETTER_AFTER}${GAP}(\\d{1,2})(?!\\d|\\.\\d)`,
      'g',
    ),
    render: (m) => `RR ${m[1]} /min`,
  },
  {
    vital: 'Temp',
    pattern: new RegExp(
      `${NO_LETTER_BEFORE}(?:temperature|temp)${NO_LETTER_AFTER}${GAP}(\\d{2,3}(?:\\.\\d)?)(?!\\d)\\s*(?:°\\s*|degrees?\\s*)?(celsius|fahrenheit|c|f)?${NO_LETTER_AFTER}`,
      'g',
    ),
    render: (m) => {
      const value = Number(m[1]);
      const stated = m[2]?.[0];
      const unit = stated === 'c' ? '°C' : stated === 'f' ? '°F' : temperatureUnitOf(value);
      return unit ? `Temp ${m[1]} ${unit}` : null;
    },
  },
  {
    vital: 'SpO2',
    pattern: new RegExp(
      `${NO_LETTER_BEFORE}(?:spo2|sp o2|oxygen saturation|o2 saturation|saturation|sats)${NO_LETTER_AFTER}${GAP}(\\d{2,3})(?!\\d|\\.\\d)`,
      'g',
    ),
    render: (m) => `SpO2 ${m[1]} %`,
  },
];

/**
 * Every reading the lines state, first statement of each vital and value only, in line order.
 * `lines` are the encounter's transcript lines with the label each is cited by.
 */
export function readingsStatedIn(lines: ReadonlyArray<{ label: string; text: string }>): StatedReading[] {
  const readings: StatedReading[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    const text = line.text.toLowerCase().replace(/\s+/g, ' ');
    const stated: Array<{ vital: StatedVital; rendered: string }> = [];
    for (const { vital, pattern, render } of PATTERNS) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        const rendered = render(match);
        if (rendered) stated.push({ vital, rendered });
      }
    }
    if (!stated.some((reading) => reading.vital === 'BP')) {
      const later = laterSentenceBp(text);
      if (later) stated.push({ vital: 'BP', rendered: later });
    }
    for (const { vital, rendered } of stated) {
      if (seen.has(rendered)) continue;
      seen.add(rendered);
      readings.push({ vital, text: rendered, label: line.label });
    }
  }
  return readings;
}

const BP_NAMED = new RegExp(`${NO_LETTER_BEFORE}(?:bp|b\\.p\\.?|blood pressure)${NO_LETTER_AFTER}`);
// TASK-1092 w6c — "152 over 94" reads out the same pair as "152/94" (the BP pattern above already accepts `over`).
const PAIRED_VALUE = /(?<![\d/.])(\d{2,3})\s*(?:\/|\bover\b)\s*(\d{2,3})(?![\d/]|\.\d)/g;

/**
 * TASK-1079 r14 — a line that names the blood pressure and reads its value out in a later sentence
 * ("The nurse checked your blood pressure again. It is 146/90, and your pulse is 82", e2e r14 S66 E2):
 * the BP pattern stops at the full stop. One transcript line is one utterance, so its ONE paired value
 * after the name (systolic above diastolic) is the BP. `null` when the line names none, or reads out
 * no pair or more than one. Only for a line the BP pattern finds no reading in. Mirrors the harness
 * (coverage.py `_line_readings`).
 */
function laterSentenceBp(text: string): string | null {
  const named = BP_NAMED.exec(text);
  if (!named) return null;
  const pairs = new Set<string>();
  PAIRED_VALUE.lastIndex = named.index + named[0].length;
  for (let match = PAIRED_VALUE.exec(text); match; match = PAIRED_VALUE.exec(text)) {
    if (Number(match[1]) > Number(match[2])) pairs.add(`${match[1]}/${match[2]}`);
  }
  return pairs.size === 1 ? `BP ${[...pairs][0]} mmHg` : null;
}

/**
 * The visit's readings: each vital as the most recent encounter whose transcript states it states
 * it, latest encounter first. Every encounter of a consultation is the same visit, so a reading
 * read out in encounter 1 is still the visit's when encounter 2 (a results review) states none.
 */
export function visitReadings(encounters: ReadonlyArray<{ seq: number; lines: ReadonlyArray<{ label: string; text: string }> }>): StatedReading[] {
  return latestReadings(encounters.map((encounter) => ({ seq: encounter.seq, readings: readingsStatedIn(encounter.lines) })));
}

/** {@link visitReadings} over readings already read, per encounter. */
export function latestReadings(encounters: ReadonlyArray<{ seq: number; readings: readonly StatedReading[] }>): StatedReading[] {
  const readings: StatedReading[] = [];
  const taken = new Set<StatedVital>();
  for (const encounter of [...encounters].sort((a, b) => b.seq - a.seq)) {
    const stated = encounter.readings.filter((reading) => !taken.has(reading.vital));
    for (const reading of stated) {
      readings.push({ ...reading, encounterSeq: encounter.seq });
      taken.add(reading.vital);
    }
  }
  return readings;
}

/** The vitals a clinic line carries, by the prefix its renderer prints (`BP `, `HR `, …). */
function vitalsCarriedBy(clinicLine: string): Set<StatedVital> {
  const carried = new Set<StatedVital>();
  for (const vital of ['BP', 'HR', 'RR', 'Temp', 'SpO2'] as const) {
    if (new RegExp(`(?:^|[\\s:·])${vital} `).test(clinicLine)) carried.add(vital);
  }
  return carried;
}

/**
 * The clinic's vitals line, marked as superseded for this visit by the readings this
 * consultation's transcript states. The readings themselves (each cited) are carried ONCE, in the
 * note plan's Today block — not repeated here. Unchanged when no reading is one the line carries.
 */
export function withSupersedingReadings(
  clinicLine: string,
  readings: readonly StatedReading[],
  options: { measuredThisVisit?: boolean } = {},
): string {
  const carried = vitalsCarriedBy(clinicLine);
  if (options.measuredThisVisit) {
    // TASK-1079 r14 — a set the clinic measured at this visit's start is this visit's: a reading that
    // repeats its value confirms it, one of another value supersedes that vital only, and the vitals
    // it carries that nobody contradicts stay this visit's measured readings.
    const contradicted = [...new Set(contradictingReadings(clinicLine, readings).map((reading) => reading.vital))];
    if (contradicted.length === 0) return clinicLine;
    const head = `${clinicLine} — measured at this visit's start: the ${contradicted.join(', ')} stated in this consultation (Today block) supersede it.`;
    const others = [...carried].filter((vital) => !contradicted.includes(vital));
    return others.length === 0 ? head : `${head} Its ${others.join(', ')} stay this visit's measured readings.`;
  }
  const vitals = [...new Set(readings.filter((reading) => carried.has(reading.vital)).map((reading) => reading.vital))];
  if (vitals.length === 0) return clinicLine;
  const head = `${clinicLine} — clinic record, not this visit's reading: the ${vitals.join(', ')} stated in this consultation (Today block) supersede it.`;
  // TASK-1073 — and the values it carries that the transcript does NOT state are still the clinic's
  // older record: "the BP … supersede it" alone left "HR 74 bpm [R1]" reading as this visit's pulse.
  const others = [...carried].filter((vital) => !vitals.includes(vital));
  if (others.length === 0) return head;
  const recorded = /recorded (\d{4}-\d{2}-\d{2})/.exec(clinicLine)?.[1];
  return `${head} Its ${others.join(', ')} are the clinic's earlier record${recorded ? ` (${recorded})` : ''}, never this visit's vitals.`;
}

/**
 * TASK-1079 r14 — the readings that contradict a clinic vitals line: each of a vital the line carries,
 * when no reading of that vital states the line's own value. A spoken "146/90" against a measured
 * BP 146/90 confirms it; a spoken 138/84 contradicts it.
 */
export function contradictingReadings(clinicLine: string, readings: readonly StatedReading[]): StatedReading[] {
  const carried = vitalsCarriedBy(clinicLine);
  const measured = new Set(readingsStatedIn([{ label: '', text: clinicLine }]).map((reading) => reading.text));
  const confirmed = new Set(readings.filter((reading) => measured.has(reading.text)).map((reading) => reading.vital));
  return readings.filter((reading) => carried.has(reading.vital) && !confirmed.has(reading.vital));
}

/**
 * TASK-1079 r14 — the clinic line's values without those of the given vitals (`BP 146/90 mmHg · HR 82
 * bpm` less BP is `HR 82 bpm`); `null` when no value of a vital is left.
 */
export function clinicValuesWithout(values: string, vitals: readonly StatedVital[]): string | null {
  const kept = values.split(/\s*·\s*/).filter((part) => part && !vitals.some((vital) => part.startsWith(`${vital} `)));
  const line = kept.join(' · ');
  return vitalsCarriedBy(` ${line}`).size > 0 ? line : null;
}
