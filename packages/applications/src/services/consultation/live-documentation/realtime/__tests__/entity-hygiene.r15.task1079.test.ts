/**
 * TASK-1079 round-15 lane V (f) — the live chips. e2e r15 (`.e2e-tools/t1079/r14/out/e1-R15A.jsonl`,
 * `e2-R15B.jsonl`, `mlen-R15ML.jsonl`, the `entities` frames and the `section.patch` annotations):
 *  - "Penicillin" served as DIAGNOSTIC_PROCEDURE (14 frames) and annotated as one in the note
 *    ("Allergic to penicillin with a rash"), "pulse" as DIAGNOSTIC_PROCEDURE;
 *  - "second" (BIOLOGICAL_STRUCTURE, "the second floor"), "time" (DOSAGE), "years" — a bare unit or time
 *    word with no number is no finding;
 *  - Malayalam-script chips ("ാധി" THERAPEUTIC_PROCEDURE, "ാപ്പ" SIGN_SYMPTOM …) in the ml-en run, whose
 *    note is English (owner rule: English-only notes).
 */
import { describe, expect, it } from 'vitest';

import { groundEntitiesInNote, sanitizeLiveEntities } from '../entity-hygiene';

/** The seeded NER row's lexicon and allergy config (`seed/ai-models/nlp.ts`), trimmed to the terms used here. */
const ROW = {
  labelRules: [
    {
      terms: ['penicillin', 'aspirin', 'metformin', 'atorvastatin', 'amlodipine'],
      from: ['DISEASE_DISORDER', 'SIGN_SYMPTOM', 'OTHER_ENTITY'],
      to: 'MEDICATION',
    },
  ],
  allergyLabel: 'ALLERGY',
  allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  allergyFrom: ['MEDICATION', 'DISEASE_DISORDER', 'OTHER_ENTITY'],
  valueContextCues: ['bp', 'blood pressure'],
  vitalLabel: 'VITAL_SIGN',
  vitalPrefix: 'BP',
};

describe('(f) a drug of the lexicon is never a procedure', () => {
  it('the r15 frame: "Penicillin" DIAGNOSTIC_PROCEDURE in a note that states the allergy is the ALLERGY chip', () => {
    const note = 'Medications & Allergies\n\n- Allergic to penicillin with a rash.';
    const out = groundEntitiesInNote(
      [
        { text: 'penicillin', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'rash', type: 'SIGN_SYMPTOM' },
      ],
      note,
      ROW,
    );
    expect(out.map((entity) => [entity.text, entity.type])).toEqual([
      ['penicillin', 'ALLERGY'],
      ['rash', 'SIGN_SYMPTOM'],
    ]);
  });

  it('without an allergy in the context it takes the lexicon label', () => {
    const out = sanitizeLiveEntities([{ text: 'Aspirin', type: 'THERAPEUTIC_PROCEDURE' }], ROW);
    expect(out).toEqual([{ text: 'Aspirin', type: 'MEDICATION' }]);
  });

  it('a real procedure, and a drug under a label the rule does not name, are untouched', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'ECG', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'penicillin', type: 'ALLERGY' },
      ],
      { labelRules: ROW.labelRules },
    );
    expect(out.map((entity) => entity.type)).toEqual(['DIAGNOSTIC_PROCEDURE', 'ALLERGY']);
  });

  it('with no lexicon, nothing is relabelled', () => {
    expect(sanitizeLiveEntities([{ text: 'penicillin', type: 'DIAGNOSTIC_PROCEDURE' }])).toEqual([
      { text: 'penicillin', type: 'DIAGNOSTIC_PROCEDURE' },
    ]);
  });
});

describe('(f) a bare unit, time word or measurement name is no finding', () => {
  it('the r15 chips: "second", "time", "years", "pulse" go; the spans with their number, and a two-word measurement name, stay', () => {
    const out = sanitizeLiveEntities([
      { text: 'second', type: 'BIOLOGICAL_STRUCTURE' },
      { text: 'time', type: 'DOSAGE' },
      { text: 'years', type: 'DURATION' },
      { text: 'pulse', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'Minutes', type: 'DURATION' },
      { text: 'heart rate', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'heart', type: 'BIOLOGICAL_STRUCTURE' },
      { text: 'five years', type: 'DURATION' },
      { text: '15 minutes', type: 'DURATION' },
      { text: 'pulse 88', type: 'VITAL_SIGN' },
      { text: 'tightness', type: 'SIGN_SYMPTOM' },
      { text: 'heart sounds', type: 'DIAGNOSTIC_PROCEDURE' },
    ]);
    expect(out.map((entity) => entity.text)).toEqual(['heart rate', 'five years', '15 minutes', 'pulse 88', 'tightness', 'heart sounds']);
  });

  it('a lexicon term is kept whatever it is', () => {
    expect(sanitizeLiveEntities([{ text: 'units', type: 'MEDICATION' }], { labelRules: [{ terms: ['units'], to: 'MEDICATION' }] })).toHaveLength(1);
  });
});

describe('TASK-1092 NL — a Malayalam-script chip is never dropped for its script', () => {
  const MLEN = [
    { text: 'ാധി', type: 'THERAPEUTIC_PROCEDURE' },
    { text: 'ാപ്പ', type: 'SIGN_SYMPTOM' },
    { text: 'വിരുത്താടുക', type: 'FAMILY_HISTORY' },
    { text: 'metformin ഫിവ്', type: 'MEDICATION' },
    { text: 'metformin', type: 'MEDICATION' },
    { text: 'chest pain', type: 'SIGN_SYMPTOM' },
    { text: 'café au lait', type: 'SIGN_SYMPTOM' },
  ];

  it('the r15 ml-en chips stay beside the Latin ones (owner: "Do NOT filter any words")', () => {
    // "metformin" alone folds into the longer mention "metformin ഫിവ്" (span de-duplication, not script).
    expect(sanitizeLiveEntities(MLEN).map((entity) => entity.text)).toEqual([
      'ാധി',
      'ാപ്പ',
      'വിരുത്താടുക',
      'metformin ഫിവ്',
      'chest pain',
      'café au lait',
    ]);
  });
});
