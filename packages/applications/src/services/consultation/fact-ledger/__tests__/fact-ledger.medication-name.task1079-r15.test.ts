/**
 * TASK-1079 round 15 (lane K, item 1) — a medication fact names a drug the transcript says.
 *
 * e2e r15 encounter 2 Recorded Facts listed, under Medications, the patient's answer "Yes! After break
 * fast, as you said, no stomach upset." [S65] and the ASR garble "at a vastet in 10 milligrams at night"
 * [S82] (atorvastatin). Code decides it at persist, from the cited lines: a medication / dose-change
 * fact stands only when a drug word — not a common English word — it names appears in a line it cites,
 * and its statement is not an ASR fragment read as a drug ("at a vastet in …").
 */
import { describe, it, expect, vi } from 'vitest';
import { FactLedgerService } from '../fact-ledger.service';
import { FACT_LEDGER_AGENT_SLUG, type FactLedgerV1 } from '../fact-ledger.schema';
import { namedMedicationFact } from '../fact-ledger-medication-name';

const TENANT = 'tenant-1';
const CID = 'consult-1';

function seg(id: string, segmentSeq: number, speaker: string, content: string) {
  return { id, segmentSeq, encounterSeq: 2, speaker, t0Ms: segmentSeq * 4000, content, currentVersionNumber: 1 };
}

async function build(segments: ReturnType<typeof seg>[], modelFacts: unknown[]): Promise<FactLedgerV1> {
  const repo = {
    findSegments: vi.fn(async () => segments),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
  };
  const resolve = vi.fn(async () => ({ slug: FACT_LEDGER_AGENT_SLUG, versionNumber: 3, agentVersionId: 'v3', agentId: 'v3' }));
  const invokeText = vi.fn(async () => ({ text: JSON.stringify({ facts: modelFacts }), model: 'm', provider: 'p', usage: null }));
  const upsert = vi.fn(async (input: { type: string }) => ({ contextItemId: `${input.type}-item`, versionNumber: 1 }));
  const service = new FactLedgerService(repo as never, { resolve } as never, { invokeText } as never, { upsertEncounterArtifact: upsert } as never);
  await service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq: 2 });
  const call = upsert.mock.calls.find((c) => (c[0] as { type: string }).type === 'FACT_LEDGER');
  return JSON.parse((call![0] as { content: string }).content) as FactLedgerV1;
}

/** e2e r15 encounter 2, as the transcript carried it. */
const R15_E2 = [
  seg('s64', 64, 'Doctor', 'Did you take the aspirin this morning?'),
  seg('s65', 65, 'Patient', 'Yes! After break fast, as you said, no stomach upset.'),
  seg('s66', 66, 'Doctor', 'I am also referring you for a treadmill stress test next week to check the heart properly.'),
  seg(
    's82',
    82,
    'Doctor',
    'So: Metformin 1,000 milligrams twice daily with meals. Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. at a vastet in 10 milligrams at night.',
  ),
];

describe('Recorded Facts medications name a drug the transcript says (e2e r15 e2)', () => {
  it('drops a patient answer and an ASR garble filed as medications; keeps the named drugs', async () => {
    const ledger = await build(R15_E2, [
      { key: 'medication:aspirin', kind: 'medication', statement: 'Yes! After break fast, as you said, no stomach upset.', citations: ['S65'] },
      { key: 'medication:metformin', kind: 'medication', statement: 'Metformin 1,000 milligrams twice daily with meals.', citations: ['S82'] },
      { key: 'medication:amlodipine', kind: 'medication', statement: 'Amlodipine 5mg once in the morning.', citations: ['S82'] },
      { key: 'medication:aspirin', kind: 'medication', statement: 'Aspirin 75mg after breakfast.', citations: ['S82'] },
      { key: 'medication:atorvastatin', kind: 'medication', statement: 'at a vastet in 10 milligrams at night', citations: ['S82'] },
      { key: 'order:treadmill_stress_test', kind: 'order', statement: 'Referred for a treadmill stress test next week.', citations: ['S66'] },
    ]);
    expect(ledger.facts.map((fact) => fact.statement)).toEqual([
      'Referred for a treadmill stress test next week.',
      'Metformin 1,000 milligrams twice daily with meals.',
      'Amlodipine 5mg once in the morning.',
      'Aspirin 75mg after breakfast.',
    ]);
    expect(ledger.stats.droppedUnnamedMedication).toBe(2);
    expect(ledger.stats.factCount).toBe(4);
  });

  it('drops the garble when the extractor keyed it as the fragment itself', async () => {
    const ledger = await build(R15_E2, [
      { key: 'medication:at_a_vastet_in', kind: 'medication', statement: 'At a vastet in 10 milligrams at night.', citations: ['S82'] },
    ]);
    expect(ledger.facts).toEqual([]);
  });
});

describe('namedMedicationFact', () => {
  const fact = (key: string, statement: string, kind: 'medication' | 'dose_change' | 'plan' = 'medication') => ({
    key,
    kind,
    statement,
    aliases: [],
  });

  it('keeps a drug the cited line says, wherever the statement names it', () => {
    expect(
      namedMedicationFact(fact('medication:metformin', 'Started on tablet metformin 500 mg twice daily.'), 'Start metformin 500 mg twice daily.'),
    ).toBe(true);
    expect(namedMedicationFact(fact('medication:glucophage', 'Metformin 500 mg.'), 'Metformin 500 mg twice a day.')).toBe(true);
    expect(namedMedicationFact(fact('medication:aspirin', 'Aspirin increased to 150 mg.', 'dose_change'), 'Increase the aspirin to 150 mg.')).toBe(
      true,
    );
  });

  it('a drug the cited line never says is not a medication fact', () => {
    expect(namedMedicationFact(fact('medication:aspirin', 'Aspirin 75 mg.'), 'Yes, after breakfast.')).toBe(false);
  });

  it('a statement of common words only is not a medication fact', () => {
    expect(namedMedicationFact(fact('medication', 'Takes the tablets after food.'), 'I take the tablets after food.')).toBe(false);
  });

  it('other kinds are never judged', () => {
    expect(namedMedicationFact(fact('plan:diet', 'Yes after breakfast.', 'plan'), 'Yes after breakfast.')).toBe(true);
  });
});

describe('a referral is an order (item 2)', () => {
  it('a `referral:` key is an order whatever kind the model gave it, and is critical', async () => {
    const ledger = await build(R15_E2, [
      { key: 'referral:treadmill_stress_test', kind: 'plan', statement: 'Referred for a treadmill stress test next week.', citations: ['S66'] },
    ]);
    expect(ledger.facts[0]).toMatchObject({ kind: 'order', key: 'referral:treadmill_stress_test', critical: true });
  });
});
