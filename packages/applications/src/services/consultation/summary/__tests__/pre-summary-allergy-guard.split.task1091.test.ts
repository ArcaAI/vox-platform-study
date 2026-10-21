/**
 * TASK-1091 (Option A) — the recorded-allergy guard split into its two parts so `?mode=stream` can release
 * a pre-summary line by line:
 *
 *  - `guardLine(line, allergies)` — one line, claim replaced (or expanded under its bullet);
 *  - `missingAllergiesTail(guarded, allergies)` — the "Recorded allergies (prior record)" append for every
 *    recorded allergen the guarded text never names, or `null`.
 *
 * `guardPreSummaryAllergies` stays the whole-text function and is exactly their composition.
 */
import { describe, expect, it } from 'vitest';

import { guardLine, guardPreSummaryAllergies, missingAllergiesTail, recordedAllergies } from '../pre-summary-allergy-guard';

const RECORDS = [
  { date: '2025-11-14', text: 'BP 138/88. Allergy: penicillin (rash). Plan: review.' },
  { date: '2026-02-01', text: 'She is allergic to sulfa drugs, with hives.' },
];
const ALLERGIES = recordedAllergies(RECORDS);
const PEN = 'Allergy: penicillin (rash) (recorded 2025-11-14)';
const SULFA = 'Allergic to sulfa drugs, with hives (recorded 2026-02-01)';

describe('guardLine', () => {
  it('leaves a line with no claim untouched', () => {
    expect(guardLine('* Type 2 diabetes on metformin', ALLERGIES)).toBe('* Type 2 diabetes on metformin');
    expect(guardLine('', ALLERGIES)).toBe('');
    expect(guardLine('Allergies & Contraindications:\r', ALLERGIES)).toBe('Allergies & Contraindications:\r');
  });

  it('expands a claim-only line into one line per recorded allergy, under the same bullet', () => {
    expect(guardLine('    - No known drug allergies (NKDA).', ALLERGIES)).toBe(`    - ${PEN}\n    - ${SULFA}`);
  });

  it('replaces an inline claim in place', () => {
    expect(guardLine('Allergies: none known. Diabetes on metformin.', ALLERGIES)).toBe(`Allergies: ${PEN}; ${SULFA}. Diabetes on metformin.`);
  });
});

describe('missingAllergiesTail', () => {
  it('is null when every recorded allergen is named', () => {
    expect(missingAllergiesTail('Penicillin rash; sulfa hives', ALLERGIES)).toBeNull();
  });

  it('names only the allergens the text never names', () => {
    expect(missingAllergiesTail('Penicillin rash noted.', ALLERGIES)).toBe(`\n\nRecorded allergies (prior record): ${SULFA}`);
    expect(missingAllergiesTail('', ALLERGIES)).toBe(`\n\nRecorded allergies (prior record): ${PEN}; ${SULFA}`);
  });
});

describe('guardPreSummaryAllergies is the composition of guardLine + missingAllergiesTail', () => {
  const compose = (text: string): string => {
    const guarded = text
      .split('\n')
      .map((line) => guardLine(line, ALLERGIES))
      .join('\n');
    const tail = missingAllergiesTail(guarded, ALLERGIES);
    return tail === null ? guarded : `${guarded.trimEnd()}${tail}`;
  };

  for (const text of [
    'Allergies & Contraindications:\nNo known allergies documented\n\nFamily History:\nNot discussed',
    '- Allergies:\r\n  - NKDA\r\n- Plan: review\r\n',
    'Allergies: none known. Diabetes.\n\n\n',
    'Penicillin rash and sulfa hives noted.',
    '',
  ]) {
    it(`agrees on ${JSON.stringify(text.slice(0, 40))}`, () => {
      expect(guardPreSummaryAllergies(text, RECORDS)).toBe(compose(text));
    });
  }
});
