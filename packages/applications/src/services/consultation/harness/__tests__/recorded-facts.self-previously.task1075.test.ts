/**
 * TASK-1075 item 5 (e2e r4 L3 B) — "Today's Recorded Facts" listed
 * "- increasing Metformin to one thousand milligrams twice daily. [S5 E1, S13 E1, S23 E1] — previously:
 * metformin to one thousand milligrams twice daily. [S5 E1, S13 E1, S23 E1]": the ledger held the dose
 * change twice (a `dose_change` and a `medication` fact) on the SAME transcript lines, and the second
 * was shown as the earlier statement. A statement citing only lines the current one cites is the same
 * statement, not an earlier one; a genuine earlier statement (other lines) stays.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const SEGMENTS = [
  { id: 's2', seq: 2, text: 'Metformin five hundred milligrams twice daily for my diabetes' },
  { id: 's5', seq: 5, text: 'Your sugars are high, so I am increasing Metformin to one thousand milligrams twice daily' },
  { id: 's13', seq: 13, text: 'Your sugars are high, so I am increasing Metformin to one thousand milligrams twice daily' },
];

function encounter(facts: Array<Pick<LedgerFact, 'factId' | 'key' | 'kind' | 'statement' | 'citations'>>): RecordedFactsEncounter {
  const ledger: FactLedgerV1 = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c-1',
    encounterSeq: 1,
    inputDigest: 'sha256:x',
    sources: SEGMENTS.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'm',
    createdAt: '2026-10-18T08:36:26.896Z',
    facts: facts.map((fact) => ({ ...fact, numbers: [], critical: true, aliases: [] }) as LedgerFact),
    stats: { segmentCount: 3, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
  return { ledger, current: new Map(SEGMENTS.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe("Today's Recorded Facts — a statement is never its own 'previously'", () => {
  it('the same dose change recorded twice on the same lines is one statement', () => {
    const block = renderRecordedFacts([
      encounter([
        {
          factId: 'E1-F1',
          key: 'medication:metformin',
          kind: 'dose_change',
          statement: 'increasing Metformin to one thousand milligrams twice daily.',
          citations: ['s5', 's13'],
        },
        {
          factId: 'E1-F2',
          key: 'medication:metformin',
          kind: 'medication',
          statement: 'metformin to one thousand milligrams twice daily.',
          citations: ['s5', 's13'],
        },
      ]),
    ])!;
    const line = block.split('\n').find((entry) => /metformin/i.test(entry));
    expect(line).toBeDefined();
    expect(line).not.toContain('previously');
  });

  it('an earlier statement on other lines is still shown as previously', () => {
    const block = renderRecordedFacts([
      encounter([
        {
          factId: 'E1-F1',
          key: 'medication:metformin',
          kind: 'medication',
          statement: 'Metformin five hundred milligrams twice daily.',
          citations: ['s2'],
        },
        {
          factId: 'E1-F2',
          key: 'medication:metformin',
          kind: 'dose_change',
          statement: 'increasing Metformin to one thousand milligrams twice daily.',
          citations: ['s5', 's13'],
        },
      ]),
    ])!;
    expect(block).toContain('— previously: Metformin five hundred milligrams twice daily. [S2 E1]');
  });
});
