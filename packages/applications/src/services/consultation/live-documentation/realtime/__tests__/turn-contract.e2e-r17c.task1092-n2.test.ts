/**
 * TASK-1092 wave-2 lane N2 (F9) — the live note of e2e round 17 rerun (ArcaAI BREN, consultation
 * 01a16126-1317-7dab-821f-74ec2d7066cd). The utterances are the `transcript.segment` finals (with their
 * `metadata.speaker_label`) of `.e2e-tools/t1079/r14/out/e1-R17CA.jsonl` (encounter 1, new visit) and
 * `e2-R17CB.jsonl` (encounter 2, revisit); the prior notes and the turns are that run's `section.patch`
 * frames, and each turn's transcript reaches the `lastSegmentId` its `summary.snapshot` reported.
 *
 * Encounter 1:
 * (a) The doctor's emergency safety net (u42, inside the 224.3 s flush's transcript, utt-43) never reached
 *     the live note: the stated-orders coverage read only first-person orders.
 * (b) "Consent obtained for discussion of allergies." — no line of the consultation speaks of consent.
 * (c) "- Family history of heart disease: Asked about parents or brothers having heart attacks." — the
 *     doctor's question, written as the family history.
 * (d) "Patient reports being a bit tired." (Presenting Complaints) and "Patient reports feeling a bit
 *     tired." (History of Illness) — the same remark twice.
 *
 * Encounter 2:
 * (e) Amlodipine, the treadmill stress test, the diet advice, the follow-up and the safety net were all
 *     missing from the live note though the transcript states them: the orders rule stood down when a turn
 *     did not write the plan, read an order behind a lead clause ("Because the sugars are high, I am
 *     increasing …") as no order, and never read advice, follow-up or a safety net.
 * (f) "The patient confirmed taking Metformin 1000mg twice daily in the morning." — this visit RAISED it
 *     to 1000 mg ("I am increasing Metformin to 1000mg twice daily"); nobody can already be taking it.
 * (g) "The patient reported that he should stop going to the office if he climbs those stairs every
 *     day …" — the wife's QUESTION ("Doctor, Should he stop going to the office …"), written as the
 *     patient's report.
 *
 * And the degrade path (`wholeDocumentAsTurn`) gets the same guidance-echo filter the turn path has.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, wholeDocumentAsTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const E1_R17: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Good Morning'], // u0
  ['Doctor', 'Please have a seat. How are you today?'], // u1
  ['Patient', 'Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning'], // u2
  ['Doctor', 'It always is at this hour. So, what brings you in today?'], // u3
  ['Patient', 'For the last two days I have had a tightness in my chest'], // u4
  ['Patient', 'It comes when I climbed the stairs to my office. It is on the second floor'], // u5
  ['Doctor', 'How long does the tightness last?'], // u6
  ['Doctor', 'And does it go anywhere?'], // u7
  ['Doctor', 'to your arm or jaw'], // u8
  ['Patient', 'It lasts maybe five minutes and goes away when I sit down, it does not go to my arm'], // u9
  ['Patient', 'Sometimes I feel a little shot of breath with it'], // u10
  ['Doctor', 'Any sweating'], // u11
  ['Doctor', 'palpitations, or fainting with these episodes'], // u12
  ['Patient', 'No sweating and no fainting, palpitations, no'], // u13
  ['Doctor', 'Have you had any chest pain at rest?'], // u14
  ['Doctor', 'or at night while sleeping'], // u15
  ['Patient', 'No, only when I walk fast or climb'], // u16
  ['Doctor', 'Okay. Do you have any allergies to medicines?'], // u17
  ['Patient', 'Yes, Penicillin, I get a rash all over my body'], // u18
  ['Doctor', 'Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?'], // u19
  ['Patient', 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night'], // u20
  ['Doctor', 'Sorry, did you say at a vastet in 20?'], // u21
  ['Patient', 'No Dr. Ten് മിലഗ്രാം. Only Ten്'], // u22
  ['Doctor', 'Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?'], // u23
  ['Patient', 'I stopped smoking five years ago. I drink only occasionally at weddings'], // u24
  ['Doctor', 'Is there any family history of heart disease?'], // u25
  ['Doctor', 'Like your parents or brothers having heart attacks?'], // u26
  ['Patient', 'No, no family history of heart disease. My mother had diabetes'], // u27
  ['Patient', 'Doctor, he also gets breathless at night sometimes. I have noticed it'], // u28
  ['Doctor', 'Thank you. That is helpful. Do you need extra pillows to sleep?'], // u29
  ['Patient', 'No, one pillow is enough'], // u30
  ['Patient', 'The breathlessness at night is rare'], // u31
  ['Doctor', 'Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88'], // u32
  ['Doctor', 'Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs'], // u33
  [
    'Doctor',
    'So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first',
  ], // u34
  ['Patient', 'Is it a heart attack?'], // u35
  ['Patient', 'Dr'], // u36
  ['Doctor', 'I do not think you are having a heart attack now, but we need tests'], // u37
  ['Doctor', 'I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes'], // u38
  ['Doctor', 'I am also starting Aspirin 75mg once daily after food'], // u39
  ['Patient', 'Okay. Is Aspirin safe with my other tablets?'], // u40
  ['Doctor', 'Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast'], // u41
  [
    'Doctor',
    'Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait',
  ], // u42
  ['Patient', 'Understood. I will go to the emergency department if that happens'], // u43
  ['Doctor', 'Please avoid climbing stairs quickly and heavy exercise until we have the results'], // u44
  ['Doctor', 'Please come back to me today with the results'], // u45
  ['Patient', 'Thank you, Dr. I will come back after the tests'], // u46
];

const E2_R17: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Welcome back'], // u0
  ['Doctor', 'Please sit down. Did the tests go smoothly?'], // u1
  ['Patient', 'Yes, Dr. It took some time at the lab but it is done'], // u2
  ['Doctor', 'Good. Your ECG is normal. No signs of a heart attack'], // u3
  ['Doctor', 'The troponin is 12, which is normal'], // u4
  ['Patient', 'That is a relief'], // u5
  ['Doctor', 'Your HbA1c is 9.2%. So your diabetes is not well controlled'], // u6
  ['Patient', 'I have not been careful with sweets recently, I must admit'], // u7
  ['Doctor', 'I understand'], // u8
  ['Doctor', 'How is the chest tightness since this morning?'], // u9
  ['Patient', 'A little better. I have not climbed stairs since then'], // u10
  ['Doctor', 'Any tightness at all while walking from the lab to here'], // u11
  ['Patient', 'Only a little when I walked fast from the parking area, it went away in a minute'], // u12
  ['Doctor', 'Did you take the aspirin this morning?'], // u13
  ['Patient', 'Yes! After breakfast, as you said, no stomach upset'], // u14
  ['Doctor', 'Good. Any black stools or bleeding gums since starting it?'], // u15
  ['Patient', 'No, nothing like that'], // u16
  ['Patient', 'Doctor, Should he stop going to the office he climbs those stairs every day'], // u17
  ['Doctor', 'He can go to work'], // u18
  ['Doctor', 'But please use the lift for now, and no rushing on the stairs until the stress test'], // u19
  ['Doctor', 'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82'], // u20
  ['Doctor', 'Because the sugars are high, I am increasing Metformin to 1000mg twice daily'], // u21
  ['Doctor', 'For the blood pressure, I am starting amlodipine 5mg once daily'], // u22
  ['Patient', 'Will the amlodipine make me dizzy?'], // u23
  ['Doctor', 'Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic'], // u24
  ['Doctor', 'Continue the aspirin and the atorvastatin as before'], // u25
  ['Doctor', 'I am also referring you for a treadmill stress test next week to check the heart properly'], // u26
  ['Doctor', 'Please cut down on sweets and rice and walk 30 minutes daily on flat ground, not stairs'], // u27
  ['Patient', 'Doctor, can I still eat fruits?'], // u28
  ['Patient', 'My wife says mangoes are bad for sugar'], // u29
  ['Doctor', 'Small portions of fruit are fine, one serving at a time. Mangos are very sweet, so keep them occasional'], // u30
  [
    'Doctor',
    'Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night',
  ], // u31
  ['Patient', 'metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്. Aspirin after breakfast, at atorvastatin at night'], // u32
  ['Patient', 'correct'], // u33
  ['Doctor', 'Exactly right'], // u34
  ['Doctor', 'I will write it down for you as well'], // u35
  ['Doctor', 'If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues'], // u36
  ['Patient', 'Okay, and the stress test. Do I need to stop any tablets before it?'], // u37
  ['Doctor', 'The cardiology team will tell you, usually you continue everything'], // u38
  ['Doctor', 'Bring this report with you'], // u39
  ['Patient', 'ഓക്കേ ഡോക്ടർ, when should I come back?'], // u40
  ['Doctor', 'Review in 4 weeks with a fasting sugar'], // u41
  ['Doctor', 'Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest'], // u42
  ['Patient', 'Thank you very much, Dr'], // u43
];

/** The flush's grounding up to `lastSegmentId` utt-`last` (inclusive), with the declared speakers. */
const grounding = (rows: ReadonlyArray<readonly [string, string]>, last: number, extra: Partial<TurnGrounding> = {}): TurnGrounding => ({
  transcript: rows
    .slice(0, last + 1)
    .map(([, text]) => text)
    .join(' '),
  utterances: rows.slice(0, last + 1).map(([speaker, text]) => ({ speaker, text })),
  ...extra,
});

