/**
 * TASK-1079 round-17 lane L (F9) — the live note of e2e round 16 (ArcaAI BREN, consultation 01a15485…).
 * The transcripts are the `transcript.segment` finals (with their `metadata.speaker_label`) of
 * `.e2e-tools/t1079/r14/out/e1-R16A.jsonl` (encounter 1, new visit) and `e2-R16B.jsonl` (encounter 2,
 * revisit); the section strings are the `section.patch` frames of the same files.
 *
 * (a) Encounter 1 Plan of Care read "Starting Aspirin 75mg once daily after food. Very important if the
 *     chest pain comes at rest." — the ECG / troponin / HbA1c order never reached it, because the
 *     r15 stated-orders rule stood down for any plan that held ANY order (the aspirin).
 * (b) The safety net stood in Plan of Care AND Patient Education & Consent.
 * (c) Encounter 2's first flush wrote encounter 1's complaint ("tightness … for the last two days …
 *     five minutes …") into Presenting Complaints & Updates as today's: the section was not one the
 *     reference guard judged, and the sentence shared words ("tightness", "chest") with today's talk.
 * (d) Treatment History & Response read "Metformin 500 mg … were mentioned as current medications"
 *     (the earlier visit's list) before the doctor increased it to 1000 mg: a "history" section was
 *     exempt from the guard.
 * (e) The amlodipine advice (and the diet advice) stood in the plan and again in Education.
 * (f) "The patient asked how long the tightness lasts and if it goes anywhere." — the DOCTOR's questions
 *     (speaker_label Doctor), narrated as the patient's.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const E1_R16: ReadonlyArray<readonly [string, string]> = [
  ["Doctor", "Good Morning"],
  ["Doctor", "Please have a seat. How are you today?"],
  ["Patient", "Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning"],
  ["Doctor", "It always is at this hour. So, what brings you in today?"],
  ["Patient", "For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor"],
  ["Doctor", "How long does the tightness last?"],
  ["Doctor", "And does it go anywhere?"],
  ["Doctor", "to your arm of jaw"],
  ["Patient", "It lasts maybe five minutes and goes away when I sit down. It does not go to my arm. Sometimes I feel a little shot of breath with it"],
  ["Doctor", "Any sweating"],
  ["Doctor", "palpitations"],
  ["Doctor", "or fainting with these episodes"],
  ["Patient", "No sweating and no fainting, palpitations, no"],
  ["Doctor", "Have you had any chest pain at rest?"],
  ["Doctor", "or at night while sleeping"],
  ["Patient", "No, only when I walk fast or climb"],
  ["Doctor", "Okay, do you have any allergies to medicines?"],
  ["Patient", "Yes, Penicillin, I get a rash all over my body"],
  ["Doctor", "Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?"],
  ["Patient", "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night"],
  ["Doctor", "Sorry, did you say at a vastet in 20?"],
  ["Patient", "നോ ഡോക്ടർ ടെന് മില്ലഗ്രാംസ് ഓൻലി ടെന്"],
  ["Doctor", "Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?"],
  ["Patient", "I stopped smoking five years ago. I drink only occasionally at weddings"],
  ["Doctor", "Is there any family history of heart disease?"],
  ["Doctor", "Like your parents or brothers having heart attacks"],
  ["Patient", "No, no family history of heart disease. My mother had diabetes"],
  ["Patient", "Doctor, he also gets breathless at night sometimes. I have noticed it"],
  ["Doctor", "Thank you. That is helpful. Do you need extra pillows to sleep?"],
  ["Patient", "No, one pillow is enough"],
  ["Patient", "The breathlessness at night is rare"],
  ["Doctor", "Now let me examine you"],
  ["Doctor", "the nurse measured your blood pressure at 152/94, and your pulse is 88"],
  ["Doctor", "Your heart sounds are normal, no murmur. The chest is clear on both sides"],
  ["Doctor", "There is no swelling in your legs"],
  ["Doctor", "So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first"],
  ["Patient", "Is it a heart attack, Dr.?"],
  ["Doctor", "I do not think you are having a heart attack now, but we need tests. . I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes"],
  ["Doctor", "I am also starting Aspirin 75mg once daily after food"],
  ["Patient", "Okay. Is Aspirin safe with my other tablets?"],
  ["Doctor", "Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast"],
  ["Doctor", "Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait"],
  ["Patient", "Understood. I will go to the emergency department if that happens"],
  ["Doctor", "Please avoid climbing stairs quickly and heavy exercise until we have the results"],
  ["Doctor", "Please come back to me today with the results"],
  ["Patient", "Thank you, Dr. I will come back after the tests"],
];
const E2_R16: ReadonlyArray<readonly [string, string]> = [
  ["Doctor", "Welcome back!"],
  ["Doctor", "Please sit down. Did the tests go smoothly?"],
  ["Patient", "Yes, Dr., It took some time at the lab, but it is done."],
  ["Doctor", "Good. Your ECG is normal. No signs of a heart attack"],
  ["Doctor", "the troponin is 12, which is normal"],
  ["Patient", "That is a relief."],
  ["Doctor", "Your HbA1c is 9.2%. So your diabetes is not well controlled"],
  ["Patient", "I have not been careful with sweets recently, I must admit."],
  ["Doctor", "I understand."],
  ["Doctor", "how is the chest tightness since this morning?"],
  ["Patient", "A little better. I have not climbed stairs since then"],
  ["Doctor", "Any tightness at all while walking from the lab to here"],
  ["Patient", "Only a little when I walked fast from the parking area, it went away in a minute"],
  ["Doctor", "Did you take the aspirin this morning?"],
  ["Patient", "Yes! After break fast, as you said, no stomach upset"],
  ["Doctor", "Good. Any black stools or bleeding gums since starting it?"],
  ["Patient", "No, nothing like that"],
  ["Patient", "Doctor, should he stop going to the office he climbs those stairs every day"],
  ["Doctor", "He can go to work"],
  ["Doctor", "But please use the lift for now, and no rushing on the stairs until the stress test"],
  ["Doctor", "The nurse checked your blood pressure again. It is 146/90, and your pulse is 82"],
  ["Doctor", "Because the sugars are high, I am increasing Metformin to 1000mg twice daily"],
  ["Doctor", "For the blood pressure, I am starting amlodipine 5mg once daily"],
  ["Patient", "Will the amlodipine make me dizzy?"],
  ["Doctor", "Some people get mild ankle swelling or dizziness at first if it is bad"],
  ["Doctor", "Call the clinic"],
  ["Doctor", "Continue the aspirin and the atorvastatin as before"],
  ["Doctor", "I am also referring you for a treadmill stress test next week to check the heart properly"],
  ["Doctor", "Please cut down on sweets and rice"],
  ["Doctor", "and walk 30 minutes daily on flat ground"],
  ["Doctor", "North stairs"],
  ["Patient", "Doctor, can I still eat fruits?"],
  ["Patient", "My wife says mangoes are bad for sugar"],
  ["Doctor", "Small portions of fruit are fine, one serving at a time. Mangos are very sweet"],
  ["Doctor", "So keep them occasional"],
  ["Doctor", "Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night"],
  ["Patient", "metformin വ തൗസണ്ട് ക്വൈസ് ആംലോഡിപ്പീൻ ഫൈവ് ഇൻ ദ മോർനിംഗ് ആസ്പറിൻ ആഫ്ടർ ബ്രേക്ക്ഫാസ്റ്റ് -atorvastatin at night"],
  ["Patient", "correct"],
  ["Doctor", "Exactly right. I will write it down for you as well"],
  ["Doctor", "If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues"],
  ["Patient", "Okay, and the stress test. Do I need to stop any tablets before it?"],
  ["Doctor", "The cardiology team will tell you, usually you continue everything. Bring this report with you"],
  ["Patient", "ഓക്കേ ഡോക്ടർ, when should I come back?"],
  ["Doctor", "Review in 4 weeks with a fasting sugar"],
  ["Doctor", "Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest"],
  ["Patient", "Thank you very much, Dr"],
];

const joined = (rows: ReadonlyArray<readonly [string, string]>, upTo = rows.length) => rows.slice(0, upTo).map(([, text]) => text).join(' ');
const utterancesOf = (rows: ReadonlyArray<readonly [string, string]>, upTo = rows.length) =>
  rows.slice(0, upTo).map(([speaker, text]) => ({ speaker, text }));

const E1_SECTIONS = [
  { key: 'presenting_complaints', title: 'Presenting Complaints' },
  { key: 'treatment_history', title: 'Treatment History' },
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

const E2_SECTIONS = [
  { key: 'review_of_previous_plan_adherence', title: 'Review of Previous Plan & Adherence' },
  { key: 'presenting_complaints_updates', title: 'Presenting Complaints & Updates' },
  { key: 'treatment_history_response', title: 'Treatment History & Response' },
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

/** The same-day earlier visit block encounter 2's prompt carried (encounter 1's note, in brief). */
const PREQUEL =
  'Encounter 1 (new visit): Tightness in the chest for the last two days, occurring when climbing stairs to the second floor of the office; ' +
  'lasts about five minutes and settles on sitting down; a little shortness of breath sometimes. ' +
  'Current medications: Metformin 500 mg twice a day for diabetes; Atorvastatin 10 milligrams at night. Aspirin 75mg once daily after food started. ' +
  'Plan: ECG, troponin and HbA1c ordered today.';

