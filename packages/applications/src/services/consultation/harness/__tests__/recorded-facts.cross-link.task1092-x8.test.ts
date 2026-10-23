/**
 * TASK-1092 X8 — "Today's Recorded Facts" attached the wrong segment or quote to a medication.
 *
 * Live (round 17): `Metformin 1,000 … — note: Yes, it is safe… [S42 E1]` (the clinician's ANSWER to the
 * patient's question became a "note" on the drug), and an aspirin note whose words came from segment 80
 * while it cited S79 (the question). A note is a remark ABOUT the drug the patient made; it is listed
 * only with the segment(s) that actually say it, and an answer is never a note.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const LINES: Record<number, string> = {
  30: 'I am continuing metformin 1000mg twice daily',
  41: 'Is it safe to keep taking the metformin with my kidney tablets?',
  42: 'Yes, it is safe to keep taking metformin with those tablets',
  60: 'I am starting aspirin 75mg once daily',
  79: 'Have you been taking any other medicines?',
  80: 'I have not been taking the aspirin regularly',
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
    createdAt: '2026-10-21T10:00:00.000Z',
    facts,
    stats: { segmentCount: segments.length, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

const METFORMIN = fact('F1', 'medication:metformin', 'medication', 'Continue metformin 1000mg twice daily.', 30);
const ASPIRIN = fact('F3', 'medication:aspirin', 'medication', 'Starting aspirin 75mg once daily.', 60);

describe('Today’s Recorded Facts — an answer is not a note on a drug', () => {
  it('a reply naming the drug (“Yes, it is safe to keep taking metformin…”) is not listed as a note on it', () => {
    const answer = fact('F2', 'medication:metformin_safety', 'medication', 'Yes, it is safe to keep taking metformin with those tablets.', 42);
    const block = renderRecordedFacts([encounter([METFORMIN, answer])])!;

    expect(block).not.toMatch(/Yes, it is safe/);
    expect(block).not.toContain('S42');
    expect(block).toContain('- Continue metformin 1000mg twice daily. [S30 E1]');
  });

  it('a dosed reply (“Yes — increase to 1500mg”) is still a medication statement', () => {
    const dosed = fact('F2', 'medication:metformin', 'dose_change', 'Yes, increase metformin to 1500mg twice daily.', 42);
    const block = renderRecordedFacts([encounter([METFORMIN, dosed])])!;

    // TASK-1094 R3-A — the answer word is speech, not the record.
    expect(block).toContain('Increase metformin to 1500mg twice daily. [S42 E1]');
  });
});

describe('Today’s Recorded Facts — the quote and its cite come from the same segment', () => {
  it('a note citing only the question segment while quoting the answer`s words is left out, not cited to S79', () => {
    const misCited = fact('F4', 'medication:aspirin_adherence', 'medication', 'Patient has not been taking the aspirin regularly.', 79);
    const block = renderRecordedFacts([encounter([ASPIRIN, misCited])])!;

    expect(block).not.toContain('S79');
    expect(block).not.toContain('not been taking the aspirin');
    expect(block).toContain('- Starting aspirin 75mg once daily. [S60 E1]');
  });

  it('a note citing both the question and the segment that says it keeps only the saying segment’s label', () => {
    const both = fact('F4', 'medication:aspirin_adherence', 'medication', 'Patient has not been taking the aspirin regularly.', 79, 80);
    const block = renderRecordedFacts([encounter([ASPIRIN, both])])!;

    expect(block).toContain('note: Patient has not been taking the aspirin regularly. [S80 E1]');
    expect(block).not.toContain('S79');
  });
});
