/**
 * TASK-1075 — served Key Findings: config hygiene (stoplist / precedence), one entry per normalised
 * text preferring the surface form the note carries, and word-boundary offsets.
 */
import { describe, expect, it } from 'vitest';
import { buildKeyFindings } from '../build-key-findings';

const NOTE = '## Plan\nYour sugars are high, highlighted at review. Review in 4 weeks. Blood pressure 150/95.';

describe('buildKeyFindings — TASK-1075', () => {
  it('offsets land on word boundaries only', () => {
    const out = buildKeyFindings([{ text: 'high', type: 'LAB_VALUE' }], NOTE);
    expect(out[0].start).toBe(NOTE.indexOf('high,'));
    expect(NOTE.slice(out[0].start, out[0].end)).toBe('high');
  });

  it('a fragment that only occurs inside a word keeps no offsets', () => {
    expect(buildKeyFindings([{ text: 'ssure', type: 'SIGN_SYMPTOM' }], NOTE)).toEqual([{ text: 'ssure', type: 'SIGN_SYMPTOM' }]);
  });

  it('"four weeks" and "4 weeks" are one finding, served in the form the note carries', () => {
    const out = buildKeyFindings(
      [
        { text: 'four weeks', type: 'DATE' },
        { text: '4 weeks', type: 'DATE' },
      ],
      NOTE,
    );
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe('4 weeks');
    expect(NOTE.slice(out[0].start, out[0].end)).toBe('4 weeks');
  });

  it('applies the row`s stoplist and label precedence', () => {
    const out = buildKeyFindings(
      [
        { text: 'blood', type: 'DISEASE_DISORDER' },
        { text: 'sugars', type: 'SIGN_SYMPTOM' },
        { text: 'sugars', type: 'DIAGNOSTIC_PROCEDURE' },
        { text: 'pressure', type: 'SIGN_SYMPTOM' },
        { text: 'blood pressure', type: 'DIAGNOSTIC_PROCEDURE' },
      ],
      NOTE,
      { stoplist: ['blood'], labelPrecedence: ['DIAGNOSTIC_PROCEDURE', 'SIGN_SYMPTOM'] },
    );
    expect(out.map((f) => [f.text, f.type])).toEqual([
      ['sugars', 'DIAGNOSTIC_PROCEDURE'],
      ['blood pressure', 'DIAGNOSTIC_PROCEDURE'],
    ]);
  });
});
