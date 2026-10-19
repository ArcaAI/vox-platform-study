/**
 * TASK-1075 (e2e r4, ArcaAI BREN) — the live draft's merge, items 1 and 4.
 *
 * Item 1: the live notes still wrote earlier vitals as today's examination, though the prompt carried
 *   a "Vitals stated today" block:
 *   - L2 enc 1 "General Exam: BP 100/80 mmHg, HR 74 bpm, RR 18 /min, Temp 97.8 °F, SpO2 97 %, Wt 78.7
 *     KG, Ht 169 cm." — 100/80, SpO2 97, Wt, Ht from the 2025-06-20 anaesthesia case sheet in PREVIOUS
 *     CASE NOTES, HR/RR/Temp from Recent Vitals. The D-GROUND guard keeps a sentence no SINGLE
 *     reference supports, and this one mixed two.
 *   - L2 enc 2 "Vitals recorded for this visit were BP 150/95 mmHg." — encounter 1's reading; encounter
 *     2's audio stated none.
 *   - L3 A "General Exam: BP 120/70 mmHg, HR 84 bpm, … Chest clear." — a 2026 cardiology sheet.
 *   An examination section now keeps only the readings THIS encounter's transcript states; one only the
 *   same day's earlier visit states is written as that visit's.
 * Item 4: L2 enc 1's live draft listed the clinic's allopurinol allergy and never the spoken
 *   penicillin. An allergy the transcript states is written in the allergy section when that section
 *   does not name it.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  { key: 'presenting_complaints', title: 'Presenting Complaints', instruction: '- Chief complaint' },
  { key: 'personal_reproductive_history', title: 'Personal & Reproductive History', instruction: '- Personal history' },
  { key: 'medications_allergies', title: 'Medications & Allergies', instruction: '- Current medications with doses; allergies with reactions' },
  { key: 'physical_examination', title: 'Physical Examination', instruction: '- **General Exam:** vitals, systemic exam' },
  { key: 'plan_of_care', title: 'Plan of Care', instruction: '- Plan' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — New / Referral Visit',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

const RECENT_VITALS = 'BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · Wt 77.5 kg · Ht 163 cm · recorded 2025-06-20';
const PREVIOUS_VISITS =
  '2025-06-20 · ANAESTHESIA · Dr. X · PATIENT CASE SHEET\nDetails\n\nP.R\n89 B/M\n\nB.P\n100/80 MMHG\n\nSPO2\n97 %\n\nWt\n78.7 KG\n\nHt\n169 CM\n\n' +
  '2026-03-03 · CARDIOLOGY · Dr. Y · PATIENT CASE SHEET\nEXAMINATION\n\nPR 84\n\nBP 120/70\n\nCHEST CLEAR';
const ENC1 =
  'Good Morning What brings you in today? I have had chest tightness for two days, mostly when I climb the stairs Do you have any allergies to medicines? and yes I am allergic to penicillin. It gives me a rash What medicines do you take regularly? Metformin five hundred milligrams twice daily for my diabetes Your blood pressure today is 150/95, which is high';
const PREQUEL = '### Encounter 1 of this consultation (2026-10-18 08:25 UTC)\nFindings:\n- Blood pressure is 150/95, which is high.';

describe('item 1 — an examination section keeps only the readings this encounter states', () => {
  const grounding: TurnGrounding = { transcript: ENC1, clinicVitals: RECENT_VITALS, previousVisits: PREVIOUS_VISITS };

  it('enc 1: a General Exam line mixing two earlier records is not written at all', () => {
    const applied = applyTurn(
      note(),
      turn({ physical_examination: 'General Exam: BP 100/80 mmHg, HR 74 bpm, RR 18 /min, Temp 97.8 °F, SpO2 97 %, Wt 78.7 KG, Ht 169 cm.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'physical_examination')).toBe('');
  });

  it("enc 1: today's reading stays and the earlier records' readings beside it go", () => {
    const applied = applyTurn(note(), turn({ physical_examination: 'General Exam: BP 150/95 mmHg, HR 74 bpm, SpO2 97 %.' }), compiled, grounding);
    // TASK-1079 r13 lane V (b) — and a vitals line loses the template's exam sub-heading.
    expect(bodyOf(applied.sections, 'physical_examination')).toBe('BP 150/95 mmHg.');
  });

  it("L3 A: the clinic's readings go and a finding beside them stays", () => {
    const applied = applyTurn(
      note(),
      turn({
        physical_examination: 'General Exam: BP 120/70 mmHg, HR 84 bpm, SpO2 97 %, Wt 78.7 KG, Ht 169 CM, PR 89 B/M, Temp 97.8 °F, Chest clear.',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'physical_examination')).toBe('General Exam: Chest clear.');
  });

  it("enc 2: encounter 1's reading is written as the earlier visit's, never as this visit's", () => {
    const applied = applyTurn(
      note(),
      turn({
        physical_examination: 'Vitals recorded for this visit were BP 150/95 mmHg. The ECG was normal and the troponin was 12, which is normal.',
      }),
      compiled,
      { transcript: 'Welcome back Your ECG is normal and the troponin is 12, which is normal', sameDayPrequel: PREQUEL, clinicVitals: RECENT_VITALS },
    );
    expect(bodyOf(applied.sections, 'physical_examination')).toBe(
      'The ECG was normal and the troponin was 12, which is normal. Earlier visit today: BP 150/95 mmHg.',
    );
  });

  it('a non-examination section is left to the other rules', () => {
    const applied = applyTurn(note(), turn({ presenting_complaints: 'Chest tightness for two days; BP 150/95 mmHg was high.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'presenting_complaints')).toBe('Chest tightness for two days; BP 150/95 mmHg was high.');
  });

  it('without grounding input no reading is dropped', () => {
    const applied = applyTurn(note(), turn({ physical_examination: 'General Exam: HR 74 bpm.' }), compiled);
    // TASK-1079 r13 lane V (b) — the sub-heading comes off a vitals line (no grounding needed for that).
    expect(bodyOf(applied.sections, 'physical_examination')).toBe('HR 74 bpm.');
  });
});

describe('item 4 — a spoken allergy is written in the allergy section', () => {
  const grounding: TurnGrounding = { transcript: ENC1, previousVisits: PREVIOUS_VISITS };

  it("the clinic's allergy alone in the allergy section: today's is added", () => {
    const applied = applyTurn(
      note({ medications_allergies: 'Allergies include allopurinol, swelling of lips, and skin peeling.' }),
      turn({ plan_of_care: 'ECG and troponin ordered.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe(
      'Allergies include allopurinol, swelling of lips, and skin peeling.\n\nAllergy stated today: penicillin (rash).',
    );
  });

  it('already named there (by the model this turn or before): nothing is added', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'Allergic to penicillin, which gives a rash.' }), compiled, grounding);
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('Allergic to penicillin, which gives a rash.');
    const again = applyTurn(applied.sections, turn({}), compiled, grounding);
    expect(again.writes).toEqual([]);
  });

  it('a question about allergies or a denial is not an allergy', () => {
    const applied = applyTurn(note(), turn({}), compiled, {
      transcript: 'Do you have any allergies to medicines? I am not allergic to anything. No known drug allergies',
    });
    expect(applied.writes).toEqual([]);
  });
});
