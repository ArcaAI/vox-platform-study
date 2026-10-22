/**
 * TASK-1092 lane NOTE, N6 (e2e round 17, live note): the live note still streamed the template's guidance
 * as content -- the FULL lines, not the ellipsis-shortened ones lane B caught. Round 17 run A
 * (`e1-R17AA.jsonl`, consultation 01a15f5f…, `section.patch` seq 27, `appended`) under Personal &
 * Reproductive History:
 *
 *   "Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT); Obstetric
 *   history (G-P-L-A, deliveries, age at last childbirth); Lactation history (duration, difficulties); Endocrine
 *   symptoms (thyroid: hypo/hyper features, compressive symptoms; parathyroid: bone pain, nephrolithiasis,
 *   fractures, neurocognitive symptoms); Record a G-P-L-A string only if the clinician stated it or all four
 *   values were given; never derive or complete it."
 *
 * Five guidance lines run into one sentence, the last one cut after its first clause: no exact guidance
 * sentence matches, and lane B's run rule needs every `;` piece to be six words or more ("never derive or
 * complete it" is five). A sentence or line whose words are 80% or more the SECTION's own guidance words,
 * punctuation ignored, is the guidance, not the patient's record.
 *
 * The section instructions below are the seeded `arcaai-bren-soap-new-visit` template's own
 * (`07b-arcaai-clinical-content-v3.ts`); the clinical sentences are the round-17 live note's own
 * (`e1-R17CA.jsonl` / `e2-R17CB.jsonl` snapshots). The template is owner-frozen.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { parseTurnJson } from '../turn-contract';

const SECTIONS = [
  {
    key: 'risk_factors_exposures',
    title: 'Risk Factors & Exposures',
    instruction:
      "- SOURCE: today's transcript only.\n" +
      '- BMI; prior chest/neck radiation; tobacco/alcohol use; diet; physical activity; endocrine disruptors (if relevant)\n' +
      '- Record only factors the patient was asked about and answered. Do not compute BMI unless height and weight were both stated today or the BMI itself was stated. Silence about tobacco or alcohol is not abstinence.',
  },
  {
    key: 'personal_reproductive_history',
    title: 'Personal & Reproductive History',
    instruction:
      "- SOURCE: today's transcript only. Omit any sub-item not elicited today; record only the individual data points that were actually given.\n" +
      '- Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT)\n' +
      '- Obstetric history (G-P-L-A, deliveries, age at last childbirth)\n' +
      '- Lactation history (duration, difficulties)\n' +
      '- Endocrine symptoms (thyroid: hypo/hyper features, compressive symptoms; parathyroid: bone pain, nephrolithiasis, fractures, neurocognitive symptoms)\n' +
      '- Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it. Never assume menopausal status from age.',
  },
  {
    key: 'presenting_complaints',
    title: 'Presenting Complaints',
    instruction:
      "- SOURCE: today's transcript only.\n" +
      '- Chief complaint(s) with onset, duration, progression, associated positives/negatives\n' +
      '- Record each attribute only where it was stated; a negative only where it was explicitly denied.',
  },
  {
    key: 'medications_allergies',
    title: 'Medications & Allergies',
    instruction:
      "- SOURCE: today's transcript.\n" +
      '- Current medications (name, dose, route, frequency, duration), adherence/tolerance\n' +
      '- Drug/contrast allergies; reactions\n' +
      '- Record only what was stated. Never write "no known drug allergy" unless the patient was asked and denied it.',
  },
] as const;

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'BULLETS' })),
} as never);

const turn = (key: string, addition: string) =>
  JSON.stringify(
    Object.fromEntries(SECTIONS.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );
const addition = (key: string, text: string) => (parseTurnJson(turn(key, text), compiled)?.[key] as { addition?: string } | undefined)?.addition;

/** The round-17 live quote, verbatim. */
const LIVE_QUOTE =
  'Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT); Obstetric history (G-P-L-A, deliveries, age at last childbirth); Lactation history (duration, difficulties); Endocrine symptoms (thyroid: hypo/hyper features, compressive symptoms; parathyroid: bone pain, nephrolithiasis, fractures, neurocognitive symptoms); Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it.';

describe('N6 -- a full guidance line, or several run together, is not content', () => {
  it('the round-17 live quote', () => {
    expect(addition('personal_reproductive_history', LIVE_QUOTE)).toBeUndefined();
  });

  it('the same guidance, one line per guidance line', () => {
    const lines = LIVE_QUOTE.split(/; (?=[A-Z])/).join('\n');
    expect(addition('personal_reproductive_history', lines)).toBeUndefined();
  });

  it('a guidance line with its punctuation changed', () => {
    expect(addition('personal_reproductive_history', 'Obstetric history - G P L A, deliveries, age at last childbirth.')).toBeUndefined();
  });

  it('the clinical sentence beside it stays, verbatim', () => {
    expect(addition('personal_reproductive_history', `Menarche at age 12. ${LIVE_QUOTE}`)).toBe('Menarche at age 12.');
  });
});

describe('N6 -- the live note of round 17 keeps its clinical sentences', () => {
  it.each([
    ['risk_factors_exposures', 'Stopped smoking five years ago. Drinks only occasionally at weddings.'],
    ['risk_factors_exposures', 'Patient stopped smoking five years ago and drinks alcohol only occasionally at weddings.'],
    ['presenting_complaints', 'Tightness in chest for the last two days, occurring when climbing stairs to the second floor.'],
    ['presenting_complaints', 'No sweating and no fainting; palpitations denied.'],
    ['medications_allergies', 'Allergies: Penicillin, rash.'],
    ['medications_allergies', 'Current medications: Metformin 500 mg twice a day for diabetes and Atorvastatin ten milligrams at night.'],
    ['medications_allergies', 'Drug allergy: penicillin, reaction rash all over the body.'],
    ['personal_reproductive_history', 'Menstrual history is unremarkable, LMP last month.'],
    ['personal_reproductive_history', 'G2P1L1A0, last childbirth at age 28.'],
  ])('%s keeps %j', (key, text) => {
    expect(addition(key, text)).toBe(text);
  });
});