describe('(a) the doctor’s orders reach the plan beside an order it already holds', () => {
  const grounding: TurnGrounding = { transcript: joined(E1_R16, 42) };

  it('the r16 frame: the aspirin was there, the ECG / troponin / HbA1c order is added', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ plan_of_care: 'Starting Aspirin 75mg once daily after food. Very important if the chest pain comes at rest.' }),
      e1Compiled,
      grounding,
    );
    const plan = e1Body(applied.sections, 'plan_of_care');
    expect(plan).toContain('Starting Aspirin 75mg once daily after food.');
    expect(plan).toMatch(/ECG/);
    expect(plan).toMatch(/troponin/);
    expect(plan).toMatch(/HbA1c/);
    // …and the aspirin order is not written twice.
    expect(plan.match(/Aspirin/gi)).toHaveLength(1);
  });

  it('an order the plan already names is not repeated, one it lacks is added', () => {
    const applied = applyTurn(
      e1Note({ plan_of_care: 'ECG, troponin and HbA1c ordered today.' }),
      e1Turn({ plan_of_care: 'Very important if the chest pain comes at rest.' }),
      e1Compiled,
      grounding,
    );
    const plan = e1Body(applied.sections, 'plan_of_care');
    expect(plan.match(/ECG/g)).toHaveLength(1);
    expect(plan).toContain('Starting Aspirin 75mg once daily after food.');
  });
});

