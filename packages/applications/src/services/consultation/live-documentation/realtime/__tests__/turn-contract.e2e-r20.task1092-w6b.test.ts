/**
 * TASK-1092 wave-6 lane B — e2e round 20 (run 01a16342-fae6-7e4b-851b-c46d439c2956). The utterances are
 * the `transcript.segment` finals (with their `metadata.speaker_label`) of
 * `.e2e-tools/t1079/r14/out/e1-R20AA.jsonl` (encounter 1, BREN new visit) and `e2-R20AB.jsonl`
 * (encounter 2, BREN revisit); the stored notes are those runs' `summary.snapshot` frames and the
 * quoted sentences their `section.patch` frames. The templates are the real seeded ArcaAI BREN
 * Document templates (owner-frozen), compiled as the live lane compiles them.
 *
 *  - R20-2: "Associated symptoms include feeling a little short of breath and some sweating." — the
 *    patient said "No sweating and no fainting" (u14).
 *  - Stale dose: e2's Treatment History kept "The patient is on metformin 500 milligrams twice a day"
 *    after the doctor increased it to 1000mg (u20).
 *  - "none discussed today" opened e1's Plan above the orders; "Name: Not stated", "Menstrual history:
 *    Not discussed.", "Systemic findings not detailed beyond vitals.", "No new history recorded today."
 *    were written as content; "- Drug/contrast allergies: Penicillin with a rash." carried the
 *    template's guidance as its label; "Do not wait." stood alone in Patient Education.
 *  - X8 (live): "Any tightness at all while walking from the lab to here." — the doctor's question.
 *  - N8/F9: with the speaker labels the flush now receives, the stated advice / review / safety net
 *    reach the plan of both encounters.
 */
import { describe, expect, it } from 'vitest';

import { ARCAAI_DEPARTMENT_DOCUMENT_TEMPLATES } from '../../../../../../../database/src/prisma/db_main/seed/27-document-template-library';
import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, parseTurnJson, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const compiledFor = (slug: string) => {
  const entry = ARCAAI_DEPARTMENT_DOCUMENT_TEMPLATES.find((candidate) => candidate.slug === slug);
  if (!entry) throw new Error(`no seeded template ${slug}`);
  return compileDocumentTemplate(entry.shape as never);
};
const NEW_VISIT = compiledFor('arcaai-bren-soap-new-visit');
const REVISIT = compiledFor('arcaai-bren-soap-revisit');

type Rows = ReadonlyArray<readonly [string, string]>;

