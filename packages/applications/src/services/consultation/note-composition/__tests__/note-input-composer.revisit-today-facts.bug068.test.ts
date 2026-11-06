/**
 * BUG-068 — on a linked revisit the note kept the plan and follow-up, which the Today block states,
 * and dropped today's complaint and result, which only the transcript carried behind the earlier
 * record. The Today block now states them on a revisit. Coverage is unchanged: these facts stay
 * outside it (an owner decision), so no gap or restore follows from these lines.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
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

const fact = (n: number, kind: LedgerFact['kind'], statement: string, overrides: Partial<LedgerFact> = {}): LedgerFact => ({
  factId: `E1-F${n}`,
  key: `${kind}:${n}`,
  kind,
  statement,
  critical: false,
  numbers: [],
  aliases: [],
  citations: ['seg-1'],
  ...overrides,
});

const FACTS: LedgerFact[] = [
  fact(1, 'complaint', 'Knee swelling for three days'),
  fact(2, 'result', 'Platelets 210'),
  fact(3, 'exam', 'Right knee warm to touch'),
  fact(4, 'history', 'Headaches since last week'),
  fact(5, 'negation', 'No fever'),
  fact(6, 'other', 'Patient drove here'),
  fact(7, 'complaint', 'Knee pain, resolved', { supersededBy: 'E1-F1' }),
  fact(8, 'plan', 'Rest and ice', { critical: true }),
];

const ledger: FactLedgerV1 = {
  schema: 'hope.fact_ledger.v1',
  consultationId: 'c1',
  encounterSeq: 1,
  inputDigest: 'sha256:x',
  sources: [{ segmentId: 'seg-1', versionNumber: 1, label: 'S1' }],
  attachmentSources: [],
  agent: { slug: 'fact-ledger-extraction', version: 2 },
  model: 'gemma-4-e2b-it-qat',
  createdAt: '2026-11-05T07:41:26.364Z',
  facts: FACTS,
  stats: { segmentCount: 1, attachmentCount: 0, factCount: FACTS.length, criticalCount: 1, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
};

function snapshot(overrides: Partial<NoteSourceSnapshot> = {}): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: [{ key: 'plan', title: 'Plan of Care – Current' }],
    encounters: [
      {
        seq: 1,
        visitType: 'revisit',
        startedAt: '2026-11-05T10:58:00.000Z',
        segments: [{ id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'doctor', t0Ms: 1000, text: 'Your knee is swollen today.' }],
        ledger: { itemId: 'ledger-1', versionNumber: 1, ledger },
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
    consultationDay: '2026-11-05',
    ...overrides,
  };
}

const PREVIOUS = {
  preSummary: { itemId: 'pre-1', versionNumber: 1, text: 'Osteoarthritis of the right knee, reviewed 2026-10-12.' },
} as Partial<NoteSourceSnapshot>;

const compose = (snap: NoteSourceSnapshot) =>
  composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
const today = async (snap: NoteSourceSnapshot) => (await compose(snap)).blocks.find((block) => block.key === 'today')?.content ?? '';

describe('BUG-068 — today’s facts on a revisit', () => {
  it('states today’s complaint, result, exam and history in the Today block, cited', async () => {
    const block = await today(snapshot(PREVIOUS));

    expect(block).toContain('E1-F1 complaint: Knee swelling for three days [S1');
    expect(block).toContain('E1-F2 result: Platelets 210 [S1');
    expect(block).toContain('E1-F3 exam: Right knee warm to touch [S1');
    expect(block).toContain('E1-F4 history: Headaches since last week [S1');
  });

  it('leaves out what is not a clinical statement of today, and what was superseded', async () => {
    const block = await today(snapshot(PREVIOUS));

    expect(block).not.toContain('No fever');
    expect(block).not.toContain('Patient drove here');
    expect(block).not.toContain('Knee pain, resolved');
  });

  it('adds nothing on a visit with no earlier record', async () => {
    const block = await today(snapshot());

    expect(block).not.toContain('Knee swelling');
    expect(block).toContain('E1-F8 plan: Rest and ice');
  });

  it('does not add these facts to coverage', async () => {
    const plan = await compose(snapshot(PREVIOUS));

    expect(plan.coverage.criticalFacts?.map((entry) => entry.factId)).toEqual(['E1-F8']);
  });
});
