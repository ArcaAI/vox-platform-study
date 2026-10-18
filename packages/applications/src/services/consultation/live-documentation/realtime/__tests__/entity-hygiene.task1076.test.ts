/**
 * TASK-1076 — Key Findings hygiene, round 5: spoken numbers / BP / doses read as one form
 * ("one-fifty over ninety-five" = "150/95", "one thousand milligrams" = "1000mg"), a bare number
 * with no unit is no finding, and near-duplicate phrases ("climb", "stairs", "climbing stairs",
 * "when I climb the stairs") collapse even when the words are not one contiguous run.
 */
import { describe, expect, it } from 'vitest';
import { groundEntitiesInNote, normalizeEntityText, sanitizeLiveEntities } from '../entity-hygiene';

const texts = (out: Array<{ text: string }>) => out.map((e) => e.text);
const FILLER = ['a', 'the', 'i', 'when', 'mostly'];

describe('normalizeEntityText — TASK-1076 spoken numbers', () => {
  it.each([
    ['one-fifty over ninety-five', '150/95'],
    ['one fifty over ninety five', '150/95'],
    ['150 / 95', '150/95'],
    ['150/95 mmHg', '150/95 mmhg'],
    ['one thousand milligrams twice daily', '1000 mg twice daily'],
    ['1000mg twice daily', '1000 mg twice daily'],
    ['1000 mg twice daily', '1000 mg twice daily'],
    ['five hundred milligram', '500 mg'],
    ['two twenty', '220'],
    ['twenty one', '21'],
    ['four weeks', '4 weeks'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeEntityText(input)).toBe(expected);
  });

  it('"over" between non-numbers is left alone', () => {
    expect(normalizeEntityText('pain over the chest')).toBe('pain over the chest');
  });
});

describe('sanitizeLiveEntities — TASK-1076', () => {
  it('a spoken BP and its digit form are one finding', () => {
    const out = sanitizeLiveEntities([
      { text: '150/95', type: 'LAB_VALUE' },
      { text: 'one-fifty over ninety-five', type: 'LAB_VALUE' },
    ]);
    expect(texts(out)).toEqual(['150/95']);
  });

  it('a spoken dose and its digit form are one finding', () => {
    const out = sanitizeLiveEntities([
      { text: 'one thousand milligrams twice daily', type: 'DOSAGE' },
      { text: '1000mg twice daily', type: 'DOSAGE' },
    ]);
    expect(texts(out)).toEqual(['one thousand milligrams twice daily']);
  });

  it('a bare number with no unit is no finding; a number with a unit or a ratio is', () => {
    const out = sanitizeLiveEntities([
      { text: '12', type: 'LAB_VALUE' },
      { text: 'twelve', type: 'LAB_VALUE' },
      { text: '150/95', type: 'LAB_VALUE' },
      { text: '12 mmol', type: 'LAB_VALUE' },
    ]);
    expect(texts(out)).toEqual(['150/95', '12 mmol']);
  });

  it('a lexicon-labelled bare number survives', () => {
    const out = sanitizeLiveEntities([{ text: '12', type: 'LAB_VALUE' }], { labelRules: [{ terms: ['12'], to: 'LAB_VALUE' }] });
    expect(texts(out)).toEqual(['12']);
  });

  it('collapses the five overlapping climb/stairs phrases to the most specific one', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'climb', type: 'DETAILED_DESCRIPTION' },
        { text: 'stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'mostly when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
      ],
      { fillerWords: FILLER },
    );
    expect(texts(out)).toEqual(['climb the stairs']);
  });

  it('near-duplicates that differ only by inflection or filler collapse (non-contiguous)', () => {
    const out = sanitizeLiveEntities(
      [
        { text: 'climbing stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
      ],
      { fillerWords: FILLER },
    );
    expect(texts(out)).toEqual(['climbing stairs', 'chest tightness']);
  });

  it('a fragment whose words are scattered inside a kept span is dropped ("stairs" in "climbing up stairs")', () => {
    const out = sanitizeLiveEntities([
      { text: 'climbing up stairs', type: 'DETAILED_DESCRIPTION' },
      { text: 'climb stairs', type: 'DETAILED_DESCRIPTION' },
      { text: 'stairs', type: 'DETAILED_DESCRIPTION' },
    ]);
    expect(texts(out)).toEqual(['climbing up stairs']);
  });

  it('different findings sharing a word are both kept', () => {
    const out = sanitizeLiveEntities([
      { text: 'chest pain', type: 'SIGN_SYMPTOM' },
      { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
    ]);
    expect(texts(out)).toEqual(['chest pain', 'chest tightness']);
  });
});

describe('groundEntitiesInNote — TASK-1076 shares the served hygiene', () => {
  it('applies the given config (stoplist / filler) like the served Key Findings', () => {
    const note = 'Chest tightness when I climb the stairs. Pain noted. BP 150/95.';
    const out = groundEntitiesInNote(
      [
        { text: 'pain', type: 'SIGN_SYMPTOM' },
        { text: 'climb', type: 'DETAILED_DESCRIPTION' },
        { text: 'when I climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'climb the stairs', type: 'DETAILED_DESCRIPTION' },
        { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
      ],
      note,
      { stoplist: ['pain'], fillerWords: FILLER },
    );
    expect(texts(out)).toEqual(['climb the stairs', 'chest tightness']);
  });
});
