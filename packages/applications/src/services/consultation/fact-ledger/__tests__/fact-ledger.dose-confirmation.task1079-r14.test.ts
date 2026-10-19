/**
 * TASK-1079 round 14 (lane C) — a spoken dose CLARIFICATION is never a dose change.
 *
 * e2e r14 encounter 1 (script turns 13–16): the patient says "atorvastatin ten milligrams at night",
 * the doctor asks "Sorry, did you say atorvastatin twenty?", the patient corrects "No doctor, ten
 * milligrams. Only ten.", and the doctor confirms "Fine, atorvastatin ten milligrams at night." The
 * extractor returned the confirmation as `dose_change` "Atorvastatin increased to ten milligrams at
 * night." [S22] — the seeded example's own wording — and the note read "Atorvastatin increased to ten
 * milligrams at night", with Recorded Facts "— previously: Atorvastatin ten milligrams at night".
 *
 * Code owns the rule: a dose change needs change wording on (or just before) the lines it cites, and a
 * dose that differs from the one it replaces. A confirmation is a medication fact at the confirmed dose.
 */
import { describe, it, expect, vi } from 'vitest';
import { FactLedgerService } from '../fact-ledger.service';
import { FACT_LEDGER_AGENT_SLUG, FACT_LEDGER_SCHEMA, type FactLedgerV1 } from '../fact-ledger.schema';
import { reconcileDoseClaim } from '../fact-ledger-dose-change';

const TENANT = 'tenant-1';
const CID = 'consult-1';

interface SegmentFixture {
  id: string;
  segmentSeq: number;
  encounterSeq: number;
  speaker: string;
  t0Ms: number;
  content: string;
  currentVersionNumber: number;
}

function seg(id: string, segmentSeq: number, encounterSeq: number, speaker: string, content: string): SegmentFixture {
  return { id, segmentSeq, encounterSeq, speaker, t0Ms: segmentSeq * 4000, content, currentVersionNumber: 1 };
}

function harness(segments: SegmentFixture[], modelFacts: unknown[], artifacts: Record<string, unknown> = {}) {
  const repo = {
    findSegments: vi.fn(async (_cid: string, filters: { encounterSeq?: number } = {}) =>
      segments.filter((s) => filters.encounterSeq === undefined || s.encounterSeq === filters.encounterSeq),
    ),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async (_cid: string, type: string, seq: number) => artifacts[`${type}:${seq}`] ?? null),
  };
  const resolve = vi.fn(async () => ({ slug: FACT_LEDGER_AGENT_SLUG, versionNumber: 3, agentVersionId: 'v3', agentId: 'v3' }));
  const invokeText = vi.fn(async () => ({ text: JSON.stringify({ facts: modelFacts }), model: 'm', provider: 'p', usage: null }));
  const upsert = vi.fn(async (input: { type: string }) => ({ contextItemId: `${input.type}-item`, versionNumber: 1 }));
  const service = new FactLedgerService(repo as never, { resolve } as never, { invokeText } as never, { upsertEncounterArtifact: upsert } as never);
  return { service, upsert };
}

async function build(segments: SegmentFixture[], modelFacts: unknown[], encounterSeq = 1, artifacts: Record<string, unknown> = {}) {
  const h = harness(segments, modelFacts, artifacts);
  await h.service.buildForEncounter({ tenantId: TENANT, consultationId: CID, encounterSeq });
  const call = h.upsert.mock.calls.find((c) => (c[0] as { type: string }).type === 'FACT_LEDGER');
  return JSON.parse((call![0] as { content: string }).content) as FactLedgerV1;
}

/** e2e r14 encounter 1, script turns 13–16, as the transcript carried them. */
const R14_E1 = [
  seg('s19', 19, 1, 'Patient', 'Metformin five hundred milligrams twice a day for diabetes, and atorvastatin ten milligrams at night.'),
  seg('s20', 20, 1, 'Doctor', 'Sorry, did you say atorvastatin twenty?'),
  seg('s21', 21, 1, 'Patient', 'No doctor, ten milligrams. Only ten.'),
  seg('s22', 22, 1, 'Doctor', 'Fine, atorvastatin ten milligrams at night. Do you smoke or drink alcohol?'),
];