const E1: Rows = [
  ['Doctor', 'Good Morning'], // u0
  ['Doctor', 'Please have a seat. How are you today?'], // u1
  ['Patient', 'Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning'], // u2
  ['Doctor', 'It always is at this hour. So, what brings you in today?'], // u3
  ['Patient', 'For the last two days I have had a tightness in my chest'], // u4
  ['Patient', 'It comes when I climbed the stairs to my office. It is on the second floor'], // u5
  ['Doctor', 'How long does the tightness last?'], // u6
  ['Doctor', 'And does it go anywhere?'], // u7
  ['Doctor', 'to your arm of jaw'], // u8
  ['Patient', 'It lasts maybe five minutes and goes away when I sit down, it does not go to my arm'], // u9
  ['Patient', 'Sometimes I feel a little shot of breath with it'], // u10
  ['Doctor', 'Any sweating'], // u11
  ['Doctor', 'palpitations'], // u12
  ['Doctor', 'or fainting with these episodes'], // u13
  ['Patient', 'No sweating and no fainting, palpitations, no'], // u14
  ['Doctor', 'Have you had any chest pain at rest?'], // u15
  ['Doctor', 'or at night while sleeping'], // u16
  ['Patient', 'No, only when I walk fast or climb'], // u17
  ['Doctor', 'Okay. Do you have any allergies to medicines?'], // u18
  ['Patient', 'Yes, Penicillin, I get a rash all over my body'], // u19
  ['Doctor', 'Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?'], // u20
  ['Patient', 'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night'], // u21
  ['Doctor', 'Sorry, did you say at a vastet in 20?'], // u22
  ['Patient', 'No Dr. Tenn് മില്ലഗ്രാം. Only Tenn്'], // u23
  ['Doctor', 'Fine, at a vastet in ten milligrams at night'], // u24
  ['Doctor', 'Do you smoke or drink alcohol?'], // u25
  ['Patient', 'I stopped smoking five years ago. I drink only occasionally at weddings'], // u26
  ['Doctor', 'Is there any family history of heart disease?'], // u27
  ['Doctor', 'Like your parents or brothers having heart attacks'], // u28
  ['Patient', 'No, no family history of heart disease. My mother had diabetes'], // u29
  ['Patient', 'Doctor, he also gets breathless at night sometimes'], // u30
  ['Patient', 'I have no sisters'], // u31
  ['Doctor', 'Thank you. That is helpful. Do you need extra pillows to sleep?'], // u32
  ['Patient', 'No, വൺ പിലോ ഇസ് ഇനഫ്'], // u33
  ['Patient', 'The breathlessness at night is rare'], // u34
  ['Doctor', 'Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88'], // u35
  ['Doctor', 'Your heart sounds are normal, no murmur. The chest is clear on both sides'], // u36
  ['Doctor', 'There is no swelling in your legs'], // u37
  [
    'Doctor',
    'So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first',
  ], // u38
  ['Patient', 'Is it a heart attack?'], // u39
  ['Patient', 'Dr'], // u40
  ['Doctor', 'I do not think you are having a heart attack now, but we need tests'], // u41
  ['Doctor', 'I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes'], // u42
  ['Doctor', 'I am also starting Aspirin 75mg once daily after food'], // u43
  ['Patient', 'Okay. Is Aspirin safe with my other tablets?'], // u44
  ['Doctor', 'Yes'], // u45
  ['Doctor', 'It is safe with metformin and atorvastatin'], // u46
  ['Doctor', 'take it off to breakfast'], // u47
  [
    'Doctor',
    'Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait',
  ], // u48
  ['Patient', 'Understood. I will go to the emergency department if that happens'], // u49
  ['Doctor', 'Please avoid climbing stairs quickly and heavy exercise until we have the results'], // u50
  ['Doctor', 'Please come back to me today with the results'], // u51
  ['Patient', 'Thank you, Dr. I will come back after the tests'], // u52
];

const E2: Rows = [
  ['Doctor', 'Welcome back!'], // u0
  ['Doctor', 'Please sit down. Did the tests go smoothly?'], // u1
  ['Patient', 'Yes, Dr., It took some time at the lab, but it is done.'], // u2
  ['Doctor', 'Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal'], // u3
  ['Patient', 'That is a relief.'], // u4
  ['Doctor', 'Your HbA1c is 9.2%. So your diabetes is not well controlled'], // u5
  ['Patient', 'I have not been careful with sweets recently, I must admit.'], // u6
  ['Doctor', 'I understand.'], // u7
  ['Doctor', 'How is the chest tightness since this morning?'], // u8
  ['Patient', 'A little better. I have not climbed stairs since then.'], // u9
  ['Doctor', 'Any tightness at all while walking from the lab to here.'], // u10
  ['Patient', 'Only a little when I walked fast from the parking area, it went away in a minute'], // u11
  ['Doctor', 'Did you take the aspirin this morning?'], // u12
  ['Patient', 'Yes! After break fast, as you said, no stomach upset.'], // u13
  ['Doctor', 'Good. Any black stools or bleeding gums since starting it?'], // u14
  ['Patient', 'No, nothing like that.'], // u15
  ['Patient', 'Doctor, should he stop going to the office he climbs those stairs every day'], // u16
  ['Doctor', 'He can go to work.'], // u17
  ['Doctor', 'But please use the lift for now, and no rushing on the stairs until the stress test.'], // u18
  ['Doctor', 'The nurse checked your blood pressure again. It is 146/90, and your pulse is 82.'], // u19
  ['Doctor', 'Because the sugars are high, I am increasing Metformin to 1000mg twice daily.'], // u20
  ['Doctor', 'For the blood pressure, I am starting amlodipine 5mg once daily.'], // u21
  ['Patient', 'Will the amlodipine make me dizzy?'], // u22
  ['Doctor', 'Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic'], // u23
  ['Doctor', 'Continue the aspirin and the atorvastatin as before'], // u24
  ['Doctor', 'I am also referring you for a treadmill stress test next week to check the heart properly.'], // u25
  ['Doctor', 'Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs.'], // u26
  ['Patient', 'Doctor, can I still eat fruits?'], // u27
  ['Patient', 'My wife says mangoes are bad for sugar.'], // u28
  ['Doctor', 'Small portions of fruit are fine, one serving at a time. Mangos are very sweet.'], // u29
  ['Doctor', 'So keep them occasional.'], // u30
  [
    'Doctor',
    'Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night',
  ], // u31
  ['Patient', 'metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ് Aspirin after breakfast, at atorvastatin at night'], // u32
  ['Patient', 'correct.'], // u33
  ['Doctor', 'Exactly right. I will write it down for you as well.'], // u34
  ['Doctor', 'If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues'], // u35
  ['Patient', 'Okay, and the stress test. Do I need to stop any tablets before it?'], // u36
  ['Doctor', 'The cardiology team will tell you, usually you continue everything. Bring this report with you.'], // u37
  ['Patient', 'ഓക്കേ ഡോക്ടർ, when should I come back?'], // u38
  ['Doctor', 'Review in 4 weeks with a fasting sugar.'], // u39
  ['Doctor', 'Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest.'], // u40
  ['Patient', 'Thank you very much, Dr.'], // u41
];

