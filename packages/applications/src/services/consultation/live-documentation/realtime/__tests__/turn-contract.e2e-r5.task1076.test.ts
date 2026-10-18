/**
 * TASK-1076 (e2e r5, ArcaAI BREN) — the live draft's merge.
 *
 * (a) After a page reload / reattach a replayed turn re-added a paragraph already in the section,
 *     sometimes cut off (L2 enc 1 Investigations: the full list, then "- Investigations reviewed
 *     included HbA1c … Creatinine, Serum of 0.81 mg/dL (on 18/06/2025)." — a truncated PREFIX of it).
 * (b) Live sections pasted transcript utterances verbatim ("Your sugars are high, so I am increasing
 *     metformin …" in Plan of Care / Treatment History).
 * (c) "**Local Exam:** Not examined today." — raw markdown emphasis in a live body.
 * (d) "Allergy: Allergic to penicillin?" — a stated fact carrying a question mark.
 * (e) "Medication changes were noted: T." — a dangling truncated fragment at section end.
 * (f) The "Also in Treatment History" duplicate flag started between "T." and "NEBICARD": the shared
 *     sentence splitter cut every drug line at its "T." abbreviation.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, crossSectionDuplicateAnnotations, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'presenting_complaints', title: 'Presenting Complaints', instruction: '- Chief complaint' },
  { key: 'personal_reproductive_history', title: 'Personal & Reproductive History', instruction: '- Personal history' },
  { key: 'treatment_history', title: 'Treatment History', instruction: '- Prior and current treatment' },
  { key: 'medications_allergies', title: 'Medications & Allergies', instruction: '- Current medications with doses; allergies with reactions' },
  { key: 'clinical_examination', title: 'Clinical Examination Updates', instruction: '- Examination today' },
  { key: 'investigations', title: 'Investigations', instruction: '- Results reviewed' },
  { key: 'plan_of_care', title: 'Plan of Care', instruction: '- Plan' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

const ENC2 =
  'Welcome back Your ECG is normal and the troponin is 12, which is normal That is a relief The tightness is a bit better today ' +
  'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily ' +
  'I am also starting amlodipine 5mg once daily for the blood pressure Okay, Dr., should I come back? ' +
  'Yes, review in four weeks and come earlier if the chest pain gets worse';

describe('(a) a replayed / cut-off repeat of text the section already holds is not re-added', () => {
  const INVESTIGATIONS =
    'Investigations reviewed included HbA1c of 6.2 % (on 18/06/2025), Mean Blood Glucose of 131.2 mg/dL (on 18/06/2025), ' +
    'Creatinine, Serum of 0.81 mg/dL (on 18/06/2025), and Liver Function Tests including Albumin, ALT (SGPT), AST (SGOT).';

  it('L2 enc 1: the truncated bulleted restatement of the investigations list is refused', () => {
    const applied = applyTurn(
      note({ investigations: INVESTIGATIONS }),
      turn({
        investigations:
          '- Investigations reviewed included HbA1c of 6.2 % (on 18/06/2025), Mean Blood Glucose of 131.2 mg/dL (on 18/06/2025), Creatinine, Serum of 0.81 mg/dL (on 18/06/2025).',
      }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'investigations')).toBe(INVESTIGATIONS);
    expect(applied.writes).toHaveLength(0);
    expect(applied.refusals).toEqual([{ sectionKey: 'investigations', reason: 'addition-already-present' }]);
  });

  it('a cut-off repeat of a personal-history line is refused', () => {
    const before = 'Allergy: Allergic to allopurinol, swelling of lips and skin peeling.';
    const applied = applyTurn(note({ personal_reproductive_history: before }), turn({ personal_reproductive_history: 'Allergy: Allergic to allopurinol, swelling of' }), compiled);
    expect(bodyOf(applied.sections, 'personal_reproductive_history')).toBe(before);
  });

  it('replaying the same turn after a reattach leaves the note byte-identical', () => {
    const replayed = turn({
      presenting_complaints: 'Chief complaint: Chest tightness for two days, mostly when climbing stairs.',
      investigations: INVESTIGATIONS,
    });
    const first = applyTurn(note(), replayed, compiled);
    const second = applyTurn(first.sections, replayed, compiled);
    expect(second.sections).toEqual(first.sections);
    expect(second.writes).toHaveLength(0);
  });

  it('a different dose is NOT a prefix repeat (word boundary): "100 mg" against "1000 mg"', () => {
    const before = 'Metformin 1000 mg twice daily for diabetes.';
    const applied = applyTurn(note({ treatment_history: before }), turn({ treatment_history: 'Metformin 100 mg' }), compiled);
    expect(bodyOf(applied.sections, 'treatment_history')).toContain('Metformin 100 mg');
  });

  it('an extension of an existing sentence is new content and is kept', () => {
    const before = 'Chest tightness for two days.';
    const applied = applyTurn(note({ presenting_complaints: before }), turn({ presenting_complaints: 'Chest tightness for two days, worse on climbing stairs.' }), compiled);
    expect(bodyOf(applied.sections, 'presenting_complaints')).toContain('worse on climbing stairs');
  });
});

describe('(b) a sentence copied verbatim from one utterance is not note content', () => {
  const grounding: TurnGrounding = { transcript: ENC2 };

  it('Plan of Care: the doctor\'s own words are dropped, the clinical restatement kept', () => {
    const applied = applyTurn(
      note(),
      turn({
        plan_of_care:
          'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily. Metformin increased to 1000 mg twice daily; amlodipine 5 mg once daily started.',
      }),
      compiled,
      grounding,
    );
    const plan = bodyOf(applied.sections, 'plan_of_care');
    expect(plan).not.toMatch(/your sugars|I am increasing/i);
    expect(plan).toContain('Metformin increased to 1000 mg twice daily');
  });

  it('Treatment History: a first-person utterance copy ("I am also starting …") is dropped', () => {
    const applied = applyTurn(note(), turn({ treatment_history: 'I am also starting amlodipine 5mg once daily for the blood pressure.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'treatment_history')).toBe('');
  });

  it('a clinical sentence that merely shares words with the transcript is kept', () => {
    const applied = applyTurn(note(), turn({ investigations: 'ECG normal; troponin 12 (normal).' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'investigations')).toBe('ECG normal; troponin 12 (normal).');
  });

  it('without grounding nothing is judged a copy', () => {
    const applied = applyTurn(note(), turn({ treatment_history: 'I am also starting amlodipine 5mg once daily for the blood pressure.' }), compiled);
    expect(bodyOf(applied.sections, 'treatment_history')).toContain('amlodipine');
  });
});

describe('(c)(d)(e) live body hygiene', () => {
  it('(c) markdown emphasis is stripped: "**Local Exam:** Not examined today."', () => {
    const applied = applyTurn(note(), turn({ clinical_examination: '**Local Exam:** Not examined today. __General:__ *alert*.' }), compiled);
    expect(bodyOf(applied.sections, 'clinical_examination')).toBe('Local Exam: Not examined today. General: alert.');
  });

  it('(c) a list marker "* " is not mistaken for emphasis', () => {
    const applied = applyTurn(note(), turn({ clinical_examination: '* BP 150/95 mmHg\n* Pulse 80' }), compiled);
    expect(bodyOf(applied.sections, 'clinical_examination')).toBe('* BP 150/95 mmHg\n* Pulse 80');
  });

  it('(d) a stated fact loses its question mark: "Allergy: Allergic to penicillin?"', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'Allergy: Allergic to penicillin?' }), compiled);
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('Allergy: Allergic to penicillin.');
  });

  it('(d) "Allergic to allopurinol? /.....swelling of lips" — the mid-line artefact too', () => {
    const applied = applyTurn(note(), turn({ personal_reproductive_history: 'Allergy: Allergic to allopurinol? /.....swelling of lips, skin peeling.' }), compiled);
    expect(bodyOf(applied.sections, 'personal_reproductive_history')).not.toContain('?');
  });

  it('(e) "Medication changes were noted: T." — the dangling fragment is dropped', () => {
    const applied = applyTurn(note(), turn({ plan_of_care: 'Review in four weeks. Medication changes were noted: T.' }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Review in four weeks.');
  });

  it('(e) a truncated trailing drug form is trimmed, the content before it kept', () => {
    const applied = applyTurn(note(), turn({ plan_of_care: 'Continue metformin 500 mg twice daily, T.' }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Continue metformin 500 mg twice daily.');
  });

  it('(e) "Vitamin D." is a whole word, not a truncation', () => {
    const applied = applyTurn(note(), turn({ plan_of_care: 'Start Vitamin D.' }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Start Vitamin D.');
  });
});

describe('(f) the splitter keeps drug abbreviations inside their sentence', () => {
  const MEDS =
    'T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0, T. PRAZOPRESS XL 5MG 1-0-1, T. ROSUVASTATIN 20MG 0-0-1, T. MOXILONG 0.3MG 0-0-1.';

  it('a duplicate flag on a "T." drug list starts AT "T.", never between "T." and the drug name', () => {
    const treatment = `Metformin five hundred milligrams twice daily for diabetes. ${MEDS}`;
    const [, flags] = crossSectionDuplicateAnnotations([
      { sectionKey: 'medications_allergies', title: 'Medications & Allergies', content: `Regular medications: Metformin. ${MEDS} Inj. Insulin 10 units at night. Dr. Rao reviewed.` },
      { sectionKey: 'treatment_history', title: 'Treatment History', content: `${treatment} Inj. Insulin 10 units at night. Dr. Rao reviewed.` },
    ]);
    expect(flags).toHaveLength(1);
    const start = flags![0]!.start;
    expect(treatment.slice(start, start + 'T. NEBICARD'.length)).toBe('T. NEBICARD');
  });

  it('the dedup still never drops a lone route token: a new "Inj." line is kept whole', () => {
    const applied = applyTurn(note({ plan_of_care: 'Inj. ATG 5 mg IV over four hours.' }), turn({ plan_of_care: 'Inj. Vancomycin 1 g IV twice daily.' }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care')).toContain('Inj. Vancomycin 1 g IV twice daily.');
  });
});
