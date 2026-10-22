/**
 * TASK-1079 round-13 lane V (e2e r13, ArcaAI BREN, consultation 01a15366…) — the live note. Strings are
 * the `section.patch` frames of `.e2e-tools/t1079/e1-E13A.jsonl` (encounter 1, new visit) and
 * `e2-E13B.jsonl` (encounter 2, revisit); the transcripts are those runs' finals.
 *
 * (a) "Prior history includes occasional dizziness and known hypertension on amlodipine 5 mg once daily."
 *     — two clinic visits' history, unlabelled, its medicine stated as current.
 * (b) "General Exam: BP 150/95 mmHg (Earlier record)." — the BP the doctor read out today, labelled as
 *     the earlier record, under the template's exam sub-heading.
 * (c) The history sentence written again under Plan of Care.
 * (d) "No vital has been stated in this encounter yet." — the prompt's own line, while the encounter's
 *     measured vitals (BP 142/90 · HR 78, sent at open) were never written.
 * (e) "The tightness is a bit better today" in three sections; the plan sentence in Presenting Complaints.
 * (f) "Imaging: Advised MRI Brain (from prior record)." under Investigations.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const PREVIOUS_VISITS =
  '2026-03-03 · NEUROLOGY · Dr. JAMES HOWLETT · PATIENT CASE SHEET\n' +
  'Patient reports occasional dizziness. Neurological exam within normal limits. Advised MRI Brain.\n\n' +
  '2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\n' +
  'Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg once daily. BP 138/88. ' +
  'Allergy: penicillin (rash). Plan: review with reports after lipid profile.';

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

const E1_FINALS = [
  'Good Morning. What brings you in today?',
  'I have had chest tightness for two days, mostly when I climb the stairs',
  'Do you have any allergies to medicines?',
  'and yes.',
  'I am allergic to penicillin. It gives me a rash.',
  'What medicines do you take regularly?',
  'Metformin five hundred milligrams twice daily for my diabetes',
  'Your blood pressure today is 150/95.',
  'which is high.',
  'I am sending you for an ECG and a troponin blood test now.',
  'Please come back to me with the results.',
];
/** The vitals ALaaS sent at open (`formatClientVitalsForPrompt`): measured at this visit, undated. */
const E1_OPEN_VITALS = 'BP 150/95 mmHg · HR 84 bpm';
const e1Turn1Grounding: TurnGrounding = {
  transcript: E1_FINALS.slice(0, 5).join(' '),
  clinicVitals: E1_OPEN_VITALS,
  previousVisits: PREVIOUS_VISITS,
};
const e1Turn2Grounding: TurnGrounding = { transcript: E1_FINALS.join(' '), clinicVitals: E1_OPEN_VITALS, previousVisits: PREVIOUS_VISITS };

const HISTORY_LINE = 'Prior history includes occasional dizziness and known hypertension on amlodipine 5 mg once daily.';
const HISTORY_LABELLED = 'Earlier record (2026-03-03, 2025-11-14): Occasional dizziness and known hypertension, was on amlodipine 5 mg once daily.';
const MRI_LABELLED = 'Earlier record (2026-03-03): Imaging: Advised MRI Brain.';

describe('(a) clinic history written as "Prior history includes …" is labelled, and its medicine is not current', () => {
  it('the r13 line: labelled with both visits’ dates, "on amlodipine" → "was on amlodipine"', () => {
    const applied = applyTurn(e1Note(), e1Turn({ past_medical_surgical_history: HISTORY_LINE }), e1Compiled, e1Turn1Grounding);
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(HISTORY_LABELLED);
  });

  it('one visit’s history keeps that visit’s date alone', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ past_medical_surgical_history: 'Past history of known hypertension on amlodipine 5 mg once daily.' }),
      e1Compiled,
      e1Turn1Grounding,
    );
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(
      'Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily.',
    );
  });

  it('what today’s transcript says is not labelled', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({ past_medical_surgical_history: 'Chest tightness for two days, mostly when climbing stairs.' }),
      e1Compiled,
      e1Turn1Grounding,
    );
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe('Chest tightness for two days, mostly when climbing stairs.');
  });
});