/** The flush's grounding up to utt-`last` (inclusive): the joined transcript and, unless `labelled` is false, the declared speakers. */
const grounding = (rows: Rows, last: number, labelled = true): TurnGrounding => ({
  transcript: rows
    .slice(0, last + 1)
    .map(([, text]) => text)
    .join(' '),
  ...(labelled ? { utterances: rows.slice(0, last + 1).map(([speaker, text]) => ({ speaker, text })) } : {}),
});

/**
 * TASK-1110 — a fixture key the template does not declare is a test bug, never a silent drop: after
 * TASK-1106 renamed the section keys, the stale ones made `noteOf` lose stored text and `parsed`
 * discard the addition, so "is not written" assertions passed without testing anything.
 */
const assertKnownKeys = (compiled: typeof NEW_VISIT, bodies: Readonly<Record<string, string>>) => {
  const unknown = Object.keys(bodies).filter((key) => !compiled.sectionKeys.includes(key));
  if (unknown.length > 0) throw new Error(`fixture keys not in the template: ${unknown.join(', ')}`);
};
const noteOf = (compiled: typeof NEW_VISIT, bodies: Readonly<Record<string, string>>) => {
  assertKnownKeys(compiled, bodies);
  return compiled.sectionKeys.map((key, idx) => ({ title: compiled.checklist[idx]!.title, content: bodies[key] ?? '' }));
};
const bodyOf = (compiled: typeof NEW_VISIT, sections: readonly { content?: string }[], key: string) =>
  sections[compiled.sectionKeys.indexOf(key)]!.content ?? '';
const additions = (compiled: typeof NEW_VISIT, bodies: Readonly<Record<string, string>>): ParsedTurn => {
  assertKnownKeys(compiled, bodies);
  return Object.fromEntries(Object.entries(bodies).map(([key, addition]) => [key, { addition }])) as ParsedTurn;
};
const parsed = (compiled: typeof NEW_VISIT, bodies: Readonly<Record<string, string>>): ParsedTurn => {
  assertKnownKeys(compiled, bodies);
  return (
    parseTurnJson(
      JSON.stringify(Object.fromEntries(Object.entries(bodies).map(([key, addition]) => [key, { addition, revision: null, contradiction: null }]))),
      compiled,
    ) ?? {}
  );
};

// -- encounter 1 notes (summary.snapshot frames) ----------------------------------------------------

