/**
 * TASK-1079 review-fix lane L — a near repeat never swallows a changed word; a bare "None" in Family
 * History needs the encounter to say so; "Clinic record" is recognised as a label lead.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn } from '../turn-contract';

const SECTIONS = [
  { key: 'family_history', title: 'Family History', instruction: '- Family history' },
  { key: 'history_of_illness', title: 'History of Illness', instruction: '- Course' },
  { key: 'physical_exam', title: 'Physical Examination', instruction: '- Findings' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];
const compiled = compileDocumentTemplate({ title: 'Note', sections: SECTIONS.map((s) => ({ ...s, form: 'PROSE' })) } as never);
const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((s) => ({ title: s.title, content: bodies[s.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) => sections[SECTIONS.findIndex((s) => s.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

describe('M3 — one substituted word is new text', () => {
  const cases: Array<[string, string, string]> = [
    ['right → left', 'Pain and swelling in the right knee after the fall yesterday.', 'Pain and swelling in the left knee after the fall yesterday.'],
    ['better → worse', 'The chest tightness is better after the new tablets today.', 'The chest tightness is worse after the new tablets today.'],
    ['mild → severe', 'She reports mild breathlessness on climbing two flights of stairs.', 'She reports severe breathlessness on climbing two flights of stairs.'],
  ];
  for (const [name, held, candidate] of cases) {
    it(name, () => {
      const applied = applyTurn(note({ physical_exam: held }), turn({ physical_exam: candidate }), compiled);
      expect(bodyOf(applied.sections, 'physical_exam')).toContain(candidate);
    });
  }

  it('a pure inflection restatement is still dropped', () => {
    const held = 'Increase Metformin to 1000 mg twice daily and start amlodipine 5 mg once daily.';
    const applied = applyTurn(
      note({ physical_exam: held }),
      turn({ physical_exam: 'Metformin increased to 1000 mg twice daily and amlodipine 5 mg once daily started.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'physical_exam')).toBe(held);
  });
});

describe('Family "None" — reconciled', () => {
  const kept = (transcript: string) => bodyOf(applyTurn(note(), turn({ family_history: 'None' }), compiled, { transcript }).sections, 'family_history');

  it('is dropped on "no family members came with her"', () => {
    expect(kept('She has diabetes. No family members came with her today.')).toBe('');
  });
  it('is dropped on "nobody in the family came"', () => {
    expect(kept('Nobody in the family came with her.')).toBe('');
  });
  it('is kept when a family question is answered "No"', () => {
    expect(kept('Any diabetes in the family? No.')).toBe('None');
  });
  it('is kept on "no family history"', () => {
    expect(kept('There is no family history of heart disease.')).toBe('None');
  });
  it('is kept on "no history of X in the family"', () => {
    expect(kept('There is no history of cancer in the family.')).toBe('None');
  });
  it('is kept on "family history is negative"', () => {
    expect(kept('Family history is negative.')).toBe('None');
  });
});

describe('L5 — "Clinic record" counts as a label lead', () => {
  it('a restated "Clinic record (date): …" is the same sentence as the "Earlier record" one', () => {
    const held = 'Earlier record (2025-06-20): BP 110/60 mmHg, pulse 72 per minute regular, weight 80 kilograms.';
    const applied = applyTurn(
      note({ physical_exam: held }),
      turn({ physical_exam: 'Clinic record (2025-06-20): BP 110/60 mmHg, pulse 72 per minute regular, weight 80 kilograms.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'physical_exam')).toBe(held);
  });
});
