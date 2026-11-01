/**
 * TASK-1100 OD-3 / PB-4 (AC-13) — a nurse is `ATTENDANT`, not clinician, and a DECLARED role is judged
 * before the label text.
 *
 * Two of the six `CLINICIAN_SPEAKER` sites are driven end-to-end through `applyTurn`:
 *  - stated advice (`statedAdvice`): a "please …" line the clinician spoke is written into the plan;
 *  - question stems (`withoutClinicianQuestionsNarratedAsPatients`): a "The patient asked …" sentence
 *    whose words only the clinician's questions carry is the clinician's question, narrated, and goes.
 * The other four sites read the same predicate (`isClinicianUtterance`).
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'presenting_complaints', title: 'Presenting Complaints' },
  { key: 'plan_of_care', title: 'Plan of Care' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];
const compiled = compileDocumentTemplate({
  title: 'Consultation Note',
  sections: SECTIONS.map((section) => ({ ...section, instruction: `- ${section.title}`, form: 'PROSE' })),
} as never);
const note = () => SECTIONS.map((s) => ({ title: s.title, content: '' }));
const body = (sections: { title: string; content?: string }[], key: Key) => sections[SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

type Line = { text: string; speaker?: string; role?: 'CLINICIAN' | 'PATIENT' | 'ATTENDANT' | 'OTHER' };
const grounding = (lines: Line[]): TurnGrounding => ({ transcript: lines.map((l) => l.text).join(' '), utterances: lines });

const ADVICE = 'Please avoid heavy exercise until the results come back';
const adviceLines = (adviser: Omit<Line, 'text'>): Line[] => [
  { speaker: 'Patient', text: 'I have had a tightness in my chest for two days' },
  { ...adviser, text: ADVICE },
];
const planAfterAdvice = (adviser: Omit<Line, 'text'>) =>
  body(
    applyTurn(note(), turn({ presenting_complaints: 'Tightness in the chest for two days.' }), compiled, grounding(adviceLines(adviser))).sections,
    'plan_of_care',
  );

const NARRATED = 'The patient asked how long the tightness lasts and if it goes anywhere.';
const questionLines = (asker: Omit<Line, 'text'>): Line[] => [
  { ...asker, text: 'How long does the tightness last?' },
  { ...asker, text: 'And does it go anywhere?' },
  { speaker: 'Patient', text: 'It lasts maybe five minutes and goes away when I sit down' },
];
const complaintsAfterQuestions = (asker: Omit<Line, 'text'>) =>
  body(applyTurn(note(), turn({ presenting_complaints: NARRATED }), compiled, grounding(questionLines(asker))).sections, 'presenting_complaints');

describe('OD-3 — a "Nurse"-labelled line is not the clinician’s', () => {
  it('a "Nurse"-labelled advice line is not stated clinician advice (the plan gains nothing)', () => {
    expect(planAfterAdvice({ speaker: 'Nurse' })).not.toMatch(/heavy exercise/i);
  });

  it('a "Nurse" question does not add clinician question stems (the narrated question stays)', () => {
    expect(complaintsAfterQuestions({ speaker: 'Nurse' })).toBe(NARRATED);
  });

  it('the same advice from a "Doctor" line still reaches the plan', () => {
    expect(planAfterAdvice({ speaker: 'Doctor' })).toMatch(/avoid heavy exercise/i);
  });

  it('Doctor, Dr, Physician, Consultant, Provider and Surgeon labels are still clinician', () => {
    for (const speaker of ['Doctor', 'Dr Rao', 'Physician', 'Consultant', 'Provider', 'Surgeon', 'Clinician']) {
      expect(complaintsAfterQuestions({ speaker }), speaker).toBe('');
    }
  });
});

describe('OD-3 — a declared role beats the label text', () => {
  it('ATTENDANT labelled "Doctor" is not clinician', () => {
    expect(planAfterAdvice({ speaker: 'Doctor', role: 'ATTENDANT' })).not.toMatch(/heavy exercise/i);
    expect(complaintsAfterQuestions({ speaker: 'Doctor', role: 'ATTENDANT' })).toBe(NARRATED);
  });

  it('CLINICIAN labelled with text the regex does not know ("Mic A") is clinician', () => {
    expect(planAfterAdvice({ speaker: 'Mic A', role: 'CLINICIAN' })).toMatch(/avoid heavy exercise/i);
    expect(complaintsAfterQuestions({ speaker: 'Mic A', role: 'CLINICIAN' })).toBe('');
  });

  it('a role with no label text still counts as labelled', () => {
    expect(complaintsAfterQuestions({ role: 'CLINICIAN' })).toBe('');
  });

  it('no label and no role → nothing is judged (unchanged)', () => {
    expect(complaintsAfterQuestions({})).toBe(NARRATED);
  });
});
