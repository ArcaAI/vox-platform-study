/**
 * TASK-1079 round-14 lane V (e2e r14, ArcaAI BREN, consultation 01a15384…) — the live note. Strings are
 * the `section.patch` / `summary.snapshot` frames of `.e2e-tools/t1079/r14/out/e1-R14A.jsonl` (encounter
 * 1, new visit) and `e2-R14B.jsonl` (encounter 2, revisit); the transcripts are those runs' finals
 * (script `r14/script.json`: the patient's wife speaks on the patient mic).
 *
 * (a) Family History read "Mother had diabetes and sometimes gets breathless at night" — the wife's
 *     "Doctor, he also gets breathless at night sometimes" (about the PATIENT) merged into the mother's
 *     diabetes.
 * (b) Risk Factors read "Tobacco/alcohol use: Not discussed." above "Tobacco/alcohol use: The patient
 *     stopped smoking five years ago. …".
 * (c) Plan of Care – Current read "No plan was made today." above the metformin / amlodipine changes,
 *     and Follow-Up & Monitoring Strategy read it too.
 * (d) "Very important if the chest pain comes at rest." (the ED safety net) under Medications & Allergies.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

// ------------------------------------------------------------------------------------------------
// Encounter 1 — new visit (`arcaai-bren-soap-new-visit`)
// ------------------------------------------------------------------------------------------------

const E1_SECTIONS = [
  { key: 'patient_demographics', title: 'Patient Demographics' },
  { key: 'risk_factors_exposures', title: 'Risk Factors & Exposures' },
  { key: 'personal_reproductive_history', title: 'Personal & Reproductive History' },
  { key: 'family_history', title: 'Family History' },
  { key: 'presenting_complaints', title: 'Presenting Complaints' },
  { key: 'history_of_illness', title: 'History of Illness' },
  { key: 'past_medical_surgical_history', title: 'Past Medical & Surgical History' },
  { key: 'treatment_history', title: 'Treatment History' },
  { key: 'medications_allergies', title: 'Medications & Allergies' },
  { key: 'physical_examination', title: 'Physical Examination' },
  { key: 'investigations', title: 'Investigations' },
  { key: 'diagnosis', title: 'Diagnosis' },
  { key: 'plan_of_care', title: 'Plan of Care' },
  { key: 'patient_education_consent', title: 'Patient Education & Consent' },
] as const;
type E1Key = (typeof E1_SECTIONS)[number]['key'];
const e1Compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — New Visit',
  sections: E1_SECTIONS.map((section) => ({ ...section, instruction: `- ${section.title}`, form: 'PROSE' })),
} as never);
const e1Note = (bodies: Partial<Record<E1Key, string>> = {}) => E1_SECTIONS.map((s) => ({ title: s.title, content: bodies[s.key] ?? '' }));
const e1Body = (sections: { title: string; content?: string }[], key: E1Key) => sections[E1_SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const e1Turn = (sections: Partial<Record<E1Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** Encounter 1's finals as the flush joins them (one space, no added punctuation). */
const E1_FINALS = [
  'Good Morning',
  'Please have a seat. How are you today?',
  'Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning',
  'It always is at this hour. So, what brings you in today?',
  'For the last two days I have had a tightness in my chest',
  'It comes when I climbed the stairs to my office. It is on the second floor',
  'How long does the tightness last, and does it go anywhere, to your arm or jaw?',
  'It lasts maybe five minutes and goes away when I sit down. It does not go to my arm. Sometimes I feel a little shot of breath with it',
  'Do you smoke or drink alcohol?',
  'I stopped smoking five years ago. I drink only occasionally at weddings',
  'Is there any family history of heart disease?',
  'Like your parents or brothers having heart attacks?',
  'No, no family history of heart disease. My mother had diabetes',
  'Doctor, he also gets breathless at night sometimes. I have noticed it',
  'Thank you. That is helpful. Do you need extra pillows to sleep?',
  'No, one pillow is enough',
  'The breathlessness at night is rare',
  'Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88',
  'I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes',
  'I am also starting Aspirin 75mg once daily after food',
  'Okay. Is Aspirin safe with my other tablets?',
  'Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast',
  'Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait',
];
const e1Grounding: TurnGrounding = { transcript: E1_FINALS.join(' ') };