/** 50.5 s (utt-8): the note the 63.7 s flush folded onto. */
const E1_AT_50: Readonly<Record<string, string>> = {
  presenting_complaints: 'Patient reports being a bit tired.',
  past_medical_and_surgical_history:
    'Earlier record (2026-06-20): Type 2 diabetes, was on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started. Occasional palpitations reported previously.',
  physical_examination: 'Vitals (HR 88 bpm). BP 152/94 mmHg.',
};

/** 239.5 s (utt-50): the note the last flush (252.8 s, utt-52) folded onto. */
const E1_AT_239: Readonly<Record<string, string>> = {
  risk_factors_and_exposures: '- Tobacco use: Stopped smoking five years ago.\n\n- Family history of heart disease was denied.',
  family_history: '- Mother had diabetes.',
  presenting_complaints:
    'Patient reports being a bit tired.\n\nPatient reports a tightness in the chest for the last two days. The tightness occurs when climbing stairs to the second floor of their office. It lasts about five minutes and goes away when sitting down. Associated symptoms include feeling a little short of breath and some sweating.',
  past_medical_and_surgical_history: E1_AT_50.past_medical_and_surgical_history!,
  treatment_history: 'Current medications: Metformin 500 mg twice a day for diabetes and Atorvastatin ten milligrams at night.',
  medications_and_allergies: '- Allergies: Penicillin with a rash.',
  physical_examination: 'Vitals (HR 88 bpm). BP 152/94 mmHg.\n\nHeart sounds are normal, no murmur. The chest is clear on both sides.',
  investigations: 'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes.',
  plan_of_care:
    'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food. It is safe with metformin and atorvastatin take it off to breakfast.',
};

describe('R20-2: a symptom the patient denied is not written as present', () => {
  const SENTENCE =
    'Patient reports a tightness in the chest for the last two days. The tightness occurs when climbing stairs to the second floor of their office. It lasts about five minutes and goes away when sitting down. Associated symptoms include feeling a little short of breath and some sweating.';

  for (const labelled of [true, false]) {
    it(`the 63.7 s patch (utt-16${labelled ? '' : ', no speaker labels'}): "and some sweating" is written as the denial`, () => {
      const applied = applyTurn(
        noteOf(NEW_VISIT, E1_AT_50),
        additions(NEW_VISIT, { presenting_complaints: SENTENCE }),
        NEW_VISIT,
        grounding(E1, 16, labelled),
      );
      const complaints = bodyOf(NEW_VISIT, applied.sections, 'presenting_complaints');
      expect(complaints).not.toMatch(/some sweating/);
      expect(complaints).toMatch(/Associated symptoms include feeling a little short of breath\./);
      expect(complaints).toMatch(/Denies sweating\./);
    });
  }

  it('the stored sentence is corrected on the next flush (utt-52, quiet turn)', () => {
    const applied = applyTurn(noteOf(NEW_VISIT, E1_AT_239), {}, NEW_VISIT, grounding(E1, 52));
    const complaints = bodyOf(NEW_VISIT, applied.sections, 'presenting_complaints');
    expect(complaints).not.toMatch(/some sweating/);
    expect(complaints).toMatch(/short of breath\. Denies sweating\./);
    // The safety net's "or you feel sweaty or faint" is a condition, never an affirmation.
    expect(applied.writes.find((write) => write.sectionKey === 'presenting_complaints')?.mode).toBe('replace');
    // Corrected once: the next flush leaves it alone.
    const again = applyTurn(applied.sections, {}, NEW_VISIT, grounding(E1, 52));
    expect(again.writes.some((write) => write.sectionKey === 'presenting_complaints')).toBe(false);
  });

  it('a later line that affirms the symptom keeps the sentence', () => {
    const rows: Rows = [...E1.slice(0, 17), ['Patient', 'Actually I do get some sweating with it sometimes']];
    const applied = applyTurn(
      noteOf(NEW_VISIT, E1_AT_50),
      additions(NEW_VISIT, { presenting_complaints: SENTENCE }),
      NEW_VISIT,
      grounding(rows, rows.length - 1),
    );
    expect(bodyOf(NEW_VISIT, applied.sections, 'presenting_complaints')).toMatch(/short of breath and some sweating\./);
  });

  it('a pertinent negative already in the sentence is left alone', () => {
    const text = 'No sweating or fainting with the episodes.';
    const applied = applyTurn(noteOf(NEW_VISIT, E1_AT_50), additions(NEW_VISIT, { presenting_complaints: text }), NEW_VISIT, grounding(E1, 16));
    expect(bodyOf(NEW_VISIT, applied.sections, 'presenting_complaints')).toContain(text);
  });
});