// -- encounter 1 (`arcaai-bren-soap-new-visit`) ---------------------------------------------------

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
const e1Note = (bodies: Partial<Record<E1Key, string>>) => E1_SECTIONS.map((s) => ({ title: s.title, content: bodies[s.key] ?? '' }));
const e1Body = (sections: { title: string; content?: string }[], key: E1Key) => sections[E1_SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const e1Turn = (sections: Partial<Record<E1Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

const E1_TIRED = 'Patient reports being a bit tired.';
const E1_TIGHTNESS =
  '- Tightness in the chest for the last two days, occurring when climbing stairs to the office on the second floor. The tightness lasts about five minutes and goes away when sitting down; it does not radiate to the arm or jaw. Associated symptoms include occasional shortness of breath with the tightness.';
const E1_RECORD =
  'Earlier record (2026-06-20): Type 2 diabetes, was on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started. Occasional palpitations reported previously.';

/** The note after the 207.0 s snapshot — what the 224.3 s flush (utt-43) folded onto. */
const E1_BEFORE_224: Partial<Record<E1Key, string>> = {
  patient_demographics: 'Name: Not stated',
  risk_factors_exposures: '- Tobacco/alcohol use: Patient stopped smoking five years ago. Drinks only occasionally at weddings.',
  personal_reproductive_history: 'Menstrual history: Not discussed.',
  family_history: '- Family history of heart disease: Patient denied family history of heart disease. Mother had diabetes.',
  presenting_complaints: `${E1_TIRED}\n\n${E1_TIGHTNESS}`,
  history_of_illness: 'The patient sometimes gets breathless at night.',
  past_medical_surgical_history: E1_RECORD,
  treatment_history: 'Patient is taking metformin five hundred milligrams twice a day for diabetes and Atorvastatin ten milligrams at night.',
  medications_allergies: '- Drug/contrast allergies: Penicillin with a rash.',
  physical_examination: 'Vitals (HR 88 bpm). BP 152/94 mmHg.\n\nHeart sounds are normal, no murmur. The chest is clear on both sides.',
  diagnosis:
    'Tightness on exertion could be angina, which means the heart is not getting enough blood when it works harder. It could also be something less serious.',
  plan_of_care: 'The plan was to rule out the heart condition first.',
};

describe('(a) encounter 1: the safety net the doctor said reaches the live plan', () => {
  const turn = e1Turn({
    investigations:
      'ECG and a troponin blood test were ordered today, along with an HbA1c for the diabetes. Aspirin 75mg once daily after food was started.',
    plan_of_care: 'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food.',
  });

  it('the 224.3 s flush (utt-43): the emergency instruction is in the plan, once', () => {
    const applied = applyTurn(e1Note(E1_BEFORE_224), turn, e1Compiled, grounding(E1_R17, 43));
    const plan = e1Body(applied.sections, 'plan_of_care');
    expect(plan).toContain('Ordering an ECG and a troponin blood test today');
    expect(plan).toMatch(/go straight to the emergency department/);
    expect(plan).toMatch(/15 minutes/);
    expect(plan).toMatch(/do not wait/i);
    expect(plan.match(/emergency department/g)).toHaveLength(1);
    // Note voice: the doctor's "you" is the patient.
    expect(plan).not.toMatch(/\byou\b/i);
  });

  it('a plan that already carries the safety net is not given it again', () => {
    const applied = applyTurn(
      e1Note({ ...E1_BEFORE_224, plan_of_care: 'Advised to go straight to the emergency department if the chest pain comes at rest.' }),
      turn,
      e1Compiled,
      grounding(E1_R17, 43),
    );
    expect(e1Body(applied.sections, 'plan_of_care').match(/emergency department/g)).toHaveLength(1);
  });

  it('the patient’s own "I will go to the emergency department" is no safety net of the doctor’s', () => {
    const rows = E1_R17.map(([speaker, text], index) => (index === 42 ? (['Doctor', 'Okay.'] as const) : ([speaker, text] as const)));
    const applied = applyTurn(e1Note(E1_BEFORE_224), turn, e1Compiled, grounding(rows, 43));
    expect(e1Body(applied.sections, 'plan_of_care')).not.toMatch(/emergency/);
  });
});

describe('(b) encounter 1: a consent no line of the consultation states is not written', () => {
  /** The note after the 95.0 s snapshot — what the 110.3 s flush (utt-24) folded onto. */
  const BEFORE_110: Partial<Record<E1Key, string>> = {
    patient_demographics: 'Name: Not stated',
    risk_factors_exposures: 'Tobacco/alcohol use: Not discussed.',
    personal_reproductive_history: 'Menstrual history: Not discussed.',
    presenting_complaints: `${E1_TIRED}\n\n${E1_TIGHTNESS}`,
    past_medical_surgical_history: E1_RECORD,
    physical_examination: 'Vitals (HR 88 bpm). BP 152/94 mmHg.',
  };
  const turn = e1Turn({
    treatment_history: 'Patient is taking metformin five hundred milligrams twice a day for diabetes and Atorvastatin ten milligrams at night.',
    medications_allergies: '- Drug/contrast allergies: Penicillin with a rash.',
    patient_education_consent: 'Consent obtained for discussion of allergies.',
  });

  it('the 110.3 s flush: "Consent obtained for discussion of allergies." goes; the allergy stays', () => {
    const applied = applyTurn(e1Note(BEFORE_110), turn, e1Compiled, grounding(E1_R17, 24));
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('');
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('- Drug/contrast allergies: Penicillin with a rash.');
  });

  it('a consent the doctor did ask for stays', () => {
    const rows = [
      ...E1_R17.slice(0, 25),
      ['Doctor', 'Do I have your consent to discuss your allergies with the pharmacist?'] as const,
      ['Patient', 'Yes'] as const,
    ];
    const applied = applyTurn(e1Note(BEFORE_110), turn, e1Compiled, grounding(rows, rows.length - 1));
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('Consent obtained for discussion of allergies.');
  });
});

describe('(c) encounter 1: a question the doctor asked is not the family history', () => {
  // The r15 rule (lane V (a)) then writes the encounter's own denial in its place.
  it('the 141.4 s flush (utt-29): "Asked about parents or brothers having heart attacks." goes; the denial stands', () => {
    const applied = applyTurn(
      e1Note({ presenting_complaints: `${E1_TIRED}\n\n${E1_TIGHTNESS}` }),
      e1Turn({
        risk_factors_exposures: '- Tobacco/alcohol use: Patient stopped smoking five years ago. Drinks only occasionally at weddings.',
        family_history: '- Family history of heart disease: Asked about parents or brothers having heart attacks.',
      }),
      e1Compiled,
      grounding(E1_R17, 29),
    );
    expect(e1Body(applied.sections, 'family_history')).not.toMatch(/asked/i);
    expect(e1Body(applied.sections, 'family_history')).toMatch(/^No family history of heart disease\.?$/i);
    expect(e1Body(applied.sections, 'risk_factors_exposures')).toContain('stopped smoking five years ago');
  });

  it('the answer the patient gave stays', () => {
    const applied = applyTurn(
      e1Note({}),
      e1Turn({ family_history: '- Family history of heart disease: Patient denied family history of heart disease. Mother had diabetes.' }),
      e1Compiled,
      grounding(E1_R17, 33),
    );
    expect(e1Body(applied.sections, 'family_history')).toBe(
      '- Family history of heart disease: Patient denied family history of heart disease. Mother had diabetes.',
    );
  });

  it('a question with its answer in the same sentence stays', () => {
    const text = 'Asked about chest pain at rest, which the patient denied.';
    const applied = applyTurn(e1Note({}), e1Turn({ history_of_illness: text }), e1Compiled, grounding(E1_R17, 16));
    expect(e1Body(applied.sections, 'history_of_illness')).toBe(text);
  });
});

describe('(d) encounter 1: the illness does not repeat the complaint', () => {
  it('the 82.7 s flush (utt-19): "Patient reports feeling a bit tired." is not written beside "… being a bit tired."', () => {
    const applied = applyTurn(
      e1Note({ presenting_complaints: E1_TIRED }),
      e1Turn({ presenting_complaints: E1_TIGHTNESS, history_of_illness: 'Patient reports feeling a bit tired.' }),
      e1Compiled,
      grounding(E1_R17, 19),
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('');
    expect(e1Body(applied.sections, 'presenting_complaints')).toBe(`${E1_TIRED}\n\n${E1_TIGHTNESS}`);
  });

  it('what the illness adds stays', () => {
    const applied = applyTurn(
      e1Note({ presenting_complaints: E1_TIRED }),
      e1Turn({ history_of_illness: 'The patient sometimes gets breathless at night.' }),
      e1Compiled,
      grounding(E1_R17, 33),
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('The patient sometimes gets breathless at night.');
  });
});

// -- encounter 2 (`arcaai-bren-soap-revisit`) -----------------------------------------------------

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
  { key: 'prepared_by_signatories', title: 'Prepared By & Signatories' },
] as const;
type E2Key = (typeof E2_SECTIONS)[number]['key'];
const e2Compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: E2_SECTIONS.map((section) => ({ ...section, instruction: `- ${section.title}`, form: 'PROSE' })),
} as never);
const e2Note = (bodies: Partial<Record<E2Key, string>>) => E2_SECTIONS.map((s) => ({ title: s.title, content: bodies[s.key] ?? '' }));
const e2Body = (sections: { title: string; content?: string }[], key: E2Key) => sections[E2_SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const e2Turn = (sections: Partial<Record<E2Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;
/** Every plan-kind section of the note: what the plan of this visit says. */
const e2PlanText = (sections: { title: string; content?: string }[]) =>
  (['plan_of_care_current', 'follow_up_monitoring_strategy'] as const).map((key) => e2Body(sections, key)).join('\n');

/** The same-day earlier visit block encounter 2's prompt carried (encounter 1's note, in brief). */
const PREQUEL =
  'Encounter 1 (new visit): Tightness in the chest for the last two days when climbing stairs; lasts about five minutes. ' +
  'Metformin 500 mg twice a day for diabetes and Atorvastatin 10 mg at night. Aspirin 75mg once daily after food started. ' +
  'Plan: ECG, troponin and HbA1c ordered today.';

/** The note after the 115.5 s snapshot — what the 164.7 s flush (utt-30) folded onto. */
const E2_BEFORE_164: Partial<Record<E2Key, string>> = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '7 minutes',
  presenting_complaints_updates:
    'The patient reported that the chest tightness was a little better since this morning. There has been no tightness at all while walking from the lab to here, only a little when walking fast from the parking area, which went away in a minute.',
  clinical_examination_updates: 'BP 146/90 mmHg, HR 82 bpm. Local Exam: Not discussed',
  investigations_compared: 'The patient confirmed that the tests ordered at the earlier visit were done and took some time at the lab.',
  treatment_history_response:
    'The patient confirmed taking Aspirin 75mg after breakfast this morning without any stomach upset. The patient reported no black stools or bleeding gums since starting it.',
  new_findings_complications:
    'The ECG was normal with no signs of a heart attack. The troponin level was 12, which is normal. The HbA1c was 9.2%, indicating that the diabetes is not well controlled due to recent carelessness with sweets.',
  plan_of_care_current: 'No plan was made today',
};
const WIFE_AS_PATIENT = 'The patient reported that he should stop going to the office if he climbs those stairs every day and use the lift for now.';
const STAIRS_ADVICE = 'He was advised not to rush on the stairs until the stress test.';
const turn164 = e2Turn({
  plan_of_care_current: `${WIFE_AS_PATIENT} ${STAIRS_ADVICE}`,
  follow_up_monitoring_strategy:
    'The nurse checked the blood pressure again, which is 146/90 mmHg. Because the sugars are high, Metformin was increased to 1000mg twice daily.',
  patient_education_consent: 'The patient was advised that he should use the lift for now and avoid rushing on the stairs until the stress test.',
});

describe('(e) encounter 2: the orders, advice, follow-up and safety net the doctor stated reach the live plan', () => {
  it('the 164.7 s flush (utt-30): amlodipine, the stress test referral and the diet advice are in the plan', () => {
    const applied = applyTurn(e2Note(E2_BEFORE_164), turn164, e2Compiled, grounding(E2_R17, 30, { sameDayPrequel: PREQUEL }));
    const plan = e2PlanText(applied.sections);
    expect(plan).toMatch(/[Aa]mlodipine 5mg once daily/);
    expect(plan).toMatch(/treadmill stress test next week/);
    expect(plan).toMatch(/cut down on sweets and rice/);
    expect(plan).toMatch(/walk 30 minutes daily on flat ground/);
    expect(plan).toMatch(/Metformin (?:was increased to|to) 1000mg twice daily/);
    expect(plan.match(/[Aa]mlodipine/g)).toHaveLength(1);
    expect(plan.match(/treadmill/g)).toHaveLength(1);
  });

  /** The note after the 179.2 s snapshot — what the 223.2 s flush (utt-43) folded onto. */
  const BEFORE_223 = (plan: string): Partial<Record<E2Key, string>> => ({
    ...E2_BEFORE_164,
    plan_of_care_current: plan,
    follow_up_monitoring_strategy:
      'The nurse checked the blood pressure again, which is 146/90 mmHg. Because the sugars are high, Metformin was increased to 1000mg twice daily.',
    patient_education_consent: 'The patient was advised that he should use the lift for now and avoid rushing on the stairs until the stress test.',
  });
  const turn223 = e2Turn({
    review_of_previous_plan_adherence:
      'The patient confirmed taking Aspirin 75mg after breakfast this morning without any stomach upset. The patient reported no black stools or bleeding gums since starting it.',
    patient_education_consent: 'Mangos are very sweet, so keep them occasional',
  });

  it('the 223.2 s flush (utt-43) wrote no plan: the review in four weeks and the safety net still reach it', () => {
    const applied = applyTurn(e2Note(BEFORE_223(STAIRS_ADVICE)), turn223, e2Compiled, grounding(E2_R17, 43, { sameDayPrequel: PREQUEL }));
    const plan = e2PlanText(applied.sections);
    expect(plan).toMatch(/Review in 4 weeks with a fasting sugar/);
    expect(plan).toMatch(/go to the emergency department if it comes at rest/);
    expect(plan.match(/emergency department/g)).toHaveLength(1);
  });

  it('what the plan already states is not written again', () => {
    const stated =
      'He was advised not to rush on the stairs until the stress test. Increasing Metformin to 1000mg twice daily. Starting amlodipine 5mg once daily. ' +
      'Referring the patient for a treadmill stress test next week. Advised to cut down on sweets and rice and walk 30 minutes daily on flat ground, not stairs. ' +
      'Review in 4 weeks with a fasting sugar. Advised to come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest.';
    const applied = applyTurn(e2Note(BEFORE_223(stated)), turn223, e2Compiled, grounding(E2_R17, 43, { sameDayPrequel: PREQUEL }));
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(stated);
  });

  // TASK-1092 w3c (N8): a quiet turn no longer stands down — the orders are restated (see
  // `turn-contract.e2e-r18.task1092-w3c.test.ts`) — but it stays quiet when the plan states everything.
  it('a quiet turn over a plan that states everything stays quiet', () => {
    const stated =
      'He was advised not to rush on the stairs until the stress test. Increasing Metformin to 1000mg twice daily. Starting amlodipine 5mg once daily. ' +
      'Referring the patient for a treadmill stress test next week. Advised to cut down on sweets and rice and walk 30 minutes daily on flat ground, not stairs. ' +
      'Review in 4 weeks with a fasting sugar. Advised to come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest.';
    const applied = applyTurn(e2Note(BEFORE_223(stated)), {}, e2Compiled, grounding(E2_R17, 43, { sameDayPrequel: PREQUEL }));
    expect(applied.writes).toHaveLength(0);
  });
});

describe('(f) encounter 2: a dose this visit changed to is not one the patient was already taking', () => {
  const BEFORE_250: Partial<Record<E2Key, string>> = {
    ...E2_BEFORE_164,
    treatment_history_response:
      'The patient confirmed taking Aspirin 75mg after breakfast this morning without any stomach upset. The patient reported no black stools or bleeding gums since starting it.',
  };

  it('the 250.2 s flush (utt-43): "The patient confirmed taking Metformin 1000mg twice daily in the morning." is not written', () => {
    const applied = applyTurn(
      e2Note(BEFORE_250),
      e2Turn({ treatment_history_response: 'The patient confirmed taking Metformin 1000mg twice daily in the morning.' }),
      e2Compiled,
      grounding(E2_R17, 43, { sameDayPrequel: PREQUEL }),
    );
    expect(e2Body(applied.sections, 'treatment_history_response')).not.toMatch(/Metformin 1000mg/);
  });

  it('the dose the patient really takes, which this visit kept, stays', () => {
    const text = 'The patient confirmed taking Aspirin 75mg after breakfast this morning.';
    const applied = applyTurn(
      e2Note({ ...BEFORE_250, treatment_history_response: '' }),
      e2Turn({ treatment_history_response: text }),
      e2Compiled,
      grounding(E2_R17, 43, { sameDayPrequel: PREQUEL }),
    );
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe(text);
  });
});

describe('(g) encounter 2: a companion’s question is not the patient’s report', () => {
  it('the 164.7 s flush: the wife’s "Should he stop going to the office" leaves the plan; the advice stays', () => {
    const applied = applyTurn(e2Note(E2_BEFORE_164), turn164, e2Compiled, grounding(E2_R17, 30, { sameDayPrequel: PREQUEL }));
    const plan = e2Body(applied.sections, 'plan_of_care_current');
    expect(plan).not.toMatch(/stop going to the office/);
    expect(plan).toContain(STAIRS_ADVICE);
  });

  it('what the patient did report stays', () => {
    const text = 'The patient reported only a little tightness when walking fast from the parking area.';
    const applied = applyTurn(
      e2Note({}),
      e2Turn({ presenting_complaints_updates: text }),
      e2Compiled,
      grounding(E2_R17, 13, { sameDayPrequel: PREQUEL }),
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe(text);
  });
});

// -- the degrade path -----------------------------------------------------------------------------

describe('the whole-document degrade drops the template’s guidance like a turn does', () => {
  const compiled = compileDocumentTemplate({
    title: 'Breast & Endocrine Consultation Note',
    sections: [
      {
        key: 'personal_reproductive_history',
        title: 'Personal & Reproductive History',
        instruction:
          "- SOURCE: today's transcript only. Omit any sub-item not elicited today; record only the individual data points that were actually given.\n" +
          '- Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT)\n' +
          '- Obstetric history (G-P-L-A, deliveries, age at last childbirth)\n' +
          '- Lactation history (duration, difficulties)\n' +
          '- Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it. Never assume menopausal status from age.',
        form: 'BULLETS',
      },
      {
        key: 'presenting_complaints',
        title: 'Presenting Complaints',
        instruction:
          "- SOURCE: today's transcript only.\n" +
          '- Chief complaint(s) with onset, duration, progression, associated positives/negatives\n' +
          '- Record each attribute only where it was stated; a negative only where it was explicitly denied.',
        form: 'BULLETS',
      },
    ],
  } as never);
  const ECHO =
    'Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT); Obstetric history (G-P-L-A, deliveries, age at last childbirth); Lactation history (duration, difficulties); Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it.';

  it('an echoed guidance block is not written; the clinical sentence beside it is', () => {
    const applied = wholeDocumentAsTurn(
      [
        { title: 'Personal & Reproductive History', content: `Menarche at age 12. ${ECHO}` },
        { title: 'Presenting Complaints', content: 'Chief complaint(s) with onset, duration, progression, associated positives/negatives' },
      ],
      compiled,
      grounding(E1_R17, 46),
    );
    const byKey = new Map(applied.writes.map((write) => [write.sectionKey, write.content]));
    expect(byKey.get('personal_reproductive_history')).toBe('Menarche at age 12.');
    expect(byKey.has('presenting_complaints')).toBe(false);
  });

  it('without grounding the echo still goes', () => {
    const applied = wholeDocumentAsTurn([{ title: 'Personal & Reproductive History', content: ECHO }], compiled);
    expect(applied.writes).toHaveLength(0);
  });
});
