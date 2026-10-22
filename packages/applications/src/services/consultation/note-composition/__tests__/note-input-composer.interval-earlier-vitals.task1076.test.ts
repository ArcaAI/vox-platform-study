/**
 * TASK-1076 (e2e r5, ArcaAI BREN, L2 consultation 01a14ec5-ffcd…, two encounters).
 *
 * * Item 4 — the encounter-2 FINAL note wrote "Interval Since Last Visit: 4 weeks": the doctor's
 *   follow-up interval ("review in four weeks"), not the 6 minutes since encounter 1. The final prompt
 *   only carried "6 minutes after Encounter 1" inside a transcript label; the live prompt states the
 *   interval as its own line. The Today block now states it, and says the follow-up interval is not it.
 * * Item 1 — the same note wrote encounter 1's BP under encounter 2's Clinical Examination Updates as
 *   "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]", copied from the Today line. A
 *   reading cited to an earlier encounter is now said to be that encounter's, with its time.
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

describe('item 4 — the interval since the last visit is stated in the final prompt', () => {
  it('the Today block states the minutes since the previous encounter and that the follow-up interval is not it', async () => {
    const today = (await compose(twoEncounters())).blocks.find((entry) => entry.key === 'today')?.content ?? '';
    expect(today.split('\n')).toContain(
      'Interval since last visit: 5 minutes — from Encounter 1 (2026-10-18 06:04 UTC) to Encounter 2 (2026-10-18 06:09 UTC) of this consultation. Under Interval Since Last Visit write "5 minutes since the previous visit on 2026-10-18". A review or follow-up interval the doctor states (for example "review in four weeks") is when the next visit is due: write it under the follow-up or plan heading, never as this interval.',
    );
  });

  it('a single encounter states no interval', async () => {
    const single = twoEncounters();
    single.encounters = single.encounters.slice(0, 1);
    const today = (await compose(single)).blocks.find((entry) => entry.key === 'today')?.content ?? '';
    expect(today).not.toContain('Interval since last visit');
  });
});

describe("item 1 — a reading an earlier encounter stated is that encounter's", () => {
  it("the Today vitals line is followed by how to write an earlier encounter's reading", async () => {
    const today = (await compose(twoEncounters())).blocks.find((entry) => entry.key === 'today')?.content ?? '';
    // TASK-1077 item 3 — named as encounter 1's, apart from the current visit's readings.
    expect(today).toContain(
      "Vitals stated in Encounter 1 (2026-10-18 06:04 UTC), earlier in this consultation — not the current visit's: BP 150/95 mmHg [S8 E1]",
    );
    expect(today.split('\n')).toContain(
      'A reading cited to an earlier encounter is that encounter\'s, not the current visit\'s: an examination heading writes it as "Encounter 1 (2026-10-18 06:04 UTC): BP 150/95 mmHg".',
    );
  });

  it('a reading of the current encounter adds no such line', async () => {
    const snap = twoEncounters();
    snap.encounters[1]!.segments.push({
      id: 'seg-40',
      versionNumber: 1,
      segmentSeq: 40,
      speaker: 'Doctor',
      t0Ms: 120000,
      text: 'Your blood pressure today is 140/90',
    });
    const today = (await compose(snap)).blocks.find((entry) => entry.key === 'today')?.content ?? '';
    expect(today).toContain('BP 140/90 mmHg [S40 E2]');
    expect(today).not.toContain('A reading cited to an earlier encounter');
  });
});
