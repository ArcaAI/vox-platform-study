/**
 * TASK-1079 round 14 (lane C) — "Today's Recorded Facts" listed "Atorvastatin increased to ten milligrams
 * at night. [S22 E1] — previously: Atorvastatin ten milligrams at night [S19 E1]": the doctor's
 * confirmation of the dose the patient had stated was shown as a change from it. The same dose before
 * and after is never a change: a statement that says the same thing as the current one — number words
 * and unit spellings aside ("ten milligrams" / "10 mg") — is a restatement of it, cited on its line,
 * never its "previously".
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const SEGMENTS = [
  { id: 's19', seq: 19, text: 'Metformin 500 mg twice a day for diabetes, and atorvastatin 10 mg at night.' },
  { id: 's22', seq: 22, text: 'Fine, atorvastatin ten milligrams at night. Do you smoke or drink alcohol?' },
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
    createdAt: '2026-10-19T08:36:26.896Z',
    facts: facts.map((fact) => ({ ...fact, numbers: [], critical: true, aliases: [] }) as LedgerFact),
    stats: { segmentCount: 2, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  };
  return { ledger, current: new Map(SEGMENTS.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe("Today's Recorded Facts — the same dose is never 'previously'", () => {
  it('a confirmation at the dose already stated is one line citing both', () => {
    const block = renderRecordedFacts([
      encounter([
        { factId: 'E1-F1', key: 'medication:metformin', kind: 'medication', statement: 'Metformin 500 mg twice a day.', citations: ['s19'] },
        { factId: 'E1-F2', key: 'medication:statin', kind: 'medication', statement: 'Atorvastatin 10 mg at night.', citations: ['s19'] },
        {
          factId: 'E1-F3',
          key: 'medication:atorvastatin',
          kind: 'medication',
          statement: 'Atorvastatin ten milligrams at night.',
          citations: ['s22'],
        },
      ]),
    ])!;
    const line = block.split('\n').find((entry) => /atorvastatin/i.test(entry));
    expect(line).toBe('- Atorvastatin ten milligrams at night. [S19 E1, S22 E1]');
  });

  it('a different dose is still shown as previously', () => {
    const block = renderRecordedFacts([
      encounter([
        { factId: 'E1-F2', key: 'medication:statin', kind: 'medication', statement: 'Atorvastatin 20 mg at night.', citations: ['s19'] },
        {
          factId: 'E1-F3',
          key: 'medication:atorvastatin',
          kind: 'medication',
          statement: 'Atorvastatin ten milligrams at night.',
          citations: ['s22'],
        },
      ]),
    ])!;
    expect(block).toContain('- Atorvastatin ten milligrams at night. [S22 E1] — previously: Atorvastatin 20 mg at night. [S19 E1]');
  });
});
