/**
 * TASK-1092 wave-3 lane C (X8, e2e r18) — "Today's Recorded Facts" still listed the doctor's ANSWER to
 * "Is Aspirin safe with my other tablets?" as a note on the aspirin line:
 *   `- Starting Aspirin 75mg once daily after food. [S40 E1] — note: Aspirin is safe with Metformin and
 *   Atorvastatin. Take it after breakfast. [S42 E1]`
 * (`.e2e-tools/t1079/r14/out/e1-R18AA.jsonl`, segments utt-39..41). The round-17 rule dropped only a
 * reply that opens with "Yes"; the ledger had restated it without the "Yes". A sentence that answers a
 * safety / permission question ("is safe with", "can take", "it is fine to") is advice, not a remark the
 * patient made about the drug, so it is never listed as a note.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const LINES: Record<number, string> = {
  40: 'I am also starting Aspirin 75mg once daily after food',
  41: 'Okay. Is Aspirin safe with my other tablets?',
  42: 'Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast',
  50: 'I forget the aspirin sometimes in the evening',
  51: 'Can I take the aspirin on an empty stomach?',
  52: 'You can take it with a little food',
};
const id = (seq: number) => `seg-${seq}`;

function fact(factId: string, key: string, kind: LedgerFact['kind'], statement: string, ...lines: number[]): LedgerFact {
  return { factId, key, kind, statement, numbers: [], citations: lines.map(id), critical: true, aliases: [] } as unknown as LedgerFact;
}

function encounter(facts: LedgerFact[]): RecordedFactsEncounter {
  const segments = Object.entries(LINES).map(([seq, text]) => ({ id: id(Number(seq)), seq: Number(seq), text }));
  const ledger = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c-1',
    encounterSeq: 1,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'm',
    createdAt: '2026-10-22T10:00:00.000Z',
    facts,
    stats: {
      segmentCount: segments.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

const ASPIRIN = fact('F1', 'medication:aspirin', 'medication', 'Starting Aspirin 75mg once daily after food.', 40);

describe('Today’s Recorded Facts — an answer to a safety question is not a note on the drug (X8)', () => {
  it('"Aspirin is safe with Metformin and Atorvastatin. Take it after breakfast." (no "Yes") is not listed', () => {
    const answer = fact('F2', 'medication:aspirin', 'medication', 'Aspirin is safe with Metformin and Atorvastatin. Take it after breakfast.', 42);
    const block = renderRecordedFacts([encounter([ASPIRIN, answer])])!;

    expect(block).not.toMatch(/safe with/);
    expect(block).not.toContain('S42');
    expect(block).not.toContain('— note:');
    expect(block).toContain('Starting Aspirin 75mg once daily after food. [S40 E1]');
  });

  it('"You can take it with a little food." (the answer to "Can I …") is not listed', () => {
    const answer = fact('F3', 'medication:aspirin', 'medication', 'The patient can take the aspirin with a little food.', 52);
    const block = renderRecordedFacts([encounter([ASPIRIN, answer])])!;

    expect(block).not.toMatch(/can take/);
    expect(block).not.toContain('S52');
  });

  it('a remark the patient made about the drug is still listed as a note', () => {
    const remark = fact('F4', 'medication:aspirin', 'medication', 'The patient forgets the aspirin sometimes in the evening.', 50);
    const block = renderRecordedFacts([encounter([ASPIRIN, remark])])!;

    expect(block).toContain('note: The patient forgets the aspirin sometimes in the evening. [S50 E1]');
  });
});
