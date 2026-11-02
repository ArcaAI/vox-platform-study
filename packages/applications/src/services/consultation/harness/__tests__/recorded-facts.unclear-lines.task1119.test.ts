/**
 * TASK-1119 AC-1, AC-3, AC-11, AC-12 — the code-built "Today's Recorded Facts" block.
 *
 * TASK-1118 F-41: the block asserted garbled ledger statements ("Set a glipid 10 after.", "2 Linoglobulin
 * 10-5 Sodean Bicarbonate …", "Wheat nuts."), under a subtitle saying they were "compiled by code (not the
 * AI)" though a model extracted every one from an ASR transcript. Fixtures are the review's quotes; synthetic.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { loadOpenVitals, renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

type Segment = { id: string; seq: number; text: string };
type Fact = Pick<LedgerFact, 'factId' | 'key' | 'kind' | 'statement' | 'citations'>;

function encounter(seq: number, segments: Segment[], facts: Fact[]): RecordedFactsEncounter {
  const ledger: FactLedgerV1 = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: seq,
    inputDigest: `sha256:${seq}`,
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: 'm',
    createdAt: '2026-11-02T03:40:00.000Z',
    facts: facts.map((fact) => ({ ...fact, numbers: [], critical: true, aliases: [] }) as LedgerFact),
  };
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

const SEGMENTS: Segment[] = [
  { id: 's1', seq: 89, text: 'Set a glipid 10 after.' },
  { id: 's2', seq: 40, text: 'Metformin 500 mg twice daily after food.' },
  { id: 's3', seq: 41, text: 'Sitagliptin 100 mg once a day.' },
  { id: 's4', seq: 152, text: 'Wheat nuts.' },
  { id: 's5', seq: 50, text: 'Any allergy to medicines?' },
  { id: 's6', seq: 51, text: 'I am allergic to penicillin, it gives me a rash.' },
];
const FACTS: Fact[] = [
  { factId: 'E1-F1', key: 'medication:glipid', kind: 'medication', statement: 'Set a glipid 10 after.', citations: ['s1'] },
  { factId: 'E1-F2', key: 'medication:metformin', kind: 'medication', statement: 'Metformin 500 mg twice daily after food.', citations: ['s2'] },
  { factId: 'E1-F3', key: 'medication:sitagliptin', kind: 'medication', statement: 'Sitagliptin 100 mg once a day.', citations: ['s3'] },
  { factId: 'E1-F4', key: 'allergy:wheat', kind: 'allergy', statement: 'Wheat nuts.', citations: ['s4'] },
  { factId: 'E1-F5', key: 'allergy:milk', kind: 'allergy', statement: 'Milk.', citations: ['s5'] },
  { factId: 'E1-F6', key: 'allergy:penicillin', kind: 'allergy', statement: 'Penicillin allergy with rash.', citations: ['s6'] },
];
const E1 = encounter(1, SEGMENTS, FACTS);
const EVIDENCE = { knownDrugs: new Set(['metformin']), medicationSpans: ['Sitagliptin'] };

describe('AC-11 — a line that cannot be confirmed is not stated as a fact', () => {
  const block = renderRecordedFacts([E1], 1, null, EVIDENCE)!;
  const lines = block.split('\n');
  const unclear = lines.indexOf('Unclear, check the recording:');

  it('a medication named by no record and no NER span sits under the Unclear line, its citation kept', () => {
    expect(unclear).toBeGreaterThan(-1);
    const after = lines.slice(unclear);
    expect(after.some((line) => line.includes('Set a glipid 10 after') && line.includes('[S89 E1]'))).toBe(true);
    expect(lines.slice(0, unclear).join('\n')).not.toContain('glipid');
  });

  it('a medication the records name, with a readable dose, stays a medication', () => {
    expect(lines.slice(lines.indexOf('Medications:'), unclear).join('\n')).toContain('Metformin 500 mg twice daily after food');
  });

  it('a medication an NER span names on its cited line stays a medication', () => {
    expect(lines.slice(lines.indexOf('Medications:'), unclear).join('\n')).toContain('Sitagliptin 100 mg once a day');
  });

  it('an allergy cited to a question, or whose line states no allergy word, is unclear; nothing is deleted', () => {
    const after = lines.slice(unclear).join('\n');
    expect(after).toContain('Wheat nuts');
    expect(after).toContain('Milk');
    expect(lines.slice(0, unclear).join('\n')).not.toContain('Wheat');
  });

  it('an allergy its line states stays an allergy', () => {
    expect(lines.slice(lines.indexOf('Allergies:'), unclear).join('\n')).toContain('Penicillin allergy with rash');
  });

  it('keep: a known drug with no readable dose is unclear, one with a spoken dose is not', () => {
    const facts: Fact[] = [
      {
        factId: 'E1-F1',
        key: 'medication:bicarbonate',
        kind: 'medication',
        statement: '2 Linoglobulin 10-5 Sodean Bicarbonate S1,2,3 times at West starting at night.',
        citations: ['a'],
      },
      {
        factId: 'E1-F2',
        key: 'medication:metformin',
        kind: 'medication',
        statement: 'Metformin five hundred milligrams twice daily.',
        citations: ['b'],
      },
    ];
    const segments = [
      { id: 'a', seq: 117, text: '2 Linoglobulin 10-5 Sodean Bicarbonate S1,2,3 times at West starting at night.' },
      { id: 'b', seq: 118, text: 'Metformin five hundred milligrams twice daily.' },
    ];
    const out = renderRecordedFacts([encounter(1, segments, facts)], 1, null, {
      knownDrugs: new Set(['bicarbonate', 'metformin']),
      medicationSpans: [],
    })!;
    const at = out.indexOf('Unclear, check the recording:');
    expect(out.slice(at)).toContain('Linoglobulin');
    expect(out.slice(0, at)).toContain('Metformin five hundred milligrams');
  });

  it('with no evidence read, or none to read (no record, no NER span), the block lists as it did', () => {
    expect(renderRecordedFacts([E1], 1)).not.toContain('Unclear, check the recording:');
    expect(renderRecordedFacts([E1], 1, null, { knownDrugs: new Set(), medicationSpans: [] })).not.toContain('Unclear, check the recording:');
  });
});

describe('AC-12 — the subtitle says where the lines come from', () => {
  it('names the model’s extraction', () => {
    const block = renderRecordedFacts([E1], 1)!;
    expect(block).not.toContain('compiled by code (not the AI)');
    expect(block.split('\n')[1]).toMatch(/model.*extract|extract.*model/i);
    expect(block.split('\n')[1]).toMatch(/verify before signing/);
  });
});

describe('AC-1 — a first encounter’s open vitals are this visit’s in the block too', () => {
  it('lists them on the clinic line', () => {
    expect(renderRecordedFacts([E1], 1, { encounterSeq: 1, text: 'BP 138/86 mmHg · HR 82 bpm' })).toContain(
      "Vitals sent by the clinic at this visit's start: BP 138/86 mmHg · HR 82 bpm",
    );
  });
});

describe('AC-3 — the set the block reads', () => {
  const read = (recordedAt: string, createdAt: Date) =>
    loadOpenVitals(
      { findLatestByKindKey: async () => ({ encounterSeq: 1, createdAt }) } as never,
      (async () => JSON.stringify({ bloodPressure: '138/86', recordedAt })) as never,
      'c1',
    );

  it('recorded more than a day before it was sent: the clinic’s earlier record', async () => {
    await expect(read('2026-10-20T09:10:00+05:30', new Date('2026-11-02T03:40:00.000Z'))).resolves.toBeNull();
  });

  it('recorded the evening before in a clinic west of UTC: this visit’s', async () => {
    await expect(read('2026-11-01T20:10:00-05:00', new Date('2026-11-02T01:15:00.000Z'))).resolves.toMatchObject({ encounterSeq: 1 });
  });
});