const NO_FH_HEART = 'No family history of heart disease was reported for parents or brothers having heart attacks.';

describe('(a) a symptom of the patient, reported by a companion, is not a relative’s family history', () => {
  it('the r14 line: the mother keeps her diabetes; the breathlessness moves to the history of illness', () => {
    const applied = applyTurn(
      e1Note({ family_history: NO_FH_HEART }),
      e1Turn({ family_history: 'Mother had diabetes and sometimes gets breathless at night.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'family_history')).toBe(`${NO_FH_HEART}\n\nMother had diabetes.`);
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('The patient sometimes gets breathless at night.');
  });

  it('dropped from Family History, not repeated, when the history of illness already carries it', () => {
    const applied = applyTurn(
      e1Note({ family_history: NO_FH_HEART }),
      e1Turn({
        family_history: 'Mother had diabetes and sometimes gets breathless at night.',
        history_of_illness: 'His wife reports he gets breathless at night sometimes.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'family_history')).toBe(`${NO_FH_HEART}\n\nMother had diabetes.`);
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('His wife reports he gets breathless at night sometimes.');
  });

  it('a whole sentence about the patient leaves Family History', () => {
    const applied = applyTurn(e1Note(), e1Turn({ family_history: 'He sometimes gets breathless at night.' }), e1Compiled, e1Grounding);
    expect(e1Body(applied.sections, 'family_history')).toBe('');
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('The patient sometimes gets breathless at night.');
  });

  it('the relative’s own conditions stay, however many', () => {
    const transcript = `${e1Grounding.transcript} My father had a heart attack, he was breathless for weeks before it. My mother had diabetes and hypertension`;
    const applied = applyTurn(
      e1Note(),
      e1Turn({ family_history: 'Father had a heart attack and was breathless for weeks before it. Mother had diabetes and hypertension.' }),
      e1Compiled,
      { transcript },
    );
    expect(e1Body(applied.sections, 'family_history')).toBe(
      'Father had a heart attack and was breathless for weeks before it. Mother had diabetes and hypertension.',
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('');
  });

  it('without the transcript nothing moves', () => {
    const applied = applyTurn(e1Note(), e1Turn({ family_history: 'Mother had diabetes and sometimes gets breathless at night.' }), e1Compiled);
    expect(e1Body(applied.sections, 'family_history')).toBe('Mother had diabetes and sometimes gets breathless at night.');
  });
});

describe('(b) a labelled "Not discussed" placeholder does not stand beside a real statement', () => {
  const RISK_ANSWER = 'Tobacco/alcohol use: The patient stopped smoking five years ago. The patient drinks only occasionally at weddings.';

  it('the r14 frames: the stored placeholder line goes when the real answer arrives (a replace write)', () => {
    const applied = applyTurn(
      e1Note({ risk_factors_exposures: 'Tobacco/alcohol use: Not discussed.\n\nThe patient was asked about tobacco and alcohol use.' }),
      e1Turn({ risk_factors_exposures: RISK_ANSWER }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'risk_factors_exposures')).toBe(`The patient was asked about tobacco and alcohol use.\n\n${RISK_ANSWER}`);
    expect(applied.writes.find((write) => write.sectionKey === 'risk_factors_exposures')?.mode).toBe('replace');
  });

  it('a stored placeholder alone is replaced by the answer', () => {
    const applied = applyTurn(
      e1Note({ risk_factors_exposures: 'Tobacco/alcohol use: Not discussed.' }),
      e1Turn({ risk_factors_exposures: RISK_ANSWER }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'risk_factors_exposures')).toBe(RISK_ANSWER);
    expect(applied.writes.find((write) => write.sectionKey === 'risk_factors_exposures')?.mode).toBe('replace');
  });

  it('a placeholder the turn adds beside the section’s real statement is dropped', () => {
    const applied = applyTurn(
      e1Note({ risk_factors_exposures: RISK_ANSWER }),
      e1Turn({ risk_factors_exposures: 'Tobacco/alcohol use: Not discussed.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'risk_factors_exposures')).toBe(RISK_ANSWER);
    expect(applied.writes.filter((write) => write.sectionKey === 'risk_factors_exposures')).toEqual([]);
  });

  // TASK-1092 wave-6 lane B (e2e r20, owner round-20 review: "Menstrual history: Not discussed.", "Name: Not
  // stated" are leftovers) — a labelled placeholder is no note text, alone or beside a statement: the
  // first real statement replaces it, and it is never written.
  it('a placeholder for ANOTHER label gives way to the first real statement', () => {
    const applied = applyTurn(
      e1Note({ physical_examination: 'Systemic findings: Not discussed.' }),
      e1Turn({ physical_examination: 'Heart sounds are normal, no murmur.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'physical_examination')).toBe('Heart sounds are normal, no murmur.');
  });

  it('a placeholder with nothing else in its section is not written', () => {
    const applied = applyTurn(e1Note(), e1Turn({ personal_reproductive_history: 'Menstrual history: Not discussed.' }), e1Compiled, e1Grounding);
    expect(e1Body(applied.sections, 'personal_reproductive_history')).toBe('');
  });
});

describe('(d) safety-net / return advice is written in the plan, not under Medications & Allergies', () => {
  const PLAN =
    'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food. Very important if the chest pain comes at rest.';
  // TASK-1092 gfix2 — since wave-3 lane W3C (F9, owner: "the safety net cut mid-sentence") a safety-net
  // lead written without its destination clause is written whole from the transcript, in its place.
  const PLAN_WHOLE =
    'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food. ' +
    'Advised: very important if the chest pain comes at rest; lasts more than 15 minutes, or the patient feels sweaty or faint, go straight to the emergency department; do not wait.';
  // TASK-1092 wave-6 lane B (e2e r20) — and the net's closing "Do not wait" with it (it stood alone in Education).

  it('the r14 turn: dropped from Medications when the plan holds it', () => {
    const applied = applyTurn(
      e1Note({ medications_allergies: 'Allergy stated today: penicillin.' }),
      e1Turn({
        medications_allergies: 'It is safe with Metformin and Atorvastatin. Take it after breakfast. Very important if the chest pain comes at rest.',
        plan_of_care: PLAN,
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'medications_allergies')).toBe(
      'Allergy stated today: penicillin.\n\nIt is safe with Metformin and Atorvastatin. Take it after breakfast.',
    );
    expect(e1Body(applied.sections, 'plan_of_care')).toBe(PLAN_WHOLE);
  });

  // TASK-1092 gfix — since lane N2 (F9 e) the stated orders reach the plan on every turn that writes, so
  // the plan carries this encounter's orders before the moved safety net; the advice is written once.
  it('moved to the plan when the plan does not hold it', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        medications_allergies:
          'Aspirin 75mg once daily after food. Go straight to the emergency department if the chest pain comes at rest or lasts more than 15 minutes.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Aspirin 75mg once daily after food.');
    expect(e1Body(applied.sections, 'plan_of_care')).toBe(
      'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food. ' +
        'Go straight to the emergency department if the chest pain comes at rest or lasts more than 15 minutes.',
    );
  });

  it('a history sentence that mentions rest is not advice', () => {
    const applied = applyTurn(e1Note(), e1Turn({ medications_allergies: 'Metformin 500 mg twice daily.' }), e1Compiled, e1Grounding);
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Metformin 500 mg twice daily.');
  });
});

// ------------------------------------------------------------------------------------------------
// Encounter 2 — revisit (`arcaai-bren-soap-revisit`)
// ------------------------------------------------------------------------------------------------

const E2_SECTIONS = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'interval_since_last_visit', title: 'Interval Since Last Visit' },
  { key: 'review_of_previous_plan_adherence', title: 'Review of Previous Plan & Adherence' },
  { key: 'presenting_complaints_updates', title: 'Presenting Complaints & Updates' },
  { key: 'clinical_examination_updates', title: 'Clinical Examination Updates' },
  { key: 'investigations_compared', title: 'Investigations Compared' },
  { key: 'treatment_history_response', title: 'Treatment History & Response' },
  { key: 'new_findings_complications', title: 'New Findings & Complications' },
  { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
  { key: 'follow_up_monitoring_strategy', title: 'Follow-Up & Monitoring Strategy' },
  { key: 'patient_education_consent', title: 'Patient Education & Consent' },
] as const;
type E2Key = (typeof E2_SECTIONS)[number]['key'];
const e2Compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: E2_SECTIONS.map((section) => ({ ...section, instruction: `- ${section.title}`, form: 'PROSE' })),
} as never);
const e2Note = (bodies: Partial<Record<E2Key, string>> = {}) => E2_SECTIONS.map((s) => ({ title: s.title, content: bodies[s.key] ?? '' }));
const e2Body = (sections: { title: string; content?: string }[], key: E2Key) => sections[E2_SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const e2Turn = (sections: Partial<Record<E2Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** Encounter 2's finals through the 135 s flush (`e2-R14B.jsonl`, seq 244–246). */
const E2_FINALS = [
  'Welcome back!',
  'Please sit down. Did the tests go smoothly?',
  'Yes, Dr., It took some time at the lab, but it is done.',
  'Good. Your ECG is normal. No signs of a heart attack.',
  'the troponin is 12, which is normal',
  'That is a relief.',
  'Your HbA1c is 9.2%. So your diabetes is not well controlled',
  'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82',
  'Because the sugars are high, I am increasing Metformin to 1000mg twice daily',
  'For the blood pressure, I am starting amlodipine 5mg once daily',
  'Will the amlodipine make me dizzy?',
  'Some people get mild ankle swelling or dizziness at first if it is bad',
  'Call the clinic',
  'Continue the aspirin and the atorvastatin as before',
];
const e2Grounding: TurnGrounding = { transcript: E2_FINALS.join(' ') };
const E2_PLAN = 'Metformin was increased to 1000mg twice daily due to high sugars. Amlodipine 5mg once daily was started for blood pressure.';

describe('(c) "No plan was made today." never stands beside a plan, nor while the transcript has orders', () => {
  it('the r14 frames: the stored negative is replaced when the plan arrives; Follow-Up does not take it', () => {
    const applied = applyTurn(
      e2Note({ plan_of_care_current: 'No plan was made today.' }),
      e2Turn({ plan_of_care_current: E2_PLAN, follow_up_monitoring_strategy: 'No plan was made today.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(E2_PLAN);
    expect(applied.writes.find((write) => write.sectionKey === 'plan_of_care_current')?.mode).toBe('replace');
    expect(e2Body(applied.sections, 'follow_up_monitoring_strategy')).toBe('');
  });

  it('the negative copied at the start of the same addition as the plan is dropped', () => {
    const applied = applyTurn(e2Note(), e2Turn({ plan_of_care_current: `No plan was made today. ${E2_PLAN}` }), e2Compiled, e2Grounding);
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(E2_PLAN);
  });

  it('a stored negative beside a stored plan goes when the section is next written', () => {
    const applied = applyTurn(
      e2Note({ plan_of_care_current: `No plan was made today.\n\n${E2_PLAN}` }),
      e2Turn({ plan_of_care_current: 'Continue aspirin and atorvastatin as before.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(`${E2_PLAN}\n\nContinue aspirin and atorvastatin as before.`);
  });

  it('a stored Follow-Up negative goes when the follow-up arrives', () => {
    const applied = applyTurn(
      e2Note({ follow_up_monitoring_strategy: 'No plan was made today.' }),
      e2Turn({ follow_up_monitoring_strategy: 'Review in 4 weeks with a fasting sugar' }),
      e2Compiled,
      { transcript: `${e2Grounding.transcript} Review in 4 weeks with a fasting sugar` },
    );
    expect(e2Body(applied.sections, 'follow_up_monitoring_strategy')).toBe('Review in 4 weeks with a fasting sugar');
  });

  it('before any order is stated, the negative is not this guard’s call', () => {
    const applied = applyTurn(e2Note(), e2Turn({ plan_of_care_current: 'No plan was made today.' }), e2Compiled, {
      transcript: E2_FINALS.slice(0, 7).join(' '),
    });
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe('No plan was made today.');
  });
});
