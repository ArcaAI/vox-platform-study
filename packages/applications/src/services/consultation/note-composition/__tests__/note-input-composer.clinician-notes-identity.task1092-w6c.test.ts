/**
 * TASK-1092 w6c (round 20):
 *   R20-5 — the clinician's case note of the CURRENT encounter ("stress test referral to cardiology; diet
 *           counselling booked") reached no AI note version: it sat as one more line of the Results block.
 *           It now rides the Today block (this visit's authoritative facts), cited to its R label.
 *   R20-8 — the template's metadata sections ("Patient Identifiers", "Prepared By & Signatories" — SOURCE:
 *           encounter metadata) stayed "Not discussed" although the registration number and the clinician
 *           were supplied at open, and the interval named no date it runs from. Identity is a structured
 *           input; the Today block states it and where to write it.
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

const HEADINGS = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval', title: 'Interval Since Last Visit' },
  { key: 'plan', title: 'Plan of Care – Current' },
  { key: 'prepared_by', title: 'Prepared By & Signatories' },
];

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        startedAt: '2026-10-22T10:58:00.000Z',
        segments: [{ id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'doctor', t0Ms: 1000, text: 'We will order an ECG today.' }],
        ledger: null,
      },
      {
        seq: 2,
        visitType: 'revisit',
        startedAt: '2026-10-22T11:04:00.000Z',
        segments: [
          { id: 'seg-9', versionNumber: 1, segmentSeq: 9, speaker: 'doctor', t0Ms: 2000, text: 'I am referring you for a treadmill stress test.' },
        ],
        ledger: null,
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [
      { itemId: 'cn1', versionNumber: 1, text: 'Case note: wife reports nocturnal breathlessness.', clinicianNote: true, encounterSeq: 1 },
      {
        itemId: 'cn2',
        versionNumber: 1,
        text: 'Case note: Clinician case note: stress test referral to cardiology; diet counselling booked.',
        clinicianNote: true,
        encounterSeq: 2,
      },
    ],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-10-22',
    ...overrides,
  };
}

const today = async (snap: NoteSourceSnapshot) =>
  (await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' })).blocks.find(
    (block) => block.key === 'today',
  )?.content ?? '';

describe('R20-5 — the current encounter’s clinician notes are this visit’s facts', () => {
  it('states the current encounter’s case note in the Today block, cited, and not the earlier encounter’s', async () => {
    const block = await today(snapshot());
    expect(block).toContain(
      "Clinician's note for this visit (Encounter 2) [R2]: Clinician case note: stress test referral to cardiology; diet counselling booked.",
    );
    expect(block).not.toContain('this visit (Encounter 1)');
    expect(block).not.toContain('wife reports nocturnal breathlessness');
  });

  it('a note with no encounter stamp is the current visit’s', async () => {
    const snap = snapshot({ results: [{ itemId: 'cn', versionNumber: 1, text: 'Work note: BP recheck due.', clinicianNote: true }] });
    expect(await today(snap)).toContain("Clinician's note for this visit (Encounter 2) [R1]: BP recheck due.");
  });

  it('a lab/attachment result is not a clinician note', async () => {
    const snap = snapshot({ results: [{ itemId: 'lab', versionNumber: 1, text: 'ECG: normal sinus rhythm.' }] });
    expect(await today(snap)).not.toContain("Clinician's note");
  });
});

describe('R20-8 — encounter metadata is a structured input the metadata sections use', () => {
  it('states the registration number, review date and clinician and names the headings to write them under', async () => {
    const block = await today(snapshot({ identity: { patientRegNo: 'REG-4471', consultantName: 'Dr ANEESH SUGUNAN' } }));
    expect(block).toContain('Hospital/visit number: REG-4471');
    expect(block).toContain('Date of review: 2026-10-22');
    expect(block).toContain('Under Patient Identifiers write');
    expect(block).toContain('Prepared by: Dr ANEESH SUGUNAN');
    expect(block).toContain('Under Prepared By & Signatories write');
  });

  it('states nothing it was not given (no invented identifier)', async () => {
    const block = await today(snapshot({ identity: { consultantName: 'Dr ANEESH SUGUNAN' } }));
    expect(block).not.toContain('Hospital/visit number');
    expect(block).toContain('Prepared by: Dr ANEESH SUGUNAN');
  });

  it('no identity, no metadata lines', async () => {
    const block = await today(snapshot());
    expect(block).not.toContain('Prepared by:');
    expect(block).not.toContain('Hospital/visit number');
  });

  it('the interval is written with the date it runs from', async () => {
    const block = await today(snapshot());
    expect(block).toContain('write "6 minutes since the previous visit on 2026-10-22"');
  });
});
