/**
 * TASK-1092 wave-3 lane C — e2e round 18 (run 01a16183-30fc-7187-b802-841b7757fd0b). The utterances are the
 * `transcript.segment` finals (with their `metadata.speaker_label`) of `.e2e-tools/t1079/r14/out/e1-R18AA.jsonl`
 * (encounter 1) and `e2-R18AB.jsonl` (encounter 2); the prior notes are those runs' `summary.snapshot` sections.
 *
 *  - N8: encounter 2's live note froze after utt-18 — the model wrote nothing for 28 flushes, and the
 *    stated-orders rule returned early on a quiet turn, so no order, advice, follow-up or safety net was
 *    ever restated.
 *  - F9 (encounter 1): the safety net cut mid-sentence, an invented "The nurse suggested …", and
 *    "Current medications: None stated." beside a Treatment History that lists them.
 *  - X8 lives in the harness recorded-facts tests.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const E1_R18: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Good Morning'], // u0
  ['Doctor', 'Please have a seat. How are you today?'], // u1
  ['Patient', 'Good Morning, Dr.! I am okay, a bit tired. The traffic was terrible this morning.'], // u2
  ['Doctor', 'It always is at this hour. So, what brings you in today?'], // u3
  ['Patient', 'For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor'], // u4
  ['Doctor', 'How long does the tightness last, and does it go anywhere, to your arm or jaw?'], // u5
  [
    'Patient',
    'It lasts maybe five minutes and goes away when I sit down. It does not go to my arm. Sometimes I feel a little shot of breath with it',
  ], // u6
  ['Doctor', 'Any sweating, palpitations, or fainting with these episodes'], // u7
  ['Patient', 'No sweating and no fainting, palpitations, no'], // u8
  ['Doctor', 'Have you had any chest pain at rest?'], // u9
  ['Doctor', 'or at night while sleeping'], // u10
  ['Patient', 'No, only when I walk fast or climb'], // u11
  ['Doctor', 'Okay, do you have any allergies to medicines?'], // u12
  ['Patient', 'Yes, Penicillin, I get a rash all over my body'], // u13
  ['Doctor', 'Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?'], // u14
  ['Patient', 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night'], // u15
  ['Doctor', 'Sorry, did you say at a vastet in 20?'], // u16
  ['Patient', 'No, Dr. Tenൻ മില്ലഗ്രാം, Only Tenൻ'], // u17
  ['Doctor', 'Fine'], // u18
  ['Doctor', 'at a vastet in 10 milligrams at night'], // u19
  ['Doctor', 'Do you smoke or drink alcohol?'], // u20
  ['Patient', 'I stopped smoking five years ago. I drink only occasionally at weddings'], // u21
  ['Doctor', 'Is there any family history of heart disease?'], // u22
  ['Doctor', 'Like your parents or brothers having heart attacks?'], // u23
  ['Patient', 'No, no family history of heart disease. My mother had diabetes'], // u24
  ['Patient', 'Doctor, he also gets breathless at night sometimes'], // u25
  ['Patient', 'I have no sisters'], // u26
  ['Doctor', 'Thank you. That is helpful. Do you need extra pillows to sleep?'], // u27
  ['Patient', 'No, one pillow is enough'], // u28
  ['Patient', 'The breathlessness at night is rare'], // u29
  ['Doctor', 'Now let me examine you'], // u30
  ['Doctor', 'the nurse measured your blood pressure at 152/94, and your pulse is 88'], // u31
  ['Doctor', 'Your heart sounds are normal, no murmur. The chest is clear on both sides'], // u32
  ['Doctor', 'There is no swelling in your legs'], // u33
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

const E2_R18: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Welcome back'], // u0
  ['Doctor', 'Please sit down. Did the tests go smoothly?'], // u1
  ['Patient', 'Yes, Dr., It took some time at the lab, but it is done.'], // u2
  ['Doctor', 'Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal.'], // u3
  ['Patient', 'That is a relief.'], // u4
  ['Doctor', 'Your HbA1c is 9.2%. So your diabetes is not well controlled'], // u5
  ['Patient', 'I have not been careful with sweets recently, I must admit.'], // u6
  ['Doctor', 'I understand. How is the chest tightness since this morning?'], // u7
  ['Patient', 'A little better. I have not climbed stairs since then'], // u8
  ['Doctor', 'Any tightness at all while walking from the lab to here'], // u9
  ['Patient', 'Only a little when I walked fast from the parking area, it went away in a minute.'], // u10
  ['Doctor', 'Did you take the aspirin this morning?'], // u11
  ['Patient', 'Yes! After break fast, as you said, no stomach upset.'], // u12
  ['Doctor', 'Good. Any black stools or bleeding gums since starting it?'], // u13
  ['Patient', 'No, nothing like that.'], // u14
  ['Patient', 'Doctor, should he stop going to the office? he climbs those stairs every day?'], // u15
  ['Doctor', 'He can go to work.'], // u16
  ['Doctor', 'But please use the lift for now, and no rushing on the stairs until the stress test'], // u17
  ['Doctor', 'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82'], // u18
  ['Doctor', 'Because the sugars are high, I am increasing Metformin to 1000mg twice daily'], // u19
  ['Doctor', 'For the blood pressure, I am starting amlodipine 5mg once daily'], // u20
  ['Patient', 'Will the amlodipine make me dizzy?'], // u21
  ['Doctor', 'Some people get mild ankle swelling or dizziness at first if it is bad'], // u22
  ['Doctor', 'Call the clinic'], // u23
  ['Doctor', 'Continue the aspirin and the atorvastatin as before'], // u24
  ['Doctor', 'I am also referring you for a treadmill stress test next week to check the heart properly'], // u25
  ['Doctor', 'Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs'], // u26
  ['Patient', 'Doctor, Can I still eat fruits?'], // u27
  ['Patient', 'My wife says mangoes are bad for sugar'], // u28
  ['Doctor', 'Small portions of fruit are fine, one serving at a time, mangos are very sweet'], // u29
  ['Doctor', 'So keep them occasional'], // u30
  ['Doctor', 'Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning'], // u31
  ['Doctor', 'Aspirin 75mg after breakfast'], // u32
  ['Doctor', 'at a vastet in 10 milligrams at night'], // u33
  ['Patient', 'metformin വ തൗസണ്ട് ക്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്. Aspirin after breakfast, at atorvastatin at night'], // u34
  ['Patient', 'correct'], // u35
  ['Doctor', 'Exactly right'], // u36
  ['Doctor', 'I will write it down for you as well'], // u37
  ['Doctor', 'If you get diarrhea or stomach pain with the higher Metformin dose'], // u38
  ['Doctor', 'Take it in the middle of the meal, and tell us if it continues'], // u39
  ['Patient', 'ഓക്കേ, ആൻഡ് സ്ട്രെസ്സ് ടെസ്റ്റ്'], // u40
  ['Patient', 'Do I need to stop any tablets before it?'], // u41
  ['Doctor', 'The cardiology team will tell you, usually you continue everything. Bring this report with you'], // u42
  ['Patient', 'ഓക്കേ ഡോക്ടർ, when should I come back?'], // u43
  ['Doctor', 'Review in 4 weeks with a fasting sugar'], // u44
  ['Doctor', 'Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest'], // u45
  ['Patient', 'Thank you very much, Dr'], // u46
];

/** The flush's grounding up to utt-`last` (inclusive), with the declared speakers. */
const grounding = (rows: ReadonlyArray<readonly [string, string]>, last: number, extra: Partial<TurnGrounding> = {}): TurnGrounding => ({
  transcript: rows
    .slice(0, last + 1)
    .map(([, text]) => text)
    .join(' '),
  utterances: rows.slice(0, last + 1).map(([speaker, text]) => ({ speaker, text })),
  ...extra,
});

