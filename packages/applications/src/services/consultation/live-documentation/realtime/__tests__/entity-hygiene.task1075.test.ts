/**
 * TASK-1075 — Key Findings hygiene, round 4: one entry per normalised text (number words too), one
 * label per text (lexicon first, then the configured precedence), containment collapse, a
 * config-driven stoplist / minimum length, sentence-shaped spans dropped, word-boundary offsets.
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote, locateMention, normalizeEntityText, sanitizeLiveEntities } from '../entity-hygiene';

const pairs = (out: Array<{ text: string; type: string }>) => out.map((e) => [e.text, e.type]);

describe('sanitizeLiveEntities — TASK-1075', () => {
  it('drops a "Label: value" or multi-sentence span even under the word cap', () => {
    const out = sanitizeLiveEntities([
      { text: 'Occupation: Automobile store in charge.', type: 'DISEASE_DISORDER' },
      { text: 'Chief complaint: chest pain', type: 'SIGN_SYMPTOM' },
      { text: 'Had pain. It got worse', type: 'SIGN_SYMPTOM' },
      { text: 'chest pain', type: 'SIGN_SYMPTOM' },
      { text: 'Rash.', type: 'SIGN_SYMPTOM' },
    ]);
    expect(pairs(out)).toEqual([
      ['chest pain', 'SIGN_SYMPTOM'],
      ['Rash.', 'SIGN_SYMPTOM'],
    ]);
  });

  it('normalises number words so "four weeks" and "4 weeks" are one entry', () => {
    expect(normalizeEntityText('Four weeks')).toBe('4 weeks');
    expect(normalizeEntityText('five hundred milligrams')).toBe('500 milligrams');
    expect(normalizeEntityText('one thousand milligrams twice daily')).toBe('1000 milligrams twice daily');
    expect(normalizeEntityText('ninety-five')).toBe('95');
    expect(normalizeEntityText('twenty one days')).toBe('21 days');
    const out = sanitizeLiveEntities([
      { text: 'four weeks', type: 'DATE' },
      { text: '4 weeks', type: 'DATE' },
    ]);
    expect(pairs(out)).toEqual([['four weeks', 'DATE']]);
  });

  it('keeps ONE label per text: lexicon first, then the configured precedence, then first seen', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'rash', type: 'DISEASE_DISORDER' },
        { text: 'rash', type: 'SIGN_SYMPTOM' },
        { text: 'Rash', type: 'DETAILED_DESCRIPTION' },
        { text: 'penicillin', type: 'SIGN_SYMPTOM' },
        { text: 'penicillin', type: 'DISEASE_DISORDER' },
        { text: 'sugars', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'sugars', type: 'LAB_VALUE' },
      ],
      {
        labelPrecedence: ['SIGN_SYMPTOM', 'DISEASE_DISORDER', 'DIAGNOSTIC_PROCEDURE'],
        labelRules: [{ terms: ['penicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
      },
    );
    expect(pairs(out)).toEqual([
      ['rash', 'SIGN_SYMPTOM'],
      ['penicillin', 'MEDICATION'],
      ['sugars', 'DIAGNOSTIC_PROCEDURE'],
    ]);
    // with no precedence configured the first label seen wins — deterministic in input order
    expect(
      pairs(
        sanitizeLiveEntities([
          { text: 'chest', type: 'SIGN_SYMPTOM' },
          { text: 'chest', type: 'BIOLOGICAL_STRUCTURE' },
        ]),
      ),
    ).toEqual([['chest', 'SIGN_SYMPTOM']]);
  });

  it('collapses containment: a sub-span fragment of a kept span is dropped', () => {
    const out = sanitizeLiveEntities([
      { text: 'chest', type: 'BIOLOGICAL_STRUCTURE' },
      { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
      { text: 'tightness', type: 'SIGN_SYMPTOM' },
      { text: 'pressure', type: 'SIGN_SYMPTOM' },
      { text: 'blood pressure', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'troponin', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'troponin blood test', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'diabetes', type: 'DISEASE_DISORDER' },
    ]);
    expect(out.map((e) => e.text)).toEqual(['chest tightness', 'blood pressure', 'troponin blood test', 'diabetes']);
  });

  it('...and vice versa: a longer span that only adds filler words collapses to the specific one', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'climb', type: 'DETAILED_DESCRIPTION' },
        { text: 'stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'mostly when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
      ],
      { fillerWords: ['mostly', 'when', 'i', 'the'] },
    );
    expect(out.map((e) => e.text)).toEqual(['when I climb the stairs']);
  });

  it('a stoplisted modifier is not filler: "blood pressure" stays, "blood" alone goes', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'blood', type: 'DISEASE_DISORDER' },
        { text: 'pressure', type: 'SIGN_SYMPTOM' },
        { text: 'blood pressure', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'the', type: 'OTHER' },
      ],
      { stoplist: ['blood'], fillerWords: ['the'] },
    );
    expect(out.map((e) => e.text)).toEqual(['blood pressure']);
  });

  it('a lexicon-labelled sub-span survives containment', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'metformin', type: 'DISEASE_DISORDER' },
        { text: 'metformin five hundred milligrams', type: 'DOSAGE' },
      ],
      { labelRules: [{ terms: ['metformin'], to: 'MEDICATION' }] },
    );
    expect(pairs(out)).toEqual([
      ['metformin', 'MEDICATION'],
      ['metformin five hundred milligrams', 'DOSAGE'],
    ]);
  });

  it('drops configured stoplist tokens and too-short non-numeric spans unless lexicon-labelled', () => {
    const input = [
      { text: 'blood', type: 'DISEASE_DISORDER' },
      { text: 'hard', type: 'LAB_VALUE' },
      { text: 'Allergies', type: 'SIGN_SYMPTOM' },
      { text: 'GA', type: 'OTHER' },
      { text: '12', type: 'LAB_VALUE' },
      { text: 'ECG', type: 'DIAGNOSTIC_PROCEDURE' },
      { text: 'sulfa', type: 'DISEASE_DISORDER' },
    ];
    // no config ⇒ nothing dropped on these grounds
    expect(sanitizeLiveEntities(input)).toHaveLength(input.length);
    const out = sanitizeLiveEntities(input, {
      stoplist: ['blood', 'hard', 'allergies', 'sulfa'],
      minChars: 3,
      labelRules: [{ terms: ['sulfa'], to: 'MEDICATION' }],
    });
    expect(pairs(out)).toEqual([
      ['12', 'LAB_VALUE'],
      ['ECG', 'DIAGNOSTIC_PROCEDURE'],
      ['sulfa', 'MEDICATION'],
    ]);
  });
});

describe('locateMention — word boundaries only', () => {
  it('never lands inside a word', () => {
    const note = 'Highlighted: sugars are high. Troponin 120, then 12.';
    expect(locateMention(note, 'high')).toEqual({ start: note.indexOf('high.'), end: note.indexOf('high.') + 4 });
    expect(locateMention(note, '12')).toEqual({ start: note.lastIndexOf('12'), end: note.lastIndexOf('12') + 2 });
    expect(locateMention(note, 'ssure')).toBeNull();
    expect(locateMention(note, 'TROPONIN')).toEqual({ start: note.indexOf('Troponin'), end: note.indexOf('Troponin') + 8 });
  });
});

describe('groundEntitiesInNote — the live union', () => {
  it('locates on word boundaries, then keeps one label per text and collapses contained fragments', () => {
    const note = 'Chest tightness for two days; blood pressure is high. Rash after penicillin.';
    const out = groundEntitiesInNote(
      [
        { text: 'rash', type: 'SIGN_SYMPTOM' },
        { text: 'chest', type: 'SIGN_SYMPTOM' },
        { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
        { text: 'rash', type: 'DISEASE_DISORDER' },
        { text: 'pressure', type: 'SIGN_SYMPTOM' },
        { text: 'blood pressure', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'igh', type: 'LAB_VALUE' },
        { text: 'amlodipine', type: 'MEDICATION' },
      ],
      note,
    );
    expect(out.map((e) => [e.text, e.type, note.slice(e.start, e.end)])).toEqual([
      ['rash', 'SIGN_SYMPTOM', 'Rash'],
      ['chest tightness', 'SIGN_SYMPTOM', 'Chest tightness'],
      ['blood pressure', 'DIAGNOSTIC_PROCEDURE', 'blood pressure'],
    ]);
  });

  it('answers [] with no note', () => {
    expect(groundEntitiesInNote([{ text: 'rash', type: 'X' }], '')).toEqual([]);
  });
});