describe('(f) a clinic record under Investigations is labelled and written under the history section', () => {
  it('the r13 line: "(from prior record)" becomes the dated label, and the line moves to Past Medical History', () => {
    const applied = applyTurn(e1Note(), e1Turn({ investigations: 'Imaging: Advised MRI Brain (from prior record).' }), e1Compiled, e1Turn1Grounding);
    expect(e1Body(applied.sections, 'investigations')).toBe('');
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(MRI_LABELLED);
  });

  it('today’s orders stay in Investigations', () => {
    const applied = applyTurn(
      e1Note({ past_medical_surgical_history: `${HISTORY_LABELLED}\n\n${MRI_LABELLED}` }),
      e1Turn({ investigations: 'ECG and troponin blood test ordered.' }),
      e1Compiled,
      e1Turn2Grounding,
    );
    expect(e1Body(applied.sections, 'investigations')).toBe('ECG and troponin blood test ordered.');
  });
});

describe('(b) a reading today states is today’s exam reading, without "Earlier record" or the sub-heading', () => {
  it('the r13 line: "General Exam: BP 150/95 mmHg (Earlier record)." → "BP 150/95 mmHg."', () => {
    const applied = applyTurn(
      e1Note({ physical_examination: 'Systemic findings: Not discussed.\n\nBP 150/95 mmHg, HR 84 bpm.' }),
      e1Turn({ physical_examination: 'General Exam: BP 150/95 mmHg (Earlier record).' }),
      e1Compiled,
      e1Turn2Grounding,
    );
    const exam = e1Body(applied.sections, 'physical_examination');
    expect(exam).not.toMatch(/earlier record/i);
    expect(exam).not.toMatch(/general exam/i);
    // Already written, so not written twice.
    expect(exam).toBe('Systemic findings: Not discussed.\n\nBP 150/95 mmHg, HR 84 bpm.');
  });

  it('written fresh: the label and the sub-heading come off, the reading stays', () => {
    const applied = applyTurn(
      e1Note({ physical_examination: 'Systemic findings: Not discussed.' }),
      e1Turn({ physical_examination: 'General Exam: BP 150/95 mmHg (Earlier record).' }),
      e1Compiled,
      { transcript: E1_FINALS.join(' '), previousVisits: PREVIOUS_VISITS },
    );
    // TASK-1092 wave-6 lane B (e2e r20, owner round-20 review) — a labelled "Not discussed" placeholder is no
    // note text: alone in its section it is replaced by the first real statement.
    expect(e1Body(applied.sections, 'physical_examination')).toBe('BP 150/95 mmHg.');
  });

  it('a reading the earlier record DOES carry keeps its label', () => {
    const applied = applyTurn(e1Note(), e1Turn({ physical_examination: 'BP 138/88 mmHg (Earlier record).' }), e1Compiled, {
      transcript: 'Your BP last time was 138/88.',
      previousVisits: PREVIOUS_VISITS,
    });
    expect(e1Body(applied.sections, 'physical_examination')).toBe('BP 138/88 mmHg (Earlier record).');
  });

  it('a finding under the sub-heading keeps it', () => {
    const applied = applyTurn(e1Note(), e1Turn({ physical_examination: 'General Exam: Chest clear.' }), e1Compiled, e1Turn2Grounding);
    expect(e1Body(applied.sections, 'physical_examination')).toMatch(/^General Exam: Chest clear\./);
  });
});

describe('(c) a history sentence never goes into the plan', () => {
  it('the r13 turn 2: the plan keeps the order, the history copy goes', () => {
    const applied = applyTurn(
      e1Note({ past_medical_surgical_history: `${HISTORY_LABELLED}\n\n${MRI_LABELLED}`, plan_of_care: 'Surgical/Procedural: Not discussed.' }),
      e1Turn({ plan_of_care: `The clinician ordered an ECG and a troponin blood test.\n\n${HISTORY_LINE}` }),
      e1Compiled,
      e1Turn2Grounding,
    );
    // TASK-1092 wave-6 lane B (e2e r20, owner round-20 review) — a labelled "Not discussed" placeholder is no
    // note text: alone in its section it is replaced by the first real statement.
    expect(e1Body(applied.sections, 'plan_of_care')).toBe('The clinician ordered an ECG and a troponin blood test.');
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(`${HISTORY_LABELLED}\n\n${MRI_LABELLED}`);
    expect(applied.writes.map((write) => write.sectionKey)).not.toContain('past_medical_surgical_history');
  });

  it('a history sentence the history section does not hold yet moves there', () => {
    const applied = applyTurn(e1Note(), e1Turn({ plan_of_care: `Review in four weeks. ${HISTORY_LINE}` }), e1Compiled, e1Turn2Grounding);
    expect(e1Body(applied.sections, 'plan_of_care')).toBe('Review in four weeks. Sending the patient for an ECG and a troponin blood test now.');
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(HISTORY_LABELLED);
  });
});

