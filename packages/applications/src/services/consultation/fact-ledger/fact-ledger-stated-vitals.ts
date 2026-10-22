import { readingsStatedIn, type StatedReading, type StatedVital } from '../note-composition/stated-vitals';
import type { LedgerFact } from './fact-ledger.schema';
import { isQuestionStatement } from './fact-statement-question';

/**
 * TASK-1092 w6c (F7, round 20) — vitals the CLINICIAN states, recorded by code.
 *
 * Round 20's encounter 1 had the doctor read out "152 over 94" and "your pulse is 88" (S36–38) and the
 * extractor returned no vital fact, so the recap's Findings was empty and the note's Recorded Facts had
 * no Vitals line. The extractor is a small model that drifts; a reading the clinician states in words is
 * a deterministic thing to read — the same parser the note composer and Recorded Facts use
 * ({@link readingsStatedIn}) — so any reading it did not record is added here, as a `vital` fact cited
 * to the line that states it.
 *
 * Only a CLINICIAN's line counts (a patient's "my pressure at home is usually 130/80" is a report, not
 * this visit's measurement), and never a question ("Is your pressure usually 140/90?"). A reading some
 * fact already states (same vital, same value) is left alone.
 */

export interface StatedVitalLine {
  itemId: string;
  label: string;
  text: string;
  speaker?: string | null;
  /** Index in render order. */
  position: number;
}

export type NewVitalFact = { fact: Omit<LedgerFact, 'factId'>; position: number };

/** Speakers that are the patient's side of the room. Everyone else (a doctor, a nurse, an undiarized line) may state a measurement. */
const NOT_A_CLINICIAN =
  /^(?:patient|pt|relative|family|wife|husband|spouse|attender|attendant|caregiver|carer|mother|father|daughter|son|friend|visitor)(?![a-z])/i;

const KEY_OF: Readonly<Record<StatedVital, string>> = {
  BP: 'vital:blood_pressure',
  HR: 'vital:heart_rate',
  RR: 'vital:respiratory_rate',
  Temp: 'vital:temperature',
  SpO2: 'vital:oxygen_saturation',
};

/** `BP 152/94 mmHg` → `{ value: '152/94', unit: 'mmHg' }`. */
function numbersOf(reading: StatedReading): Array<{ value: string; unit?: string }> {
  const match = /^\S+\s+(\S+)(?:\s+(.+))?$/.exec(reading.text);
  if (!match) return [];
  return match[2] ? [{ value: match[1]!, unit: match[2] }] : [{ value: match[1]! }];
}

/**
 * The vital facts to add: each reading a clinician line states that no existing fact states.
 * `existing` are the extractor's facts (citations are item ids); `lines` are every rendered line.
 */
export function statedVitalFacts(
  lines: readonly StatedVitalLine[],
  existing: ReadonlyArray<Pick<LedgerFact, 'kind' | 'statement' | 'citations'>>,
): NewVitalFact[] {
  const textOf = new Map(lines.map((line) => [line.itemId, line.text] as const));
  const covered = new Set<string>();
  for (const fact of existing) {
    const sources = [{ label: '', text: fact.statement }];
    if (fact.kind === 'vital') for (const id of fact.citations) if (textOf.has(id)) sources.push({ label: '', text: textOf.get(id)! });
    for (const reading of readingsStatedIn(sources)) covered.add(reading.text);
  }

  const added: NewVitalFact[] = [];
  for (const line of lines) {
    if (line.speaker && NOT_A_CLINICIAN.test(line.speaker.trim())) continue;
    if (isQuestionStatement(line.text)) continue;
    for (const reading of readingsStatedIn([{ label: line.label, text: line.text }])) {
      if (covered.has(reading.text)) continue;
      covered.add(reading.text);
      added.push({
        position: line.position,
        fact: {
          key: KEY_OF[reading.vital],
          kind: 'vital',
          statement: reading.text,
          critical: false,
          numbers: numbersOf(reading),
          aliases: [],
          citations: [line.itemId],
        },
      });
    }
  }
  return added;
}
