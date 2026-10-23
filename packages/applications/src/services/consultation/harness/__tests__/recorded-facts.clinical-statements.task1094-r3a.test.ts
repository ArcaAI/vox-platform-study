/**
 * TASK-1094 round 3 (lane R3-A extension) — "Today's Recorded Facts" quoted raw speech and misfiled a
 * negation (local e2e r2, gemma-4-e2b):
 *   Allergies:
 *   - Yes! Penicillin, I get a rash… [S8 E1]
 *   - No stomach upset [S12 E1]
 * The block is code-compiled and read before signing: a negation is filed under Allergies only when it
 * is about an allergy, and a statement is written as a clinical statement — "Penicillin allergy (rash)"
 * — never as the words the patient said; one that cannot be rendered cleanly is left out.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const LINES: Record<number, string> = {
  8: 'Yes! Penicillin, I get a rash',
  9: 'Any allergies to other medicines?',
  10: 'No, no other allergies',
  12: 'No stomach upset',
  20: 'Metformin one thousand twice a day',
  21: 'Please take aspirin 75mg once daily after food',
  22: 'Yes, I am allergic to it',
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
    stats: { segmentCount: segments.length, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe("Today's Recorded Facts — clinical statements, never raw speech (TASK-1094 R3-A)", () => {
  it('a spoken allergy quote is written as "<Allergen> allergy (<reaction>)"', () => {
    const block = renderRecordedFacts([encounter([fact('F1', 'allergy:penicillin', 'allergy', 'Yes! Penicillin, I get a rash…', 8)])])!;

    expect(block).toContain('- Penicillin allergy (rash). [S8 E1]');
    expect(block).not.toContain('Yes!');
    expect(block).not.toMatch(/\bI get\b/);
  });

  it('a negation that is not about an allergy is not filed under Allergies', () => {
    const block = renderRecordedFacts([
      encounter([
        fact('F1', 'allergy:penicillin', 'allergy', 'Allergic to penicillin (rash).', 8),
        fact('F2', 'allergy_side_effects', 'negation', 'No stomach upset', 12),
      ]),
    ])!;

    expect(block).not.toContain('stomach upset');
  });

  it('a negation about allergies stays under Allergies', () => {
    const block = renderRecordedFacts([encounter([fact('F1', 'allergy:other_medicines', 'negation', 'No other drug allergies.', 10)])])!;

    expect(block).toContain('Allergies:');
    expect(block).toContain('- No other drug allergies. [S10 E1]');
  });

  it('an allergy quote with no nameable allergen is left out rather than quoted', () => {
    const block = renderRecordedFacts([
      encounter([
        fact('F1', 'allergy:penicillin', 'allergy', 'Allergic to penicillin (rash).', 8),
        fact('F2', 'allergy', 'allergy', 'Yes, I am allergic to it.', 22),
      ]),
    ])!;

    expect(block).not.toContain('allergic to it');
    expect(block).toContain('Allergic to penicillin (rash). [S8 E1]');
  });

  it('a medication statement loses its interjection and "Please …" is written as advice', () => {
    const block = renderRecordedFacts([
      encounter([fact('F1', 'medication:aspirin', 'medication', 'Yes! Please take aspirin 75mg once daily after food.', 21)]),
    ])!;

    expect(block).toContain('- Advised to take aspirin 75mg once daily after food. [S21 E1]');
    expect(block).not.toContain('Please');
    expect(block).not.toContain('Yes');
  });
});
