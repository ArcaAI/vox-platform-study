/**
 * TASK-1077 (e2e r6, ArcaAI BREN).
 *
 * * Item 5 — L3 B's last transcript line, cut off when the doctor pressed Stop ("… increasing
 *   Metformin to 1.5"), became the CURRENT metformin statement over thirty earlier lines saying
 *   1000 mg, and "Metformin increased to 1.5" reached the plan. The cut-off line is marked in the
 *   transcript, and a fact citing only it is neither a Today line nor a critical fact. The follow-up
 *   the current encounter's ledger records is a Today line, so the harness can restore it.
 * * Item 3 — L2 enc 2 wrote encounter 1's BP as "Blood pressure reading in this consultation is
 *   150/95 mmHg" and cited nothing. The Today block names an earlier encounter's readings as that
 *   encounter's, apart from the current visit's, and says a citation is never replaced by
 *   "(Encounter N)".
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

const HEADINGS = [
  { key: 'clinical_examination_updates', title: 'Clinical Examination Updates' },
  { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
  { key: 'follow_up_monitoring_strategy', title: 'Follow-Up & Monitoring Strategy' },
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
    createdAt: '2026-10-18T13:30:00.000Z',
    facts,
    stats: { segmentCount: 0, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
}

const fact = (factId: string, kind: FactLedgerV1['facts'][number]['kind'], key: string, statement: string, citations: string[], critical = true) => ({
  factId,
  key,
  kind,
  statement,
  critical,
  numbers: [],
  aliases: [],
  citations,
});

const seg = (seq: number, text: string, t0Ms = seq * 3000) => ({
  id: `seg-${seq}`,
  versionNumber: 1,
  segmentSeq: seq,
  speaker: 'Doctor',
  t0Ms,
  text,
});

function cutOff(): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: HEADINGS,
    encounters: [
      {
        seq: 1,
        visitType: 'new-visit',
        startedAt: '2026-10-18T13:20:00.000Z',
        segments: [
          seg(5, 'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily'),
          seg(8, 'Yes, review in four weeks and come earlier if the chest pain gets worse'),
          seg(13, 'Your sugars are high, so I am increasing Metformin to 1000 milligrams twice daily'),
          seg(173, 'Your sugars are high, so I am increasing Metformin to 1.5'),
        ],
        ledger: {
          itemId: 'ledger-1',
          versionNumber: 1,
          ledger: ledger(1, [
            fact('E1-F7', 'dose_change', 'medication:metformin', 'metformin increased to one thousand milligrams twice daily.', ['seg-5', 'seg-13']),
            fact('E1-F8', 'follow_up', 'follow_up:review', 'review in four weeks and come earlier if the chest pain gets worse', ['seg-8']),
            fact('E1-F19', 'dose_change', 'medication:metformin', 'metformin increased to 1.5.', ['seg-173']),
          ]),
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

describe('item 5 — the last line Stop cut off', () => {
  it('is marked in the transcript, and its fact is neither a Today line nor a critical fact', async () => {
    const plan = await compose(cutOff());
    const transcript = plan.blocks.find((block) => block.key === 'encounter_1')?.content ?? '';
    expect(transcript).toContain('increasing Metformin to 1.5 (recording stopped here — this line may be cut off)');
    const today = plan.blocks.find((block) => block.key === 'today')?.content ?? '';
    expect(today).toContain('E1-F7 dose_change: metformin increased to one thousand milligrams twice daily.');
    expect(today).not.toContain('1.5');
    expect(plan.coverage.criticalFacts?.map((entry) => entry.factId)).not.toContain('E1-F19');
  });

  it("the current encounter's follow-up is a Today line", async () => {
    const today = (await compose(cutOff())).blocks.find((block) => block.key === 'today')?.content ?? '';
    expect(today).toContain('E1-F8 follow_up: review in four weeks and come earlier if the chest pain gets worse [S8]');
  });

  it('a last line no earlier line extends is not marked', async () => {
    const snap = cutOff();
    snap.encounters[0]!.segments[3] = seg(173, 'Please come back to me with the results');
    const transcript = (await compose(snap)).blocks.find((block) => block.key === 'encounter_1')?.content ?? '';
    expect(transcript).not.toContain('may be cut off');
  });
});

describe("item 3 — an earlier encounter's reading is that encounter's", () => {
  function twoEncounters(): NoteSourceSnapshot {
    const snap = cutOff();
    snap.encounters = [
      {
        seq: 1,
        visitType: 'new-visit',
        startedAt: '2026-10-18T13:18:00.000Z',
        segments: [seg(8, 'Your blood pressure today is 150/95, which is high'), seg(9, 'I am sending you for an ECG and a troponin blood test now')],
        ledger: { itemId: 'ledger-1', versionNumber: 1, ledger: ledger(1, [fact('E1-F2', 'order', 'order:ecg', 'Sending for an ECG.', ['seg-9'])]) },
      },
      {
        seq: 2,
        visitType: 'revisit',
        startedAt: '2026-10-18T13:25:00.000Z',
        segments: [seg(68, 'Your ECG is normal and the troponin is 12, which is normal')],
        ledger: { itemId: 'ledger-2', versionNumber: 1, ledger: ledger(2, []) },
      },
    ];
    return snap;
  }

  it('the Today block states it apart from the current visit, and asks for citations, not encounter names', async () => {
    const today = (await compose(twoEncounters())).blocks.find((block) => block.key === 'today')?.content ?? '';
    const lines = today.split('\n');
    expect(lines.some((line) => line.startsWith('Vitals stated in this consultation:'))).toBe(false);
    expect(lines).toContain(
      "Vitals stated in Encounter 1 (2026-10-18 13:18 UTC), earlier in this consultation — not the current visit's: BP 150/95 mmHg [S8 E1]",
    );
    expect(lines).toContain(
      'Every statement ends with the label of the line it comes from, such as [S68 E2], whichever encounter it is from; "(Encounter 2)" is never written in place of that label.',
    );
  });
});