describe('r13 encounter 1, turn 1 as the run wrote it', () => {
  it('history labelled, the clinic MRI under history, the measured vitals in the exam', () => {
    const applied = applyTurn(
      e1Note(),
      e1Turn({
        patient_demographics: 'Name: Not stated',
        presenting_complaints: 'Chest tightness for two days, mostly when climbing stairs.',
        past_medical_surgical_history: HISTORY_LINE,
        medications_allergies: 'Patient has an allergy to medicines.',
        physical_examination: 'Systemic findings: Not discussed.',
        investigations: 'Imaging: Advised MRI Brain (from prior record).',
      }),
      e1Compiled,
      e1Turn1Grounding,
    );
    expect(e1Body(applied.sections, 'past_medical_surgical_history')).toBe(`${HISTORY_LABELLED} ${MRI_LABELLED}`);
    expect(e1Body(applied.sections, 'investigations')).toBe('');
    // TASK-1092 wave-6 lane B (e2e r20, owner round-20 review) — a labelled "Not discussed" placeholder is no
    // note text: alone in its section it is replaced by the first real statement.
    expect(e1Body(applied.sections, 'physical_examination')).toBe('BP 150/95 mmHg, HR 84 bpm.');
    expect(e1Body(applied.sections, 'patient_demographics')).toBe('');
    expect(e1Body(applied.sections, 'presenting_complaints')).toBe('Chest tightness for two days, mostly when climbing stairs.');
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

const E2_FINALS = [
  'Welcome back!',
  'Your ECG is normal and the troponin is 12, which is normal.',
  'That is a relief.',
  'The tightness is a bit better today.',
  'Your sugars are high, so I am increasing Metformin to one thousand milligrams twice daily.',
  'I am also starting amlodipine 5mg once daily for the blood pressure.',
  'Okay, Dr., should I come back?',
  'Yes.',
  'review in four weeks.',
  'and come earlier if the chest pain gets worse.',
];
const E2_OPEN_VITALS = 'BP 142/90 mmHg · HR 78 bpm';
const e2Turn1Grounding: TurnGrounding = {
  transcript: E2_FINALS.slice(0, 4).join(' '),
  clinicVitals: E2_OPEN_VITALS,
  previousVisits: PREVIOUS_VISITS,
};
const e2Turn2Grounding: TurnGrounding = { transcript: E2_FINALS.join(' '), clinicVitals: E2_OPEN_VITALS, previousVisits: PREVIOUS_VISITS };

const E2_TURN1 = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '2 minutes',
  review_of_previous_plan_adherence: 'The ECG was normal and the troponin was 12, which is normal. The tightness is a bit better today.',
  presenting_complaints_updates: 'The chest tightness is a bit better today.',
  investigations_compared: 'ECG was normal and the troponin was 12, which is normal.',
  new_findings_complications: 'The tightness is a bit better today.',
} as const;
const E2_AFTER_TURN1 = {
  patient_identifiers: 'Name: Not stated',
  interval_since_last_visit: '2 minutes',
  review_of_previous_plan_adherence: 'The ECG was normal and the troponin was 12, which is normal.',
  presenting_complaints_updates: 'The chest tightness is a bit better today.',
  investigations_compared: 'ECG was normal and the troponin was 12, which is normal.',
} as const;

describe('(d) the encounter’s measured vitals, never a "not stated yet" line', () => {
  it('the r13 line: "No vital has been stated in this encounter yet." → the open vitals', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ clinical_examination_updates: 'No vital has been stated in this encounter yet.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'clinical_examination_updates')).toBe('BP 142/90 mmHg, HR 78 bpm.');
  });

  it('the model writing the measured reading itself keeps it (it is today’s, not a reference copy)', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ clinical_examination_updates: 'BP 142/90 mmHg, HR 78 bpm.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'clinical_examination_updates')).toBe('BP 142/90 mmHg, HR 78 bpm.');
  });

  it('a dated clinic set is the earlier record: the meta line goes and nothing is written in its place', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ clinical_examination_updates: 'No vital has been stated in this encounter yet.' }),
      e2Compiled,
      { ...e2Turn2Grounding, clinicVitals: 'BP 142/90 mmHg · HR 78 bpm · recorded 2025-06-20' },
    );
    expect(e2Body(applied.sections, 'clinical_examination_updates')).toBe('');
  });

  it('a pertinent negative is not a meta line', () => {
    const applied = applyTurn(e2Note(), e2Turn({ new_findings_complications: 'No fever has been reported.' }), e2Compiled, e2Turn2Grounding);
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('No fever has been reported.');
  });
});

