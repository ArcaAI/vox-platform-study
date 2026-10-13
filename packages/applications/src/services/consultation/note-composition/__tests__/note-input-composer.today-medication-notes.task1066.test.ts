/**
 * The note prompt's Today block lists each drug once, exactly like the code-built "Today's Recorded
 * Facts": a statement about a drug that carries no dose (an adherence remark) rides on that drug's
 * line as "note: <factId> … [cite]", never a medication line of its own.
 *
 * Live failure (cluster, ArcaAI, consultation 01a134fc…, verify run V1f, encounter 3 finalize prompt):
 *   E1-F9 medication: Patient sometimes forgets the evening Metformin dose. [S14, S38]
 *   E3-F6 medication: increasing Metformin to 1000mg/d/ -twice daily [S63, S67] — previously: …
 * The remark's key named no drug its statement says, so it stood as a medication of its own.
 *
 * Fixture: the V1 ledgers and transcript lines (same consultation script); the remark's statement as
 * the V1f Today block listed it, its key reconstructed (not in the evidence).
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import { V1_E1_FACTS, V1_E2_FACTS, V1_SEGMENTS, type V1Fact } from './fixtures/v1-medication-currency.task1066';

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

const segmentAt = (seq: number) => V1_SEGMENTS.find((segment) => segment.segmentSeq === seq)!.id;
const ADHERENCE: V1Fact = {
  factId: 'E1-F9',
  key: 'medication:adherence',
  kind: 'medication',
  statement: 'Patient sometimes forgets the evening Metformin dose.',
  numbers: [],
  citations: [segmentAt(14)],
};

function ledger(seq: number, facts: V1Fact[]): FactLedgerV1 {
  const segments = V1_SEGMENTS.filter((segment) => segment.encounterSeq === seq);
  const ledgerFacts: LedgerFact[] = facts.map((fact) => ({ ...fact, critical: fact.kind !== 'vital', aliases: [] }));
  return {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: seq,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.segmentSeq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'gemma-4-e2b-it-qat',
    createdAt: '2026-10-13T07:41:26.364Z',
    facts: ledgerFacts,
    stats: {
      segmentCount: segments.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  };
}

function snapshot(ledgers: Record<number, V1Fact[]>): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: [{ key: 'plan_of_care', title: 'Plan of Care – Current' }],
    encounters: Object.entries(ledgers).map(([seqText, facts]) => {
      const seq = Number(seqText);
      return {
        seq,
        visitType: seq === 1 ? 'new-visit' : 'revisit',
        segments: V1_SEGMENTS.filter((segment) => segment.encounterSeq === seq).map((segment) => ({
          id: segment.id,
          versionNumber: 1,
          segmentSeq: segment.segmentSeq,
          speaker: 'Unknown',
          t0Ms: segment.segmentSeq * 1000,
          text: segment.text,
        })),
        ledger: { itemId: `ledger-${seq}`, versionNumber: 1, ledger: ledger(seq, facts) },
      };
    }),
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results: [],
    attachmentTranscripts: [],
    draft: null,
  };
}

async function today(snap: NoteSourceSnapshot): Promise<string> {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  return plan.blocks.find((block) => block.key === 'today')?.content ?? '';
}

describe('the Today block — an undosed remark rides on its drug’s line', () => {
  it('the metformin adherence remark is a note on the current metformin line, its citation kept', async () => {
    const block = await today(snapshot({ 1: [...V1_E1_FACTS, ADHERENCE], 2: V1_E2_FACTS }));

    expect(block.split('\n').filter((line) => /metformin/i.test(line))).toEqual([
      'E2-F7 dose_change: Metformin increased to 1000mg/d twice daily. [S41, S45] — note: E1-F9 Patient sometimes forgets the evening Metformin dose. [S14] — previously: E1-F5 Continue metformin 500mg twice daily. [S20]; E1-F13 Take Metformin 500 milligrams twice daily for diabetes. [S9, S34]',
    ]);
  });

  it('without a remark the Today block is unchanged', async () => {
    const block = await today(snapshot({ 1: V1_E1_FACTS, 2: V1_E2_FACTS }));

    expect(block).not.toMatch(/ — note: /);
  });
});