const R14_MODEL_FACTS = [
  { key: 'medication:metformin', kind: 'medication', statement: 'Metformin five hundred milligrams twice a day for diabetes.', citations: ['S19'] },
  { key: 'medication:atorvastatin', kind: 'medication', statement: 'Atorvastatin ten milligrams at night.', citations: ['S19'] },
  {
    key: 'medication:atorvastatin',
    kind: 'dose_change',
    statement: 'Atorvastatin increased to ten milligrams at night.',
    numbers: [{ value: 'ten', unit: 'milligrams' }],
    citations: ['S22'],
  },
];

describe('a confirmed dose is a medication fact, never a dose change (e2e r14 e1)', () => {
  it('stores the confirmation as a medication at the confirmed dose, with no change wording', async () => {
    const ledger = await build(R14_E1, R14_MODEL_FACTS);
    expect(ledger.schema).toBe(FACT_LEDGER_SCHEMA);
    expect(ledger.facts.some((fact) => fact.kind === 'dose_change')).toBe(false);
    const confirmation = ledger.facts.find((fact) => fact.citations.includes('s22'))!;
    expect(confirmation.kind).toBe('medication');
    expect(confirmation.statement).toBe('Atorvastatin ten milligrams at night.');
    expect(confirmation.critical).toBe(true);
    expect(ledger.facts.map((fact) => fact.statement).join(' ')).not.toMatch(/increas/i);
  });

  it('a "changed from twenty to ten" read off the query and the correction is the confirmed dose', async () => {
    const ledger = await build(R14_E1, [
      {
        key: 'medication:atorvastatin',
        kind: 'dose_change',
        statement: 'Atorvastatin changed from twenty milligrams to ten milligrams at night.',
        citations: ['S20', 'S21', 'S22'],
      },
    ]);
    expect(ledger.facts).toHaveLength(1);
    expect(ledger.facts[0]).toMatchObject({ kind: 'medication', statement: 'Atorvastatin ten milligrams at night.' });
  });

  it('an unsupported change worded on a medication-kind fact loses the wording too', async () => {
    const ledger = await build(R14_E1, [
      { key: 'medication:atorvastatin', kind: 'medication', statement: 'Atorvastatin increased to ten milligrams at night.', citations: ['S22'] },
    ]);
    expect(ledger.facts[0]).toMatchObject({ kind: 'medication', statement: 'Atorvastatin ten milligrams at night.' });
  });
});

