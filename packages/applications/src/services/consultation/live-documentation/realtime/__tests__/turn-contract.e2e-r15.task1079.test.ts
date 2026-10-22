/**
 * TASK-1079 round-15 lane V (e2e r15, ArcaAI BREN, consultation 01a15403…) — the live note. Strings are
 * the `section.patch` / `summary.snapshot` frames of `.e2e-tools/t1079/r14/out/e1-R15A.jsonl` (encounter
 * 1, new visit) and `e2-R15B.jsonl` (encounter 2, revisit); the transcripts are those runs' finals
 * (script `r14/script.json`), joined as the flush joins them (one space, no added punctuation).
 *
 * (a) Family History read "Family history of heart disease: Patient asked about parents or brothers having
 *     heart attacks." — the doctor's QUESTION, narrated, while the patient answered "No, no family history
 *     of heart disease".
 * (b) The clinic record ("Earlier record (2026-06-20): …") stood in History of Illness, Past Medical &
 *     Surgical History, Treatment History AND Medications & Allergies.
 * (c) Plan of Care read only "Very important if the chest pain comes at rest. Do not wait Understood." —
 *     the ECG / troponin / HbA1c / aspirin orders never reached it, and the patient's "Understood" was
 *     glued to the doctor's sentence.
 * (d) "HbA1c … 9.2%" written in Presenting Complaints & Updates, Treatment History & Response AND New
 *     Findings & Complications in one turn.
 * (e) Presenting Complaints read "Patient reported being okay and a bit tired due to terrible traffic this
 *     morning" (UI15A) — small talk.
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

/** Encounter 1's finals (`e1-R15A.jsonl`, `transcript.segment` isFinal), in order. */
const E1_FINALS = [
  'Good Morning',
  'Please have a seat. How are you today?',
  'Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning',
  'It always is at this hour. So, what brings you in today?',
  'For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor',
  'How long does the tightness last?',
  'And does it go anywhere?',
  'to your arm or jaw',
  'It lasts maybe five minutes and goes away when I sit down, it does not go to my arm',
  'Sometimes I feel a little shot of breath with it',
  'Any sweating',
  'palpitations',
  'or fainting with these episodes',
  'No sweating and no fainting, palpitations, no',
  'Have you had any chest pain at rest?',
  'or at night while sleeping',
  'No, only when I walk fast or climb',
  'Okay. Do you have any allergies to medicines?',
  'Yes, Penicillin, I get a rash all over my body',
  'Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?',
  'metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night',
  'Sorry, did you say at a vastet in 20?',
  'നോ ഡോക്ടർ ടെന് മില്ലഗ്രാംസ് ഓൻലി ടെന്',
  'Fine, at a vastet in ten milligrams at night',
  'Do you smoke or drink alcohol?',
  'I stopped smoking five years ago. I drink only occasionally at weddings',
  'Is there any family history of heart disease?',
  'Like your parents or brothers having heart attacks?',
  'No, no family history of heart disease. My mother had diabetes',
  'Doctor, he also gets breathless at night sometimes',
  'I have noticed it',
  'Thank you. That is helpful. Do you need extra pillows to sleep?',
  'No, one pillow is enough',
  'The breathlessness at night is rare',
  'Now let me examine you',
  'The nurse measured your blood pressure at 152/94, and your pulse is 88',
  'Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs',
  'So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious, but we must rule out the heart first',
  'Is it a heart attack?',
  'Dr',
  'I do not think you are having a heart attack now, but we need tests',
  'I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes',
  'I am also starting Aspirin 75mg once daily after food',
  'Okay. Is aspirin safe with my other tablets?',
  'Yes',
  'It is safe with metformin and atorvastatin',
  'take it after breakfast',
  'Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait',
  'Understood. I will go to the emergency department if that happens',
  'Please avoid climbing stairs quickly and heavy exercise until we have the results',
  'Please come back to me today with the results',
  'Thank you, Dr. I will come back after the tests',
];
const e1Grounding: TurnGrounding = { transcript: E1_FINALS.join(' ') };
/** Through the family-history answer (the 138.5 s flush). */
const e1FamilyGrounding: TurnGrounding = { transcript: E1_FINALS.slice(0, 31).join(' ') };

