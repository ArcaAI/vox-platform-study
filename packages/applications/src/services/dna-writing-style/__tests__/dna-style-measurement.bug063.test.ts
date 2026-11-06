/**
 * BUG-063 (OD-4, OD-5): deterministic style measurement. All notes here are synthetic.
 */
import { describe, expect, it } from 'vitest';
import { measureStyleFeatures, type StyleMeasurementConfig } from '../dna-style-measurement';

const CONFIG: StyleMeasurementConfig = {
  abbreviationTerms: ['BP', 'HR', 'SOB', 'c/o', 'PRN'],
  abbreviationMediumAt: 2,
  abbreviationHighAt: 8,
  abbreviationMinWords: 10,
  labTerms: ['Hb', 'WBC', 'Creatinine', 'Na'],
  labSlashMinCount: 2,
  maxChars: 100_000,
};

const words = (count: number): string => Array.from({ length: count }, () => 'word').join(' ');

describe('measureStyleFeatures: abbreviation frequency', () => {
  it('returns low for prose with no listed abbreviation', () => {
    expect(measureStyleFeatures([words(100)], CONFIG).abbreviationFrequency).toBe('low');
  });

  it.each([
    [1, 'low'],
    [2, 'medium'],
    [7, 'medium'],
    [8, 'high'],
    [30, 'high'],
  ])('with %i listed words in 100 returns %s', (hits, expected) => {
    const text = `${Array.from({ length: hits }, () => 'BP').join(' ')} ${words(100 - hits)}`;
    expect(measureStyleFeatures([text], CONFIG).abbreviationFrequency).toBe(expected);
  });

  it('matches case-sensitively, so a plain word is not an abbreviation', () => {
    const text = `${Array.from({ length: 20 }, () => 'bp').join(' ')} ${words(80)}`;
    expect(measureStyleFeatures([text], CONFIG).abbreviationFrequency).toBe('low');
  });

  it('counts a listed term holding a slash, one joined by a slash, and one beside punctuation', () => {
    const text = `c/o BP/HR (SOB), ${words(16)}`;
    expect(measureStyleFeatures([text], CONFIG).abbreviationFrequency).toBe('high');
  });

  it('returns null below the minimum word count, so the model value stands', () => {
    expect(measureStyleFeatures(['BP HR SOB'], CONFIG).abbreviationFrequency).toBeNull();
  });

  it('returns null with an empty list', () => {
    expect(measureStyleFeatures([words(100)], { ...CONFIG, abbreviationTerms: [] }).abbreviationFrequency).toBeNull();
  });

  it('reads no further than maxChars', () => {
    const text = `${words(100)} ${Array.from({ length: 100 }, () => 'BP').join(' ')}`;
    expect(measureStyleFeatures([text], { ...CONFIG, maxChars: 499 }).abbreviationFrequency).toBe('low');
  });
});

describe('measureStyleFeatures: lab representation', () => {
  const labTable = '| Test | Day 1 | Day 2 |\n|---|---|---|\n| Hb | 12.1 | 11.8 |\n| WBC | 8.4 | 9.0 |';
  const medicationTable = '| Drug | Dose |\n| :--- | ---: |\n| Alpha | Once daily |';

  it('returns markdown_table for a table with a lab term', () => {
    expect(measureStyleFeatures([labTable], CONFIG).labRepresentation).toBe('markdown_table');
  });

  it('returns none for a table with no lab term', () => {
    expect(measureStyleFeatures([medicationTable], CONFIG).labRepresentation).toBe('none');
  });

  it('returns none for pipes with no separator row', () => {
    expect(measureStyleFeatures(['Hb | 12.1 | 11.8'], CONFIG).labRepresentation).toBe('none');
  });

  it('returns inline_slash at the minimum count of numeric groups', () => {
    expect(measureStyleFeatures(['Na/K/Cl 138/4.1/102, then 140/4.3/104.'], CONFIG).labRepresentation).toBe('inline_slash');
  });

  it('returns none below the minimum count', () => {
    expect(measureStyleFeatures(['Na/K/Cl 138/4.1/102.'], CONFIG).labRepresentation).toBe('none');
  });

  it('ignores blood pressure pairs and dates', () => {
    const text = 'BP 120/80 and 118/76 on 12/03/2026, 2026/03/12 and 12/03/26.';
    expect(measureStyleFeatures([text], CONFIG).labRepresentation).toBe('none');
  });

  it('does not count slash values inside a table as inline notation', () => {
    const table = '| Test | Values |\n|---|---|\n| Hb | 12.1/11.8/11.5 |\n| WBC | 8.4/9.0/9.2 |';
    expect(measureStyleFeatures([table], CONFIG).labRepresentation).toBe('markdown_table');
  });

  it('takes the higher count when both occur', () => {
    const slash = '138/4.1/102 140/4.3/104 139/4.0/101';
    expect(measureStyleFeatures([labTable, slash], CONFIG).labRepresentation).toBe('inline_slash');
    expect(measureStyleFeatures([labTable, labTable, labTable, '138/4.1/102 140/4.3/104'], CONFIG).labRepresentation).toBe('markdown_table');
  });

  it('returns null with an empty lab list, whatever the text holds', () => {
    expect(measureStyleFeatures([labTable], { ...CONFIG, labTerms: [] }).labRepresentation).toBeNull();
  });
});

describe('measureStyleFeatures: output', () => {
  it('returns the two enum fields and nothing else', () => {
    expect(Object.keys(measureStyleFeatures([words(100)], CONFIG)).sort()).toEqual(['abbreviationFrequency', 'labRepresentation']);
  });
});
