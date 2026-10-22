/**
 * TASK-1092 w6c (F7, round 20) — the e1 recap's Findings stayed empty although the doctor reads out
 * "152 over 94" and "pulse 88" (S36-38): the extractor returned no vital fact. Code reads the readings
 * the clinician's lines state and records any vital the model left out, cited to the line that says it,
 * so the recap's Findings and the note's Recorded Facts have them.
 */
import { describe, expect, it, vi } from 'vitest';
import { FactLedgerService } from '../fact-ledger.service';
import { renderEncounterRecap } from '../encounter-recap.renderer';
import { FACT_LEDGER_AGENT_SLUG, type FactLedgerV1 } from '../fact-ledger.schema';

interface Seg {
  id: string;
  segmentSeq: number;
  encounterSeq: number;
  speaker: string;
  t0Ms: number;
  content: string;
  currentVersionNumber: number;
}
const seg = (id: string, segmentSeq: number, speaker: string, content: string): Seg => ({
  id,
  segmentSeq,
  encounterSeq: 1,
  speaker,
  t0Ms: segmentSeq * 4000,
  content,
  currentVersionNumber: 1,
});

async function build(segments: Seg[], modelFacts: unknown[]) {
  const repo = {
    findSegments: vi.fn(async () => segments),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
  };
  const resolve = vi.fn(async () => ({ slug: FACT_LEDGER_AGENT_SLUG, versionNumber: 3, agentVersionId: 'v3', agentId: 'v3' }));
  const invokeText = vi.fn(async () => ({ text: JSON.stringify({ facts: modelFacts }), model: 'm', provider: 'p', usage: null }));
  const upsert = vi.fn(async (input: { type: string }) => ({ contextItemId: `${input.type}-item`, versionNumber: 1 }));
  const service = new FactLedgerService(repo as never, { resolve } as never, { invokeText } as never, { upsertEncounterArtifact: upsert } as never);
  await service.buildForEncounter({ tenantId: 't', consultationId: 'c', encounterSeq: 1 });
  const stored = upsert.mock.calls.find((c) => (c[0] as { type: string }).type === 'FACT_LEDGER');
  return JSON.parse((stored![0] as { content: string }).content) as FactLedgerV1;
}

const E1 = [
  seg('s36', 36, 'Doctor', 'The nurse checked your blood pressure. It is 152 over 94.'),
  seg('s37', 37, 'Doctor', 'Your pulse is 88 and regular.'),
  seg('s38', 38, 'Doctor', 'Heart sounds are normal, no murmur.'),
  seg('s39', 39, 'Patient', 'My blood pressure at home is usually 130 over 80.'),
  seg('s40', 40, 'Doctor', 'Is your blood pressure usually 140 over 90?'),
];

describe('F7 — a vital the clinician states is a ledger fact even when the extractor missed it', () => {
  it('adds BP and pulse as vital facts cited to the lines that state them', async () => {
    const ledger = await build(E1, [{ key: 'exam:murmur', kind: 'exam', statement: 'No murmur.', citations: ['S38'] }]);
    const vitals = ledger.facts.filter((fact) => fact.kind === 'vital');
    expect(vitals.map((fact) => [fact.key, fact.statement, fact.citations])).toEqual([
      ['vital:blood_pressure', 'BP 152/94 mmHg', ['s36']],
      ['vital:heart_rate', 'HR 88 bpm', ['s37']],
    ]);
    expect(vitals[0]!.numbers).toEqual([{ value: '152/94', unit: 'mmHg' }]);
    expect(vitals.every((fact) => !fact.critical)).toBe(true);
    // Ids follow transcript order (BP at S36, pulse at S37, the model's exam at S38).
    expect(ledger.facts.map((fact) => fact.factId)).toEqual(['E1-F1', 'E1-F2', 'E1-F3']);
    expect(ledger.facts.map((fact) => fact.kind)).toEqual(['vital', 'vital', 'exam']);
  });

  it('never takes a reading from a patient line or a question', async () => {
    const ledger = await build(E1, []);
    expect(ledger.facts.flatMap((fact) => fact.citations)).not.toContain('s39');
    expect(ledger.facts.flatMap((fact) => fact.citations)).not.toContain('s40');
  });

  it('leaves a vital the model already recorded alone (no duplicate)', async () => {
    const ledger = await build(E1, [{ key: 'vital:blood_pressure', kind: 'vital', statement: 'Blood pressure 152/94.', citations: ['S36'] }]);
    const vitals = ledger.facts.filter((fact) => fact.kind === 'vital');
    expect(vitals.map((fact) => fact.statement)).toEqual(['Blood pressure 152/94.', 'HR 88 bpm']);
  });

  it('feeds the recap Findings', async () => {
    const ledger = await build(E1, []);
    const findings = renderEncounterRecap(ledger).sections.find((section) => section.key === 'findings')!;
    expect(findings.lines.map((line) => line.text)).toEqual(['BP 152/94 mmHg', 'HR 88 bpm']);
  });
});
