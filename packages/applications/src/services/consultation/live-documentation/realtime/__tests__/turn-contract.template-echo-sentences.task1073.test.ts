/**
 * TASK-1073 item 3 (e2e r2 L2, consultation 01a14d1d…, encounter 2): the live draft showed the
 * template's own guidance as section content — "Management plan from this encounter: …,
 * investigations ordered today. Record a dose change only where the new dose was spoken." under
 * Plan of Care, "Next review interval; … tracking. Record only counselling that was actually given
 * in this conversation." under Follow-Up, "Ongoing systemic therapy (…) and AEs. Record response
 * only as the clinician characterised it today, do not derive it from the lab trend yourself." under
 * Treatment History, and "Time elapsed and interim events (…) is not stated." under Interval.
 *
 * The TASK-1066/1068 guard compared WHOLE lines (or a colon lead-in) with a guidance line, so two
 * guidance lines the model ran together into one paragraph, a guidance sentence cut from a longer
 * guidance line, another section's guidance, a `;` the model wrote as `,`, and an "is not stated"
 * tail all survived. Each guidance SENTENCE is now matched, in any section, and only that sentence
 * is taken off — the clinical sentences around it stay.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { parseTurnJson } from '../turn-contract';

/** The BREN revisit guidance, as the live prompt carried it. */
const SECTIONS = [
  {
    key: 'interval_since_last_visit',
    title: 'Interval Since Last Visit',
    instruction:
      "- SOURCE: encounter metadata and the prior record for the previous visit date; today's transcript for interim events.\n- Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions)\n- State the interval only if the previous visit date is known, and name the date it runs from.",
  },
  {
    key: 'clinical_examination_updates',
    title: 'Clinical Examination Updates',
    instruction: "- SOURCE: today's transcript only.\n- **General Exam:** updated vitals/systemic exam",
  },
  {
    key: 'treatment_history_response',
    title: 'Treatment History & Response',
    instruction:
      "- SOURCE: today's transcript; the prior record may supply regimen detail referred to today, dated.\n- Ongoing systemic therapy (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs\n- Record response only as the clinician characterised it today; do not derive it from the lab trend yourself.",
  },
  {
    key: 'plan_of_care_current',
    title: 'Plan of Care – Current',
    instruction:
      '- SOURCE: today\'s transcript only. If no plan was made today, omit this heading — never restate the previous plan here.\n- Management plan from **this** encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, **investigations ordered today**\n- Record a dose change only where the new dose was spoken. "Continue same dose" is recorded only where the clinician said it, and names only the drugs the clinician named.',
  },
  {
    key: 'follow_up_monitoring_strategy',
    title: 'Follow-Up & Monitoring Strategy',
    instruction:
      "- SOURCE: today's transcript only.\n- Next review interval; monitoring parameters (labs/imaging), survivorship/rehab referrals; patient-reported outcome tracking",
  },
  {
    key: 'patient_education_consent',
    title: 'Patient Education & Consent',
    instruction:
      "- SOURCE: today's transcript only.\n- Counseling provided, return precautions, wound/voice/hypocalcemia instructions, therapy-specific counseling; consent updates\n- Record only counselling that was actually given in this conversation.",
  },
] as const;

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: SECTIONS.map((section) => ({ ...section, form: 'BULLETS' })),
} as never);

const turn = (key: string, addition: string) =>
  JSON.stringify(
    Object.fromEntries(SECTIONS.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );
const addition = (key: string, text: string) => (parseTurnJson(turn(key, text), compiled)?.[key] as { addition?: string } | undefined)?.addition;

describe('a guidance sentence is not content, wherever it stands in a line (live r2 L2)', () => {
  it('two guidance lines run together into one paragraph: both go', () => {
    expect(
      addition(
        'plan_of_care_current',
        'Management plan from this encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, investigations ordered today. Record a dose change only where the new dose was spoken.',
      ),
    ).toBeUndefined();
  });

  it("another section's guidance sentence goes too", () => {
    expect(
      addition(
        'follow_up_monitoring_strategy',
        'Next review interval; monitoring parameters (labs/imaging), survivorship/rehab referrals; patient-reported outcome tracking. Record only counselling that was actually given in this conversation.',
      ),
    ).toBeUndefined();
  });

  it('a ";" the model wrote as "," is still the guidance', () => {
    expect(
      addition(
        'treatment_history_response',
        'Ongoing systemic therapy (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs. Record response only as the clinician characterised it today, do not derive it from the lab trend yourself.',
      ),
    ).toBeUndefined();
  });

  it('a guidance line with an "is not stated" tail goes', () => {
    expect(
      addition(
        'interval_since_last_visit',
        'Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions) is not stated.',
      ),
    ).toBeUndefined();
  });

  it('the clinical sentences beside a guidance sentence stay, verbatim and in order', () => {
    expect(
      addition(
        'clinical_examination_updates',
        '**General Exam:** updated vitals/systemic exam. BP 150/95 mmHg. Record a dose change only where the new dose was spoken. Chest clear.',
      ),
    ).toBe('BP 150/95 mmHg. Chest clear.');
    expect(
      addition('plan_of_care_current', '- Increase metformin to 1000 mg twice daily.\n- Record a dose change only where the new dose was spoken.'),
    ).toBe('- Increase metformin to 1000 mg twice daily.');
  });

  it('a clinical sentence that only shares words with the guidance stays', () => {
    const text = 'Dose change recorded: metformin increased to 1000 mg twice daily as spoken.';
    expect(addition('plan_of_care_current', text)).toBe(text);
  });
});
