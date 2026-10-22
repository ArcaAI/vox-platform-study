/**
 * TASK-1092 NL (owner directive 2026-10-22: "For English transcription, we accept the Malayalam-mixed
 * text as a model limitation. Do NOT filter any words.") — the medication-name check (TASK-1079 r15
 * lane K) read only Latin letters, so a medication fact whose drug the ml-en ASR wrote in Malayalam
 * script had no drug word a cited line could say, and was dropped from the ledger for its script. Its
 * words are read in any script now; the check itself (a drug word the cited lines say; an ASR fragment
 * is no drug) is unchanged.
 */
import { describe, expect, it } from 'vitest';

import { namedMedicationFact } from '../fact-ledger-medication-name';

const med = (statement: string, key = 'medication:') => ({ key, kind: 'medication' as const, statement, aliases: [] });

describe('namedMedicationFact — a drug named in Malayalam script', () => {
  it('stands when a cited line says the Malayalam drug word', () => {
    const line = 'മെറ്റ്ഫോർമിൻ ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ';
    expect(namedMedicationFact(med('മെറ്റ്ഫോർമിൻ ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്'), line)).toBe(true);
  });

  it('a Malayalam-mixed statement whose Latin drug word the line says still stands', () => {
    const line = 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്';
    expect(namedMedicationFact(med('metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്', 'medication:metformin'), line)).toBe(true);
  });

  it('still falls when no cited line says the drug word, whatever its script', () => {
    expect(namedMedicationFact(med('മെറ്റ്ഫോർമിൻ ഫിവ് ഹൺഡ്രഡ്'), 'Yes! After break fast, as you said, no stomach upset.')).toBe(false);
  });
});