describe('(e) a live sentence stands in its best section only', () => {
  it('the r13 turn 1: the complaint stays in Presenting Complaints only', () => {
    const applied = applyTurn(e2Note(), e2Turn(E2_TURN1), e2Compiled, e2Turn1Grounding);
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('The chest tightness is a bit better today.');
    expect(e2Body(applied.sections, 'review_of_previous_plan_adherence')).toBe('The ECG was normal and the troponin was 12, which is normal.');
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('');
    expect(e2Body(applied.sections, 'investigations_compared')).toBe('ECG was normal and the troponin was 12, which is normal.');
  });

  it('a later turn repeating a stored complaint elsewhere is not written there', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ new_findings_complications: 'The tightness is a bit better today.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('');
  });

  it('the r13 turn 2: the plan sentence leaves Presenting Complaints, the plan states it once', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({
        presenting_complaints_updates:
          'Sugars are high, increasing Metformin to one thousand milligrams twice daily. Starting amlodipine 5mg once daily for the blood pressure.',
        treatment_history_response: 'Metformin was increased to one thousand milligrams twice daily.',
        plan_of_care_current:
          'Metformin was increased to one thousand milligrams twice daily. Amlodipine 5mg once daily for blood pressure was started.',
        follow_up_monitoring_strategy: 'Review in four weeks and come earlier if the chest pain gets worse.',
      }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('The chest tightness is a bit better today.');
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(
      'Metformin was increased to one thousand milligrams twice daily. Amlodipine 5mg once daily for blood pressure was started.',
    );
    // Treatment history legitimately restates the drug the plan names.
    expect(e2Body(applied.sections, 'treatment_history_response')).toBe('Metformin was increased to one thousand milligrams twice daily.');
  });

  // TASK-1092 gfix — since lane N2 (F9 e) every turn that writes restates the transcript's stated orders
  // into the plan, not only a turn that writes the plan: the plan now also carries the metformin order
  // this encounter stated. What this case pins is unchanged — the sentence leaves Presenting Complaints
  // and the plan states it ONCE.
  it('a plan sentence in Presenting Complaints the plan does not hold moves to the plan', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ presenting_complaints_updates: 'Starting amlodipine 5mg once daily for the blood pressure.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('The chest tightness is a bit better today.');
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(
      'Increasing Metformin to one thousand milligrams twice daily, sugars are high. Starting amlodipine 5mg once daily for the blood pressure.',
    );
  });

  // TASK-1092 gfix — the N2 order restated from the transcript says "one thousand milligrams"; the moved
  // sentence says "1000 mg". The two are one order: the move must not write it a second time.
  it('a moved plan sentence with its dose in digits is not written beside the stated order in words', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ presenting_complaints_updates: 'Metformin was increased to 1000 mg twice daily. Amlodipine 5mg daily was started.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('The chest tightness is a bit better today.');
    expect(e2Body(applied.sections, 'plan_of_care_current')).toBe(
      'Increasing Metformin to one thousand milligrams twice daily, sugars are high. Starting amlodipine 5mg once daily for the blood pressure.',
    );
  });

  it('a patient-reported medicine in Presenting Complaints is not a plan', () => {
    const applied = applyTurn(
      e2Note(),
      e2Turn({ presenting_complaints_updates: 'Takes metformin 500 mg twice daily for diabetes.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'presenting_complaints_updates')).toBe('Takes metformin 500 mg twice daily for diabetes.');
  });

  it('a complaint written only outside Presenting Complaints stays where it was written', () => {
    const applied = applyTurn(e2Note(), e2Turn({ new_findings_complications: 'The tightness is a bit better today.' }), e2Compiled, e2Turn1Grounding);
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('The tightness is a bit better today.');
  });

  it('a changed word is new text, not a repeat', () => {
    const applied = applyTurn(
      e2Note(E2_AFTER_TURN1),
      e2Turn({ new_findings_complications: 'The tightness is a bit worse on exertion today.' }),
      e2Compiled,
      e2Turn2Grounding,
    );
    expect(e2Body(applied.sections, 'new_findings_complications')).toBe('The tightness is a bit worse on exertion today.');
  });
});