const E1_RECORD =
  'Earlier record (2026-06-20): Type 2 diabetes, was on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started. Occasional palpitations reported previously.';

describe('(a) a narrated question is not a finding; a denied family history is stated as a denial', () => {
  it('the r15 frame: the question goes, and the patient’s denial is written', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ family_history: 'Family history of heart disease: Patient asked about parents or brothers having heart attacks.' }),
      e1Compiled,
      e1FamilyGrounding,
    );
    expect(e1Body(applied.sections, 'family_history')).toBe('No family history of heart disease.');
  });

  it('beside the relative’s own history the denial is added once', () => {
    const applied = applyTurn(
      e1Note({ family_history: 'Mother had diabetes.' }),
      e1Turn({ family_history: 'Family history of heart disease: Patient asked about parents or brothers having heart attacks.' }),
      e1Compiled,
      e1FamilyGrounding,
    );
    expect(e1Body(applied.sections, 'family_history')).toBe('Mother had diabetes.\n\nNo family history of heart disease.');
  });

  it('a section that already states the denial gets nothing more', () => {
    const applied = applyTurn(
      e1Note({ family_history: 'No family history of heart disease. Mother had diabetes.' }),
      e1Turn({ family_history: 'The doctor asked about heart attacks in parents or brothers.' }),
      e1Compiled,
      e1FamilyGrounding,
    );
    expect(e1Body(applied.sections, 'family_history')).toBe('No family history of heart disease. Mother had diabetes.');
    expect(applied.writes.filter((write) => write.sectionKey === 'family_history')).toEqual([]);
  });

  it('with no denial in the transcript the question goes and nothing is invented', () => {
    const applied = applyTurn(e1Note(), e1Turn({ family_history: 'Patient was asked about heart disease in the family.' }), e1Compiled, {
      transcript: 'Is there any family history of heart disease? My father had a heart attack at sixty',
    });
    expect(e1Body(applied.sections, 'family_history')).toBe('');
  });

  it('a narrated question in any section goes; the patient’s own question about a drug stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        history_of_illness: 'The doctor asked about chest pain at rest or at night. Chest tightness occurs only on walking fast or climbing.',
        patient_education_consent: 'The patient asked if aspirin is safe with the other tablets.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('Chest tightness occurs only on walking fast or climbing.');
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('The patient asked if aspirin is safe with the other tablets.');
  });
});

