/**
 * TASK-1079 lane N3 — the live note (mock data, e2e r8 shapes; no model, no database).
 *
 * 1. the clinic's medicine list is never "current" (mid-sentence "currently on" included);
 * 2. a bare "None" in Family History / History of Illness says nothing (unless the transcript says it);
 * 3. near-identical sentences are written once;
 * 4. an investigation (ECG, troponin …) is not an examination finding.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'family_history', title: 'Family History', instruction: '- Family history' },
  { key: 'history_of_illness', title: 'History of Illness', instruction: '- Course of the illness' },
  { key: 'treatment_history', title: 'Treatment History', instruction: '- Prior and current treatment' },
  { key: 'medications_allergies', title: 'Medications & Allergies', instruction: '- Medications; allergies' },
  { key: 'physical_exam', title: 'Physical Examination', instruction: '- Vitals and findings' },
  { key: 'investigations', title: 'Investigations & Results', instruction: '- Results' },
  { key: 'plan_of_care', title: 'Plan of Care – Current', instruction: '- Plan' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Cardiology Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

const ENC2 =
  'Welcome back! Your ECG is normal and the troponin is 12, which is normal. The tightness is a bit better today. ' +
  'Your sugars are high, so I am increasing Metformin to 1000mg twice daily. I am also starting amlodipine 5mg once daily for the blood pressure. ' +
  'Your blood pressure today is 150/95. Review in four weeks.';

const clinic: TurnGrounding = {
  transcript: ENC2,
  previousVisits:
    '2025-07-08 · Cardiology · Dr Rao · Case note\n' +
    'Hypertension for six years. Medications: Nebicard 5mg 1-0-1, Clopilet A 75mg 0-1-0, Prazopress XL 5mg 1-0-1.',
};

describe('item 1 — the clinic medicine list is the earlier record, never current', () => {
  it('"Current medications include NEBICARD …" is labelled and not "current"', () => {
    const applied = applyTurn(
      note(),
      turn({ treatment_history: 'Current medications include NEBICARD 5mg 1-0-1, Clopilet A 75mg 0-1-0, Prazopress XL 5mg 1-0-1.' }),
      compiled,
      clinic,
    );
    const body = bodyOf(applied.sections, 'treatment_history');
    expect(body).toMatch(/^From the clinic record \(2025-07-08\): /);
    expect(body).not.toMatch(/\bcurrent/i);
  });

  it('"… and is currently on Nebicard …" mid-sentence is labelled and not "currently"', () => {
    const applied = applyTurn(
      note(),
      turn({ treatment_history: 'Hypertension for six years and is currently on Nebicard 5mg 1-0-1, Clopilet A 75mg 0-1-0.' }),
      compiled,
      clinic,
    );
    const body = bodyOf(applied.sections, 'treatment_history');
    expect(body).toMatch(/^From the clinic record \(2025-07-08\): /);
    expect(body).not.toMatch(/\bcurrently\b/i);
  });

  it('a medication line the patient states today is not touched', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'Currently on Metformin 1000mg twice daily.' }), compiled, {
      ...clinic,
      transcript: `${ENC2} I am currently on Metformin 1000mg twice daily.`,
    });
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('Currently on Metformin 1000mg twice daily.');
  });
});

describe('item 2 — a bare "None" in Family History / History of Illness', () => {
  it('is dropped when nothing in the transcript states it', () => {
    const applied = applyTurn(note(), turn({ family_history: 'None', history_of_illness: 'None.' }), compiled, { transcript: ENC2 });
    expect(bodyOf(applied.sections, 'family_history')).toBe('');
    expect(bodyOf(applied.sections, 'history_of_illness')).toBe('');
  });

  it('Family History keeps it when the doctor was told there is none', () => {
    const applied = applyTurn(note(), turn({ family_history: 'None' }), compiled, {
      transcript: `${ENC2} Any heart disease in the family? No, there is no family history of heart disease.`,
    });
    expect(bodyOf(applied.sections, 'family_history')).toBe('None');
  });

  it('allergies and medicines still take a bare "None"', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'None' }), compiled, { transcript: ENC2 });
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('None');
  });
});

describe('item 3 — near-identical sentences are written once', () => {
  const PLAN = 'Increase Metformin to 1000 mg twice daily and start amlodipine 5 mg once daily. Review in four weeks.';

  it('a reworded restatement of the plan sentence adds nothing', () => {
    const applied = applyTurn(
      note({ plan_of_care: PLAN }),
      turn({ plan_of_care: 'Metformin increased to 1000 mg twice daily and amlodipine 5 mg once daily started.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(PLAN);
    expect(applied.writes).toEqual([]);
  });

  it('a changed dose is NEW text and is kept', () => {
    const applied = applyTurn(
      note({ plan_of_care: PLAN }),
      turn({ plan_of_care: 'Metformin increased to 1500 mg twice daily and amlodipine 5 mg once daily started.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toContain('1500 mg');
  });

  it('a restatement that adds a negation is kept', () => {
    const applied = applyTurn(
      note({ plan_of_care: PLAN }),
      turn({ plan_of_care: 'Do not increase Metformin to 1000 mg twice daily and start amlodipine 5 mg once daily.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toContain('Do not increase');
  });

  it('three versions in one turn are written once', () => {
    const applied = applyTurn(
      note(),
      turn({
        plan_of_care:
          'Increase Metformin to 1000 mg twice daily and start amlodipine 5 mg once daily. ' +
          'Metformin increased to 1000 mg twice daily and amlodipine 5 mg once daily started. ' +
          'Increasing Metformin to 1000 mg twice daily, starting amlodipine 5 mg once daily.',
      }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Increase Metformin to 1000 mg twice daily and start amlodipine 5 mg once daily.');
  });
});

describe('item 4 — an investigation is not an examination finding', () => {
  const grounding: TurnGrounding = { transcript: ENC2 };

  it('ECG and troponin results are taken out of the examination section and written under the results section', () => {
    const applied = applyTurn(
      note(),
      turn({ physical_exam: 'ECG is normal and the troponin is 12, which is normal. Chest is clear.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'physical_exam')).toBe('Chest is clear.');
    expect(bodyOf(applied.sections, 'investigations')).toBe('ECG is normal and the troponin is 12, which is normal.');
  });

  it('is not written twice when the results section already states it', () => {
    const applied = applyTurn(
      note({ investigations: 'ECG is normal and the troponin is 12, which is normal.' }),
      turn({ physical_exam: 'ECG is normal and the troponin is 12, which is normal.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'physical_exam')).toBe('');
    expect(bodyOf(applied.sections, 'investigations')).toBe('ECG is normal and the troponin is 12, which is normal.');
  });

  it('a template with no results section keeps the result in the examination', () => {
    const bare = compileDocumentTemplate({
      title: 'Exam only',
      sections: [{ key: 'physical_exam', title: 'Physical Examination', instruction: '- Findings', form: 'PROSE' }],
    } as never);
    const applied = applyTurn([{ title: 'Physical Examination', content: '' }], { physical_exam: { addition: 'ECG is normal.' } }, bare, grounding);
    expect(applied.sections[0]!.content).toBe('ECG is normal.');
  });

  it('a clinical finding that mentions the heart is kept', () => {
    const applied = applyTurn(note(), turn({ physical_exam: 'Heart sounds normal, no murmur.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'physical_exam')).toBe('Heart sounds normal, no murmur.');
  });
});