describe('(b) the safety net stands once, in the plan', () => {
  it('the r16 frame: Education does not repeat what the plan carries', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        plan_of_care: 'Starting Aspirin 75mg once daily after food. Very important if the chest pain comes at rest.',
        patient_education_consent: 'Very important if the chest pain comes at rest.',
      }),
      e1Compiled,
      { transcript: joined(E1_R16, 42) },
    );
    // TASK-1092 gfix2 — since wave-3 lane W3C (F9, owner: "the safety net cut mid-sentence") a safety-net
    // lead written without its destination clause is written whole from the transcript, in its place.
    expect(e1Body(applied.sections, 'plan_of_care')).toMatch(/very important if the chest pain comes at rest.*go straight to the emergency department/i);
    expect(applied.sections.map((s) => s.content ?? '').join('\n').match(/very important/gi)).toHaveLength(1);
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('');
  });

  it('education text the plan does not carry stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        plan_of_care: 'Starting Aspirin 75mg once daily after food.',
        patient_education_consent: 'The patient understood the warning signs.',
      }),
      e1Compiled,
      { transcript: joined(E1_R16, 42) },
    );
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('The patient understood the warning signs.');
  });
});

describe('(c, d) the earlier visit is not today’s complaint or today’s current treatment', () => {
  const grounding: TurnGrounding = { transcript: joined(E2_R16, 13), sameDayPrequel: PREQUEL };

  it('the r16 first flush: encounter 1’s complaint leaves Presenting Complaints & Updates; today’s line stays', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({
        presenting_complaints_updates:
          'The patient reported having tightness in the chest for the last two days. The tightness occurs when climbing stairs to the second floor of the office and lasts about five minutes, going away when sitting down. The patient also mentioned feeling a little short of breath with it sometimes. The chest tightness is a little better since this morning.',
      }),
      e2Compiled,
      grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('The chest tightness is a little better since this morning.');
  });

  it('the r16 first flush: the earlier visit’s medicines are not "current" in Treatment History & Response', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({
        treatment_history_response:
          'Metformin 500 mg twice a day for diabetes and Atorvastatin 10 milligrams at night were mentioned as current medications. Aspirin 75mg once daily after food was also mentioned as being started.',
      }),
      e2Compiled,
      grounding,
    );
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe('');
  });

  it('what today’s talk says in the same words stays', () => {
    const later: TurnGrounding = { transcript: joined(E2_R16, 45), sameDayPrequel: PREQUEL };
    const applied = applyTurn(
      e2Note(),
      e2Turn({ treatment_history_response: 'Increasing Metformin to 1000mg twice daily. Continue the aspirin and the atorvastatin as before.' }),
      e2Compiled,
      later,
    );
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe(
      'Increasing Metformin to 1000mg twice daily. Continue the aspirin and the atorvastatin as before.',
    );
  });

  it('the review of the previous plan still restates the earlier visit', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({ review_of_previous_plan_adherence: 'The earlier plan was an ECG, troponin and HbA1c, and aspirin 75mg once daily after food.' }),
      e2Compiled,
      grounding,
    );
    expect(e2Body(applied.sections, 'review_of_previous_plan_adherence')).toBe(
      'The earlier plan was an ECG, troponin and HbA1c, and aspirin 75mg once daily after food.',
    );
  });
});

