/**
 * TASK-1077 (e2e r6, ArcaAI BREN).
 *
 * * Item 3 — L2 enc 2's "Today's Recorded Facts" ("From this visit's transcript") listed encounter 1's
 *   BP 150/95 [S8 E1] and its penicillin allergy [S5 E1] as this visit's facts. The block now lists the
 *   current encounter's facts, and an earlier encounter's under an "Earlier today (Encounter 1):" line.
 * * Item 5 — L3 B's block listed "metformin increased to 1.5. [S173 E1]" as the current dose: the last
 *   line, cut off at Stop. A fact citing only that line is not listed.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

type Segment = { id: string; seq: number; text: string };

function encounter(
  seq: number,
  segments: Segment[],
  facts: Array<Pick<LedgerFact, 'factId' | 'key' | 'kind' | 'statement' | 'citations'>>,
): RecordedFactsEncounter {
  const ledger: FactLedgerV1 = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c-1',
    encounterSeq: seq,
    inputDigest: `sha256:${seq}`,
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'm',
    createdAt: '2026-10-18T13:30:00.000Z',
    facts: facts.map((fact) => ({ ...fact, numbers: [], critical: true, aliases: [] }) as LedgerFact),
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
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

const E1 = encounter(
  1,
  [
    { id: 's5', seq: 5, text: 'I am allergic to penicillin. It gives me a rash' },
    { id: 's7', seq: 7, text: 'Metformin five hundred milligrams twice daily for my diabetes' },
    { id: 's8', seq: 8, text: 'Your blood pressure today is 150/95, which is high' },
  ],
  [
    { factId: 'E1-F5', key: 'allergy:penicillin', kind: 'allergy', statement: 'I am allergic to penicillin. It gives me a rash.', citations: ['s5'] },
    {
      factId: 'E1-F6',
      key: 'medication:metformin',
      kind: 'medication',
      statement: 'Metformin five hundred milligrams twice daily for my diabetes.',
      citations: ['s7'],
    },
    {
      factId: 'E1-F1',
      key: 'vital:blood_pressure',
      kind: 'vital',
      statement: 'Your blood pressure today is 150/95, which is high.',
      citations: ['s8'],
    },
  ],
);
const E2 = encounter(
  2,
  [
    { id: 's71', seq: 71, text: 'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily' },
    { id: 's72', seq: 72, text: 'I am also starting amlodipine 5mg once daily for the blood pressure' },
  ],
  [
    {
      factId: 'E2-F4',
      key: 'medication:metformin',
      kind: 'dose_change',
      statement: 'increasing Metformin to one thousand milligrams twice daily',
      citations: ['s71'],
    },
    {
      factId: 'E2-F5',
      key: 'medication:amlodipine',
      kind: 'dose_change',
      statement: 'starting amlodipine 5mg once daily for the blood pressure',
      citations: ['s72'],
    },
  ],
);

describe("Today's Recorded Facts — the current encounter's, an earlier one's apart", () => {
  it("lists encounter 1's reading and allergy under an Earlier today line, never as this visit's", () => {
    const block = renderRecordedFacts([E1, E2])!;
    const lines = block.split('\n');
    const earlier = lines.indexOf('Earlier today (Encounter 1):');
    expect(earlier).toBeGreaterThan(0);
    const current = lines.slice(0, earlier).join('\n');
    const before = lines.slice(earlier).join('\n');
    expect(current).not.toContain('150/95');
    expect(current).not.toContain('penicillin');
    expect(current).toContain('increasing Metformin to one thousand milligrams twice daily [S71 E2]');
    expect(current).toContain('starting amlodipine 5mg once daily');
    expect(before).toContain('Vitals: BP 150/95 mmHg [S8 E1]');
    // TASK-1094 R3-A — written as the clinical statement, never the patient's own words.
    expect(before).toContain('Penicillin allergy (rash). [S5 E1]');
  });

  it('one encounter has no Earlier today line', () => {
    const block = renderRecordedFacts([E1])!;
    expect(block).not.toContain('Earlier today');
    expect(block).toContain('Vitals: BP 150/95 mmHg [S8 E1]');
  });
});

describe("Today's Recorded Facts — the line Stop cut off", () => {
  it('a dose read off only the cut-off last line is not listed; the repeated one is current', () => {
    const block = renderRecordedFacts([
      encounter(
        1,
        [
          { id: 's5', seq: 5, text: 'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily' },
          { id: 's13', seq: 13, text: 'Your sugars are high, so I am increasing Metformin to 1000 milligrams twice daily' },
          { id: 's173', seq: 173, text: 'Your sugars are high, so I am increasing Metformin to 1.5' },
        ],
        [
          {
            factId: 'E1-F7',
            key: 'medication:metformin',
            kind: 'dose_change',
            statement: 'metformin increased to one thousand milligrams twice daily.',
            citations: ['s5', 's13'],
          },
          { factId: 'E1-F19', key: 'medication:metformin', kind: 'dose_change', statement: 'metformin increased to 1.5.', citations: ['s173'] },
        ],
      ),
    ])!;
    expect(block).not.toContain('1.5');
    expect(block).toContain('- metformin increased to one thousand milligrams twice daily. [S5 E1, S13 E1]');
  });
});
