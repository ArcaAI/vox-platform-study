/**
 * TASK-1074 (key-findings contract) — the findings served WITH a note go through the TASK-1073 entity
 * hygiene and the model's label rules, and are located in THAT note's content (never in the live
 * draft the offsets were first computed against).
 */
import { describe, expect, it } from 'vitest';
import { buildKeyFindings } from '../build-key-findings';

const NOTE = '## Allergies\nAllergic to penicillin, which gives a rash.\n\n## Plan\nIncrease metformin to 1000 mg twice daily.';
const SENTENCE = 'General Exam: Blood pressure was 150/95 mmHg and the patient reports chest tightness on exertion today.';

describe('buildKeyFindings', () => {
  it('drops sentence-length spans and repeats, keeps short mentions', () => {
    const out = buildKeyFindings(
      [
        { text: SENTENCE, type: 'FINDING' },
        { text: SENTENCE, type: 'FINDING' },
        { text: 'rash', type: 'SIGN_SYMPTOM' },
        { text: 'Rash.', type: 'SIGN_SYMPTOM' },
      ],
      NOTE,
    );
    expect(out.map((f) => f.text)).toEqual(['rash']);
  });

  it('applies the label rules (penicillin is not a disease)', () => {
    const out = buildKeyFindings([{ text: 'penicillin', type: 'DISEASE_DISORDER' }], NOTE, {
      labelRules: [{ terms: ['penicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }],
    });
    expect(out[0].type).toBe('MEDICATION');
  });

  it('locates each finding in the note it is served with, with the containing section', () => {
    const out = buildKeyFindings(
      [
        { text: 'penicillin', type: 'MEDICATION' },
        { text: 'metformin', type: 'MEDICATION' },
      ],
      NOTE,
    );
    const penicillin = out[0];
    expect(NOTE.slice(penicillin.start, penicillin.end)).toBe('penicillin');
    expect(penicillin.sectionKey).toBe('allergies');
    expect(out[1].sectionKey).toBe('plan');
  });

  it('a finding the final note does not carry keeps no offsets (never stale live-draft ones)', () => {
    const out = buildKeyFindings([{ text: 'troponin', type: 'DIAGNOSTIC_PROCEDURE', start: 3, end: 11 } as never], NOTE);
    expect(out).toEqual([{ text: 'troponin', type: 'DIAGNOSTIC_PROCEDURE' }]);
  });

  it('section keys follow the caller`s document keys when given', () => {
    const out = buildKeyFindings([{ text: 'metformin', type: 'MEDICATION' }], NOTE, {
      sections: [{ sectionKey: 'plan_of_care', start: NOTE.indexOf('Increase'), end: NOTE.length }],
    });
    expect(out[0].sectionKey).toBe('plan_of_care');
  });

  it('only text and type survive from the stored entity (no confidence / transcript anchors on the contract)', () => {
    const out = buildKeyFindings([{ text: 'rash', type: 'SIGN_SYMPTOM', confidence: 0.4, transcriptSegmentId: 'utt-1' } as never], NOTE);
    expect(Object.keys(out[0]).sort()).toEqual(['end', 'sectionKey', 'start', 'text', 'type']);
  });
});