// -- encounter 2 (`arcaai-bren-soap-revisit`) ---------------------------------------------------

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

/** The note the 720.2 s snapshot left — it never changed again: every later flush wrote nothing. */
const E2_FROZEN: Partial<Record<E2Key, string>> = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '5 minutes',
  review_of_previous_plan_adherence:
    'The plan to order an ECG and a troponin blood test today, and an HbA1c for diabetes was discussed. Aspirin 75mg once daily after food was also discussed.',
  presenting_complaints_updates: 'The patient confirmed that the tests went smoothly at the lab.',
  clinical_examination_updates: 'BP 146/90 mmHg, HR 82 bpm.',
  investigations_compared: 'The ECG and troponin blood test results were discussed. The HbA1c result was discussed.',
  treatment_history_response: 'No change in adherence or tolerance reported regarding the previous plan.',
  new_findings_complications: 'The ECG was normal, and there were no signs of a heart attack. The troponin was 12, which is normal.',
  plan_of_care_current:
    'Doctor advised the patient that he should not stop going to the office as he climbs those stairs every day and can go to work.',
};

describe('N8 encounter 2: a quiet turn still restates what the doctor ordered', () => {
  const quiet: ParsedTurn = {};

  it('the model wrote nothing at utt-46: the orders, advice, follow-up and safety net reach the plan', () => {
    const applied = applyTurn(e2Note(E2_FROZEN), quiet, e2Compiled, grounding(E2_R18, 46));
    const plan = [e2Body(applied.sections, 'plan_of_care_current'), e2Body(applied.sections, 'follow_up_monitoring_strategy')].join('\n');
    expect(plan).toMatch(/Metformin to 1000\s?mg twice daily/);
    expect(plan).toMatch(/amlodipine 5\s?mg once daily/i);
    expect(plan).toMatch(/treadmill stress test/);
    expect(plan).toMatch(/Review in 4 weeks/);
    expect(plan).toMatch(/emergency department/);
    expect(applied.writes.length).toBeGreaterThan(0);
  });

  it('a quiet turn with nothing new to restate writes nothing (never an empty turn)', () => {
    const first = applyTurn(e2Note(E2_FROZEN), quiet, e2Compiled, grounding(E2_R18, 46));
    const again = applyTurn(first.sections, quiet, e2Compiled, grounding(E2_R18, 46));
    expect(again.writes).toHaveLength(0);
  });

  it('a quiet turn before the doctor has ordered anything writes nothing', () => {
    const applied = applyTurn(e2Note(E2_FROZEN), quiet, e2Compiled, grounding(E2_R18, 12));
    expect(applied.writes).toHaveLength(0);
  });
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

/** The note after the 231.4 s snapshot (lastSegmentId utt-42) — what the 244.5 s flush (utt-46) folded onto. */
const E1_BEFORE_244: Partial<Record<E1Key, string>> = {
  patient_demographics: 'Name: Not stated',
  risk_factors_exposures: 'BMI: Not stated\n\n- Tobacco use: Stopped smoking five years ago.',
  personal_reproductive_history: 'Menstrual history: Not discussed\n\nMother had diabetes',
  family_history: 'No family history of heart disease reported. Mother had diabetes.',
  presenting_complaints:
    'Tightness in the chest for the last two days. It occurs when climbing stairs to the office on the second floor. The tightness lasts about five minutes and goes away when sitting down.',
  history_of_illness: 'Tightness in the chest for the last two days, occurring with exertion like climbing stairs to the second floor office.',
  past_medical_surgical_history:
    'Earlier record (2026-06-20): Type 2 diabetes, was on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started.',
  treatment_history: 'Current medications: Metformin five hundred milligrams twice a day for diabetes and Atorvastatin ten milligrams at night.',
  medications_allergies: 'Current medications: None stated.\n\nAllergies: Penicillin with a rash.',
  physical_examination: 'BP 152/94 mmHg, HR 88 bpm.\n\nHeart sounds are normal, no murmur. The chest is clear on both sides.',
  investigations: 'Imaging: Not discussed',
  diagnosis:
    'The nurse suggested that the tightness on exertion could be angina, meaning the heart is not getting enough blood when it works harder. It was noted that it could also be something less serious, and ruling out a heart attack was necessary.',
  plan_of_care:
    'Surgical/Procedural: Not discussed\n\nOrdering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food.',
};
const SAFETY_NET_FUSED = 'It is safe with Metformin and Atorvastatin. Take it after breakfast Very important if the chest pain comes at rest.';
const noSpeakers = (last: number): TurnGrounding => ({
  transcript: E1_R18.slice(0, last + 1)
    .map(([, text]) => text)
    .join(' '),
});

describe('F9 (a) encounter 1: a safety-net sentence stays whole across the utterance join', () => {
  const planText = (sections: { title: string; content?: string }[]) => e1Body(sections, 'plan_of_care');

  for (const [label, ground] of [
    ['with speaker labels', grounding(E1_R18, 46)],
    ['without speaker labels', noSpeakers(46)],
  ] as const) {
    it(`the 244.5 s flush (${label}): the emergency department clause is in the plan, never cut off`, () => {
      const applied = applyTurn(e1Note(E1_BEFORE_244), e1Turn({ patient_education_consent: SAFETY_NET_FUSED }), e1Compiled, ground);
      expect(planText(applied.sections)).toMatch(/very important if the chest pain comes at rest.*go straight to the emergency department/i);
      expect(
        applied.sections
          .map((s) => s.content ?? '')
          .join('\n')
          .match(/emergency department/g),
      ).toHaveLength(1);
    });

    it(`the 244.5 s flush (${label}): the join "Take it after breakfast Very important …" is not written as one sentence`, () => {
      const applied = applyTurn(e1Note(E1_BEFORE_244), e1Turn({ patient_education_consent: SAFETY_NET_FUSED }), e1Compiled, ground);
      const everything = applied.sections.map((s) => s.content ?? '').join('\n');
      expect(everything).not.toMatch(/breakfast Very important/);
      expect(e1Body(applied.sections, 'patient_education_consent')).toMatch(/Take it after breakfast\./);
    });
  }

  it('a safety-net lead the transcript never completes is left as written', () => {
    const applied = applyTurn(
      e1Note(E1_BEFORE_244),
      e1Turn({ patient_education_consent: 'Return if the pain gets worse.' }),
      e1Compiled,
      noSpeakers(30),
    );
    expect(e1Body(applied.sections, 'patient_education_consent') + planText(applied.sections)).toMatch(/Return if the pain gets worse\./);
  });
});

describe('F9 (b) encounter 1: no speech is attributed to someone who did not say it', () => {
  const NURSE =
    'The nurse suggested that the tightness on exertion could be angina, meaning the heart is not getting enough blood when it works harder.';
  const before = { ...E1_BEFORE_244, diagnosis: '' };

  for (const [label, ground] of [
    ['with speaker labels', grounding(E1_R18, 34)],
    ['without speaker labels', noSpeakers(34)],
  ] as const) {
    it(`the 195.9 s flush (${label}): "The nurse suggested … angina" is not written (only the doctor said it)`, () => {
      const applied = applyTurn(e1Note(before), e1Turn({ diagnosis: NURSE }), e1Compiled, ground);
      expect(e1Body(applied.sections, 'diagnosis')).not.toMatch(/nurse suggested/i);
    });
  }

  it('"The nurse advised to rule out the heart first" is not written either', () => {
    const applied = applyTurn(
      e1Note(before),
      e1Turn({
        plan_of_care:
          'The nurse advised to rule out the heart first to determine if the tightness on exertion could be angina or something less serious.',
      }),
      e1Compiled,
      grounding(E1_R18, 34),
    );
    expect(e1Body(applied.sections, 'plan_of_care')).not.toMatch(/nurse advised/i);
  });

  it('a speaker who said it keeps the attribution: "The doctor suggested …" over the doctor’s own line', () => {
    const text = 'The doctor suggested that the tightness on exertion could be angina.';
    const applied = applyTurn(e1Note(before), e1Turn({ diagnosis: text }), e1Compiled, grounding(E1_R18, 34));
    expect(e1Body(applied.sections, 'diagnosis')).toBe(text);
  });

  it('the nurse, when the nurse really spoke (a labelled Nurse line), keeps the attribution', () => {
    const rows: ReadonlyArray<readonly [string, string]> = [...E1_R18.slice(0, 31), ['Nurse', 'The ECG machine is ready, doctor']];
    const text = 'The nurse said that the ECG machine is ready.';
    const applied = applyTurn(e1Note(before), e1Turn({ plan_of_care: text }), e1Compiled, grounding(rows, rows.length - 1));
    expect(e1Body(applied.sections, 'plan_of_care')).toContain(text);
  });
});

describe('F9 (c) encounter 1: "None stated" is not written beside the medicines another section lists', () => {
  it('a stored "Current medications: None stated." goes once Treatment History lists them', () => {
    const applied = applyTurn(e1Note(E1_BEFORE_244), {}, e1Compiled, grounding(E1_R18, 46));
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Allergies: Penicillin with a rash.');
    expect(applied.writes.some((w) => w.sectionKey === 'medications_allergies' && w.mode === 'replace')).toBe(true);
  });

  it('a new "Current medications: None stated." is not added beside them', () => {
    const applied = applyTurn(
      e1Note({ ...E1_BEFORE_244, medications_allergies: 'Allergies: Penicillin with a rash.' }),
      e1Turn({ medications_allergies: 'Current medications: None stated.' }),
      e1Compiled,
      grounding(E1_R18, 46),
    );
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Allergies: Penicillin with a rash.');
  });

  it('the placeholder stays while no other section lists any medicine', () => {
    const applied = applyTurn(e1Note({ ...E1_BEFORE_244, treatment_history: '' }), {}, e1Compiled, grounding(E1_R18, 14));
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Current medications: None stated.\n\nAllergies: Penicillin with a rash.');
  });
});
