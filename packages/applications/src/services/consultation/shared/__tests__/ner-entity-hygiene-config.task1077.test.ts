/**
 * TASK-1077 — the round-6 hygiene keys (`dropLabels`, `allergyLabel`, `allergyCues`, `allergyFrom`,
 * `valueContextCues`) are CONFIG on the selected NER row's `_metadata.labelTaxonomy`. Absent or
 * malformed ⇒ not set, never an invented default.
 */
import { describe, expect, it } from 'vitest';
import { readNerEntityHygiene } from '../resolveNerModelSelection';

describe('readNerEntityHygiene — TASK-1077 keys', () => {
  it('reads dropLabels, the allergy relabel and the value cues', () => {
    expect(
      readNerEntityHygiene({
        labelTaxonomy: {
          dropLabels: ['DETAILED_DESCRIPTION', 'HISTORY', 7],
          allergyLabel: 'ALLERGY',
          allergyCues: ['allergic to', 'allergy'],
          allergyFrom: ['MEDICATION'],
          valueContextCues: ['bp', 'blood pressure'],
        },
      }),
    ).toEqual({
      labelRules: [],
      dropLabels: ['DETAILED_DESCRIPTION', 'HISTORY'],
      allergyLabel: 'ALLERGY',
      allergyCues: ['allergic to', 'allergy'],
      allergyFrom: ['MEDICATION'],
      valueContextCues: ['bp', 'blood pressure'],
    });
  });

  it('an allergyLabel without cues (or cues without a label) sets nothing about allergies', () => {
    expect(readNerEntityHygiene({ labelTaxonomy: { allergyLabel: 'ALLERGY' } })).toEqual({ labelRules: [] });
    expect(readNerEntityHygiene({ labelTaxonomy: { allergyCues: ['allergic to'] } })).toEqual({ labelRules: [] });
    expect(readNerEntityHygiene({ labelTaxonomy: { allergyLabel: '  ', allergyCues: ['allergic to'] } })).toEqual({ labelRules: [] });
  });

  it('malformed values are simply not set', () => {
    expect(readNerEntityHygiene({ labelTaxonomy: { dropLabels: 'HISTORY', valueContextCues: {}, allergyLabel: 3 } })).toEqual({ labelRules: [] });
  });
});
