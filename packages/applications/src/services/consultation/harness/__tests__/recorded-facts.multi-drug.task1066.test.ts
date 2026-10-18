/**
 * One ledger fact can name several drugs ("Amlodipine increased to 10mg once daily and Metformin
 * continued at 500mg twice daily"). Each drug still gets its own line in "Today's Recorded Facts"
 * and in the note prompt's Today block (both group through `groupMedicationLines`), carrying only
 * that drug's own dose and history.
 *
 * Live failure (cluster, ArcaAI, consultation 01a1354f…, run V1g): the encounter 1 block listed
 * "Patient takes Metformin 500 milligrams … and amlodipine 5 milligrams …" as the METFORMIN line and
 * "Amlodipine increased to 10mg … and Metformin continued at 500mg …" as the AMLODIPINE line; at
 * encounters 2 and 3 the metformin line ("increasing Metformin to 1000mg/d") lost its "previously",
 * because the only other statement of metformin sat inside the amlodipine fact.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1 } from '../../fact-ledger/fact-ledger.schema';
import { V1G_LEDGERS, V1G_SEGMENTS } from '../../note-composition/__tests__/fixtures/v1g-multi-drug-ledgers.task1066';
import { groupMedicationLines, type SubstanceFactEntry } from '../../note-composition/medication-currency';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

function encounter(ledger: FactLedgerV1): RecordedFactsEncounter {
  const segments = V1G_SEGMENTS.filter((segment) => segment.encounterSeq === ledger.encounterSeq);
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

function medicationLines(throughEncounter: number): string[] {
  const block = renderRecordedFacts(V1G_LEDGERS.slice(0, throughEncounter).map(encounter))!;
  // TASK-1077 — an earlier encounter's drugs are listed under its own "Earlier today" part: every
  // medication line of the block, whichever part it is in.
  const out: string[] = [];
  let listing = false;
  for (const line of block.split('\n')) {
    if (line === 'Medications:') listing = true;
    else if (!line.startsWith('- ')) listing = false;
    else if (listing) out.push(line);
  }
  return out;
}

const DRUGS = ['metformin', 'amlodipine', 'aspirin', 'statin'];
const drugsOn = (line: string) => DRUGS.filter((drug) => new RegExp(`\\b${drug}\\b`, 'i').test(line));

describe("Today's Recorded Facts — a fact naming several drugs (live V1g)", () => {
  it('encounter 1: one line per drug, each with only its own dose and its own earlier statement', () => {
    expect(medicationLines(1)).toEqual([
      '- Metformin continued at 500mg twice daily. [S21 E1, S43 E1] — previously: Patient takes Metformin 500 milligrams twice daily for diabetes. [S9 E1, S35 E1]',
      '- Amlodipine increased to 10mg once daily. [S21 E1, S43 E1] — previously: Amlodipine 5 milligrams once daily for blood pressure. [S9 E1, S35 E1]',
      '- Patient is starting Aspirin 75mg once daily. [S22 E1, S44 E1]',
      '- A statin at 40mg at night. [S22 E1, S44 E1]',
    ]);
  });

  it('encounter 2: the metformin line keeps the dose it replaces as "previously"', () => {
    const lines = medicationLines(2);

    expect(lines).toEqual([
      '- Continue Amlodipine 10mg. [S52 E2, S56 E2] — previously: Amlodipine increased to 10mg once daily. [S21 E1, S43 E1]',
      '- increasing Metformin to 1000mg/d/ -twice daily [S51 E2, S55 E2] — previously: Metformin continued at 500mg twice daily. [S21 E1, S43 E1]',
      '- Patient is starting Aspirin 75mg once daily. [S22 E1, S44 E1]',
      '- A statin at 40mg at night. [S22 E1, S44 E1]',
    ]);
  });

  it('encounter 3: every medication line names exactly one drug', () => {
    const lines = medicationLines(3);

    expect(lines.map(drugsOn)).toEqual([['amlodipine'], ['metformin'], ['aspirin'], ['statin']]);
    expect(lines[1]).toBe(
      '- Metformin increased to 1000mg/d twice daily. [S64 E3, S68 E3] — previously: Metformin continued at 500mg twice daily. [S21 E1, S43 E1]',
    );
  });
});

describe('groupMedicationLines — the prompt Today block groups the same way', () => {
  it('splits a two-drug fact into one entry per drug, each keeping the fact id and its citations', () => {
    const [e1] = V1G_LEDGERS;
    const position = new Map(e1!.sources.map((source, index) => [source.segmentId, index]));
    const entries: SubstanceFactEntry[] = e1!.facts
      .filter((fact) => fact.kind === 'medication' || fact.kind === 'dose_change')
      .map((fact) => ({ fact, encounterSeq: 1, position: Math.min(...fact.citations.map((id) => position.get(id)!)) }));

    const lines = groupMedicationLines(entries);

    expect(lines.map((line) => [line.current[0]!.fact.statement, line.earlier.map((earlier) => earlier[0]!.fact.statement)])).toEqual([
      ['Metformin continued at 500mg twice daily.', ['Patient takes Metformin 500 milligrams twice daily for diabetes.']],
      ['Amlodipine increased to 10mg once daily.', ['Amlodipine 5 milligrams once daily for blood pressure.']],
      ['Patient is starting Aspirin 75mg once daily.', []],
      ['A statin at 40mg at night.', []],
    ]);
    expect(lines.map((line) => (line.current[0]!.fact as { factId?: string }).factId)).toEqual(['E1-F14', 'E1-F14', 'E1-F15', 'E1-F15']);
  });

  it('a dose with no drug of its own stays with the drug before it (one drug, two doses)', () => {
    const fact = {
      factId: 'X1',
      key: 'medication:metformin',
      kind: 'medication' as const,
      statement: 'Metformin 500mg in the morning and 1000mg at night.',
      aliases: [],
    };
    const [line] = groupMedicationLines([{ fact, encounterSeq: 1, position: 0 }]);
    expect(line!.current[0]!.fact.statement).toBe('Metformin 500mg in the morning and 1000mg at night.');
  });
});
