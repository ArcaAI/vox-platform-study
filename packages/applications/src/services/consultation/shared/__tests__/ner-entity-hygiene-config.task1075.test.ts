/**
 * TASK-1075 — the entity-hygiene settings (stoplist, minimum length, label precedence) are CONFIG on
 * the selected NER row's `_metadata.labelTaxonomy`, beside the TASK-1074 lexicon. Absent or malformed
 * ⇒ not set, never an invented default.
 */
import { describe, expect, it } from 'vitest';
import { readNerEntityHygiene } from '../resolveNerModelSelection';

describe('readNerEntityHygiene', () => {
  it('reads lexicon rules, stoplist, minChars and labelPrecedence off the label taxonomy', () => {
    expect(
      readNerEntityHygiene({
        labelTaxonomy: {
          lexicon: { MEDICATION: { terms: ['penicillin'] } },
          stoplist: ['blood', ' Hard ', 3, ''],
          fillerWords: ['mostly'],
          minChars: 3,
          labelPrecedence: ['MEDICATION', 'SIGN_SYMPTOM'],
        },
      }),
    ).toEqual({
      labelRules: [{ terms: ['penicillin'], to: 'MEDICATION' }],
      stoplist: ['blood', ' Hard '],
      fillerWords: ['mostly'],
      minChars: 3,
      labelPrecedence: ['MEDICATION', 'SIGN_SYMPTOM'],
    });
  });

  it('absent / malformed values are simply not set', () => {
    expect(readNerEntityHygiene(undefined)).toEqual({ labelRules: [] });
    expect(readNerEntityHygiene({ labelTaxonomy: { stoplist: 'blood', minChars: -1, labelPrecedence: {} } })).toEqual({ labelRules: [] });
  });
});

describe('readNerEntityHygiene — TASK-1078 vital keys', () => {
  it('reads vitalLabel + vitalPrefix only together', () => {
    expect(readNerEntityHygiene({ labelTaxonomy: { vitalLabel: 'VITAL_SIGN', vitalPrefix: 'BP' } })).toEqual({
      labelRules: [],
      vitalLabel: 'VITAL_SIGN',
      vitalPrefix: 'BP',
    });
    expect(readNerEntityHygiene({ labelTaxonomy: { vitalLabel: 'VITAL_SIGN' } })).toEqual({ labelRules: [] });
  });
});
