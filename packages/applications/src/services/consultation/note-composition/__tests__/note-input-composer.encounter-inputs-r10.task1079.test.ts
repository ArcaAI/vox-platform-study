/**
 * TASK-1079 round 10 lane K — note composition across the encounters of one consultation.
 *
 * e2e r10 (consultation 01a152b6…, encounter 1 new visit, encounter 2 revisit four minutes later):
 *
 * #3 — the revisit `open` sent vitals 142/90 · HR 78 (a `vitals` item stored on encounter 2). The plan's
 *   Today block named them as the current visit's measured readings, but the pre-summary — generated
 *   at that open with the same vitals as its input — said "Recent blood pressure reading was 142/90
 *   mmHg" inside a block labelled "History (not this consultation)". The note then wrote the reading
 *   as "Earlier record: … 142/90 mmHg [R1]" (v2) or not at all (v1, v3: "Not discussed" under
 *   Clinical Examination Updates). The pre-summary's restatement of the clinic set is dropped (the
 *   set is carried once, as its cited result line), and the Today line names the examination heading.
 *
 * #2 — the history rule ("A statement taken from a History block is the earlier record …") was read
 *   as covering encounter 1's facts and today's vitals: "Earlier record (2026-03-03): Metformin five
 *   hundred milligrams …" (said in encounter 1), "Earlier record (2026-10-19 05:51 UTC): chest
 *   tightness …", "Earlier record: No family history documented." The rule now says only the History
 *   blocks are earlier records, each with the date of the record it comes from, and that a line
 *   saying nothing was documented is not a record.
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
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

/** The BREN follow-up template of the live run. */
const FOLLOW_UP = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval', title: 'Interval Since Last Visit' },
  { key: 'review_previous_plan', title: 'Review of Previous Plan & Adherence' },
  { key: 'complaints', title: 'Presenting Complaints & Updates' },
  { key: 'exam', title: 'Clinical Examination Updates' },
  { key: 'investigations', title: 'Investigations Compared' },
  { key: 'treatment_history', title: 'Treatment History & Response' },
  { key: 'plan', title: 'Plan of Care – Current' },
];
/** The BREN new-visit template (a past-history home of its own). */
const NEW_VISIT = [
  { key: 'family', title: 'Family History' },
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'past_history', title: 'Past Medical & Surgical History' },
  { key: 'exam', title: 'Physical Examination' },
  { key: 'plan', title: 'Plan of Care' },
];

const ENCOUNTER_1 = [
  { seq: 2, text: 'I have had chest tightness for two days, mostly when I climb the stairs' },
  { seq: 7, text: 'Metformin five hundred milligrams twice daily for my diabetes' },
  { seq: 8, text: 'Your blood pressure today is 150/95' },
  { seq: 10, text: 'I am sending you for an ECG and a troponin blood test now' },
];
const ENCOUNTER_2 = [
  { seq: 13, text: 'your ECG is normal and the troponin is 12, which is normal.' },
  { seq: 17, text: 'I am increasing Metformin to 1000mg twice daily.' },
  { seq: 21, text: 'Review in 4 weeks.' },
];

/** The r10 encounter-2 pre-summary, verbatim in shape: it restates the vitals sent at that open. */
const PRE_SUMMARY = [
  'Pre-Summary of Medical History',
  '',
  '- Allergies & Contraindications:',
  '    - Penicillin (rash)',
  '',
  '- Confirmed & Provisional Diagnoses:',
  '    - Hypertension (known)',
  '',
  '- Family History:',
  '    - No family history documented',
  '',
  '- Diagnostics & Trends:',
  '    - Recent blood pressure reading was 142/90 mmHg.',
].join('\n');

const PREVIOUS_VISITS =
  '2026-03-03 · NEUROLOGY · Dr. JAMES HOWLETT · PATIENT CASE SHEET\nPatient reports occasional dizziness. Advised MRI Brain.\n\n' +
  '2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\nKnown hypertension, currently on amlodipine 5 mg once daily. BP 138/88.';

const VISIT_VITALS = 'Measured vitals: BP 142/90 mmHg · HR 78 bpm';

function snapshot(options: {
  vitalsEncounterSeq?: number | null;
  headings?: NoteSourceSnapshot['headings'];
  preSummary?: string | null;
  single?: boolean;
}): NoteSourceSnapshot {
  const segs = (list: Array<{ seq: number; text: string }>) =>
    list.map((s) => ({ id: `seg-${s.seq}`, versionNumber: 1, segmentSeq: s.seq, speaker: 'Unknown', t0Ms: s.seq * 1000, text: s.text }));
  const encounters: NoteSourceSnapshot['encounters'] = [
    { seq: 1, visitType: 'new-visit', segments: segs(ENCOUNTER_1), ledger: null, startedAt: '2026-10-19T05:51:00.000Z' },
  ];
  if (!options.single)
    encounters.push({ seq: 2, visitType: 'revisit', segments: segs(ENCOUNTER_2), ledger: null, startedAt: '2026-10-19T05:54:00.000Z' });
  const preSummary = options.preSummary === undefined ? PRE_SUMMARY : options.preSummary;
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: options.headings ?? FOLLOW_UP,
    encounters,
    legacyTranscripts: [],
    preSummary: preSummary ? { itemId: 'pre-1', versionNumber: 1, text: preSummary } : null,
    background: [{ key: 'previous_visits', label: 'Previous visits stated by the clinic', text: PREVIOUS_VISITS }],
    results: [
      {
        itemId: 'vitals-item',
        versionNumber: 1,
        text: VISIT_VITALS,
        clinicVitals: true,
        ...(options.vitalsEncounterSeq !== undefined ? { encounterSeq: options.vitalsEncounterSeq } : {}),
      },
    ],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-10-19',
  };
}