// -- encounter 2 notes ------------------------------------------------------------------------------

/** 155.6 s (utt-30): the note every later flush (gen 7-10) left unchanged. */
const E2_AT_155: Readonly<Record<string, string>> = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '6 minutes',
  review_of_previous_plan_and_adherence:
    'The plan from the previous visit was to order an ECG and a troponin blood test today, and an HbA1c for diabetes. The patient was advised to avoid climbing stairs quickly and heavy exercise until results are available.',
  presenting_complaints_and_updates:
    'The patient reported that the chest tightness since this morning is still present.\n\nA little better. Any tightness at all while walking from the lab to here.',
  clinical_examination_updates: 'BP 146/90 mmHg, HR 82 bpm',
  investigations_compared:
    'The ECG and troponin blood test results were done at the lab. The HbA1c result was also available.\n\nThe ECG was normal with no signs of a heart attack. The troponin result was 12, which is normal. The HbA1c result was 9.2%.',
  treatment_history_and_response: 'The patient is on metformin 500 milligrams twice a day for diabetes and Atorvastatin ten milligrams at night.',
  new_findings_and_complications: 'The patient confirmed that the tests went smoothly at the lab.',
  plan_of_care_current:
    "The patient's diabetes is not well controlled due to recent carelessness with sweets. The plan from the previous visit was to order an ECG and a troponin blood test today, and an HbA1c for diabetes.\n\nIncreasing Metformin to 1000mg twice daily, because the sugars are high. Starting amlodipine 5mg once daily, for the blood pressure.",
  follow_up_and_monitoring_strategy:
    'The plan from the previous visit was to order an ECG and a troponin blood test today, and an HbA1c for diabetes.\n\nContinue the aspirin and the atorvastatin as before. Referring the patient for a treadmill stress test next week to check the heart properly.',
  patient_education_and_consent:
    'Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic Continue the aspirin and the atorvastatin as before.',
};

describe('stale dose: a later clinician line that changes the dose corrects the note', () => {
  it('utt-41 quiet flush: Treatment History no longer says the patient is on metformin 500 mg', () => {
    const applied = applyTurn(noteOf(REVISIT, E2_AT_155), {}, REVISIT, grounding(E2, 41));
    const treatment = bodyOf(REVISIT, applied.sections, 'treatment_history_and_response');
    expect(treatment).not.toMatch(/is on metformin 500/i);
    expect(treatment).toMatch(/was on metformin 500 milligrams twice a day/i);
    expect(treatment).toMatch(/Metformin increased to 1000mg twice daily\./);
    // The order itself and the clinic record are untouched.
    expect(bodyOf(REVISIT, applied.sections, 'plan_of_care_current')).toContain(
      'Increasing Metformin to 1000mg twice daily, because the sugars are high.',
    );
    // Corrected once: the next flush leaves it alone.
    const again = applyTurn(applied.sections, {}, REVISIT, grounding(E2, 41));
    expect(again.writes.some((write) => write.sectionKey === 'treatment_history_and_response')).toBe(false);
  });

  it('a turn that writes the old dose as current after the change is corrected the same way', () => {
    const applied = applyTurn(
      noteOf(REVISIT, { ...E2_AT_155, treatment_history_and_response: '' }),
      additions(REVISIT, { treatment_history_and_response: 'Current medications: Metformin 500 mg twice a day and Atorvastatin 10 mg at night.' }),
      REVISIT,
      grounding(E2, 41),
    );
    const treatment = bodyOf(REVISIT, applied.sections, 'treatment_history_and_response');
    expect(treatment).toMatch(/Metformin 500 mg twice a day and Atorvastatin 10 mg at night\. Metformin increased to 1000mg twice daily\./);
  });

  it('before the doctor changes it, the dose stands as written', () => {
    const applied = applyTurn(noteOf(REVISIT, E2_AT_155), {}, REVISIT, grounding(E2, 19));
    expect(bodyOf(REVISIT, applied.sections, 'treatment_history_and_response')).toBe(E2_AT_155.treatment_history_and_response);
  });

  it('a past-tense or earlier-record statement of the old dose is not stale', () => {
    const text = 'Earlier record (2026-06-20): Type 2 diabetes, was on metformin 500 mg BD.';
    const applied = applyTurn(noteOf(REVISIT, { ...E2_AT_155, treatment_history_and_response: text }), {}, REVISIT, grounding(E2, 41));
    expect(bodyOf(REVISIT, applied.sections, 'treatment_history_and_response')).toBe(text);
  });
});

