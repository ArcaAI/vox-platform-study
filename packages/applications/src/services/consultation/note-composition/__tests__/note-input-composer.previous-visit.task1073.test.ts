/**
 * TASK-1073 (e2e r2, ArcaAI BREN, consultation 01a14d1d…, two encounters the same morning).
 *
 * 1. D-1 — encounter 2's FINAL note wrote "Interval since last visit not specified." and reviewed
 *    encounter 2's own changes as "the previous plan": the finalize prompt carried "Encounter 1
 *    transcript (new-visit)" and "Encounter 2 transcript (revisit)" with no time and nothing saying
 *    encounter 1 IS the previous visit. Each encounter block of a multi-encounter consultation now
 *    names its start time and its role: the encounter before the latest is the previous visit (the
 *    interval runs from it, its orders and plan are the plan to review), the latest is the current one.
 * 2. Item 2 — the L1 final note's Physical Examination read "Vitals stated in this consultation: BP
 *    150/95 mmHg [S8 E1], HR 74 bpm [R1], RR 18 /min [R1], …": the clinic line said only that "the BP
 *    stated in this consultation supersede it", so its other 2025 values read as current. It now says
 *    those values are the clinic's earlier record and never this visit's vitals.
 * 3. Item 5 — the BREN revisit template has no allergy and no medication heading, so no call was told
 *    where the penicillin allergy goes and the final note dropped it. The directive names the owner.
 */
import { describe, expect, it } from 'vitest';

import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import type { FactLedgerV1 } from '../../fact-ledger/fact-ledger.schema';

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

const BREN_REVISIT = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval_since_last_visit', title: 'Interval Since Last Visit' },
  { key: 'review_of_previous_plan_adherence', title: 'Review of Previous Plan & Adherence' },
  { key: 'clinical_examination_updates', title: 'Clinical Examination Updates' },
  { key: 'treatment_history_response', title: 'Treatment History & Response' },
  { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
];

function ledger(seq: number, facts: FactLedgerV1['facts']): FactLedgerV1 {
  return {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: seq,
    inputDigest: `sha256:${seq}`,
    sources: [],
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: 'gemma',
    createdAt: '2026-10-18T03:48:00.000Z',
    facts,
    stats: { segmentCount: 0, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
}

const CLINIC_VITALS =
  'Measured vitals: BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · Wt 77.5 kg · Ht 163 cm · Pain 0/10 · recorded 2025-06-20';

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}, encounterCount = 2): NoteSourceSnapshot {
  const encounters: NoteSourceSnapshot['encounters'] = [
    {
      seq: 1,
      visitType: 'new-visit',
      startedAt: '2026-10-18T03:45:13.792Z',
      segments: [
        { id: 'seg-5', versionNumber: 1, segmentSeq: 5, speaker: 'Patient', t0Ms: 11000, text: 'I am allergic to penicillin. It gives me a rash' },
        { id: 'seg-8', versionNumber: 1, segmentSeq: 8, speaker: 'Doctor', t0Ms: 21000, text: 'Your blood pressure today is 150/95, which is high' },
        {
          id: 'seg-9',
          versionNumber: 1,
          segmentSeq: 9,
          speaker: 'Doctor',
          t0Ms: 26000,
          text: 'I am sending you for an ECG and a troponin blood test now',
        },
      ],
      ledger: {
        itemId: 'ledger-1',
        versionNumber: 1,
        ledger: ledger(1, [
          {
            factId: 'E1-F5',
            key: 'allergy:penicillin',
            kind: 'allergy',
            statement: 'Allergic to penicillin, gives a rash.',
            critical: true,
            numbers: [],
            aliases: [],
            citations: ['seg-5'],
          },
        ]),
      },
    },
    {
      seq: 2,
      visitType: 'revisit',
      startedAt: '2026-10-18T03:50:55.741Z',
      segments: [
        {
          id: 'seg-44',
          versionNumber: 1,
          segmentSeq: 44,
          speaker: 'Doctor',
          t0Ms: 126000,
          text: 'Your ECG is normal and the troponin is 12, which is normal',
        },
      ],
      ledger: { itemId: 'ledger-2', versionNumber: 1, ledger: ledger(2, []) },
    },
  ];
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: BREN_REVISIT,
    encounters: encounters.slice(0, encounterCount),
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [{ itemId: 'vitals-item', versionNumber: 1, text: CLINIC_VITALS, clinicVitals: true }],
    attachmentTranscripts: [],
    draft: null,
    ...overrides,
  };
}

const compose = (snap: NoteSourceSnapshot) =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });

describe('D-1 — the earlier encounter of the consultation is the previous visit', () => {
  it('names each encounter block’s time and role', async () => {
    const plan = await compose(snapshot());
    const label = (key: string) => plan.blocks.find((block) => block.key === key)?.label ?? '';

    expect(label('encounter_1')).toMatch(/^Encounter 1 transcript \(new-visit, 2026-10-18 03:45 UTC\)/);
    expect(label('encounter_1')).toMatch(/the PREVIOUS VISIT/);
    expect(label('encounter_1')).toMatch(/Interval Since Last Visit runs from it/i);
    expect(label('encounter_1')).toMatch(/its orders and plan are the previous plan/i);
    expect(label('encounter_2')).toMatch(/^Encounter 2 transcript \(revisit, 2026-10-18 03:50 UTC\)/);
    expect(label('encounter_2')).toMatch(/the CURRENT visit, 6 minutes after Encounter 1/);
  });

  it('a single encounter keeps its plain label', async () => {
    const plan = await compose(snapshot({}, 1));
    expect(plan.blocks.find((block) => block.key === 'encounter_1')?.label).toBe('Encounter 1 transcript (new-visit)');
  });
});

describe('item 2 — the clinic’s other vitals are never this visit’s', () => {
  it('says which values the transcript supersedes AND that the rest are the earlier record', async () => {
    const plan = await compose(snapshot());
    const line = (plan.blocks.find((block) => block.role === 'results')?.content ?? '').split('\n').find((l) => l.startsWith('[R1]')) ?? '';

    expect(line).toMatch(/the BP stated in this consultation \(Today block\) supersede it/);
    expect(line).toMatch(/Its HR, RR, Temp, SpO2 are the clinic's earlier record \(2025-06-20\), never this visit's vitals/);
  });
});

describe('item 5 — the allergy has a named section when the template has no allergy or medication heading', () => {
  it('the directive names the owner', async () => {
    const plan = await compose(snapshot());
    expect(plan.calls[0]!.directive).toMatch(/^Write all sections: /);
    expect(plan.calls[0]!.directive).toContain(
      'Every allergy the input states is written under Treatment History & Response, which begins with `Allergies:` and each allergen with its reaction.',
    );
  });

  it('a template with a home for allergies keeps its directive', async () => {
    const headings = [{ key: 'medications_allergies', title: 'Medications & Allergies' }, ...BREN_REVISIT];
    const plan = await compose(snapshot({ headings }));
    expect(plan.calls[0]!.directive).not.toContain('Every allergy the input states');
  });

  it('no allergy stated: nothing added', async () => {
    const snap = snapshot();
    snap.encounters[0]!.ledger!.ledger.facts = [];
    const plan = await compose(snap);
    expect(plan.calls[0]!.directive).not.toContain('Every allergy the input states');
  });
});
