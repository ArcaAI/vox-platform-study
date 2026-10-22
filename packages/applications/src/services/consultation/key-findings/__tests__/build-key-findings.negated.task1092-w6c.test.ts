/**
 * TASK-1092 w6c (R20-9) — a Key Finding is something the note states IS the case. "no signs of a heart
 * attack" and "No swelling in legs" mention a heart attack and a swelling; neither is a finding.
 */
import { describe, expect, it } from 'vitest';
import { buildKeyFindings } from '../build-key-findings';

const NOTE =
  '## Presenting Complaints\nChest tightness when walking fast. There were no signs of a heart attack.\n\n' +
  '## Examination\nHeart sounds are normal. Chest is clear. No swelling in legs. Ankle swelling was noted on the left.\n\n' +
  '## Plan\nHeart attack ruled out. Treadmill test next week.';

describe('buildKeyFindings — negated mentions (R20-9)', () => {
  it('does not serve a mention the note only ever negates', () => {
    const out = buildKeyFindings(
      [
        { text: 'Chest tightness', type: 'SIGN_SYMPTOM' },
        { text: 'heart attack', type: 'DISEASE_DISORDER' },
        { text: 'swelling in legs', type: 'SIGN_SYMPTOM' },
        { text: 'Treadmill test', type: 'DIAGNOSTIC_PROCEDURE' },
      ],
      NOTE,
    );
    expect(out.map((f) => f.text)).toEqual(['Chest tightness', 'Treadmill test']);
  });

  it('keeps a mention that is negated once and asserted elsewhere', () => {
    const out = buildKeyFindings([{ text: 'swelling', type: 'SIGN_SYMPTOM' }], NOTE);
    expect(out.map((f) => f.text)).toEqual(['swelling']);
    // The served span is the asserted one, not "No swelling".
    expect(NOTE.slice(out[0]!.start, out[0]!.end)).toBe('swelling');
    expect(NOTE.slice(out[0]!.start - 6, out[0]!.start)).toBe('Ankle ');
  });

  it('a negation cue before a clause break does not reach the next clause', () => {
    const note = 'No fever, but chest tightness. Denies cough; breathlessness on stairs.';
    const out = buildKeyFindings(
      [
        { text: 'fever', type: 'SIGN_SYMPTOM' },
        { text: 'chest tightness', type: 'SIGN_SYMPTOM' },
        { text: 'cough', type: 'SIGN_SYMPTOM' },
        { text: 'breathlessness', type: 'SIGN_SYMPTOM' },
      ],
      note,
    );
    expect(out.map((f) => f.text)).toEqual(['chest tightness', 'breathlessness']);
  });

  it('is a context rule only: with no note text nothing is judged', () => {
    const out = buildKeyFindings([{ text: 'heart attack', type: 'DISEASE_DISORDER' }], '');
    expect(out.map((f) => f.text)).toEqual(['heart attack']);
  });
});
