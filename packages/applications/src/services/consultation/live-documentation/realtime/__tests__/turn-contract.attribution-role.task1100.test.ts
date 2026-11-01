/**
 * TASK-1100 review B (fix 4) — "The nurse said …" is judged by the DECLARED role when the utterances
 * carry one: a nurse is `ATTENDANT` (OD-3), whatever the tenant labels that role ("Attendant",
 * "Sister", …). Before this the attribution matched the label text `\bnurse\b` only, so a declared
 * ATTENDANT labelled "Attendant" never counted as the nurse and a true attribution was dropped.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [{ key: 'plan_of_care', title: 'Plan of Care' }] as const;
const compiled = compileDocumentTemplate({
  title: 'Consultation Note',
  sections: SECTIONS.map((section) => ({ ...section, instruction: `- ${section.title}`, form: 'PROSE' })),
} as never);
const note = () => SECTIONS.map((s) => ({ title: s.title, content: '' }));

type Line = { text: string; speaker?: string; role?: 'CLINICIAN' | 'PATIENT' | 'ATTENDANT' | 'OTHER' };
const grounding = (lines: Line[]): TurnGrounding => ({ transcript: lines.map((l) => l.text).join(' '), utterances: lines });
const plan = (text: string, lines: Line[]) =>
  applyTurn(note(), { plan_of_care: { addition: text } } as ParsedTurn, compiled, grounding(lines)).sections[0]!.content ?? '';

const ATTRIBUTION = 'The nurse said that the ECG machine is ready.';
const conversation = (nurse: Omit<Line, 'text'>): Line[] => [
  { speaker: 'Dr', role: 'CLINICIAN', text: 'We will do an ECG today to check your heart' },
  { speaker: 'Pt', role: 'PATIENT', text: 'Okay, I am a little worried about it' },
  { ...nurse, text: 'The ECG machine is ready, doctor' },
];

describe('TASK-1100 review B — speech attribution to the nurse follows the declared ATTENDANT role', () => {
  it('a declared ATTENDANT labelled "Attendant" said it: the attribution stands', () => {
    expect(plan(ATTRIBUTION, conversation({ speaker: 'Attendant', role: 'ATTENDANT' }))).toContain(ATTRIBUTION);
  });

  it('a tenant label ("Sister") on the ATTENDANT role: the attribution stands', () => {
    expect(plan(ATTRIBUTION, conversation({ speaker: 'Sister', role: 'ATTENDANT' }))).toContain(ATTRIBUTION);
  });

  it('the words came from the CLINICIAN, not the attendant: "The nurse said …" is not written', () => {
    const lines: Line[] = [
      { speaker: 'Dr', role: 'CLINICIAN', text: 'The ECG machine is ready, let us begin' },
      { speaker: 'Attendant', role: 'ATTENDANT', text: 'Your blood pressure is 150 over 90' },
    ];
    expect(plan(ATTRIBUTION, lines)).not.toMatch(/nurse said/i);
  });

  it('no declared role: the label text still decides (a "Nurse" line keeps it)', () => {
    expect(
      plan(
        ATTRIBUTION,
        conversation({ speaker: 'Nurse' }).map(({ role: _role, ...line }) => line),
      ),
    ).toContain(ATTRIBUTION);
  });
});