describe('(e) advice stands once, in the plan', () => {
  it('the r16 frame: the amlodipine and diet advice are not written again under Education', () => {
    const advice =
      'The patient was advised that amlodipine might cause mild ankle swelling or dizziness at first if it is bad and to call the clinic if so.';
    const diet = 'Patient was advised to cut down on sweets and rice and walk 30 minutes daily on flat ground.';
    const applied = applyTurn(
      e2Note(),
      e2Turn({
        plan_of_care_current: `Metformin was increased to 1000mg twice daily. Amlodipine 5mg once daily was started. ${advice} ${diet}`,
        patient_education_consent: `${advice} ${diet}`,
      }),
      e2Compiled,
      { transcript: joined(E2_R16, 37), sameDayPrequel: PREQUEL },
    );
    expect(e2Body(applied.sections, 'plan_of_care_current')).toContain(advice);
    expect(e2Body(applied.sections, 'patient_education_consent')).toBe('');
  });

  it('education that says more than the plan keeps its own sentence', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({
        plan_of_care_current: 'Amlodipine 5mg once daily was started.',
        patient_education_consent: 'Small portions of fruit are fine, one serving at a time.',
      }),
      e2Compiled,
      { transcript: joined(E2_R16, 37), sameDayPrequel: PREQUEL },
    );
    expect(e2Body(applied.sections, 'patient_education_consent')).toBe('Small portions of fruit are fine, one serving at a time.');
  });
});

describe('(f) a question the doctor asked is not narrated as the patient’s', () => {
  it('the r16 frame: "The patient asked how long … and if it goes anywhere" goes; the answer stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        presenting_complaints:
          'Patient reports a tightness in the chest for the last two days. The patient asked how long the tightness lasts and if it goes anywhere.',
      }),
      e1Compiled,
      { transcript: joined(E1_R16, 8), utterances: utterancesOf(E1_R16, 8) },
    );
    expect(e1Body(applied.sections, 'presenting_complaints')).toBe('Patient reports a tightness in the chest for the last two days.');
  });

  it('a question the patient really asked stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ treatment_history: 'The patient asked if aspirin is safe with the other tablets.' }),
      e1Compiled,
      { transcript: joined(E1_R16, 41), utterances: utterancesOf(E1_R16, 41) },
    );
    expect(e1Body(applied.sections, 'treatment_history')).toBe('The patient asked if aspirin is safe with the other tablets.');
  });

  it('without speaker labels nothing is guessed', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ presenting_complaints: 'The patient asked how long the tightness lasts and if it goes anywhere.' }),
      e1Compiled,
      { transcript: joined(E1_R16, 8) },
    );
    expect(e1Body(applied.sections, 'presenting_complaints')).toBe('The patient asked how long the tightness lasts and if it goes anywhere.');
  });
});