describe('(b) the clinic record stands once, in its home section', () => {
  it('the r15 frames: History of Illness and Treatment History do not repeat what Past Medical History holds', () => {
    const applied = applyTurn(
      e1Note({ past_medical_surgical_history: E1_RECORD }),
      e1Turn({
        history_of_illness:
          'Earlier record (2026-06-20): HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started. Occasional palpitations reported previously.',
        treatment_history: 'Earlier record (2026-06-20): Atorvastatin 10 mg HS started.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('');
    expect(e1Body(applied.sections, 'treatment_history')).toBe('');
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(E1_RECORD);
  });

  it('the r15 first turn: the record in Past Medical History and Medications at once — Medications drops it', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        past_medical_surgical_history: E1_RECORD,
        medications_allergies: 'Earlier record (2026-06-20): Metformin 500 mg BD. Atorvastatin 10 mg HS started.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(E1_RECORD);
    // The allergy the transcript states still lands there (TASK-1075 item 4).
    expect(e1Body(applied.sections, 'medications_allergies')).toBe('Allergy stated today: penicillin.');
  });

  it('what the home does not hold stays, under the record label', () => {
    const applied = applyTurn(
      e1Note({ past_medical_surgical_history: E1_RECORD }),
      e1Turn({ history_of_illness: 'Earlier record (2026-06-20): Occasional palpitations reported previously. Knee replacement in 2019.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'history_of_illness')).toBe('Earlier record (2026-06-20): Knee replacement in 2019.');
  });

  it('today’s statements are never taken for the record', () => {
    const applied = applyTurn(
      e1Note({ past_medical_surgical_history: E1_RECORD }),
      e1Turn({ medications_allergies: 'Metformin 500 mg twice daily. Atorvastatin 10 mg at night.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'medications_allergies')).toBe(
      'Metformin 500 mg twice daily. Atorvastatin 10 mg at night. Allergy stated today: penicillin.',
    );
  });

  it('with no history section the record stays where it was written', () => {
    const compiled = compileDocumentTemplate({
      title: 'Short',
      sections: [
        { key: 'subjective', title: 'Subjective', instruction: '- S', form: 'PROSE' },
        { key: 'medications', title: 'Medications', instruction: '- M', form: 'PROSE' },
      ],
    } as never);
    const applied = applyTurn(
      [
        { title: 'Subjective', content: E1_RECORD },
        { title: 'Medications', content: '' },
      ],
      { medications: { addition: 'Earlier record (2026-06-20): Metformin 500 mg BD.' } },
      compiled,
      e1Grounding,
    );
    expect(applied.sections[1]!.content).toBe('Earlier record (2026-06-20): Metformin 500 mg BD.');
  });
});

describe('(c) the doctor’s orders reach the plan; an acknowledgement is not note text', () => {
  const ORDERS = 'Ordering an ECG and a troponin blood test today, and an HbA1c for diabetes. Starting Aspirin 75mg once daily after food.';
  // TASK-1092 gfix2 — since wave-3 lane W3C (F9, owner: "the safety net cut mid-sentence") a safety-net
  // lead written without its destination clause is written whole from the transcript, in its place.
  // TASK-1092 wave-6 lane B (e2e r20) — with the net's closing "Do not wait" (it stood alone in Education).
  const WHOLE_NET =
    'Advised: very important if the chest pain comes at rest; lasts more than 15 minutes, or the patient feels sweaty or faint, go straight to the emergency department; do not wait.';

  it('the r15 frame: the plan held only the safety net — the stated orders are added, "Understood" comes off', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ plan_of_care: 'Very important if the chest pain comes at rest. Do not wait Understood.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'plan_of_care')).toBe(`${WHOLE_NET} ${ORDERS}`);
  });

  // TASK-1079 r17 lane L (a) — was "a plan that already holds an order is left to the model": that
  // stand-down is what lost the ECG / troponin / HbA1c order in e2e r16 (the aspirin was there). The
  // orders the plan already names are not repeated; the ones it lacks are added.
  it('a plan that already names an order is not given it again — the order it lacks is added', () => {
    const applied = applyTurn(
      e1Note({ plan_of_care: 'ECG, troponin and HbA1c ordered today.' }),
      e1Turn({ plan_of_care: 'Very important if the chest pain comes at rest.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'plan_of_care')).toBe(
      `ECG, troponin and HbA1c ordered today.\n\n${WHOLE_NET} Starting Aspirin 75mg once daily after food.`,
    );
  });

  it('before any order is stated nothing is added', () => {
    const applied = applyTurn(e1Note(), e1Turn({ plan_of_care: 'Rule out the heart first.' }), e1Compiled, {
      transcript: E1_FINALS.slice(0, 38).join(' '),
    });
    expect(e1Body(applied.sections, 'plan_of_care')).toBe('Rule out the heart first.');
  });

  it('a sentence that is only an acknowledgement goes; "The patient understood" stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ patient_education_consent: 'Understood. The patient understood the warning signs.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'patient_education_consent')).toBe('The patient understood the warning signs.');
  });
});

describe('(e) small talk is not a clinical statement', () => {
  it('the r15 UI line goes; the complaint beside it stays', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        presenting_complaints:
          'Patient reported being okay and a bit tired due to terrible traffic this morning. Tightness in the chest for the last two days.',
      }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'presenting_complaints')).toBe('Tightness in the chest for the last two days.');
  });

  it('a road traffic accident is history, not small talk', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ past_medical_surgical_history: 'Road traffic accident in 2015 with a fractured femur.' }),
      e1Compiled,
      e1Grounding,
    );
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe('Road traffic accident in 2015 with a fractured femur.');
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

/** Encounter 2's finals through the 52.7 s flush (`e2-R15B.jsonl`). */
const E2_FINALS = [
  'Welcome back!',
  'Please sit down. Did the tests go smoothly?',
  'Yes, Dr., It took some time at the lab, but it is done.',
  'Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal.',
  'That is a relief.',
  'Your HbA1c is 9.2%. So your diabetes is not well controlled.',
  'I have not been careful with sweets recently, I must admit.',
  'I understand. How is the chest tightness since this morning?',
  'A little better. I have not climbed stairs since then.',
  'Any tightness at all while walking from the lab to here',
  'Only a little when I walked fast from the parking area, it went away in a minute',
];
const e2Grounding: TurnGrounding = { transcript: E2_FINALS.join(' ') };

const ECG_TROPONIN = 'The ECG was normal with no signs of a heart attack. The troponin level was 12, which is normal.';
const FINDINGS_HBA1C = "The HbA1c level was 9.2%, indicating that the patient's diabetes is not well controlled due to recent consumption of sweets.";

describe('(d) a result stands once, in the results', () => {
  it('the r15 turn: HbA1c leaves Presenting Complaints and Treatment History; New Findings keeps it', () => {
    const applied = applyTurn(
      e2Note({ investigations_compared: 'The patient confirmed that the tests ordered at the earlier visit were completed.' }),
      e2Turn({
        presenting_complaints_updates:
          'Patient reported that the HbA1c is 9.2%, indicating diabetes is not well controlled due to recent care with sweets.',
        investigations_compared: ECG_TROPONIN,
        treatment_history_response: 'HbA1c was noted to be 9.2%, indicating diabetes is not well controlled due to recent care with sweets.',
        new_findings_complications: FINDINGS_HBA1C,
      }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('');
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe('');
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe(FINDINGS_HBA1C);
    expect(e2Body(applied.sections, 'investigations_compared')).toBe(
      `The patient confirmed that the tests ordered at the earlier visit were completed.\n\n${ECG_TROPONIN}`,
    );
  });

  it('a result the results do not hold stays where it was written', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({ presenting_complaints_updates: 'HbA1c is 9.2%. The chest tightness is a little better.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('HbA1c is 9.2%. The chest tightness is a little better.');
  });

  it('the review of the previous plan keeps the results of the tests it ordered', () => {
    const applied = applyTurn(
      e2Note({ investigations_compared: 'HbA1c 9.2%.' }),
      e2Turn({ review_of_previous_plan_adherence: 'The tests were done: HbA1c 9.2%.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'review_of_previous_plan_adherence')).toBe('The tests were done: HbA1c 9.2%.');
  });

  it('a result the investigations already hold is not repeated under New Findings', () => {
    const applied = applyTurn(
      e2Note({ investigations_compared: 'HbA1c 9.2%, up from 7.8%.' }),
      e2Turn({ new_findings_complications: 'HbA1c is 9.2%. Mild ankle swelling.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('Mild ankle swelling.');
  });

  it('an order for a test is not a result', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({ treatment_history_response: 'A repeat HbA1c will be ordered in three months.' }),
      e2Compiled,
      e2Grounding,
    );
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe('A repeat HbA1c will be ordered in three months.');
  });
});
