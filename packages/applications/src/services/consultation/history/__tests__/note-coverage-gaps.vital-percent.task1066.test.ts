/**
 * Live (verify run V1i, consultation 01a135c5…): the note wrote "SpO2 97 % [R1]" while R1 states 98 %.
 * The harness names what the cited source states ("…; R1 states SpO2 98 %."), so a percentage that is a
 * vital is categorised `vital` (safety-critical) rather than falling back to the section.
 */
import { describe, expect, it } from 'vitest';
import { categorizeCoverageGap } from '../note-coverage-gaps';

describe('a % number_mismatch that names a vital', () => {
  it('is a vital when the detail names SpO2', () => {
    const detail = '97 % in Clinical Examination Updates is not supported by the sources it cites; R1 states SpO2 98 %.';
    expect(categorizeCoverageGap({ kind: 'number_mismatch', sectionKey: 'clinical_examination_updates', detail })).toBe('vital');
  });

  it('a % lab value in another section stays non-vital', () => {
    const detail = '6.5 % in Investigations is not supported by the sources it cites.';
    expect(categorizeCoverageGap({ kind: 'number_mismatch', sectionKey: 'investigations', detail })).not.toBe('vital');
  });
});
