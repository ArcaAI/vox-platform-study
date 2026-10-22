/**
 * TASK-1092 w5b — round 19 rerun, from the real frames.
 *
 * N-R19-1: the encounter-1 note's Recorded Facts block printed `- metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്… [S16 E1]`
 * (Malayalam script in an English note). w5b left such a statement out (or swapped in an English one);
 * TASK-1092 NL reverses that on the owner's directive (2026-10-22: "For English transcription, we accept
 * the Malayalam-mixed text as a model limitation. Do NOT filter any words."): the statement is listed
 * verbatim, like any other.
 *
 * X8: `Aspirin 75mg after breakfast [S74 E2] — note: Did you take the aspirin this morning? [S55 E2]` — the
 * clinician's question listed as a note on the drug.
 */
import { describe, expect, it } from 'vitest';

import type { FactLedgerV1, LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { renderRecordedFacts, type RecordedFactsEncounter } from '../recorded-facts';

const MALAYALAM_METFORMIN = 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്.';

function fact(factId: string, key: string, kind: LedgerFact['kind'], statement: string, ...citations: string[]): LedgerFact {
  return { factId, key, kind, statement, numbers: [], citations, critical: true, aliases: [] } as unknown as LedgerFact;
}

function encounter(lines: Record<number, string>, facts: LedgerFact[], encounterSeq = 1): RecordedFactsEncounter {
  const segments = Object.entries(lines).map(([seq, text]) => ({ id: `seg-${seq}`, seq: Number(seq), text }));
  const ledger = {
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c-1',
    encounterSeq,
    inputDigest: 'sha256:x',
    sources: segments.map((segment) => ({ segmentId: segment.id, versionNumber: 1, label: `S${segment.seq}` })),
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 2 },
    model: 'm',
    createdAt: '2026-10-22T10:00:00.000Z',
    facts,
    stats: { segmentCount: segments.length, attachmentCount: 0, factCount: facts.length, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  } as FactLedgerV1;
  return { ledger, current: new Map(segments.map((segment) => [segment.id, { versionNumber: 1, text: segment.text }])) };
}

describe('TASK-1092 NL — a Malayalam-mixed statement is listed verbatim in Recorded Facts', () => {
  const LINES = {
    16: `${MALAYALAM_METFORMIN} and Atorvastatin ten milligrams at night`,
    33: 'I am also starting Aspirin 75mg once daily after food',
  };
  const ATORVASTATIN = fact('F2', 'medication:atorvastatin', 'medication', 'Atorvastatin ten milligrams at night', 'seg-16');
  const ASPIRIN = fact('F3', 'medication:aspirin', 'medication', 'Aspirin 75mg once daily after food', 'seg-33');

  it('lists the mostly-Malayalam medication statement, words unchanged, beside the rest', () => {
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const block = renderRecordedFacts([encounter(LINES, [metformin, ATORVASTATIN, ASPIRIN])], 1)!;

    expect(block).toContain(MALAYALAM_METFORMIN);
    expect(block).toContain('[S16 E1]');
    expect(block).toContain('- Atorvastatin ten milligrams at night [S16 E1]');
    expect(block).toContain('- Aspirin 75mg once daily after food [S33 E1]');
  });

  it('keeps the Malayalam statement even when another fact states the same drug in English', () => {
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const english = fact('F4', 'medication:metformin', 'medication', 'Metformin 500 mg twice a day for diabetes', 'seg-34');
    const block = renderRecordedFacts(
      [encounter({ ...LINES, 34: 'Metformin 500 mg twice a day for diabetes, yes' }, [metformin, english, ATORVASTATIN])],
      1,
    )!;

    expect(block).toContain(MALAYALAM_METFORMIN);
    expect(block).toContain('Metformin 500 mg twice a day for diabetes');
  });

  it('never swaps in an English sentence of the cited line for the statement', () => {
    const lines = { 16: `${MALAYALAM_METFORMIN} Metformin 500 mg twice a day for diabetes. And Atorvastatin ten milligrams at night` };
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const block = renderRecordedFacts([encounter(lines, [metformin])], 1)!;

    expect(block).toContain(MALAYALAM_METFORMIN);
    expect(block).not.toContain('- Metformin 500 mg twice a day for diabetes. [S16 E1]');
  });

  it('a wholly Malayalam allergy statement is listed too', () => {
    const allergy = fact('F6', 'allergy:penicillin', 'allergy', 'പെൻസിലിൻ അലർജി ഉണ്ട്', 'seg-40');
    const block = renderRecordedFacts([encounter({ 40: 'പെൻസിലിൻ അലർജി ഉണ്ട്' }, [allergy])], 1)!;

    expect(block).toContain('പെൻസിലിൻ അലർജി ഉണ്ട്');
  });

  it('keeps a mostly-English statement that carries a little foreign script', () => {
    const mixed = fact('F5', 'medication:aspirin', 'medication', 'Aspirin 75mg once daily after food ഡോക്ടർ', 'seg-33');
    const block = renderRecordedFacts([encounter(LINES, [mixed])], 1)!;

    expect(block).toContain('Aspirin 75mg once daily after food ഡോക്ടർ');
  });
});

describe('X8 — a clinician`s question is never a note on a drug', () => {
  const LINES: Record<number, string> = {
    55: 'Did you take the aspirin this morning?',
    56: 'No, I did not take the aspirin this morning',
    74: 'Take the aspirin 75mg after breakfast',
  };
  const ASPIRIN = fact('F1', 'medication:aspirin', 'medication', 'Aspirin 75mg after breakfast', 'seg-74');

  it('the real frame: "Did you take the aspirin this morning?" is not attached to the aspirin line', () => {
    const question = fact('F2', 'medication:aspirin_adherence', 'medication', 'Did you take the aspirin this morning?', 'seg-55');
    const block = renderRecordedFacts([encounter(LINES, [ASPIRIN, question], 2)], 2)!;

    expect(block).toContain('- Aspirin 75mg after breakfast [S74 E2]');
    expect(block).not.toContain('Did you take');
    expect(block).not.toContain('S55');
  });

  it('a question without a question mark (opens with an auxiliary and a subject) is not a note either', () => {
    const question = fact('F2', 'medication:aspirin_adherence', 'medication', 'Have you taken your aspirin today', 'seg-55');
    const lines = { ...LINES, 55: 'Have you taken your aspirin today' };
    const block = renderRecordedFacts([encounter(lines, [ASPIRIN, question], 2)], 2)!;

    expect(block).not.toContain('Have you taken');
  });

  it('an interrogative opener ("When did you last take the aspirin") is a question', () => {
    const question = fact('F2', 'medication:aspirin_adherence', 'medication', 'When did you last take the aspirin', 'seg-55');
    const lines = { ...LINES, 55: 'When did you last take the aspirin' };
    const block = renderRecordedFacts([encounter(lines, [ASPIRIN, question], 2)], 2)!;

    expect(block).not.toContain('When did you');
  });

  it('a declarative remark with an auxiliary ("Did not take the aspirin this morning") stays a note', () => {
    const remark = fact('F2', 'medication:aspirin_adherence', 'medication', 'Did not take the aspirin this morning', 'seg-56');
    const block = renderRecordedFacts([encounter(LINES, [ASPIRIN, remark], 2)], 2)!;

    expect(block).toContain('note: Did not take the aspirin this morning [S56 E2]');
  });
});
