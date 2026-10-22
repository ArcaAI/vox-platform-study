/**
 * TASK-1092 w5b — round 19 rerun, from the real frames.
 *
 * N-R19-1: the encounter-1 note's Recorded Facts block printed `- metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്… [S16 E1]`
 * (Malayalam script in an English note): the content-word checks only saw "metformin". A fact whose letters
 * are mostly non-Latin is never printed; an English statement of the same fact is, when one exists.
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

describe('N-R19-1 — no Malayalam script in an English note`s Recorded Facts', () => {
  const LINES = {
    16: `${MALAYALAM_METFORMIN} and Atorvastatin ten milligrams at night`,
    33: 'I am also starting Aspirin 75mg once daily after food',
  };
  const ATORVASTATIN = fact('F2', 'medication:atorvastatin', 'medication', 'Atorvastatin ten milligrams at night', 'seg-16');
  const ASPIRIN = fact('F3', 'medication:aspirin', 'medication', 'Aspirin 75mg once daily after food', 'seg-33');

  it('leaves out a medication statement that is mostly Malayalam, keeps the rest, and counts it as omitted', () => {
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const omitted: unknown[] = [];
    const block = renderRecordedFacts([encounter(LINES, [metformin, ATORVASTATIN, ASPIRIN])], 1, null, omitted as never)!;

    expect(block).not.toMatch(/\p{Script=Malayalam}/u);
    expect(block).toContain('- Atorvastatin ten milligrams at night [S16 E1]');
    expect(block).toContain('- Aspirin 75mg once daily after food [S33 E1]');
    expect(omitted).toEqual([{ factId: 'F1', reason: 'non_latin_script' }]);
  });

  it('prints another ledger fact that states the same drug in English instead', () => {
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const english = fact('F4', 'medication:metformin', 'medication', 'Metformin 500 mg twice a day for diabetes', 'seg-34');
    const block = renderRecordedFacts(
      [encounter({ ...LINES, 34: 'Metformin 500 mg twice a day for diabetes, yes' }, [metformin, english, ATORVASTATIN])],
      1,
    )!;

    expect(block).not.toMatch(/\p{Script=Malayalam}/u);
    expect(block).toContain('- Metformin 500 mg twice a day for diabetes [S34 E1]');
  });

  it('prints the English sentence of a cited transcript line that states the drug and its dose', () => {
    const lines = { 16: `${MALAYALAM_METFORMIN} Metformin 500 mg twice a day for diabetes. And Atorvastatin ten milligrams at night` };
    const metformin = fact('F1', 'medication:metformin', 'medication', MALAYALAM_METFORMIN, 'seg-16');
    const block = renderRecordedFacts([encounter(lines, [metformin])], 1)!;

    expect(block).not.toMatch(/\p{Script=Malayalam}/u);
    expect(block).toContain('- Metformin 500 mg twice a day for diabetes. [S16 E1]');
  });

  it('keeps a mostly-English statement that carries a little foreign script', () => {
    const mixed = fact('F5', 'medication:aspirin', 'medication', 'Aspirin 75mg once daily after food ഡോക്ടർ', 'seg-33');
    const block = renderRecordedFacts([encounter(LINES, [mixed])], 1)!;

    expect(block).toContain('Aspirin 75mg once daily after food');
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
