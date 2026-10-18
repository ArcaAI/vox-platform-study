/**
 * TASK-1078 lane N1 (e2e r7, ArcaAI BREN, local stack) — the live note. Strings are taken from
 * `.e2e-tools/uxui1014/verify/r7/{L1,L2,L3}`.
 *
 * V-1 (R7-L2): encounter 2's live note froze at 368 characters after ~1.5 minutes and never carried the
 * medication changes (L3 B likewise, still absent at 4:22). The rig loops a 29 s clip, so most of each
 * turn is a repeat — correctly dropped — but the PLAN was lost with it: a speaker-voiced copy of the
 * doctor's own order ("Your sugars are high, so I am increasing Metformin …") was dropped whole, and a
 * rewrite without a contradiction was refused whole, new sentences included. A guard collapses the
 * repeat; it never throws away what is new.
 *
 * Item 2: meta sentences, bare "None", a greeting written as education, the follow-up copied into
 * Patient Education, "From the clinic record (date):" on every sentence of one paragraph, and the
 * clinic's medicines written as "currently on".
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'patient_demographics', title: 'Patient Demographics', instruction: '- Name, age, sex' },
  { key: 'risk_factors', title: 'Risk Factors & Exposures', instruction: '- Tobacco, alcohol' },
  { key: 'personal_history', title: 'Personal & Reproductive History', instruction: '- Menstrual history' },
  { key: 'family_history', title: 'Family History', instruction: '- Family history' },
  { key: 'history_of_illness', title: 'History of Illness', instruction: '- Course of the illness' },
  { key: 'treatment_history', title: 'Treatment History', instruction: '- Prior and current treatment' },
  { key: 'medications_allergies', title: 'Medications & Allergies', instruction: '- Medications; allergies' },
  { key: 'diagnosis', title: 'Diagnosis', instruction: '- Working diagnosis' },
  { key: 'plan_of_care', title: 'Plan of Care – Current', instruction: '- Plan' },
  { key: 'follow_up', title: 'Follow-up & Monitoring Strategy', instruction: '- Review interval' },
  { key: 'patient_education', title: 'Patient Education & Consent', instruction: '- Counselling' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** r7 L2 enc 1 + enc 2 (one loop each of the rig clip). */
const ENC1 =
  'Good Morning What brings you in today? I have had chest tightness for two days, mostly when I climb the stairs ' +
  'Do you have any allergies to medicines? Yes I am allergic to penicillin. It gives me a rash ' +
  'What medicines do you take regularly? Metformin five hundred milligrams twice daily for my diabetes ' +
  'Your blood pressure today is 150/95, which is high I am sending you for an ECG and a troponin blood test now ' +
  'Please come back to me with the results';
const ENC2 =
  'Welcome back! Your ECG is normal and the troponin is 12, which is normal That is a relief. The tightness is a bit better today. ' +
  'Your sugars are high, so I am increasing Metformin to 1000mg twice daily ' +
  'I am also starting am amlodipine 5mg once daily for the blood pressure Okay, Dr., should I come back? ' +
  'Yes, review in four weeks, and come earlier if the chest pain gets worse';

