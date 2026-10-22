/**
 * TASK-1092 wave-5 lane C — e2e round 19 rerun (run 01a1627b-9766-7215-b294-2a75806dfaad). The utterances
 * are the `transcript.segment` finals (with their `metadata.speaker_label`) of
 * `.e2e-tools/t1079/r14/out/e1-R19BA.jsonl` (encounter 1) and `e2-R19BB.jsonl` (encounter 2); the stored
 * notes and the quoted sentences are those runs' `summary.snapshot` / `section.patch` frames.
 *
 *  - N8/F9: encounter 2's live note froze at 1171 chars from utt-34 to utt-45 (api.log flushes 8-10:
 *    `appended=0 refused=10 dropped=19 repetition_pressure`) with no metformin increase, no 4-week review
 *    and no emergency-department advice; encounter 1's plan never got the stairs advice, the return visit
 *    or the safety net. A refused plan rewrite (a `revision` with no `contradiction`) counted as "the plan
 *    names these orders" and then took the restated orders down with it.
 *  - N-R19-4: "The patient was advised to stop going to the office if he climbs those stairs every day."
 *    (the wife ASKED it; the doctor said "He can go to work"), and "Yes!" / "Yes! Any black stools …".
 *  - F4 (live): "The patient confirmed Aspirin is safe with Metformin and Atorvastatin." — the doctor said it.
 *  - Guidance echo: "Current medications (name, dose, route, frequency, duration), adherence/tolerance;
 *    Drug/contrast allergies; reactions - Metformin 500 mg BD."
 *  - "The clinician stated that they must rule out a heart attack." — narration of the clinician.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, parseTurnJson, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const E1_R19BA: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Good Morning'], // u0
  ['Doctor', 'Please have a seat. How are you today?'], // u1
  ['Patient', 'Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning'], // u2
  ['Doctor', 'It always is at this hour. So, what brings you in today?'], // u3
  ['Patient', 'For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor'], // u4
  ['Doctor', 'How long does the tightness last, and does it go anywhere, to your arm or jaw?'], // u5
  [
    'Patient',
    'It lasts maybe five minutes and goes away when I sit down, it does not go to my arm. Sometimes I feel a little shot of breath with it',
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
  ['Patient', 'No Dr. Tenn് മില്ലഗ്രാം. Only Tenn്'], // u17
  ['Doctor', 'Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?'], // u18
  ['Patient', 'I stopped smoking five years ago. I drink only occasionally at weddings'], // u19
  ['Doctor', 'Is there any family history of heart disease?'], // u20
  ['Doctor', 'Like your parents or brothers having heart attacks?'], // u21
  ['Patient', 'No, no family history of heart disease. My mother had diabetes'], // u22
  ['Patient', 'Doctor, he also gets breathless at night sometimes. I have noticed it'], // u23
  ['Doctor', 'Thank you. That is helpful. Do you need extra pillows to sleep?'], // u24
  ['Patient', 'No, one pillow is enough. The breathlessness at night is rare'], // u25
  ['Doctor', 'Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88'], // u26
  ['Doctor', 'Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs'], // u27
  [
    'Doctor',
    'So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first',
  ], // u28
  ['Patient', 'Is it a heart attack?'], // u29
  ['Patient', 'Dr'], // u30
  [
    'Doctor',
    'I do not think you are having a heart attack now, but we need tests. . I am ordering an ECG and a troponin blood test today and an HbA1c for your diabetes',
  ], // u31
  ['Doctor', 'I am also starting Aspirin 75mg once daily after food'], // u32
  ['Patient', 'Okay. Is Aspirin safe with my other tablets?'], // u33
  ['Doctor', 'Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast'], // u34
  [
    'Doctor',
    'Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait',
  ], // u35
  ['Patient', 'Understood. I will go to the emergency department if that happens'], // u36
  ['Doctor', 'Please avoid climbing stairs quickly and heavy exercise until we have the results'], // u37
  ['Doctor', 'Please come back to me today with the results'], // u38
  ['Patient', 'Thank you, Dr. I will come back after the tests'], // u39
];
const E2_R19BB: ReadonlyArray<readonly [string, string]> = [
  ['Doctor', 'Welcome back'], // u0
  ['Doctor', 'Please sit down. Did the tests go smoothly?'], // u1
  ['Patient', 'Yes, Dr., It took some time at the lab, but it is done.'], // u2
  ['Doctor', 'Good. Your ECG is normal. No signs of a heart attack'], // u3
  ['Doctor', 'the troponin is 12, which is normal'], // u4
  ['Patient', 'That is a relief'], // u5
  ['Doctor', 'Your HbA1c is 9.2%'], // u6
  ['Doctor', 'So your diabetes is not well controlled'], // u7
  ['Patient', 'I have not been careful with sweets recently, I must admit'], // u8
  ['Doctor', 'I understand'], // u9
  ['Doctor', 'How is the chest tightness since this morning?'], // u10
  ['Patient', 'A little better. I have not climbed stairs since then'], // u11
  ['Doctor', 'Any tightness at all while walking from the lab to here'], // u12
  ['Patient', 'Only a little when I walked fast from the parking area, it went away in a minute'], // u13
  ['Doctor', 'Did you take the aspirin this morning?'], // u14
  ['Patient', 'Yes! After breakfast, as you said, no stomach upset'], // u15
  ['Doctor', 'Good. Any black stools or bleeding gums since starting it?'], // u16
  ['Patient', 'No, nothing like that'], // u17
  ['Patient', 'Doctor, should he stop going to the office he climbs those stairs every day'], // u18
  ['Doctor', 'He can go to work'], // u19
  ['Doctor', 'But please use the lift for now, and no rushing on the stairs until the stress test'], // u20
  ['Doctor', 'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82'], // u21
  ['Doctor', 'Because the sugars are high, I am increasing Metformin to 1000mg twice daily'], // u22
  ['Doctor', 'For the blood pressure, I am starting amlodipine 5mg once daily'], // u23
  ['Patient', 'Will the amlodipine make me dizzy?'], // u24
  ['Doctor', 'Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic'], // u25
  ['Doctor', 'Continue the aspirin and the atorvastatin as before'], // u26
  ['Doctor', 'I am also referring you for a treadmill stress test next week to check the heart properly'], // u27
  ['Doctor', 'Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs'], // u28
  ['Patient', 'Doctor, can I still eat fruits?'], // u29
  ['Patient', 'My wife says mangoes are bad for sugar'], // u30
  ['Doctor', 'Small portions of fruit are fine, one serving at a time. Mangos are very sweet'], // u31
  ['Doctor', 'So keep them occasional'], // u32
  [
    'Doctor',
    'Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast',
  ], // u33
  ['Doctor', 'at a vastet in 10 milligrams at night'], // u34
  ['Patient', 'metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ് Aspirin after breakfast at atorvastatin at night'], // u35
  ['Patient', 'correct'], // u36
  ['Doctor', 'Exactly right'], // u37
  ['Doctor', 'I will write it down for you as well'], // u38
  ['Doctor', 'If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues'], // u39
  ['Patient', 'Okay, and the stress test. Do I need to stop any tablets before it?'], // u40
  ['Doctor', 'The cardiology team will tell you, usually you continue everything. Bring this report with you'], // u41
  ['Patient', 'ഓക്കേ ഡോക്ടർ, when should I come back?'], // u42
  ['Doctor', 'Review in 4 weeks with a fasting sugar'], // u43
  ['Doctor', 'Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest'], // u44
  ['Patient', 'Thank you very much, Dr'], // u45
];

/** The flush's grounding up to utt-`last` (inclusive), with the declared speakers. */
const grounding = (rows: ReadonlyArray<readonly [string, string]>, last: number): TurnGrounding => ({
  transcript: rows
    .slice(0, last + 1)
    .map(([, text]) => text)
    .join(' '),
  utterances: rows.slice(0, last + 1).map(([speaker, text]) => ({ speaker, text })),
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
const e2Turn = (sections: Partial<Record<E2Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** The 176.8 s snapshot (lastSegmentId utt-34): the note every later flush left unchanged, with the frozen plan. */
const E2_FROZEN: Partial<Record<E2Key, string>> = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '6 minutes',
  review_of_previous_plan_adherence: 'The patient confirmed that the tests went smoothly after some time at the lab.',
  presenting_complaints_updates:
    'Sometimes the patient feels a little short of breath with it, especially when walking fast or climbing.\n\nA little better since this morning. The patient has not climbed stairs since then.',
  clinical_examination_updates: 'BP 146/90 mmHg, HR 82 bpm',
  investigations_compared: 'The ECG and troponin blood test results were available.',
  treatment_history_response:
    'For the blood pressure, amlodipine 5mg once daily is being started. The patient was advised that some people can get mild ankle swelling or dizziness at first. If it is bad, to call the clinic. Continue the aspirin and the atorvastatin as before. A referral for a treadmill stress test next week to check the heart properly was made.',
  new_findings_complications: 'The ECG and troponin blood test results were available.',
  plan_of_care_current: 'He can go to work but should use the lift for now, and no rushing on the stairs until the stress test.',
  follow_up_monitoring_strategy: 'A referral for a treadmill stress test next week to check the heart properly was made.',
  patient_education_consent: 'Mangos are very sweet So keep them occasional',
};
const e2Plan = (sections: { title: string; content?: string }[]) =>
  [e2Body(sections, 'plan_of_care_current'), e2Body(sections, 'follow_up_monitoring_strategy')].join('\n');

describe('N8/F9 encounter 2: a refused plan rewrite does not take the stated orders with it', () => {
  // The model rewrote the plan (no contradiction) naming the new orders: the rewrite is refused, as it
  // must be, and the orders it named are still the doctor's orders.
  const REWRITE: ParsedTurn = {
    plan_of_care_current: { revision: 'Metformin increased to 1000mg twice daily and amlodipine 5mg once daily started.' },
  };

  it('utt-45: the metformin increase, amlodipine, the 4-week review and the emergency advice reach the plan', () => {
    const applied = applyTurn(e2Note(E2_FROZEN), REWRITE, e2Compiled, grounding(E2_R19BB, 45));
    const plan = e2Plan(applied.sections);
    expect(plan).toMatch(/Metformin to 1000\s?mg twice daily/);
    expect(plan).toMatch(/amlodipine 5\s?mg once daily/i);
    expect(plan).toMatch(/Review in 4 weeks/);
    expect(plan).toMatch(/emergency department/);
    // The refusal is still counted, and the stored plan still stands.
    expect(applied.refusals).toContainEqual({ sectionKey: 'plan_of_care_current', reason: 'revision-without-contradiction' });
    expect(e2Body(applied.sections, 'plan_of_care_current')).toMatch(/^He can go to work/);
  });

  it('the next quiet flush has nothing left to restate', () => {
    const first = applyTurn(e2Note(E2_FROZEN), REWRITE, e2Compiled, grounding(E2_R19BB, 45));
    const again = applyTurn(first.sections, REWRITE, e2Compiled, grounding(E2_R19BB, 45));
    expect(again.writes).toHaveLength(0);
  });
});

describe('N-R19-4 encounter 2: a question is not advice, and an interjection is not note text', () => {
  const BEFORE_21 = { ...E2_FROZEN, plan_of_care_current: '', treatment_history_response: '', follow_up_monitoring_strategy: '' };

  it('the 98.7 s flush: the wife’s question is not written as "advised to stop going to the office"', () => {
    const applied = applyTurn(
      e2Note(BEFORE_21),
      e2Turn({
        plan_of_care_current:
          'The patient was advised to stop going to the office if he climbs those stairs every day. He can go to work but should use the lift for now, and no rushing on the stairs until the stress test.',
      }),
      e2Compiled,
      grounding(E2_R19BB, 21),
    );
    const plan = e2Body(applied.sections, 'plan_of_care_current');
    expect(plan).not.toMatch(/stop going to the office/);
    expect(plan).toMatch(/He can go to work/);
  });

  it('advice the doctor really gave stays ("advised to use the lift")', () => {
    const text = 'The patient was advised to use the lift for now and not to rush on the stairs until the stress test.';
    const applied = applyTurn(e2Note(BEFORE_21), e2Turn({ plan_of_care_current: text }), e2Compiled, grounding(E2_R19BB, 21));
    expect(e2Body(applied.sections, 'plan_of_care_current')).toContain(text);
  });

  it('the 78.1 s flush: "Yes! Any black stools or bleeding gums since starting it?" writes nothing', () => {
    const applied = applyTurn(
      e2Note(BEFORE_21),
      e2Turn({ presenting_complaints_updates: 'Yes! Any black stools or bleeding gums since starting it?' }),
      e2Compiled,
      grounding(E2_R19BB, 17),
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe(BEFORE_21.presenting_complaints_updates);
  });

  it('the 125.0 s / 150.9 s flushes: a bare "Yes!" writes nothing', () => {
    const applied = applyTurn(e2Note(BEFORE_21), e2Turn({ presenting_complaints_updates: 'Yes!' }), e2Compiled, grounding(E2_R19BB, 26));
    expect(applied.writes.some((write) => write.sectionKey === 'presenting_complaints_updates')).toBe(false);
  });

  it('the patient’s answer, in note voice, stays', () => {
    const text = 'No black stools or bleeding gums since starting aspirin.';
    const applied = applyTurn(e2Note(BEFORE_21), e2Turn({ presenting_complaints_updates: text }), e2Compiled, grounding(E2_R19BB, 17));
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toContain(text);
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

/** The 232.4 s note (the last one encounter 1's live lane changed), Plan and Education as written. */
const E1_FINAL: Partial<Record<E1Key, string>> = {
  family_history: 'The patient reported no family history of heart disease in parents or brothers. The patient’s mother had diabetes.',
  treatment_history: 'Current medications include Metformin 500 mg BD.',
  physical_examination: 'BP 152/94 mmHg · HR 88 bpm\n\nHeart sounds are normal, no murmur. The chest is clear on both sides.',
  investigations: 'The clinician ordered an ECG and a troponin blood test today and an HbA1c for the diabetes.',
  diagnosis:
    'The tightness on exertion could be angina, which means the heart is not getting enough blood when it works harder. It could also be something less serious.',
  plan_of_care: 'Aspirin 75mg once daily after food was started. Ordering an ECG and a troponin blood test today and an HbA1c for diabetes.',
  patient_education_consent: 'Aspirin is safe with Metformin and Atorvastatin.',
};

describe('F9 encounter 1: the stairs advice, the return visit and the safety net reach the plan', () => {
  for (const [label, turn] of [
    ['a quiet turn', {} as ParsedTurn],
    ['a refused plan rewrite', { plan_of_care: { revision: 'Aspirin 75mg once daily after food was started. Tests were ordered.' } } as ParsedTurn],
  ] as const) {
    it(`utt-39, ${label}`, () => {
      const applied = applyTurn(e1Note(E1_FINAL), turn, e1Compiled, grounding(E1_R19BA, 39));
      const plan = e1Body(applied.sections, 'plan_of_care');
      expect(plan).toMatch(/avoid climbing stairs quickly and heavy exercise until the results/i);
      expect(plan).toMatch(/come back today with the results/i);
      expect(plan).toMatch(/go straight to the emergency department/);
      expect(plan).not.toMatch(/\b(?:we|me)\b/);
    });
  }
});

describe('F4 (live) encounter 1: who said it follows the speaker labels', () => {
  const BEFORE = { ...E1_FINAL, patient_education_consent: '' };

  it('"The patient confirmed Aspirin is safe …" — the doctor said it: written without the patient as its speaker', () => {
    const applied = applyTurn(
      e1Note(BEFORE),
      e1Turn({ patient_education_consent: 'The patient confirmed Aspirin is safe with Metformin and Atorvastatin.' }),
      e1Compiled,
      grounding(E1_R19BA, 36),
    );
    const education = e1Body(applied.sections, 'patient_education_consent');
    expect(education).not.toMatch(/patient confirmed/i);
    expect(education).toMatch(/Aspirin is safe with Metformin and Atorvastatin\./);
  });

  it('what the patient did say keeps the patient as its speaker', () => {
    const text = 'The patient reported that he stopped smoking five years ago.';
    const applied = applyTurn(e1Note(BEFORE), e1Turn({ risk_factors_exposures: text }), e1Compiled, grounding(E1_R19BA, 36));
    expect(e1Body(applied.sections, 'risk_factors_exposures')).toBe(text);
  });
});

describe('meta narration of the clinician (encounter 1, 205.6 s)', () => {
  const BEFORE = { ...E1_FINAL, plan_of_care: '', diagnosis: '' };

  it('"The clinician stated that they must rule out a heart attack." is written as the plan item', () => {
    const applied = applyTurn(
      e1Note(BEFORE),
      e1Turn({ plan_of_care: 'The clinician stated that they must rule out a heart attack.' }),
      e1Compiled,
      grounding(E1_R19BA, 28),
    );
    const plan = e1Body(applied.sections, 'plan_of_care');
    expect(plan).not.toMatch(/clinician stated/i);
    expect(plan).toMatch(/^Rule out a heart attack\./);
  });

  it('"The clinician stated that the tightness could be angina." keeps the clinical statement only', () => {
    const applied = applyTurn(
      e1Note(BEFORE),
      e1Turn({ diagnosis: 'The clinician stated that the tightness on exertion could be angina.' }),
      e1Compiled,
      grounding(E1_R19BA, 28),
    );
    expect(e1Body(applied.sections, 'diagnosis')).toContain('The tightness on exertion could be angina.');
    expect(e1Body(applied.sections, 'diagnosis')).not.toMatch(/clinician stated/i);
  });
});

describe('guidance echo at ~76% overlap: the leading guidance clause goes, the clinical tail stays', () => {
  // The seeded `arcaai-bren-soap-new-visit` instruction for the section (owner-frozen template).
  const compiled = compileDocumentTemplate({
    title: 'Breast & Endocrine Consultation Note',
    sections: [
      {
        key: 'medications_allergies',
        title: 'Medications & Allergies',
        form: 'BULLETS',
        instruction:
          "- SOURCE: today's transcript.\n" +
          '- Current medications (name, dose, route, frequency, duration), adherence/tolerance\n' +
          '- Drug/contrast allergies; reactions\n' +
          '- Record only what was stated. Never write "no known drug allergy" unless the patient was asked and denied it.',
      },
    ],
  } as never);
  const addition = (text: string) =>
    (
      parseTurnJson(JSON.stringify({ medications_allergies: { addition: text, revision: null, contradiction: null } }), compiled)
        ?.medications_allergies as { addition?: string } | undefined
    )?.addition;

  it('the 79.7 s patch: "<guidance> - Metformin 500 mg BD." → "Metformin 500 mg BD."', () => {
    expect(
      addition(
        'Current medications (name, dose, route, frequency, duration), adherence/tolerance; Drug/contrast allergies; reactions - Metformin 500 mg BD.',
      ),
    ).toBe('Metformin 500 mg BD.');
  });

  it('a short clinical label stays: "Current medications: Metformin 500 mg BD."', () => {
    expect(addition('Current medications: Metformin 500 mg BD.')).toBe('Current medications: Metformin 500 mg BD.');
  });
});
