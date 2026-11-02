/**
 * "Today's Recorded Facts" shows ONE current line per medication: the latest statement of the visit
 * (by encounter, then by the transcript line it was first stated on), with any earlier statement
 * of the same drug kept on that line as "previously: … [cite]". One line per allergen. No vital
 * that is not a reading.
 *
 * Live failure (cluster, ArcaAI, consultation 01a1342c…, run V1, encounter 2 note): the block,
 * which the clinician signs against, listed "Continue metformin 500mg twice daily. [S20 E1]" and
 * "Metformin increased to 1000mg/d twice daily. [S41 E2, S45 E2]" as two equal medications.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { V1_E1_FACTS, V1_E2_FACTS, V1_SEGMENTS, type V1Fact } from '../../note-composition/__tests__/fixtures/v1-medication-currency.task1066';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

function encounter(seq: number, facts: V1Fact[]): RecordedFactsEncounter {
  const segments = V1_SEGMENTS.filter((segment) => segment.encounterSeq === seq);
  const ledgerFacts: LedgerFact[] = facts.map((fact) => ({ ...fact, critical: true, aliases: [] }));
  const ledger: FactLedgerV1 = {
    schema: 'hope.fact_ledger.v1',
    consultationId: '01a1342c-d653-7328-89e4-1b0216fe17e4',
    encounterSeq: seq,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.segmentSeq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'gemma-4-e2b-it-qat',
    createdAt: '2026-10-13T07:41:26.364Z',
    facts: ledgerFacts,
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

describe('Today’s Recorded Facts — current medications', () => {
  it('V1 encounter 2: one line per drug, the latest current, the earlier ones as "previously", every citation kept', () => {
    const block = renderRecordedFacts([encounter(1, V1_E1_FACTS), encounter(2, V1_E2_FACTS)]);

    expect(block).toBe(
      [
        "## Today's Recorded Facts",
        "Listed by code from a model's extraction of this visit's transcript — verify before signing.",
        // TASK-1077 item 3 — encounter 2's lines, then what only encounter 1 stated, apart.
        'Medications:',
        '- Metformin increased to 1000mg/d twice daily. [S41 E2, S45 E2] — previously: Continue metformin 500mg twice daily. [S20 E1]; Take Metformin 500 milligrams twice daily for diabetes. [S9 E1, S34 E1]',
        '- Continue Amlodipine 10mg. [S42 E2] — previously: Increase amlodipine to 10mg once daily. [S20 E1]; Take amlodipine 5 milligrams once daily for blood pressure. [S9 E1, S34 E1]',
        'Earlier today (Encounter 1):',
        'Vitals: BP 152/94 mmHg [S17 E1] · HR 88 bpm [S17 E1]',
        'Allergies:',
        '- Allergic to penicillin, gave a bad rash and swelling of the lips. [S7 E1, S32 E1]',
        'Medications:',
        '- Starting Aspirin 75 milligrams once daily. [S21 E1]',
        '- Starting a vastatin 40mg at night. [S21 E1]',
      ].join('\n'),
    );
  });

  it('V1 encounter 1 alone: the increase to 10 mg (S20) is current over the 5 mg the patient first reported (S9, repeated at S34)', () => {
    const block = renderRecordedFacts([encounter(1, V1_E1_FACTS)])!;

    expect(block).toContain(
      '- Increase amlodipine to 10mg once daily. [S20 E1] — previously: Take amlodipine 5 milligrams once daily for blood pressure. [S9 E1, S34 E1]',
    );
    expect(block).toContain(
      '- Continue metformin 500mg twice daily. [S20 E1] — previously: Take Metformin 500 milligrams twice daily for diabetes. [S9 E1, S34 E1]',
    );
    expect(block.split('\n').filter((line) => /amlodipine/i.test(line))).toHaveLength(1);
  });

  it('the same allergen recorded twice is one line', () => {
    const repeat: V1Fact = {
      factId: 'E2-F2',
      key: 'allergy:penicillin',
      kind: 'allergy',
      statement: 'Allergic to penicillin, gave a bad rash and swelling of the lips.',
      numbers: [],
      citations: [V1_SEGMENTS.find((segment) => segment.segmentSeq === 40)!.id],
    };
    const block = renderRecordedFacts([encounter(1, V1_E1_FACTS), encounter(2, [...V1_E2_FACTS, repeat])])!;

    expect(block).toContain('Allergies:\n- Allergic to penicillin, gave a bad rash and swelling of the lips. [S7 E1, S32 E1, S40 E2]\nMedications:');
  });

  it('a ledger "vital" with no reading (the ECG) is never a vital', () => {
    const block = renderRecordedFacts([encounter(2, V1_E2_FACTS)])!;

    expect(block).not.toMatch(/Vitals:/);
    expect(block).not.toMatch(/ECG/);
  });
});