describe('V-1 — a guard never freezes the note: what is new still lands', () => {
  const grounding: TurnGrounding = { transcript: ENC2 };

  it("the doctor's own order, copied in the speaker's voice, is restated — never dropped", () => {
    const applied = applyTurn(
      note({ plan_of_care: 'Review in four weeks.' }),
      turn({
        plan_of_care:
          'Your sugars are high, so I am increasing Metformin to 1000mg twice daily. I am also starting amlodipine 5mg once daily for the blood pressure.',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(
      'Review in four weeks.\n\nSugars are high, increasing Metformin to 1000mg twice daily. Starting amlodipine 5mg once daily for the blood pressure.',
    );
  });

  it('two orders run together without a full stop come out as two note sentences', () => {
    const applied = applyTurn(
      note(),
      turn({
        plan_of_care:
          'Your sugars are high, so I am increasing Metformin to 1000mg twice daily I am also starting amlodipine 5mg once daily for the blood pressure',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(
      'Sugars are high, increasing Metformin to 1000mg twice daily. Starting amlodipine 5mg once daily for the blood pressure',
    );
  });

  it('"I am sending you for …" names the patient', () => {
    const applied = applyTurn(note(), turn({ plan_of_care: 'I am sending you for an ECG and a troponin blood test now.' }), compiled, {
      transcript: ENC1,
    });
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Sending the patient for an ECG and a troponin blood test now.');
  });

  it('a speaker-voiced copy with no order in it is still not note text', () => {
    const applied = applyTurn(note(), turn({ plan_of_care: 'Please come back to me with the results.' }), compiled, { transcript: ENC1 });
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('');
  });

  it('a rewrite without a contradiction is refused, but the sentences it ADDS are appended', () => {
    const applied = applyTurn(
      note({ plan_of_care: 'ECG and troponin ordered. Review in four weeks.' }),
      { plan_of_care: { revision: 'ECG and troponin ordered. Review in four weeks. Metformin increased to 1000 mg twice daily.' } },
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(
      'ECG and troponin ordered. Review in four weeks.\n\nMetformin increased to 1000 mg twice daily.',
    );
    expect(applied.writes).toEqual([
      expect.objectContaining({ sectionKey: 'plan_of_care', mode: 'append', content: 'Metformin increased to 1000 mg twice daily.' }),
    ]);
    expect(applied.refusals).toEqual([{ sectionKey: 'plan_of_care', reason: 'revision-without-contradiction' }]);
  });

  it('a refused rewrite that only rewords what is there adds nothing', () => {
    const applied = applyTurn(
      note({ plan_of_care: 'ECG and troponin ordered. Review in four weeks.' }),
      { plan_of_care: { revision: 'Ordered an ECG and troponin. Review in 4 weeks.' } },
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('ECG and troponin ordered. Review in four weeks.');
    expect(applied.writes).toEqual([]);
  });

  it('the spoken allergy still lands in a section whose rewrite is refused', () => {
    const applied = applyTurn(
      note({ medications_allergies: 'Metformin 500 mg twice daily.' }),
      { medications_allergies: { revision: 'Metformin 500mg twice daily for diabetes.' } },
      compiled,
      { transcript: ENC1 },
    );
    expect(bodyOf(applied.sections, 'medications_allergies')).toContain('Allergy stated today: penicillin (rash).');
  });
});

describe('item 2 — meta sentences are not content', () => {
  it.each([
    'Name, Hospital/Visit Number, Age, Sex, Date of Admission (DOA), Date of Surgery (DOS, if applicable) are not provided in the transcript or metadata.',
    'Tobacco/alcohol use, diet, physical activity, and endocrine disruptors were not discussed.',
    'Menstrual history, obstetric history, lactation history, and specific endocrine symptoms (thyroid, parathyroid) were not discussed in the transcript.',
    'Family history regarding breast/thyroid/endocrine malignancies or benign disease and known genetic syndromes was not discussed.',
    'No detailed symptom evolution narrative or organ-specific details were provided beyond the current complaint and allergy history.',
    'No information regarding menstrual history, obstetric history, or lactation history was elicited in the transcript.',
    'No family history of breast/thyroid/endocrine malignancies or genetic syndromes was discussed.',
    'Consent was not explicitly documented in this partial transcript.',
  ])('drops "%s"', (sentence) => {
    const applied = applyTurn(note(), turn({ personal_history: sentence }), compiled);
    expect(bodyOf(applied.sections, 'personal_history')).toBe('');
  });

  it.each([
    'Screening for null mutations was discussed.',
    'Patient denies chest pain.',
    'No chest pain reported.',
    'Fever was not reported by the patient.',
    'Antibiotics were not provided because the culture was negative.',
  ])('keeps "%s"', (sentence) => {
    const applied = applyTurn(note(), turn({ history_of_illness: sentence }), compiled);
    expect(bodyOf(applied.sections, 'history_of_illness')).toBe(sentence);
  });
});

describe('item 2 — "None", greetings, and the follow-up copied into Patient Education', () => {
  it('a bare "None" is not a diagnosis or an education line', () => {
    const applied = applyTurn(note(), turn({ diagnosis: 'None', patient_education: 'None.' }), compiled);
    expect(bodyOf(applied.sections, 'diagnosis')).toBe('');
    expect(bodyOf(applied.sections, 'patient_education')).toBe('');
    expect(applied.writes).toEqual([]);
  });

  it('a bare "None" is still an answer where a clinician writes one (allergies, medicines, history)', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'None', family_history: 'Nil' }), compiled);
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('None');
    expect(bodyOf(applied.sections, 'family_history')).toBe('Nil');
  });

  it('"Welcome back" is a greeting, not patient education', () => {
    const applied = applyTurn(note(), turn({ patient_education: 'Welcome back' }), compiled, { transcript: ENC2 });
    expect(bodyOf(applied.sections, 'patient_education')).toBe('');
  });

  it('the follow-up written into Patient Education in the same turn stays in Follow-up only', () => {
    const followUp = 'Review in four weeks, and come earlier if the chest pain gets worse.';
    const applied = applyTurn(note(), turn({ follow_up: followUp, patient_education: followUp }), compiled);
    expect(bodyOf(applied.sections, 'follow_up')).toBe(followUp);
    expect(bodyOf(applied.sections, 'patient_education')).toBe('');
  });
});

describe('item 2 — the follow-up already in Follow-up is not copied into Patient Education', () => {
  it('a later turn writing it again with different punctuation stays out of Patient Education', () => {
    const applied = applyTurn(
      note({ follow_up: 'Review in four weeks, and come earlier if the chest pain gets worse.' }),
      turn({ patient_education: 'Review in four weeks and come earlier if the chest pain gets worse.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'patient_education')).toBe('');
  });
});

describe('item 2 — the clinic record is labelled once per paragraph, and never "current"', () => {
  const clinic: TurnGrounding = {
    transcript: ENC1,
    previousVisits:
      '2025-07-08 · Breast & Endocrine Surgery · Dr Rao · Case note\n' +
      'S/p Total Thyroidectomy (Right lobe). Tumor focality: Unifocal. Tumor site: Right lobe. Tumor size: 2.4x1.8x1.7cm. ' +
      'Medications: Nebicard 5mg 1-0-1, Clopilet A 75mg 0-1-0, Prazopress XL 5mg 1-0-1.',
  };

  it('consecutive clinic sentences carry the label once', () => {
    const applied = applyTurn(
      note(),
      turn({
        treatment_history: 'S/p Total Thyroidectomy (Right lobe). Tumor focality: Unifocal. Tumor site: Right lobe. Tumor size: 2.4x1.8x1.7cm.',
      }),
      compiled,
      clinic,
    );
    const body = bodyOf(applied.sections, 'treatment_history');
    expect(body.match(/From the clinic record/g)).toHaveLength(1);
    expect(body).toBe(
      'From the clinic record (2025-07-08): S/p Total Thyroidectomy (Right lobe). Tumor focality: Unifocal. Tumor site: Right lobe. Tumor size: 2.4x1.8x1.7cm.',
    );
  });

  it('"The patient is currently on …" from the clinic record is the record\'s list, not today\'s', () => {
    const applied = applyTurn(
      note(),
      turn({ treatment_history: 'The patient is currently on Nebicard 5mg 1-0-1, Clopilet A 75mg 0-1-0, Prazopress XL 5mg 1-0-1.' }),
      compiled,
      clinic,
    );
    expect(bodyOf(applied.sections, 'treatment_history')).toBe(
      'From the clinic record (2025-07-08): Medications: Nebicard 5mg 1-0-1, Clopilet A 75mg 0-1-0, Prazopress XL 5mg 1-0-1.',
    );
  });
});