describe('the same dose before and after is never a change', () => {
  it('a worded change to the dose the drug is already on, earlier in the encounter, is the medication', async () => {
    const ledger = await build(
      [
        seg('s1', 1, 1, 'Patient', 'I take atorvastatin 10 mg at night.'),
        seg('s2', 2, 1, 'Doctor', 'Okay, let us change the atorvastatin to ten milligrams at night then.'),
      ],
      [
        { key: 'medication:atorvastatin', kind: 'medication', statement: 'Atorvastatin 10 mg at night.', citations: ['S1'] },
        { key: 'medication:atorvastatin', kind: 'dose_change', statement: 'Atorvastatin changed to ten milligrams at night.', citations: ['S2'] },
      ],
    );
    expect(ledger.facts.map((fact) => [fact.kind, fact.statement])).toEqual([
      ['medication', 'Atorvastatin 10 mg at night.'],
      ['medication', 'Atorvastatin ten milligrams at night.'],
    ]);
  });

  it('…against the dose an earlier encounter recorded', async () => {
    const e1: FactLedgerV1 = {
      schema: FACT_LEDGER_SCHEMA,
      consultationId: CID,
      encounterSeq: 1,
      inputDigest: 'sha256:e1',
      sources: [{ segmentId: 'old', versionNumber: 1, label: 'S3' }],
      attachmentSources: [],
      agent: { slug: FACT_LEDGER_AGENT_SLUG, version: 3 },
      model: null,
      createdAt: '2026-10-19T00:00:00Z',
      facts: [
        {
          factId: 'E1-F1',
          key: 'medication:atorvastatin',
          kind: 'medication',
          statement: 'Atorvastatin 10 mg at night.',
          critical: true,
          numbers: [{ value: '10', unit: 'mg' }],
          aliases: [],
          citations: ['old'],
        },
      ],
      stats: { segmentCount: 1, attachmentCount: 0, factCount: 1, criticalCount: 1, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
    };
    const ledger = await build(
      [seg('s30', 30, 2, 'Doctor', 'We will adjust the atorvastatin to ten milligrams at night.')],
      [{ key: 'medication:atorvastatin', kind: 'dose_change', statement: 'Atorvastatin adjusted to ten milligrams at night.', citations: ['S30'] }],
      2,
      { 'FACT_LEDGER:1': { id: 'e1', content: JSON.stringify(e1), currentVersionNumber: 1, metaData: { inputDigest: 'sha256:e1' } } },
    );
    expect(ledger.facts[0]).toMatchObject({ kind: 'medication', statement: 'Atorvastatin ten milligrams at night.', supersedes: ['E1-F1'] });
  });

  it('"from ten to ten" is no change', () => {
    expect(
      reconcileDoseClaim(
        { kind: 'dose_change', statement: 'Atorvastatin increased from 10 mg to 10 mg.' },
        'Increase atorvastatin from 10 mg to 10 mg.',
        [],
      ),
    ).toEqual({ kind: 'medication', statement: 'Atorvastatin 10 mg.' });
  });
});

describe('real dose changes are kept', () => {
  it('a worded increase to a different dose stays a dose change', async () => {
    const ledger = await build(
      [
        seg('s1', 1, 1, 'Patient', 'Metformin 500 mg twice daily.'),
        seg('s2', 2, 1, 'Doctor', 'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily.'),
      ],
      [
        { key: 'medication:metformin', kind: 'medication', statement: 'Metformin 500 mg twice daily.', citations: ['S1'] },
        {
          key: 'medication:metformin',
          kind: 'dose_change',
          statement: 'Metformin increased to one thousand milligrams twice daily.',
          citations: ['S2'],
        },
      ],
    );
    expect(ledger.facts[1]).toMatchObject({ kind: 'dose_change', statement: 'Metformin increased to one thousand milligrams twice daily.' });
  });

  it('a query, then a worded reduction to the other dose, stays a dose change', async () => {
    const ledger = await build(
      [
        seg('s1', 1, 1, 'Patient', 'Atorvastatin twenty milligrams at night.'),
        seg('s2', 2, 1, 'Doctor', 'Did you say twenty?'),
        seg('s3', 3, 1, 'Patient', 'Yes, twenty.'),
        seg('s4', 4, 1, 'Doctor', 'Let us reduce the atorvastatin to ten milligrams at night.'),
      ],
      [
        { key: 'medication:atorvastatin', kind: 'medication', statement: 'Atorvastatin twenty milligrams at night.', citations: ['S1'] },
        { key: 'medication:atorvastatin', kind: 'dose_change', statement: 'Atorvastatin reduced to ten milligrams at night.', citations: ['S4'] },
      ],
    );
    expect(ledger.facts[1]).toMatchObject({ kind: 'dose_change', statement: 'Atorvastatin reduced to ten milligrams at night.' });
  });

  it('the change wording on the line just before the cited one counts', async () => {
    const ledger = await build(
      [
        seg('s1', 1, 1, 'Doctor', 'We need to increase your metformin.'),
        seg('s2', 2, 1, 'Doctor', 'So one thousand milligrams twice a day from today.'),
      ],
      [{ key: 'medication:metformin', kind: 'dose_change', statement: 'Metformin increased to 1000 mg twice daily.', citations: ['S2'] }],
    );
    expect(ledger.facts[0]!.kind).toBe('dose_change');
  });

  it('a new drug started is a dose change of its own', async () => {
    const ledger = await build(
      [seg('s39', 39, 1, 'Doctor', 'I am starting aspirin seventy five milligrams once daily after food.')],
      [{ key: 'medication:aspirin', kind: 'dose_change', statement: 'Starting Aspirin 75mg once daily after food.', citations: ['S39'] }],
    );
    expect(ledger.facts[0]).toMatchObject({ kind: 'dose_change', statement: 'Starting Aspirin 75mg once daily after food.' });
  });

  it('"no change" is not change wording', () => {
    expect(
      reconcileDoseClaim(
        { kind: 'dose_change', statement: 'Atorvastatin increased to 10 mg at night.' },
        'No change to the atorvastatin, ten milligrams at night.',
        [],
      ),
    ).toEqual({ kind: 'medication', statement: 'Atorvastatin 10 mg at night.' });
  });
});