async function compose(snap: NoteSourceSnapshot) {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  return {
    plan,
    preSummary: plan.blocks.find((block) => block.key === 'pre_summary')?.content ?? '',
    previousVisits: plan.blocks.find((block) => block.key === 'previous_visits')?.content ?? '',
    today: plan.blocks.find((block) => block.key === 'today')?.content ?? '',
    directive: plan.calls[0]!.directive,
  };
}

describe('#3 — the pre-summary never carries the clinic vitals set as an earlier record', () => {
  it('drops the pre-summary line restating this visit’s measured BP (and its emptied heading); the rest stays', async () => {
    const { preSummary, previousVisits } = await compose(snapshot({ vitalsEncounterSeq: 2 }));

    expect(preSummary).not.toContain('142/90');
    expect(preSummary).not.toContain('Diagnostics & Trends');
    expect(preSummary).toContain('Hypertension (known)');
    expect(preSummary).toContain('Penicillin (rash)');
    // The clinic's own sheets are untouched: an older reading stays the earlier record it is.
    expect(previousVisits).toContain('BP 138/88');
  });

  it('a pre-summary line carrying anything else besides the reading stays', async () => {
    const text = `${PRE_SUMMARY}\n    - BP 142/90 mmHg, started on amlodipine 5 mg in 2025 for hypertension and reviewed twice since.`;
    const { preSummary } = await compose(snapshot({ vitalsEncounterSeq: 2, preSummary: text }));

    expect(preSummary).toContain('BP 142/90 mmHg, started on amlodipine 5 mg in 2025');
    expect(preSummary).not.toContain('Recent blood pressure reading was 142/90 mmHg.');
  });

  it('a reading that is not the clinic set’s stays (an earlier record of another value)', async () => {
    const text = PRE_SUMMARY.replace('142/90', '138/88');
    const { preSummary } = await compose(snapshot({ vitalsEncounterSeq: 2, preSummary: text }));

    expect(preSummary).toContain('Recent blood pressure reading was 138/88 mmHg.');
  });
});

describe('#3 — the Today line names the examination heading and the History repeat', () => {
  it('the follow-up template: the current visit’s vitals go under Clinical Examination Updates, never as an earlier record', async () => {
    const { today } = await compose(snapshot({ vitalsEncounterSeq: 2 }));

    expect(today).toContain(
      "Vitals measured for the current visit (Encounter 2, 2026-10-19 05:54 UTC), sent by the clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings, also where a History block repeats them: write them under Clinical Examination Updates as today's, citing [R1], never as an earlier record.",
    );
  });

  it('a template with no examination heading keeps the generic wording', async () => {
    const headings = FOLLOW_UP.filter((heading) => heading.key !== 'exam');
    const { today } = await compose(snapshot({ vitalsEncounterSeq: 2, headings }));

    expect(today).toContain("write them under the examination heading as today's, citing [R1], never as an earlier record.");
  });
});

describe('#2 — only the History blocks are earlier records', () => {
  const SCOPE =
    'Only the History blocks are earlier records: a fact of this consultation — its encounters, the Previous plan and the Today block, its vitals included — is never written as "Earlier record"; it keeps its own label.';
  const NOTHING_DOCUMENTED = 'A History line that only says nothing was documented is not a record: leave it out.';

  it('the revisit directive scopes the rule, dates each record by its own entry, and drops "nothing documented"', async () => {
    const { directive } = await compose(snapshot({ vitalsEncounterSeq: 2 }));

    expect(directive).toContain(
      'A statement taken from a History block is the earlier record: write it as history with the date of the record it comes from (for example "Earlier record (2026-03-03): …"), never as this visit\'s finding, plan, order or consent.',
    );
    expect(directive).toContain(SCOPE);
    expect(directive).toContain(NOTHING_DOCUMENTED);
    // The follow-up template's home for the earlier records no longer reads as "any earlier medicine".
    expect(directive).toContain(
      'The History blocks are this patient\'s earlier records: write what they record that bears on this visit (known conditions, the medications and allergies they record, their investigations and plans) under Treatment History & Response, each as "Earlier record (<that record\'s date>): …"; never leave them out.',
    );
  });

  it('the new-visit (single encounter) directive carries the same scope', async () => {
    const { directive } = await compose(snapshot({ vitalsEncounterSeq: 1, single: true, headings: NEW_VISIT }));

    expect(directive).toContain(SCOPE);
    expect(directive).toContain(NOTHING_DOCUMENTED);
    expect(directive).not.toContain("The History blocks are this patient's earlier records");
  });

  it('no History in the input: no history rule at all', async () => {
    const snap = snapshot({ vitalsEncounterSeq: 2, preSummary: null });
    snap.background = [];
    const { directive } = await compose(snap);

    expect(directive).not.toContain('Only the History blocks are earlier records');
  });
});
