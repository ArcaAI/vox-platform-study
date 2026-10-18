/**
 * TASK-1078 lane N3 — Key Findings hygiene, round 7 (r7 evidence: "Blood pressure today is 150/95" as
 * LAB_VALUE beside "150/95"; "Metformin" labelled ALLERGY; penicillin as MEDICATION AND ALLERGY; three
 * unmerged metformin dose variants; "eye" as a symptom). Every list and label is CONFIG the caller passes.
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote, sanitizeLiveEntities } from '../entity-hygiene';

const FILLER = ['a', 'the', 'i', 'when', 'mostly', 'is', 'of', 'to', 'and', 'today', 'take', 'takes', 'taking'];
const LEXICON = [{ terms: ['penicillin', 'metformin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }];
const ALLERGY = {
  allergyLabel: 'ALLERGY',
  allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  allergyFrom: ['MEDICATION', 'DISEASE_DISORDER'],
};
const VITAL = { valueContextCues: ['bp', 'blood pressure'], vitalLabel: 'VITAL_SIGN', vitalPrefix: 'BP' };
const pairs = (out: Array<{ text: string; type: string }>) => out.map((e) => `${e.text}|${e.type}`);

describe('1. a blood pressure is "BP N/M", a vital, however NER spelled it', () => {
  it('a sentence holding the cue and the ratio collapses to "BP 150/95" (no context needed)', () => {
    const out = sanitizeLiveEntities([{ text: 'Blood pressure today is 150/95', type: 'LAB_VALUE' }], { ...VITAL, fillerWords: FILLER });
    expect(pairs(out)).toEqual(['BP 150/95|VITAL_SIGN']);
  });

  it('a bare ratio the context names as BP is served as "BP 150/95" and the sentence beside it is one chip', () => {
    const out = sanitizeLiveEntities(
      [
        { text: '150/95', type: 'LAB_VALUE' },
        { text: 'Blood pressure today is 150/95', type: 'LAB_VALUE' },
      ],
      { ...VITAL, fillerWords: FILLER, contextText: 'Blood pressure today is 150/95. BP 150/95 mmHg.' },
    );
    expect(pairs(out)).toEqual(['BP 150/95|VITAL_SIGN']);
  });

  it('live grounding in a note carrying "BP 150/95" locates the canonical text', () => {
    const note = 'Vitals: BP 150/95 mmHg. Blood pressure today is 150/95.';
    const out = groundEntitiesInNote([{ text: 'Blood pressure today is 150/95', type: 'LAB_VALUE' }], note, { ...VITAL, fillerWords: FILLER });
    expect(pairs(out)).toEqual(['BP 150/95|VITAL_SIGN']);
    expect(note.slice(out[0].start, out[0].end)).toBe('BP 150/95');
  });

  it('no vitalPrefix/label configured ⇒ the span is left as it was', () => {
    const out = sanitizeLiveEntities([{ text: 'Blood pressure today is 150/95', type: 'LAB_VALUE' }], { valueContextCues: ['blood pressure'], fillerWords: FILLER });
    expect(pairs(out)).toEqual(['Blood pressure today is 150/95|LAB_VALUE']);
  });
});

describe('2. ALLERGY binds to the entity the cue is about', () => {
  it('a drug on the line before an ALLERGY heading is not an allergy', () => {
    const note = 'Medications: takes metformin\n\nALLERGY\n\nNO H/O ATT';
    const out = sanitizeLiveEntities([{ text: 'metformin', type: 'MEDICATION' }], { ...ALLERGY, labelRules: LEXICON, fillerWords: FILLER, contextText: note });
    expect(pairs(out)).toEqual(['metformin|MEDICATION']);
  });

  it('a heading list on the next line still states an allergy ("Allergies:\\n penicillin")', () => {
    const out = sanitizeLiveEntities([{ text: 'penicillin', type: 'MEDICATION' }], { ...ALLERGY, fillerWords: FILLER, contextText: 'Allergies:\npenicillin' });
    expect(pairs(out)).toEqual(['penicillin|ALLERGY']);
  });

  it('"penicillin allergy" on one line is still an allergy', () => {
    const out = sanitizeLiveEntities([{ text: 'penicillin', type: 'MEDICATION' }], { ...ALLERGY, contextText: 'Known penicillin allergy.' });
    expect(pairs(out)).toEqual(['penicillin|ALLERGY']);
  });
});

describe('3. penicillin stated as an allergy is ALLERGY only', () => {
  it('MEDICATION (lexicon) and ALLERGY copies of one text keep ALLERGY, whatever the order', () => {
    const note = 'Allergic to penicillin.';
    for (const order of [['MEDICATION', 'ALLERGY'], ['ALLERGY', 'MEDICATION']]) {
      const out = sanitizeLiveEntities(
        order.map((type) => ({ text: 'penicillin', type })),
        { ...ALLERGY, labelRules: LEXICON, contextText: note },
      );
      expect(pairs(out)).toEqual(['penicillin|ALLERGY']);
    }
  });
});

describe('4. dose variants of one drug are one chip — the latest', () => {
  const opts = { labelRules: LEXICON, fillerWords: FILLER };
  it('keeps the latest dose variant', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'metformin 500 mg', type: 'MEDICATION' },
        { text: 'metformin 850 mg', type: 'MEDICATION' },
        { text: 'metformin 1000 mg', type: 'MEDICATION' },
      ],
      opts,
    );
    expect(pairs(out)).toEqual(['metformin 1000 mg|MEDICATION']);
  });

  it('the bare drug name folds into its dosed variant', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'metformin', type: 'MEDICATION' },
        { text: 'metformin 500 mg', type: 'MEDICATION' },
      ],
      opts,
    );
    expect(pairs(out)).toEqual(['metformin 500 mg|MEDICATION']);
  });

  it('different drugs are untouched', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'metformin 500 mg', type: 'MEDICATION' },
        { text: 'penicillin 250 mg', type: 'MEDICATION' },
      ],
      opts,
    );
    expect(pairs(out)).toEqual(['metformin 500 mg|MEDICATION', 'penicillin 250 mg|MEDICATION']);
  });
});

describe('5. a single generic body-part token is no finding', () => {
  it('"eye" (stoplist config) is dropped; "red eye" stays', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'eye', type: 'SIGN_SYMPTOM' },
        { text: 'red eye', type: 'SIGN_SYMPTOM' },
      ],
      { stoplist: ['eye', 'eyes'] },
    );
    expect(pairs(out)).toEqual(['red eye|SIGN_SYMPTOM']);
  });
});
