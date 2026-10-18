/**
 * TASK-1077 — Key Findings hygiene, round 6 (r6 evidence: "climb the stairs" served as
 * DETAILED_DESCRIPTION, a bare "1.5" DOSAGE chip, "150/95" as a bare LAB_VALUE, "penicillin" stated
 * as an allergy served as MEDICATION, and two overlapping "climb the stairs" chips on a reopen).
 *
 * Every list and label below is CONFIG the caller passes (the selected NER row's labelTaxonomy).
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote, sanitizeLiveEntities } from '../entity-hygiene';

const FILLER = ['a', 'the', 'i', 'when', 'mostly', 'is', 'of', 'to', 'and'];
const LEXICON = [{ terms: ['penicillin', 'metformin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }];
const ALLERGY = {
  allergyLabel: 'ALLERGY',
  allergyCues: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  allergyFrom: ['MEDICATION', 'DISEASE_DISORDER'],
};
const pairs = (out: Array<{ text: string; type: string }>) => out.map((e) => `${e.text}|${e.type}`);

describe('dropLabels — a label that is description, not a finding', () => {
  it('drops a DETAILED_DESCRIPTION / HISTORY span holding no lexicon term', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'previous surgery', type: 'HISTORY' },
        { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
      ],
      { dropLabels: ['DETAILED_DESCRIPTION', 'HISTORY'], fillerWords: FILLER },
    );
    expect(pairs(out)).toEqual(['chest tightness|SIGN_SYMPTOM']);
  });

  it('keeps a dropped-label span that carries a lexicon term (and the lexicon may relabel it)', () => {
    const out = sanitizeLiveEntities([{ text: 'metformin history', type: 'HISTORY' }], { dropLabels: ['HISTORY'], labelRules: LEXICON });
    expect(pairs(out)).toEqual(['metformin history|HISTORY']);
  });

  it('the same text under a kept label survives (only the dropped-label copy goes)', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'climb the stairs', type: 'SIGN_SYMPTOM' },
      ],
      { dropLabels: ['DETAILED_DESCRIPTION'] },
    );
    expect(pairs(out)).toEqual(['climb the stairs|SIGN_SYMPTOM']);
  });

  it('no dropLabels configured ⇒ no label is dropped', () => {
    expect(pairs(sanitizeLiveEntities([{ text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' }]))).toEqual([
      'climb the stairs|DETAILED_DESCRIPTION',
    ]);
  });

  it('two overlapping "climb the stairs" variants (a reopened encounter) never serve two chips', () => {
    const entities = [
      { text: 'mostly when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
      { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
      { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
    ];
    expect(pairs(sanitizeLiveEntities(entities, { fillerWords: FILLER }))).toEqual([
      'when I climb the stairs|DETAILED_DESCRIPTION',
      'chest tightness|SIGN_SYMPTOM',
    ]);
    expect(pairs(sanitizeLiveEntities(entities, { fillerWords: FILLER, dropLabels: ['DETAILED_DESCRIPTION'] }))).toEqual([
      'chest tightness|SIGN_SYMPTOM',
    ]);
  });
});

describe('bare values', () => {
  it('a bare decimal ("1.5") is no finding, like a bare integer', () => {
    const out = sanitizeLiveEntities([
      { text: '1.5', type: 'DOSAGE' },
      { text: '12', type: 'LAB_VALUE' },
      { text: '2.5 g', type: 'DOSAGE' },
    ]);
    expect(pairs(out)).toEqual(['2.5 g|DOSAGE']);
  });

  it('without a context text a bare ratio is kept as it was (the live NER tool has no note)', () => {
    expect(pairs(sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], { valueContextCues: ['bp'] }))).toEqual(['150/95|LAB_VALUE']);
  });

  it('with a context text a bare ratio is served with the cue the context names before it ("BP 150/95")', () => {
    const out = sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], {
      valueContextCues: ['bp', 'blood pressure'],
      fillerWords: FILLER,
      contextText: 'On examination the BP 150/95 mmHg was recorded.',
    });
    expect(pairs(out)).toEqual(['BP 150/95|LAB_VALUE']);
  });

  it('the cue may be separated by filler words; after a colon ("BP: 150/95") the value is kept bare (a "Label: value" text is sentence-shaped)', () => {
    const cfg = { valueContextCues: ['bp', 'blood pressure'], fillerWords: FILLER };
    expect(pairs(sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], { ...cfg, contextText: 'Blood pressure is 150/95.' }))).toEqual([
      'Blood pressure is 150/95|LAB_VALUE',
    ]);
    expect(pairs(sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], { ...cfg, contextText: 'BP: 150/95' }))).toEqual(['150/95|LAB_VALUE']);
  });

  it('with a context text but no cue before it, a bare ratio is dropped', () => {
    const out = sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], {
      valueContextCues: ['bp'],
      fillerWords: FILLER,
      contextText: 'The reading was 150/95 today.',
    });
    expect(out).toEqual([]);
  });

  it('the expanded value and an existing "BP 150/95" entity are one finding', () => {
    const out = sanitizeLiveEntities(
      [
        { text: '150/95', type: 'LAB_VALUE' },
        { text: 'BP 150/95', type: 'LAB_VALUE' },
      ],
      { valueContextCues: ['bp'], contextText: 'BP 150/95 noted.' },
    );
    expect(pairs(out)).toEqual(['BP 150/95|LAB_VALUE']);
  });
});

describe('allergy context — a drug stated as an allergy is an ALLERGY', () => {
  it('"allergic to penicillin" relabels the MEDICATION mention', () => {
    const out = sanitizeLiveEntities([{ text: 'penicillin', type: 'MEDICATION' }], {
      ...ALLERGY,
      labelRules: LEXICON,
      fillerWords: FILLER,
      contextText: 'She is allergic to penicillin, it gives her a rash.',
    });
    expect(pairs(out)).toEqual(['penicillin|ALLERGY']);
  });

  it('"Allergies: penicillin, sulfa" relabels both list items; "penicillin allergy" too', () => {
    const entities = [
      { text: 'penicillin', type: 'MEDICATION' },
      { text: 'sulfa', type: 'DISEASE_DISORDER' },
    ];
    expect(pairs(sanitizeLiveEntities(entities, { ...ALLERGY, fillerWords: FILLER, contextText: 'Allergies: penicillin, sulfa.' }))).toEqual([
      'penicillin|ALLERGY',
      'sulfa|ALLERGY',
    ]);
    expect(pairs(sanitizeLiveEntities([entities[0]], { ...ALLERGY, contextText: 'Known penicillin allergy.' }))).toEqual(['penicillin|ALLERGY']);
  });

  it('a drug merely in the same sentence as "allergies" is not relabelled', () => {
    const out = sanitizeLiveEntities([{ text: 'metformin', type: 'MEDICATION' }], {
      ...ALLERGY,
      fillerWords: FILLER,
      contextText: 'No known allergies, takes metformin daily.',
    });
    expect(pairs(out)).toEqual(['metformin|MEDICATION']);
  });

  it('a label outside allergyFrom is not relabelled; no allergyLabel ⇒ nothing changes', () => {
    const ctx = 'Allergic to penicillin.';
    expect(pairs(sanitizeLiveEntities([{ text: 'penicillin', type: 'SIGN_SYMPTOM' }], { ...ALLERGY, contextText: ctx }))).toEqual([
      'penicillin|SIGN_SYMPTOM',
    ]);
    expect(pairs(sanitizeLiveEntities([{ text: 'penicillin', type: 'MEDICATION' }], { allergyCues: ['allergic to'], contextText: ctx }))).toEqual([
      'penicillin|MEDICATION',
    ]);
  });

  it('groundEntitiesInNote reads the allergy and the value cue off the note it grounds in, with offsets for the served text', () => {
    const note = 'History: allergic to penicillin. Exam: BP 150/95 mmHg.';
    const out = groundEntitiesInNote(
      [
        { text: 'penicillin', type: 'MEDICATION' },
        { text: '150/95', type: 'LAB_VALUE' },
      ],
      note,
      { ...ALLERGY, valueContextCues: ['bp'], fillerWords: FILLER },
    );
    expect(out.map((e) => `${e.text}|${e.type}|${note.slice(e.start, e.end)}`)).toEqual([
      'penicillin|ALLERGY|penicillin',
      'BP 150/95|LAB_VALUE|BP 150/95',
    ]);
  });
});

describe('context matching stays linear', () => {
  it('a long whitespace run before a mention does not backtrack catastrophically', () => {
    const context = `allergies${' '.repeat(5000)}x penicillin`;
    const started = Date.now();
    sanitizeLiveEntities([{ text: 'penicillin', type: 'MEDICATION' }], { ...ALLERGY, fillerWords: FILLER, contextText: context });
    sanitizeLiveEntities([{ text: '150/95', type: 'LAB_VALUE' }], {
      valueContextCues: ['bp'],
      fillerWords: FILLER,
      contextText: `bp${' '.repeat(5000)}x 150/95`,
    });
    expect(Date.now() - started).toBeLessThan(500);
  });
});
