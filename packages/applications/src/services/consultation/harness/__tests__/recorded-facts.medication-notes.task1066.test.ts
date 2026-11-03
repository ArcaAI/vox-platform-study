/**
 * "Today's Recorded Facts" lists each drug ONCE: a statement about a drug that carries no dose (an
 * adherence remark) is kept on that drug's line as "note: … [cite]", not listed as a medication of
 * its own beside the dose.
 *
 * Live failure (cluster, ArcaAI, consultation 01a134fc…, verify run V1f, encounter 3 note): the
 * block listed metformin twice —
 *   - Patient sometimes forgets the evening Metformin dose. [S14 E1, S38 E1]
 *   - increasing Metformin to 1000mg/d/ -twice daily [S63 E3, S67 E3] — previously: …
 * The adherence fact's key named no drug the statement says, so it was grouped under a word of its
 * own ("sometimes") and rendered as a separate medication.
 *
 * Fixture: the transcript lines exactly as the live finalize prompt rendered them; the facts'
 * statements and citations exactly as its Today block listed them. The fact keys are not in the
 * evidence; they are reconstructed so that the block as it rendered live is reproduced.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { groupMedicationLines } from '../../note-composition/medication-currency';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const LINES: Record<number, [number, string]> = {
  7: [1, 'Yes, I am allergic to penicillin. It gave me a bad rash and swelling of the lips'],
  14: [1, 'Sometimes I forget the evening Metformin'],
  17: [1, 'Your blood pressure today is 152/94 and your pulse is 88'],
  20: [1, 'I will increase amlodipine to 10mg once daily. and continue metformin 500mg twice daily'],
  21: [1, 'I am also starting Aspirin 75mg once daily. and at a vastatin 40mg at night'],
  32: [1, 'I am allergic to penicillin. It gave me a bad rash and swelling of the lips'],
  38: [1, 'Mostly yes. Sometimes I forget the evening Metformin'],
  41: [1, 'Your blood pressure today is 152/94 and your pulse is 88'],
  43: [1, 'I will increase amlodipine to 10mg once daily. and continue metformin 500mg twice daily'],
  44: [1, 'I am also starting Aspirin 75mg once daily. and at a vastatin 40mg at night'],
  63: [3, 'Your HbA1c is 8.2, so I am increasing Metformin to 1000mg/d/ -twice daily'],
  64: [3, 'Continue Amlodipine 10mg. review in 4 weeks'],
  67: [3, 'Your HbA1c is 8.2. So I am increasing Metformin to 1000mg. -twice daily'],
  68: [3, 'Continue Amlodipine 10ml'],
  // TASK-1092 X8 — remarks are listed only with a line that says them.
  39: [1, 'I sometimes skip the Metformin and the Amlodipine'],
  69: [3, 'Metformin is sometimes missed in the evening'],
};
const id = (seq: number) => `seg-${seq}`;

function fact(factId: string, key: string, kind: LedgerFact['kind'], statement: string, ...lines: number[]): LedgerFact {
  return { factId, key, kind, statement, numbers: [], citations: lines.map(id), critical: true, aliases: [] } as unknown as LedgerFact;
}

const E1_FACTS = [
  fact('E1-F6', 'allergy:penicillin', 'allergy', 'Allergic to penicillin, which caused a bad rash and swelling of the lips.', 7, 32),
  fact('E1-F9', 'medication:adherence', 'medication', 'Patient sometimes forgets the evening Metformin dose.', 14, 38),
  fact('E1-F10', 'vital:bp_pulse', 'vital', 'BP 152/94, pulse 88.', 17, 41),
  fact('E1-F18', 'medication:increase_amlodipine', 'dose_change', 'Amlodipine increased to 10mg once daily.', 20, 43),
  fact('E1-F19', 'medication:continue_metformin', 'medication', 'Continue Metformin 500mg twice daily.', 20, 43),
  fact('E1-F20', 'medication:aspirin', 'medication', 'Patient is starting Aspirin 75mg once daily and a statin at 40mg at night.', 21, 44),
];
const E3_FACTS = [
  fact('E3-F6', 'medication:metformin', 'medication', 'increasing Metformin to 1000mg/d/ -twice daily', 63, 67),
  fact('E3-F7', 'medication:amlodipine', 'medication', 'Continue Amlodipine 10mg.', 64, 68),
];

function encounter(seq: number, facts: LedgerFact[]): RecordedFactsEncounter {
  const segments = Object.entries(LINES)
    .filter(([, [encounterSeq]]) => encounterSeq === seq)
    .map(([segmentSeq, [, text]]) => ({ id: id(Number(segmentSeq)), segmentSeq: Number(segmentSeq), text }));
  const ledger = {
    schema: 'hope.fact_ledger.v1',
    consultationId: '01a134fc-970a-739f-9090-b4726940b3d0',
    encounterSeq: seq,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.segmentSeq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'gemma-4-e2b-it-qat',
    createdAt: '2026-10-13T11:40:00.000Z',
    facts,
    stats: {
      segmentCount: segments.length,
      attachmentCount: 0,
      factCount: facts.length,
      criticalCount: 0,
      droppedUncited: 0,
      droppedInvalid: 0,
      callCount: 1,
    },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe('Today’s Recorded Facts — one line per drug, a remark about it kept on that line', () => {
  it('V1f encounter 3: the metformin adherence remark is a note on the metformin line, every citation kept', () => {
    const block = renderRecordedFacts([encounter(1, E1_FACTS), encounter(3, E3_FACTS)]);

    expect(block).toBe(
      [
        "## Today's Recorded Facts",
        "Listed by code from a model's extraction of this visit's transcript — verify before signing.",
        // TASK-1077 item 3 — encounter 3's lines, then what only encounter 1 stated, apart.
        'Medications:',
        '- increasing Metformin to 1000mg/d/ -twice daily [S63 E3, S67 E3] — note: Patient sometimes forgets the evening Metformin dose. [S14 E1, S38 E1] — previously: Continue Metformin 500mg twice daily. [S20 E1, S43 E1]',
        '- Continue Amlodipine 10mg. [S64 E3, S68 E3] — previously: Amlodipine increased to 10mg once daily. [S20 E1, S43 E1]',
        'Earlier today (Encounter 1):',
        'Vitals: BP 152/94 mmHg [S17 E1] · HR 88 bpm [S17 E1]',
        'Allergies:',
        '- Allergic to penicillin, which caused a bad rash and swelling of the lips. [S7 E1, S32 E1]',
        'Medications:',
        '- Patient is starting Aspirin 75mg once daily. [S21 E1, S44 E1]',
        '- A statin at 40mg at night. [S21 E1, S44 E1]',
      ].join('\n'),
    );
    expect(block!.split('\n').filter((line) => /metformin/i.test(line))).toHaveLength(1);
  });

  it('a remark naming a drug with no dosed line stays a line of its own', () => {
    const block = renderRecordedFacts([encounter(1, [E1_FACTS[1]!])])!;

    expect(block).toContain('Medications:\n- Patient sometimes forgets the evening Metformin dose. [S14 E1, S38 E1]');
  });

  it('a later remark grouped under the drug never displaces its dose as the current statement', () => {
    const remark = fact('E3-F9', 'medication:metformin_adherence', 'medication', 'Metformin is sometimes missed in the evening.', 69);
    const block = renderRecordedFacts([encounter(1, E1_FACTS.slice(3, 5)), encounter(3, [E3_FACTS[0]!, remark])])!;

    expect(block).toContain(
      '\n- increasing Metformin to 1000mg/d/ -twice daily [S63 E3, S67 E3] — note: Metformin is sometimes missed in the evening. [S69 E3] — previously: Continue Metformin 500mg twice daily. [S20 E1, S43 E1]\n',
    );
  });

  it('a remark naming two dosed drugs is not pinned to either', () => {
    const both = fact('E1-F30', 'medication:adherence', 'medication', 'Patient sometimes skips the Metformin and the Amlodipine.', 39);
    const block = renderRecordedFacts([encounter(1, [...E1_FACTS.slice(3, 5), both])])!;

    expect(block).toContain('\n- Patient sometimes skips the Metformin and the Amlodipine. [S39 E1]');
  });
});

describe('groupMedicationLines', () => {
  const entry = (statement: string, key: string, position: number) => ({
    fact: { kind: 'medication' as const, key, statement, aliases: [] },
    encounterSeq: 1,
    position,
  });

  it('folds an undosed remark onto the one dosed drug it names, in that drug’s place', () => {
    const remark = entry('Sometimes forgets the evening Metformin dose.', 'medication:adherence', 0);
    const dose = entry('Continue Metformin 500mg twice daily.', 'medication:continue_metformin', 3);
    const aspirin = entry('Aspirin 75mg once daily.', 'medication:aspirin', 5);

    const lines = groupMedicationLines([remark, dose, aspirin]);

    expect(lines.map((line) => line.current.map((e) => e.fact.statement))).toEqual([[dose.fact.statement], [aspirin.fact.statement]]);
    expect(lines[0]!.notes).toEqual([[remark]]);
    expect(lines[1]!.notes).toEqual([]);
  });
});
