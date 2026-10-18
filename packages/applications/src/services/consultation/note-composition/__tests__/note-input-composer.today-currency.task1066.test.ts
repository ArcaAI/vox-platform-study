/**
 * The note prompt's Today block ("authoritative: this consultation's own allergies, medications and
 * vitals") states each vital once, never files a non-reading as a vital, and gives the model only
 * the CURRENT statement per medication — an earlier statement of the same drug rides on that line
 * as "previously: … [cite]".
 *
 * Live failure (cluster, ArcaAI, consultation 01a1342c…, run V1, encounter 2 finalize prompt):
 *   Vitals stated in this consultation: BP 152/94 mmHg [S17 E1], HR 88 bpm [S17 E1]
 *   E1-F2 vital: Pulse is 88. [S17]          ← the same heart rate again (the fact had no `numbers`)
 *   E2-F1 vital: Your ECG is normal. [S38]   ← not a vital
 * and "E1-F5 medication: Continue metformin 500mg twice daily. [S20]" sat beside
 * "E2-F7 dose_change: Metformin increased to 1000mg/d twice daily. [S41, S45]" as equals.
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

describe('the Today block — current medications, vitals once', () => {
  it('V1 encounter 2 finalize: each drug once (earlier statements as "previously"), each vital once, no ECG', async () => {
    expect(await today(snapshot({ 1: V1_E1_FACTS, 2: V1_E2_FACTS }))).toBe(
      [
        'E1-F12 allergy: Allergic to penicillin, gave a bad rash and swelling of the lips. [S7, S32]',
        'E2-F7 dose_change: Metformin increased to 1000mg/d twice daily. [S41, S45] — previously: E1-F5 Continue metformin 500mg twice daily. [S20]; E1-F13 Take Metformin 500 milligrams twice daily for diabetes. [S9, S34]',
        'E2-F4 dose_change: Continue Amlodipine 10mg. [S42] — previously: E1-F4 Increase amlodipine to 10mg once daily. [S20]; E1-F14 Take amlodipine 5 milligrams once daily for blood pressure. [S9, S34]',
        'E1-F6 medication: Starting Aspirin 75 milligrams once daily. [S21]',
        'E1-F7 medication: Starting a vastatin 40mg at night. [S21]',
        // TASK-1077 item 3 — encounter 2 states no vital: the readings are named as encounter 1's.
        "Vitals stated in Encounter 1, earlier in this consultation — not the current visit's: BP 152/94 mmHg [S17 E1], HR 88 bpm [S17 E1]",
        // TASK-1076 item 1 — encounter 2 states no vital: the readings are encounter 1's.
        'A reading cited to an earlier encounter is that encounter\'s, not the current visit\'s: an examination heading writes it as "Encounter 1: BP 152/94 mmHg".',
        'Every statement ends with the label of the line it comes from, such as [S37 E2], whichever encounter it is from; "(Encounter 2)" is never written in place of that label.',
      ].join('\n'),
    );
  });

  it('the ECG the ledger filed as a vital stays in its encounter’s facts, not in Today', async () => {
    const plan = await composeFromSnapshot(snapshot({ 1: V1_E1_FACTS, 2: V1_E2_FACTS }), {
      mode: 'final',
      system: 'SYSTEM',
      settings: SETTINGS,
      counter: exact,
      planId: 'plan-1',
    });
    const todayBlock = plan.blocks.find((block) => block.key === 'today')?.content ?? '';
    expect(todayBlock).not.toMatch(/ECG/);
    // The last encounter is carried verbatim, so the ECG line is still in front of the model.
    expect(plan.blocks.find((block) => block.key === 'encounter_2')?.content ?? '').toMatch(/Your ECG is normal/);
  });

  it('a ledger vital with a reading the transcript does not state is still carried, once', async () => {
    const spo2: V1Fact = {
      factId: 'E2-F9',
      key: 'vital:oxygen',
      kind: 'vital',
      statement: 'Oxygen saturation 97 percent.',
      numbers: [],
      citations: [V1_SEGMENTS.find((segment) => segment.segmentSeq === 39)!.id],
    };
    const block = await today(snapshot({ 1: V1_E1_FACTS, 2: [...V1_E2_FACTS, spo2] }));
    expect(block.split('\n').filter((line) => / vital: /.test(line))).toEqual(['E2-F9 vital: Oxygen saturation 97 percent. [S39]']);
  });
});
