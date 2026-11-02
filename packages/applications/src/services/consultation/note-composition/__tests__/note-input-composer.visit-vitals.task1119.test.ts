/**
 * TASK-1119 AC-1, AC-3 — "this visit's vitals" is decided by date, not by how many encounters spoke.
 *
 * TASK-1118 F-17(c), F-25: the set GEN sent at a first encounter's open (recordedAt 2026-11-02) was
 * written as "Earlier record (2026-05-05, 2026-03-10)". The composer returned no visit set for one
 * spoken encounter, and its directive said every vital is an earlier record. Readings are synthetic
 * (TASK-1118 `testdata/GEN.json`).
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { stoppedMedicationRegister } from '../medication-status';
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

const HEADINGS = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'exam', title: 'Physical Examination' },
  { key: 'plan', title: 'Plan of Care' },
];
const HISTORY =
  '2026-05-05 · GENERAL MEDICINE · Dr. A · Annual review\nO/E: BP 150/94 mmHg, PR 80/min, RR 16, SpO2 98% RA.\n\n' +
  '2026-03-10 · GENERAL MEDICINE · Dr. A · Follow-up\nO/E: BP 148/90, PR 82/min.';
const vitals = (recorded?: string) => `Measured vitals: BP 138/86 mmHg · HR 82 bpm · RR 16 /min · SpO2 97 %${recorded ? ` · recorded ${recorded}` : ''}`;

function snapshot(options: { text: string; encounterSeq?: number; day?: string; encounters?: number; spoken?: string[]; background?: NoteSourceSnapshot['background'] }): NoteSourceSnapshot {
  const seg = (seq: number, text: string) => ({ id: `seg-${seq}`, versionNumber: 1, segmentSeq: seq, speaker: 'Unknown', t0Ms: seq * 1000, text });
  const encounters: NoteSourceSnapshot['encounters'] = [
    { seq: 1, visitType: 'new-visit', segments: (options.spoken ?? ['Tingling in both soles for three months.']).map((text, at) => seg(at + 1, text)), ledger: null, startedAt: '2026-11-02T03:40:00.000Z' },
  ];
  if ((options.encounters ?? 1) > 1) encounters.push({ seq: 2, visitType: 'revisit', segments: [seg(9, 'The tingling is better.')], ledger: null, startedAt: '2026-11-02T06:40:00.000Z' });
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters,
    legacyTranscripts: [],
    preSummary: null,
    background: options.background ?? [{ key: 'previous_visits', label: 'Previous visits stated by the clinic', text: HISTORY }],
    results: [{ itemId: 'vitals-item', versionNumber: 1, text: options.text, clinicVitals: true, ...(options.encounterSeq !== undefined ? { encounterSeq: options.encounterSeq } : {}) }],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: options.day ?? '2026-11-02',
  };
}

async function compose(snap: NoteSourceSnapshot) {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  const today = plan.blocks.find((block) => block.key === 'today')?.content ?? '';
  const results = plan.blocks.find((block) => block.key === 'results');
  return { plan, today, results };
}

describe('AC-1 — vitals sent at a first encounter’s open, recorded on the consultation day', () => {
  it('the Today block gives them as this visit’s readings and no line calls them an earlier record', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-11-02T09:10:00+05:30'), encounterSeq: 1 }));
    expect(today).toContain('Vitals measured for the current visit (Encounter 1, 2026-11-02 03:40 UTC), sent by the clinic at its start: BP 138/86 mmHg');
    expect(today).toContain('write them under Physical Examination as today');
    expect(today).not.toContain('Every vital in the history and results blocks is an earlier record');
    expect(today).not.toContain('Earlier record (');
  });

  it('a visit opened the evening before in UTC (IST morning) is still the same day', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-11-02T09:10:00+05:30'), encounterSeq: 1, day: '2026-11-01' }));
    expect(today).toContain('Vitals measured for the current visit');
  });

  it('with no recordedAt they are this visit’s: the client sent them at this open', async () => {
    const { today } = await compose(snapshot({ text: vitals(), encounterSeq: 1 }));
    expect(today).toContain('Vitals measured for the current visit');
    expect(today).not.toContain('Every vital in the history and results blocks is an earlier record');
  });

  it('a later encounter whose same-day set stays stored on encounter 1 is this visit’s too', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-11-02T09:10:00+05:30'), encounterSeq: 1, encounters: 2 }));
    expect(today).toContain('Vitals measured for the current visit (Encounter 2');
  });
});

describe('AC-3 — a set recorded more than a day before the consultation stays an earlier record', () => {
  it('first encounter: the directive names it with its date (TASK-1079 r9 behaviour kept)', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-10-20'), encounterSeq: 1 }));
    expect(today).not.toContain('Vitals measured for the current visit');
    expect(today).toContain('Vitals stated in this consultation: none. Every vital in the history and results blocks is an earlier record');
    expect(today).toContain('Earlier record (2026-10-20)');
  });

  it('a recordedAt with a time is read as its date', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-10-20T09:10:00+05:30'), encounterSeq: 1 }));
    expect(today).not.toContain('Vitals measured for the current visit');
    expect(today).toContain('Earlier record (2026-10-20)');
  });

  it('a dated set with no consultation day to compare it to is not claimed for this visit', async () => {
    const snap = snapshot({ text: vitals('2026-11-02'), encounterSeq: 1 });
    const { today } = await compose({ ...snap, consultationDay: null });
    expect(today).not.toContain('Vitals measured for the current visit');
  });

  it('whatever encounter stored it', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-10-20'), encounterSeq: 2, encounters: 2 }));
    expect(today).not.toContain('Vitals measured for the current visit');
  });

  it('a set dated exactly one day before keeps the one day of slack', async () => {
    const { today } = await compose(snapshot({ text: vitals('2026-11-01'), encounterSeq: 1 }));
    expect(today).toContain('Vitals measured for the current visit');
  });
});

describe('the plan carries the register', () => {
  const STOPPED = '2026-07-14 · GENERAL MEDICINE · Dr. A · Follow-up\nOn Tab Glimepiride 2 mg OD. STOP Tab Glimepiride 2 mg (hypoglycaemia).';
  const background = [{ key: 'previous_visits', label: 'Previous visits stated by the clinic', text: STOPPED }];

  it('names the drug and its date, and the directive says so', async () => {
    const { plan } = await compose(snapshot({ text: vitals(), encounterSeq: 1, background }));
    expect(plan.stoppedMedications).toEqual(
      stoppedMedicationRegister({ records: [{ date: '2026-07-14', text: STOPPED }], todayLines: [], consultationDay: '2026-11-02' }),
    );
    expect(plan.stoppedMedications?.[0]).toMatchObject({ drug: 'glimepiride', stoppedOn: '2026-07-14' });
    expect(plan.blocks.find((block) => block.key === 'today')?.content).toContain('Stopped in an earlier record and not restarted: glimepiride (oral, stopped 2026-07-14)');
  });

  it('today’s transcript restarting it takes it off', async () => {
    const { plan, today } = await compose(snapshot({ text: vitals(), encounterSeq: 1, background, spoken: ['We will restart glimepiride one milligram with breakfast.'] }));
    expect(plan.stoppedMedications ?? []).toEqual([]);
    expect(today).not.toContain('Stopped in an earlier record');
  });

  it('a plan with no stopped drug carries no field, and keeps its digest', async () => {
    const { plan } = await compose(snapshot({ text: vitals(), encounterSeq: 1 }));
    expect(plan).not.toHaveProperty('stoppedMedications');
  });

  it('a different register is a different digest', async () => {
    const stopped = await compose(snapshot({ text: vitals(), encounterSeq: 1, background }));
    const none = await compose(snapshot({ text: vitals(), encounterSeq: 1, background, spoken: ['We will restart glimepiride one milligram with breakfast.'] }));
    expect(stopped.plan.inputDigest).not.toEqual(none.plan.inputDigest);
  });
});
