/**
 * TASK-1079 round-9 lane V (e2e r9, ArcaAI BREN revisit, local stack) — the live note. Strings are
 * taken from `.e2e-tools/t1079/live-e2v1.json` / `e2-E1079D.jsonl` (consultation 01a1526e…, encounter 2).
 *
 * (a) The only live turn of encounter 2 ran with the transcript through "Yes." — the doctor had said
 *     "I am increasing Metformin to one thousand milligrams twice daily" and "I am also starting
 *     amlodipine 5mg once daily" — and Plan of Care – Current read "No plan was made today." The
 *     sentence is the template's own guidance ("If no plan was made today, omit this heading")
 *     written as content. A "no plan" negative never stands while the encounter states plan items:
 *     the stated plan is written instead.
 * (b) Investigations Compared read "Investigations (Previous vs Current): General Exam: ECG was normal
 *     and troponin was 12, which is normal." — an EXAMINATION sub-heading of the template on a result.
 *     A result is not an examination finding, whichever section it stands in.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'patient_identifiers', title: 'Patient Identifiers', instruction: '- Name, age, sex' },
  { key: 'interval_since_last_visit', title: 'Interval Since Last Visit', instruction: '- Time elapsed' },
  { key: 'review_of_previous_plan_adherence', title: 'Review of Previous Plan & Adherence', instruction: "- Summary of last visit's plan" },
  { key: 'presenting_complaints_updates', title: 'Presenting Complaints & Updates', instruction: '- New or ongoing issues' },
  { key: 'clinical_examination_updates', title: 'Clinical Examination Updates', instruction: '- General exam: vitals, systemic findings' },
  { key: 'investigations_compared', title: 'Investigations Compared', instruction: '- Compare current vs prior results' },
  { key: 'treatment_history_response', title: 'Treatment History & Response', instruction: '- Ongoing therapies' },
  { key: 'plan_of_care_current', title: 'Plan of Care – Current', instruction: '- New management plan from this encounter' },
  { key: 'follow_up_monitoring_strategy', title: 'Follow-Up & Monitoring Strategy', instruction: '- Next review interval' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** Encounter 2's finals through utt-7 — what the live turn was grounded in (`e2-E1079D.jsonl`). */
const ENC2 =
  'Welcome back! Your ECG is normal and the troponin is 12, which is normal. That is a relief. The tightness is a bit better today. ' +
  'Your sugars are high, so I am increasing Metformin to one thousand milligrams twice daily. ' +
  'I am also starting amlodipine 5mg once daily for the blood pressure Okay, Dr., should I come back? Yes.';
const grounding: TurnGrounding = { transcript: ENC2 };