describe('N8/F9 with the speaker labels: the stated advice, review and safety net reach the plan', () => {
  // The live flush had NO labels (the STT subscription carries no `metadata`; see
  // `live-documentation.declared-speakers.task1092-w6b.test.ts`): without them nothing is guessed, so the
  // advice, the review and the safety net were never written — the gen 7-10 `appended=0` freeze.
  it('reproduction: the same flush without speaker labels writes none of the advice', () => {
    const applied = applyTurn(noteOf(REVISIT, E2_AT_155), {}, REVISIT, grounding(E2, 41, false));
    const plan = [
      bodyOf(REVISIT, applied.sections, 'plan_of_care_current'),
      bodyOf(REVISIT, applied.sections, 'follow_up_and_monitoring_strategy'),
    ].join('\n');
    expect(plan).not.toMatch(/cut down on sweets/);
    expect(plan).not.toMatch(/Review in 4 weeks/);
  });

  it('encounter 2, utt-41 quiet flush onto the 155.6 s note', () => {
    const applied = applyTurn(noteOf(REVISIT, E2_AT_155), {}, REVISIT, grounding(E2, 41));
    const plan = [
      bodyOf(REVISIT, applied.sections, 'plan_of_care_current'),
      bodyOf(REVISIT, applied.sections, 'follow_up_and_monitoring_strategy'),
    ].join('\n');
    expect(plan).toMatch(/cut down on sweets and rice, and walk 30 minutes daily on flat ground/);
    expect(plan).toMatch(/use the lift for now/);
    expect(plan).toMatch(/Review in 4 weeks with a fasting sugar/);
    expect(plan).toMatch(/go to the emergency department if it comes at rest/);
  });

  it('encounter 1, utt-52 quiet flush onto the 239.5 s note: the stairs advice and the return visit', () => {
    const applied = applyTurn(noteOf(NEW_VISIT, E1_AT_239), {}, NEW_VISIT, grounding(E1, 52));
    const plan = bodyOf(NEW_VISIT, applied.sections, 'plan_of_care');
    expect(plan).toMatch(/avoid climbing stairs quickly and heavy exercise until the results are available/);
    expect(plan).toMatch(/come back today with the results/);
    expect(plan).toMatch(/emergency department/);
  });
});

describe('placeholder lead-ins and labelled placeholders are not note text', () => {
  it('"none discussed today" is not written, and a stored one gives way to the orders', () => {
    expect(parsed(NEW_VISIT, { plan_of_care: 'none discussed today' }).plan_of_care).toBeUndefined();
    const applied = applyTurn(
      noteOf(NEW_VISIT, { ...E1_AT_239, plan_of_care: 'none discussed today' }),
      additions(NEW_VISIT, { plan_of_care: 'Starting Aspirin 75mg once daily after food.' }),
      NEW_VISIT,
      grounding(E1, 43),
    );
    const plan = bodyOf(NEW_VISIT, applied.sections, 'plan_of_care');
    expect(plan).not.toMatch(/none discussed/i);
    expect(plan).toMatch(/^Starting Aspirin 75mg once daily after food\./);
  });

  it.each([
    ['patient_demographics', 'Name: Not stated'],
    ['personal_and_reproductive_history', 'Menstrual history: Not discussed.'],
    ['physical_examination', 'Systemic findings not detailed beyond vitals.'],
    ['history_of_present_illness', 'No new history recorded today.'],
  ])('%s: "%s" is not written', (key, text) => {
    expect(parsed(NEW_VISIT, { [key]: text })[key]).toBeUndefined();
  });

  it('the identifiers section of the revisit: "Name: Not stated" is not written', () => {
    expect(parsed(REVISIT, { patient_identifiers: 'Name: Not stated' }).patient_identifiers).toBeUndefined();
  });

  it('a real labelled statement stays', () => {
    expect(
      parsed(NEW_VISIT, { risk_factors_and_exposures: '- Tobacco use: Stopped smoking five years ago.' }).risk_factors_and_exposures?.addition,
    ).toBe('- Tobacco use: Stopped smoking five years ago.');
  });
});

