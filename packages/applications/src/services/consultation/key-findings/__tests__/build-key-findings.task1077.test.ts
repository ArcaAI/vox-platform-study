/**
 * TASK-1077 — the served Key Findings (r6 L1/L3: "climb the stairs" DETAILED_DESCRIPTION, bare "1.5"
 * DOSAGE, bare "150/95" LAB_VALUE, penicillin-the-allergen as MEDICATION) read the NOTE they are
 * served with as context, under the row's config — and serve the same set the live view grounds.
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote } from '../../live-documentation/realtime/entity-hygiene';
import { buildKeyFindings } from '../build-key-findings';

const NOTE =
  '## Presenting Complaints\nChest tightness for two days, mostly when I climb the stairs. BP 150/95 mmHg.\n\n' +
  '## Allergies\nAllergic to penicillin (rash).\n\n' +
  '## Plan\nMetformin increased to 1.5 S173 E1. Metformin 1000mg twice daily.';

const STORED = [
  { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
  { text: 'mostly when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
  { text: '150/95', type: 'LAB_VALUE' },
  { text: 'penicillin', type: 'MEDICATION' },
  { text: 'Metformin', type: 'MEDICATION' },
  { text: '1.5', type: 'DOSAGE' },
  { text: '1000mg twice daily', type: 'DOSAGE' },
];
const HYGIENE = {
  labelRules: [{ terms: ['penicillin', 'metformin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
  fillerWords: ['the', 'i', 'when', 'mostly', 'to', 'is', 'of'],
  dropLabels: ['DETAILED_DESCRIPTION', 'HISTORY'],
  allergyLabel: 'ALLERGY',
  allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  allergyFrom: ['MEDICATION', 'DISEASE_DISORDER', 'OTHER_ENTITY'],
  valueContextCues: ['bp', 'blood pressure'],
};

describe('buildKeyFindings — TASK-1077', () => {
  it('drops description-label and bare values, serves "BP 150/95", labels the allergen ALLERGY', () => {
    const out = buildKeyFindings(STORED, NOTE, HYGIENE);
    expect(out.map((f) => `${f.text}|${f.type}`)).toEqual([
      'chest tightness|SIGN_SYMPTOM',
      'BP 150/95|LAB_VALUE',
      'penicillin|ALLERGY',
      'Metformin|MEDICATION',
      '1000mg twice daily|DOSAGE',
    ]);
    for (const finding of out) expect(NOTE.slice(finding.start, finding.end).toLowerCase()).toBe(finding.text.toLowerCase());
  });

  it('serves the same set the live view grounds from the same entities and config', () => {
    const served = buildKeyFindings(STORED, NOTE, HYGIENE).map((f) => `${f.text}|${f.type}`);
    const live = groundEntitiesInNote(STORED, NOTE, HYGIENE).map((e) => `${e.text}|${e.type}`);
    expect(served).toEqual(live);
  });

  it('is stable: serving the served list again yields the same list', () => {
    const once = buildKeyFindings(STORED, NOTE, HYGIENE);
    const twice = buildKeyFindings(once, NOTE, HYGIENE);
    expect(twice.map((f) => `${f.text}|${f.type}`)).toEqual(once.map((f) => `${f.text}|${f.type}`));
  });
});
