/**
 * TASK-1074 (e2e r3, ArcaAI BREN).
 *
 * 1. Item 1 (L2, consultation 01a14d9c…, encounter 2): the FINAL note's "Review of Previous Plan &
 *    Adherence" listed encounter 2's own changes (metformin up, amlodipine started) although the
 *    encounter 1 block was labelled the previous visit whose "orders and plan are the previous plan".
 *    A label was not enough: the composer now states the previous encounter's plan as its own block,
 *    compiled from that encounter's ledger, and names the heading that reviews exactly it.
 * 2. Item 2 (L3, consultation 01a14d9e-a004…): with no vital stated in the transcript the Today block
 *    said nothing about vitals, and the note's Physical Examination wrote an earlier clinic exam
 *    (PR 84, B.P 100/80, SpO2 97) as today's. The Today block now says no vital was stated.
 * 3. Item 5: clinic text from the history blocks ("TG, ATG review with reports on 17/07/2025",
 *    "High Risk consent required, ICU") was written as this visit's plan and consent. The directive
 *    says history is written as history, dated.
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
  { key: 'interval_since_last_visit', title: 'Interval Since Last Visit' },
  { key: 'review_of_previous_plan_adherence', title: 'Review of Previous Plan & Adherence' },
  { key: 'clinical_examination_updates', title: 'Clinical Examination Updates' },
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
    createdAt: '2026-10-18T06:06:00.000Z',
    facts,
    stats: { segmentCount: 0, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
}

const fact = (factId: string, kind: FactLedgerV1['facts'][number]['kind'], key: string, statement: string, citations: string[]) => ({
  factId,
  key,
  kind,
  statement,
  critical: false,
  numbers: [],
  aliases: [],
  citations,
});

function twoEncounters(): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: BREN_REVISIT,
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        startedAt: '2026-10-18T06:04:10.000Z',
        segments: [
          {
            id: 'seg-8',
            versionNumber: 1,
            segmentSeq: 8,
            speaker: 'Doctor',
            t0Ms: 21000,
            text: 'Your blood pressure today is 150/95, which is high',
          },
          {
            id: 'seg-9',
            versionNumber: 1,
            segmentSeq: 9,
            speaker: 'Doctor',
            t0Ms: 26000,
            text: 'I am sending you for an ECG and a troponin blood test now',
          },
          { id: 'seg-10', versionNumber: 1, segmentSeq: 10, speaker: 'Doctor', t0Ms: 30000, text: 'Please come back to me with the results' },
        ],
        ledger: {
          itemId: 'ledger-1',
          versionNumber: 1,
          ledger: ledger(1, [
            fact('E1-F4', 'order', 'order:ecg', 'Sending for an ECG.', ['seg-9']),
            fact('E1-F5', 'order', 'order:troponin', 'Sending for a troponin blood test.', ['seg-9']),
            fact('E1-F6', 'follow_up', 'follow_up:results', 'Come back with the results.', ['seg-10']),
            fact('E1-F7', 'complaint', 'complaint:chest_tightness', 'Chest tightness for two days.', ['seg-8']),
          ]),
        },
      },
      {
        seq: 2,
        visitType: 'revisit',
        startedAt: '2026-10-18T06:09:30.000Z',
        segments: [
          {
            id: 'seg-34',
            versionNumber: 1,
            segmentSeq: 34,
            speaker: 'Doctor',
            t0Ms: 97000,
            text: 'Your ECG is normal and the troponin is 12, which is normal',
          },
          {
            id: 'seg-37',
            versionNumber: 1,
            segmentSeq: 37,
            speaker: 'Doctor',
            t0Ms: 105000,
            text: 'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily',
          },
        ],
        ledger: {
          itemId: 'ledger-2',
          versionNumber: 1,
          ledger: ledger(2, [fact('E2-F2', 'dose_change', 'dose_change:metformin', 'Increasing metformin to 1000 mg twice daily.', ['seg-37'])]),
        },
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
  };
}

const compose = (snap: NoteSourceSnapshot) =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });

describe('item 1 — the previous plan is stated, not left to a label', () => {
  it('a code-compiled block names encounter 1, its time, and its plan items with their labels', async () => {
    const plan = await compose(twoEncounters());
    const block = plan.blocks.find((entry) => entry.key === 'previous_plan');

    expect(block?.label).toBe('Previous plan (Encounter 1, 2026-10-18 06:04 UTC) — what the current visit reviews');
    const lines = (block?.content ?? '').split('\n');
    expect(lines).toContain('E1-F4 order: Sending for an ECG. [S9]');
    expect(lines).toContain('E1-F5 order: Sending for a troponin blood test. [S9]');
    expect(lines).toContain('E1-F6 follow_up: Come back with the results. [S10]');
    // A complaint is not a plan item, and the current encounter's dose change is not the previous plan.
    expect(block?.content).not.toContain('Chest tightness');
    expect(block?.content).not.toContain('metformin');
  });

  it('names the heading that reviews it, and says the current encounter’s changes are not the previous plan', async () => {
    const plan = await compose(twoEncounters());
    const content = plan.blocks.find((entry) => entry.key === 'previous_plan')?.content ?? '';

    expect(content).toContain(
      'Under Review of Previous Plan & Adherence, review exactly these items of Encounter 1 — whether each was done, and its result or adherence as Encounter 2 states it — and nothing else.',
    );
    expect(content).toContain("Encounter 2's own new orders, dose changes and plan are the current plan, never the previous plan.");
  });

  it('sits beside the Today block, after the transcripts', async () => {
    const plan = await compose(twoEncounters());
    const keys = plan.blocks.map((entry) => entry.key);
    expect(keys.indexOf('previous_plan')).toBeGreaterThan(keys.indexOf('encounter_2'));
  });

  it('a single encounter, or a previous encounter with no plan items, adds no block', async () => {
    const single = twoEncounters();
    single.encounters = single.encounters.slice(0, 1);
    expect((await compose(single)).blocks.some((entry) => entry.key === 'previous_plan')).toBe(false);

    const noPlan = twoEncounters();
    noPlan.encounters[0]!.ledger!.ledger.facts = noPlan.encounters[0]!.ledger!.ledger.facts.filter((entry) => entry.kind === 'complaint');
    expect((await compose(noPlan)).blocks.some((entry) => entry.key === 'previous_plan')).toBe(false);
  });
});

describe('item 2 — no vital stated in the transcript says so', () => {
  const CLINIC = 'Measured vitals: BP 110/60 mmHg · HR 74 bpm · SpO2 98 % · recorded 2025-06-20';

  it('the Today block states that no vital was stated, so the clinic set is not this visit’s exam', async () => {
    const snap = twoEncounters();
    snap.encounters = snap.encounters.slice(1);
    snap.results = [{ itemId: 'vitals', versionNumber: 1, text: CLINIC, clinicVitals: true }];
    const today = (await compose(snap)).blocks.find((entry) => entry.key === 'today')?.content ?? '';

    expect(today).toContain(
      'Vitals stated in this consultation: none. Every vital in the history and results blocks is an earlier record: an examination heading writes one only with its date, as that record (for example "Earlier record (2025-06-20): BP 110/60 mmHg"), never as this visit\'s reading.',
    );
  });

  it('a stated reading keeps the existing line and adds nothing', async () => {
    const snap = twoEncounters();
    snap.results = [{ itemId: 'vitals', versionNumber: 1, text: CLINIC, clinicVitals: true }];
    const today = (await compose(snap)).blocks.find((entry) => entry.key === 'today')?.content ?? '';
    // TASK-1077 item 3 — the reading is encounter 1's, named as such.
    expect(today).toContain("earlier in this consultation — not the current visit's: BP 150/95 mmHg [S8 E1]");
    expect(today).not.toContain('Vitals stated in this consultation: none');
  });
});

describe('item 5 — history is written as history', () => {
  it('the directive says a statement taken from a history block keeps its date and is never this visit’s', async () => {
    const snap = twoEncounters();
    snap.background = [
      {
        key: 'previous_visits',
        label: 'Previous visits stated by the clinic',
        text: '2025-06-20 · ANAESTHESIA · Dr. X\nHigh Risk consent required,ICU',
      },
    ];
    const plan = await compose(snap);
    expect(plan.calls[0]!.directive).toContain(
      // TASK-1079 r10 (#2) — each record by its own date, and scoped to the History blocks.
      'A statement taken from a History block is the earlier record: write it as history with the date of the record it comes from (for example "Earlier record (2025-06-20): …"), never as this visit\'s finding, plan, order or consent.',
    );
  });

  it('no history block: the directive is unchanged', async () => {
    const plan = await compose(twoEncounters());
    expect(plan.calls[0]!.directive).not.toContain('A statement taken from a History block');
  });
});
