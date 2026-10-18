/**
 * TASK-1074 (e2e r3, ArcaAI BREN) — the live draft's merge.
 *
 * Item 3 (L2 enc 2): "Treatment History & Response (chemo/hormonal/targeted), RAI doses,
 *   levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs: Metformin was
 *   increased …" — the section's own heading run into the tail of its guidance line, as a lead-in —
 *   and "Follow-Up & Monitoring Strategy: The plan included …" (the section repeating its own heading)
 *   both survived the TASK-1073 guard, which matched whole guidance lines and sentences only.
 * Item 4 (owner decision 2026-10-18, amends TASK-1001 "flag, never drop" for repeats): repeated live
 *   content is ROUTED to its home section and same-section verbatim repeats are COLLAPSED — L3's
 *   "The tightness is a bit better today" ×13 in Presenting Complaints, a bulleted restatement of a
 *   sentence the section already held, complaint text under Patient Demographics, medication text in
 *   demographics. Cross-section near-duplicates with no determinable home keep the flag.
 * Items 2 + 5: the clinic's dated vitals ("SpO2 was 98%" from Recent Vitals 2025-06-20) and dated
 *   clinic text ("To perform TG, ATG review with reports on 17/07/2025", "High Risk consent required,
 *   ICU") were written into today's sections. They are reference, like the same-day prequel.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, parseTurnJson, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const REVISIT = [
  {
    key: 'patient_identifiers',
    title: 'Patient Identifiers',
    instruction: '- SOURCE: encounter metadata.\n- Name, age, sex, hospital number',
  },
  {
    key: 'presenting_complaints_updates',
    title: 'Presenting Complaints & Updates',
    instruction: "- SOURCE: today's transcript only.\n- New or changed symptoms since the last visit",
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
      "- SOURCE: today's transcript; the prior record may supply regimen detail referred to today, dated.\n- Ongoing systemic therapy (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs",
  },
  {
    key: 'medications_allergies',
    title: 'Medications & Allergies',
    instruction: '- Current medications with doses; allergies with reactions',
  },
  {
    key: 'plan_of_care_current',
    title: 'Plan of Care – Current',
    instruction:
      "- SOURCE: today's transcript only.\n- Management plan from **this** encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, **investigations ordered today**",
  },
  {
    key: 'follow_up_monitoring_strategy',
    title: 'Follow-Up & Monitoring Strategy',
    instruction: "- SOURCE: today's transcript only.\n- Next review interval; monitoring parameters (labs/imaging)",
  },
  {
    key: 'patient_education_consent',
    title: 'Patient Education & Consent',
    instruction: "- SOURCE: today's transcript only.\n- Counseling provided, return precautions; consent updates",
  },
] as const;

type Key = (typeof REVISIT)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: REVISIT.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const raw = (key: Key, addition: string) =>
  JSON.stringify(
    Object.fromEntries(REVISIT.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );
const parsedAddition = (key: Key, text: string) => (parseTurnJson(raw(key, text), compiled)?.[key] as { addition?: string } | undefined)?.addition;

const note = (bodies: Partial<Record<Key, string>> = {}) => REVISIT.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[REVISIT.findIndex((section) => section.key === key)]!.content ?? '';

describe('item 3 — a heading-guidance line is not content', () => {
  it('the heading run into the tail of its guidance line, as a lead-in, goes; the clinical text stays', () => {
    expect(
      parsedAddition(
        'treatment_history_response',
        'Treatment History & Response (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs: Metformin was increased to one thousand milligrams twice daily due to high sugars.',
      ),
    ).toBe('Metformin was increased to one thousand milligrams twice daily due to high sugars.');
  });

  it('the same heading-guidance line on a line of its own goes', () => {
    expect(
      parsedAddition(
        'treatment_history_response',
        'Treatment History & Response (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs:\nMetformin was increased to one thousand milligrams twice daily.',
      ),
    ).toBe('Metformin was increased to one thousand milligrams twice daily.');
  });

  it('a section repeating its own heading — as a lead-in or as a whole line — keeps only its content', () => {
    expect(parsedAddition('follow_up_monitoring_strategy', 'Follow-Up & Monitoring Strategy: Review in four weeks.')).toBe('Review in four weeks.');
    expect(parsedAddition('follow_up_monitoring_strategy', 'Follow-Up & Monitoring Strategy\nReview in four weeks.')).toBe('Review in four weeks.');
  });

  it('the opening words of a guidance line used as a lead-in go', () => {
    expect(parsedAddition('plan_of_care_current', 'Management plan from this encounter: Amlodipine 5 mg once daily was started.')).toBe(
      'Amlodipine 5 mg once daily was started.',
    );
  });

  it('a short clinical lead-in that shares the guidance’s first words stays', () => {
    expect(parsedAddition('clinical_examination_updates', 'General Exam: Blood pressure was 150/95 mmHg.')).toBe(
      'General Exam: Blood pressure was 150/95 mmHg.',
    );
  });
});

describe('item 4 — same-section repeats collapse', () => {
  it('one addition repeating a sentence writes it once', () => {
    const turn: ParsedTurn = {
      presenting_complaints_updates: {
        addition: 'The tightness is a bit better today. The tightness is a bit better today. The tightness is a bit better today.',
      },
    };
    const applied = applyTurn(note(), turn, compiled);
    expect(bodyOf(applied.sections, 'presenting_complaints_updates')).toBe('The tightness is a bit better today.');
  });

  it('a first write (revision on an empty section) collapses its repeats too', () => {
    const turn: ParsedTurn = {
      presenting_complaints_updates: { revision: 'The tightness is a bit better today.\n\nThe tightness is a bit better today.' },
    };
    const applied = applyTurn(note(), turn, compiled);
    expect(bodyOf(applied.sections, 'presenting_complaints_updates')).toBe('The tightness is a bit better today.');
  });

  it('a bulleted restatement of a sentence the section holds is not appended', () => {
    const before = note({ patient_education_consent: 'Counselled to come earlier if the chest pain gets worse.' });
    const applied = applyTurn(
      before,
      { patient_education_consent: { addition: '- Counselled to come earlier if the chest pain gets worse.' } },
      compiled,
    );
    expect(bodyOf(applied.sections, 'patient_education_consent')).toBe('Counselled to come earlier if the chest pain gets worse.');
    expect(applied.writes).toHaveLength(0);
  });

  it('a sentence differing in a number is new', () => {
    const before = note({ medications_allergies: 'Metformin 500 mg twice daily.' });
    const applied = applyTurn(before, { medications_allergies: { addition: 'Metformin 1000 mg twice daily.' } }, compiled);
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('Metformin 500 mg twice daily.\n\nMetformin 1000 mg twice daily.');
  });
});

describe('item 4 — repeated content is routed to its home section', () => {
  it('complaint text written under the demographics section, already in its home, is not written again', () => {
    const before = note({ presenting_complaints_updates: 'The tightness is a bit better today.' });
    const applied = applyTurn(before, { patient_identifiers: { addition: 'Name: Not supplied. The tightness is a bit better today.' } }, compiled);
    expect(bodyOf(applied.sections, 'patient_identifiers')).toBe('Name: Not supplied.');
    expect(bodyOf(applied.sections, 'presenting_complaints_updates')).toBe('The tightness is a bit better today.');
  });

  it('complaint text under demographics that no section holds yet moves to the complaints section', () => {
    const applied = applyTurn(note(), { patient_identifiers: { addition: 'Chest tightness for two days, mostly on stairs.' } }, compiled);
    expect(bodyOf(applied.sections, 'patient_identifiers')).toBe('');
    expect(bodyOf(applied.sections, 'presenting_complaints_updates')).toBe('Chest tightness for two days, mostly on stairs.');
  });

  it('medication text under demographics moves out of it', () => {
    const applied = applyTurn(note(), { patient_identifiers: { addition: 'Age 54 years. Metformin 500 mg twice daily.' } }, compiled);
    expect(bodyOf(applied.sections, 'patient_identifiers')).toBe('Age 54 years.');
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('Metformin 500 mg twice daily.');
  });

  it('a prescription already in the plan is not written again into the medications section on a later turn', () => {
    const before = note({ plan_of_care_current: 'Starting amlodipine 5 mg once daily for the blood pressure.' });
    const applied = applyTurn(
      before,
      { medications_allergies: { addition: 'Starting amlodipine 5 mg once daily for the blood pressure.' } },
      compiled,
    );
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('');
  });

  it('the treatment-history section keeps a drug the plan also names (a history section legitimately repeats it)', () => {
    const before = note({ plan_of_care_current: 'Starting amlodipine 5 mg once daily for the blood pressure.' });
    const applied = applyTurn(
      before,
      { treatment_history_response: { addition: 'Starting amlodipine 5 mg once daily for the blood pressure.' } },
      compiled,
    );
    expect(bodyOf(applied.sections, 'treatment_history_response')).toBe('Starting amlodipine 5 mg once daily for the blood pressure.');
  });
});

describe('items 2 + 5 — the clinic’s dated record is reference in today’s sections', () => {
  const RECENT_VITALS = 'BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · recorded 2025-06-20';
  const PREVIOUS_VISITS =
    '2025-07-17 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\nPlan of Care\nto do tsh on 16/07/2025 and TG , ATG review with reports on 17/07/2025\n\n2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\nSpecial Requirements\nHigh Risk consent required,ICU';
  const TRANSCRIPT =
    'Welcome back. Your ECG is normal and the troponin is 12. Yes, review in four weeks, and come earlier if the chest pain gets worse.';
  const grounding: TurnGrounding = { transcript: TRANSCRIPT, clinicVitals: RECENT_VITALS, previousVisits: PREVIOUS_VISITS };

  it('a clinic vital the transcript does not state is dropped from the examination section; a stated one stays', () => {
    const turn: ParsedTurn = { clinical_examination_updates: { addition: 'SpO2 was 98%. The troponin is 12.' } };
    const applied = applyTurn(note(), turn, compiled, grounding);
    expect(bodyOf(applied.sections, 'clinical_examination_updates')).toBe('The troponin is 12.');
  });

  it('dated clinic text is dropped from the plan even when it shares a word with the transcript', () => {
    const turn: ParsedTurn = { plan_of_care_current: { addition: 'To perform TG, ATG review with reports on 17/07/2025. Review in four weeks.' } };
    const applied = applyTurn(note(), turn, compiled, grounding);
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('Review in four weeks.');
  });

  it('the consent section is a current section too', () => {
    const turn: ParsedTurn = {
      patient_education_consent: { addition: 'High Risk consent required, ICU. Come earlier if the chest pain gets worse.' },
    };
    const applied = applyTurn(note(), turn, compiled, grounding);
    expect(bodyOf(applied.sections, 'patient_education_consent')).toBe('Come earlier if the chest pain gets worse.');
  });
});
