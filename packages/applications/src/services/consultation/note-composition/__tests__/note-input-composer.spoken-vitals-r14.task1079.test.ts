/**
 * TASK-1079 round 14 lane K — the readings encounter 2 speaks, against the vitals its open sent.
 *
 * e2e r14 (consultation 01a15384…, R14B): the revisit `open` sent vitals 146/90 · HR 82 (a `vitals`
 * item stored on encounter 2), and encounter 2's transcript said "The nurse checked your blood
 * pressure again. It is 146/90, and your pulse is 82" (S66 E2).
 *
 * (a) The BP value is in the sentence AFTER the one naming the blood pressure: the stated-vitals
 *   pattern stops at the full stop, so only "HR 82 bpm [S66 E2]" was read (the recorded facts said
 *   "Vitals: HR 82 bpm [S66 E2]" and encounter 1's 152/94 stayed the visit's BP). Mirrors lane P's
 *   harness rule (coverage.py `_line_readings`): a line naming the BP reads its ONE paired value from
 *   later in the same utterance.
 * (b) The "Vitals measured for the current visit (Encounter N …) … [R1]" Today row was suppressed
 *   once the encounter spoke ANY vital it carries — even the same value. The row now keeps every
 *   vital the encounter does not speak, and a spoken vital whose value equals the measured one; only
 *   a vital spoken with another value leaves it.
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { readingsStatedIn } from '../stated-vitals';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });

const FOLLOW_UP = [
  { key: 'interval', title: 'Interval Since Last Visit' },
  { key: 'complaints', title: 'Presenting Complaints & Updates' },
  { key: 'exam', title: 'Clinical Examination Updates' },
  { key: 'investigations', title: 'Investigations Compared' },
  { key: 'plan', title: 'Plan of Care – Current' },
];

/** e2-R14B.jsonl, encounter 1 (verbatim lines). */
const ENCOUNTER_1 = [
  { seq: 5, text: 'For the last two days I have had a tightness in my chest.' },
  { seq: 32, text: 'Your blood pressure at 152/94. and your pulse is 88' },
  { seq: 38, text: 'I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes.' },
];
/** e2-R14B.jsonl, encounter 2 (verbatim lines). */
const S66 = 'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82';
const ENCOUNTER_2 = [
  { seq: 53, text: 'Your HbA1c is 9.2%. So your diabetes is not well controlled' },
  { seq: 66, text: S66 },
  { seq: 68, text: 'For the blood pressure, I am starting amlodipine 5mg once daily' },
];

/** The vitals the revisit open sent (bloodPressure 146/90, heartRate 82), as the clinic line renders them. */
const OPEN_VITALS = 'Measured vitals: BP 146/90 mmHg · HR 82 bpm';

function snapshot(encounter2 = ENCOUNTER_2): NoteSourceSnapshot {
  const segs = (list: Array<{ seq: number; text: string }>) =>
    list.map((s) => ({ id: `seg-${s.seq}`, versionNumber: 1, segmentSeq: s.seq, speaker: 'Unknown', t0Ms: s.seq * 1000, text: s.text }));
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: FOLLOW_UP,
    encounters: [
      { seq: 1, visitType: 'new-visit', segments: segs(ENCOUNTER_1), ledger: null, startedAt: '2026-10-19T09:36:00.000Z' },
      { seq: 2, visitType: 'revisit', segments: segs(encounter2), ledger: null, startedAt: '2026-10-19T09:42:00.000Z' },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [{ itemId: 'vitals-item', versionNumber: 1, text: OPEN_VITALS, clinicVitals: true, encounterSeq: 2 }],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-10-19',
  };
}

async function compose(snap: NoteSourceSnapshot) {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  return {
    line: plan.blocks.find((block) => block.role === 'results')?.content ?? '',
    today: plan.blocks.find((block) => block.key === 'today')?.content ?? '',
  };
}

const row = (values: string) =>
  `Vitals measured for the current visit (Encounter 2, 2026-10-19 09:42 UTC), sent by the clinic at its start: ${values} [R1] — this visit's readings`;

describe('(a) a BP the line names and reads out in its next sentence', () => {
  it('"blood pressure again. It is 146/90, and your pulse is 82" states BP 146/90 and HR 82', () => {
    expect(readingsStatedIn([{ label: 'S66 E2', text: S66 }]).map((reading) => reading.text)).toEqual(['HR 82 bpm', 'BP 146/90 mmHg']);
  });

  it('a line naming the blood pressure with no paired value states none', () => {
    expect(readingsStatedIn([{ label: 'S68 E2', text: 'For the blood pressure, I am starting amlodipine 5mg once daily' }])).toEqual([]);
  });

  it('two different paired values after the name are ambiguous: no BP', () => {
    const text = 'I checked the blood pressure twice. First 150/95, then 140/90.';
    expect(readingsStatedIn([{ label: 'S1', text }]).filter((reading) => reading.vital === 'BP')).toEqual([]);
  });

  it('a pair that is not a blood pressure (the lower value first) is not read as one', () => {
    const text = 'About your blood pressure. Take 1/2 of the tablet.';
    expect(readingsStatedIn([{ label: 'S1', text }])).toEqual([]);
  });

  it('encounter 2 states this visit’s BP in the Today block, not encounter 1’s 152/94', async () => {
    const { today } = await compose(snapshot());

    expect(today).toContain('Vitals stated in this consultation: HR 82 bpm [S66 E2], BP 146/90 mmHg [S66 E2]');
    expect(today).not.toContain('152/94');
  });
});

describe('(b) the measured row keeps the vitals the encounter does not contradict', () => {
  it('spoken values equal to the measured ones keep the row whole, and the results line is not marked superseded', async () => {
    const { line, today } = await compose(snapshot());

    expect(today).toContain(row('BP 146/90 mmHg · HR 82 bpm'));
    expect(line).toBe(`[R1] ${OPEN_VITALS}`);
  });

  it('a vital spoken with another value leaves the row; the unspoken one stays this visit’s', async () => {
    const { line, today } = await compose(
      snapshot([...ENCOUNTER_2.filter((s) => s.seq !== 66), { seq: 66, text: 'The nurse checked your blood pressure again. It is 138/84' }]),
    );

    expect(today).toContain(row('HR 82 bpm'));
    expect(today).not.toContain('sent by the clinic at its start: BP 146/90');
    expect(line).toMatch(/the BP stated in this consultation \(Today block\) supersede/);
    expect(line).not.toMatch(/HR are the clinic's earlier record/);
  });

  it('a spoken pulse equal to the measured one, the BP not spoken: the whole row stays', async () => {
    const { today } = await compose(snapshot([...ENCOUNTER_2.filter((s) => s.seq !== 66), { seq: 66, text: 'Your pulse is 82' }]));

    expect(today).toContain(row('BP 146/90 mmHg · HR 82 bpm'));
  });

  it('every carried vital spoken with another value: no row', async () => {
    const { today } = await compose(
      snapshot([...ENCOUNTER_2.filter((s) => s.seq !== 66), { seq: 66, text: 'Your BP now is 138/84 and your pulse is 76' }]),
    );

    expect(today).not.toContain('Vitals measured for the current visit');
    expect(today).toContain('BP 138/84 mmHg [S66 E2]');
  });
});