describe('(a) a "no plan" negative never stands while the encounter states plan items', () => {
  it('the r9 turn: "No plan was made today." is replaced by the plan the doctor stated', () => {
    const applied = applyTurn(note(), turn({ plan_of_care_current: 'No plan was made today.' }), compiled, grounding);
    const plan = bodyOf(applied.sections, 'plan_of_care_current');
    expect(plan).not.toMatch(/no plan/i);
    expect(plan).toContain('increasing Metformin to one thousand milligrams twice daily');
    expect(plan).toContain('Starting amlodipine 5mg once daily for the blood pressure');
    expect(plan).toBe(
      'Sugars are high, increasing Metformin to one thousand milligrams twice daily. Starting amlodipine 5mg once daily for the blood pressure.',
    );
  });

  it('a negative beside plan items the model did write: the negative goes, the items stay verbatim', () => {
    const applied = applyTurn(
      note(),
      turn({
        plan_of_care_current: 'No changes to the plan were made today. Increase metformin to 1000 mg twice daily. Start amlodipine 5 mg once daily.',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('Increase metformin to 1000 mg twice daily. Start amlodipine 5 mg once daily.');
  });

  it('a negative an EARLIER turn stored is replaced, not appended beside, once the plan is stated', () => {
    const applied = applyTurn(
      note({ plan_of_care_current: 'No plan was made today.' }),
      turn({ plan_of_care_current: 'Increase metformin to 1000 mg twice daily.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('Increase metformin to 1000 mg twice daily. Starting amlodipine 5mg once daily for the blood pressure.');
    expect(applied.writes.find((write) => write.sectionKey === 'plan_of_care_current')?.mode).toBe('replace');
  });

  it('a stored negative is replaced by the stated plan even on a turn that wrote nothing there', () => {
    const applied = applyTurn(note({ plan_of_care_current: 'No plan was made today.' }), turn({}), compiled, grounding);
    const plan = bodyOf(applied.sections, 'plan_of_care_current');
    expect(plan).not.toMatch(/no plan/i);
    expect(plan).toContain('increasing Metformin to one thousand milligrams twice daily');
  });

  it('a plan already written is not written again from the transcript', () => {
    const applied = applyTurn(
      note({ plan_of_care_current: 'Increase Metformin to one thousand milligrams twice daily. Start amlodipine 5mg once daily.' }),
      turn({ plan_of_care_current: 'No new plan was made.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe(
      'Increase Metformin to one thousand milligrams twice daily. Start amlodipine 5mg once daily.',
    );
  });

  it('an encounter that has stated no plan item keeps the negative (it is not this guard’s call)', () => {
    const history: TurnGrounding = { transcript: 'Welcome back! The tightness is a bit better today. Should I come back?' };
    const applied = applyTurn(note(), turn({ plan_of_care_current: 'No plan was made today.' }), compiled, history);
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('No plan was made today.');
  });

  // TASK-1092 gfix — since lane N2 (F9 e) a turn that writes anything restates the encounter's stated
  // orders into the current plan, so that section is no longer empty here. What this case pins is that
  // the previous-plan negative is neither dropped from its own section nor carried into the current plan.
  it('the review of the PREVIOUS plan is not the current plan section', () => {
    const applied = applyTurn(note(), turn({ review_of_previous_plan_adherence: 'No plan was made at the last visit.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'review_of_previous_plan_adherence')).toBe('No plan was made at the last visit.');
    expect(bodyOf(applied.sections, 'plan_of_care_current')).not.toMatch(/no plan/i);
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe(
      'Increasing Metformin to one thousand milligrams twice daily, sugars are high. Starting amlodipine 5mg once daily for the blood pressure.',
    );
  });

  it('without the transcript there is nothing to judge against: the turn is folded as written', () => {
    const applied = applyTurn(note(), turn({ plan_of_care_current: 'No plan was made today.' }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care_current')).toBe('No plan was made today.');
  });
});

describe('(b) an examination sub-heading never carries a result', () => {
  it('the r9 Investigations line: "General Exam:" comes off the ECG/troponin result', () => {
    const applied = applyTurn(
      note(),
      turn({ investigations_compared: 'Investigations (Previous vs Current): General Exam: ECG was normal and troponin was 12, which is normal.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'investigations_compared')).toBe(
      'Investigations (Previous vs Current): ECG was normal and troponin was 12, which is normal.',
    );
  });

  it('written under the exam with its sub-heading, the result moves to the results section without it', () => {
    const applied = applyTurn(
      note(),
      turn({ clinical_examination_updates: '**General Exam:** ECG was normal and troponin was 12, which is normal.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'clinical_examination_updates')).toBe('');
    expect(bodyOf(applied.sections, 'investigations_compared')).toBe('ECG was normal and troponin was 12, which is normal.');
  });

  it('a result under an exam sub-heading in any other section loses the sub-heading too', () => {
    const applied = applyTurn(
      note(),
      turn({ review_of_previous_plan_adherence: 'Local exam: ECG was normal and the troponin was 12.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'review_of_previous_plan_adherence')).toBe('ECG was normal and the troponin was 12.');
  });

  it('an examination finding under its sub-heading is untouched', () => {
    const applied = applyTurn(note(), turn({ investigations_compared: 'General Exam: chest clear, heart sounds normal.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'investigations_compared')).toBe('General Exam: chest clear, heart sounds normal.');
  });
});