describe('a guidance line used as a label keeps only the clinical part', () => {
  it('"- Drug/contrast allergies: Penicillin with a rash." → "- Allergies: Penicillin with a rash."', () => {
    expect(
      parsed(NEW_VISIT, { medications_and_allergies: '- Drug/contrast allergies: Penicillin with a rash.' }).medications_and_allergies?.addition,
    ).toBe('- Allergies: Penicillin with a rash.');
  });
});

describe('the orphan "Do not wait." belongs to the safety net', () => {
  it('252.8 s flush: the plan carries the whole net, Education does not get "Do not wait." alone', () => {
    const applied = applyTurn(
      noteOf(NEW_VISIT, E1_AT_239),
      additions(NEW_VISIT, { plan_of_care: 'Very important if the chest pain comes at rest.', patient_education_and_consent: 'Do not wait.' }),
      NEW_VISIT,
      grounding(E1, 52),
    );
    const plan = bodyOf(NEW_VISIT, applied.sections, 'plan_of_care');
    expect(plan).toMatch(/go straight to the emergency department; do not wait\./);
    expect(bodyOf(NEW_VISIT, applied.sections, 'patient_education_and_consent')).not.toMatch(/Do not wait/);
  });

  it('a later "Do not wait." alone is not written beside a stored net that carries it', () => {
    const stored = {
      ...E1_AT_239,
      plan_of_care: `${E1_AT_239.plan_of_care}\n\nAdvised: very important if the chest pain comes at rest; lasts more than 15 minutes, or the patient feels sweaty or faint, go straight to the emergency department; do not wait.`,
    };
    const applied = applyTurn(
      noteOf(NEW_VISIT, stored),
      additions(NEW_VISIT, { patient_education_and_consent: 'Do not wait.' }),
      NEW_VISIT,
      grounding(E1, 52),
    );
    expect(applied.writes.some((write) => write.sectionKey === 'patient_education_and_consent')).toBe(false);
  });
});

describe('X8 (live): the doctor’s question is not written as content', () => {
  it('81.7 s patch: "Any tightness at all while walking from the lab to here." is dropped; the answer stays', () => {
    const applied = applyTurn(
      noteOf(REVISIT, { presenting_complaints_and_updates: 'The patient reported that the chest tightness since this morning is still present.' }),
      additions(REVISIT, { presenting_complaints_and_updates: 'A little better. Any tightness at all while walking from the lab to here.' }),
      REVISIT,
      grounding(E2, 17),
    );
    const complaints = bodyOf(REVISIT, applied.sections, 'presenting_complaints_and_updates');
    expect(complaints).not.toMatch(/Any tightness at all/);
  });
});

describe('TASK-1110: a fixture key the template does not declare fails loudly', () => {
  it('additions(), noteOf() and parsed() throw on a stale pre-TASK-1106 key', () => {
    const stale = { risk_factors_exposures: '- Tobacco use: Stopped smoking five years ago.' };
    expect(() => additions(NEW_VISIT, stale)).toThrow(/fixture keys not in the template: risk_factors_exposures/);
    expect(() => noteOf(NEW_VISIT, stale)).toThrow(/fixture keys not in the template: risk_factors_exposures/);
    expect(() => parsed(NEW_VISIT, stale)).toThrow(/fixture keys not in the template: risk_factors_exposures/);
  });
});
