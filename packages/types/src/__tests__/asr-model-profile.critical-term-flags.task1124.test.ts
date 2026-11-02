/**
 * TASK-1124 AC-10 — the flag rules are row configuration, read through the one profile gate.
 */
import { describe, expect, it } from 'vitest';
import { criticalTermFlagsFromWire, parseAiModelAsrProfile } from '../index.js';

const RULES = {
  quantityBands: [{ id: 'weight_kg', units: ['kg'], min: 0.1, max: 300 }],
  numberShape: { splitGroups: ['000'], adjacentAfterTerms: ['weight'], minRepeatRun: 3 },
  doseTerms: { terms: ['diclofenac'], units: ['mg'] },
  script: { minRunLetters: 2 },
};

describe('parseAiModelAsrProfile — criticalTermFlags', () => {
  it('keeps well-formed rules verbatim', () => {
    expect(parseAiModelAsrProfile({ criticalTermFlags: RULES })).toEqual({ profile: { criticalTermFlags: RULES }, rejected: [] });
  });

  it('an absent or empty block is no opinion, not an empty object on the wire', () => {
    expect(parseAiModelAsrProfile({}).profile).not.toHaveProperty('criticalTermFlags');
    expect(parseAiModelAsrProfile({ criticalTermFlags: {} }).profile).not.toHaveProperty('criticalTermFlags');
  });

  it.each([
    ['quantityBands', { quantityBands: 'x' }],
    ['quantityBands.0', { quantityBands: [{ id: 'a', units: [], min: 1, max: 2 }] }],
    ['quantityBands.0', { quantityBands: [{ id: 'a', units: ['kg'], min: 3, max: 2 }] }],
    ['numberShape.splitGroups', { numberShape: { splitGroups: [1] } }],
    ['numberShape.minRepeatRun', { numberShape: { minRepeatRun: 1 } }],
    ['numberShape.bogus', { numberShape: { bogus: 1 } }],
    ['doseTerms', { doseTerms: { terms: ['x'] } }],
    ['script', { script: { minRunLetters: 0 } }],
    ['bogus', { bogus: true }],
  ])('drops and names %s', (path, block) => {
    const { profile, rejected } = parseAiModelAsrProfile({ criticalTermFlags: block });
    expect(rejected).toEqual([`criticalTermFlags.${path}`]);
    expect(profile).not.toHaveProperty('criticalTermFlags');
  });

  it('one bad section does not cost the good ones', () => {
    const { profile, rejected } = parseAiModelAsrProfile({ criticalTermFlags: { script: { minRunLetters: 2 }, doseTerms: 1 } });
    expect(profile.criticalTermFlags).toEqual({ script: { minRunLetters: 2 } });
    expect(rejected).toEqual(['criticalTermFlags.doseTerms']);
  });
});

describe('criticalTermFlagsFromWire', () => {
  const flag = { kind: 'script_run', reason: 'latin_pin', start: 1, end: 3, text: 'ലൻ' };

  it('projects the five declared members and nothing else', () => {
    expect(criticalTermFlagsFromWire([{ ...flag, extra: 'x' }])).toEqual([flag]);
  });

  it.each([[null], ['x'], [{}], [[{ ...flag, start: 'a' }]], [[{ ...flag, kind: 7 }]], [[null]]])('reads %j as no flags', (raw) => {
    expect(criticalTermFlagsFromWire(raw)).toEqual([]);
  });
});
