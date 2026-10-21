/**
 * TASK-1077 (e2e r6, ArcaAI BREN, enc 2 + the reloaded B note) — what the TASK-1076 live guards let
 * through. Every string below is taken from `.e2e-tools/uxui1014/verify/r6/{L1,L2,L3}`.
 *
 * 1. Verbatim transcript copies: "That is a relief The tightness is a bit better today." (no I/you —
 *    the speaker-voice gate missed it), "Your sugars are high." (four words — under the floor),
 *    "Your sugars are high, so I am increasing Metformin to 1000 milligrams twice daily I am also
 *    starting …" (two utterances, one renormalised — no SINGLE run covered 70 %), "Yes, review in four
 *    weeks …" (an interjection lead-in).
 * 2. Repeats after reload: the ECG/troponin sentence four times in one section, worded "troponin" /
 *    "the troponin", "was" / "is", with or without the comma or the full stop that ends it; the
 *    follow-up paragraph once with punctuation and once without.
 * 3. Clinic medicines / allergy written unlabelled ("Current medications include T. NEBICARD …",
 *    "Allergy: Allergic to allopurinol.").
 * 4. Meta sentences ("The plan of care was updated to include …", "… section was updated to reflect
 *    …", "Information … was added").
 * 5. "1 minute" followed by "Time elapsed and interim events (…) - 1 minute" (a dash lead-in).
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { applyTurn, parseTurnJson, wholeDocumentAsTurn, type ParsedTurn, type TurnGrounding } from '../turn-contract';

const SECTIONS = [
  {
    key: 'interval_since_last_visit',
    title: 'Interval Since Last Visit',
    instruction:
      "- SOURCE: encounter metadata and the prior record for the previous visit date; today's transcript for interim events.\n- Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions)",
  },
  { key: 'presenting_complaints', title: 'Presenting Complaints & Updates', instruction: '- New complaints' },
  { key: 'history_of_illness', title: 'History of Illness', instruction: '- Course of the illness' },
  { key: 'family_history', title: 'Family History', instruction: '- Family history' },
  { key: 'treatment_history', title: 'Treatment History', instruction: '- Prior and current treatment' },
  { key: 'medications_allergies', title: 'Medications & Allergies', instruction: '- Current medications with doses; allergies with reactions' },
  { key: 'clinical_examination', title: 'Clinical Examination Updates', instruction: '- Examination today' },
  { key: 'investigations', title: 'Investigations', instruction: '- Results reviewed' },
  { key: 'plan_of_care', title: 'Plan of Care – Current', instruction: '- Plan' },
  { key: 'patient_education', title: 'Patient Education & Consent', instruction: '- Counselling' },
  { key: 'follow_up', title: 'Follow-up & Monitoring Strategy', instruction: '- Review interval' },
] as const;
type Key = (typeof SECTIONS)[number]['key'];

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Follow-up Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'PROSE' })),
} as never);

const note = (bodies: Partial<Record<Key, string>> = {}) => SECTIONS.map((section) => ({ title: section.title, content: bodies[section.key] ?? '' }));
const bodyOf = (sections: { title: string; content?: string }[], key: Key) =>
  sections[SECTIONS.findIndex((section) => section.key === key)]!.content ?? '';
const turn = (sections: Partial<Record<Key, string>>): ParsedTurn =>
  Object.fromEntries(Object.entries(sections).map(([key, addition]) => [key, { addition }])) as ParsedTurn;

/** r6 L2 enc 2, first loop of the audio (the doctor said "one thousand"). */
const ENC2 =
  'Welcome back Your ECG is normal and the troponin is 12, which is normal That is a relief The tightness is a bit better today ' +
  'Your sugars are high, so I am increasing metformin to one thousand milligrams twice daily ' +
  'I am also starting amlodipine 5mg once daily for the blood pressure Okay, Dr., should I come back? ' +
  'Yes, review in four weeks, and come earlier if the chest pain gets worse';

const grounding: TurnGrounding = { transcript: ENC2 };

describe('1. verbatim transcript copies', () => {
  it('"That is a relief The tightness …" — no speaker voice, still a copy: the interjection goes', () => {
    const applied = applyTurn(note(), turn({ clinical_examination: 'That is a relief The tightness is a bit better today.' }), compiled, grounding);
    const body = bodyOf(applied.sections, 'clinical_examination');
    expect(body).not.toMatch(/relief/i);
  });

  it('"Your sugars are high." — a four-word speaker-voiced copy is dropped', () => {
    const applied = applyTurn(
      note(),
      turn({ history_of_illness: 'ECG was normal and the troponin was 12, which is normal. Your sugars are high.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'history_of_illness')).toBe('ECG was normal and the troponin was 12, which is normal.');
  });

  // TASK-1078 V-1 — the copy is still found, but an ORDER in it is restated in note voice rather than
  // dropped: dropping it lost the medication changes from every live note of e2e r7.
  it('two utterances run together, one renormalised ("1000 milligrams") — still a copy, its orders restated', () => {
    const applied = applyTurn(
      note(),
      turn({
        plan_of_care:
          'Your sugars are high, so I am increasing Metformin to 1000 milligrams twice daily I am also starting amlodipine 5mg once daily for the blood pressure',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(
      'Sugars are high, increasing Metformin to 1000 milligrams twice daily. Starting amlodipine 5mg once daily for the blood pressure',
    );
  });

  it('"Yes, review in four weeks, …" — the interjection lead-in goes, the plan stays', () => {
    const applied = applyTurn(
      note(),
      turn({ follow_up: 'Yes, review in four weeks, and come earlier if the chest pain gets worse' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'follow_up')).toBe('Review in four weeks, and come earlier if the chest pain gets worse');
  });

  it('a contradiction revision is judged too', () => {
    const applied = applyTurn(
      note({ plan_of_care: 'Metformin 500 mg twice daily.' }),
      { plan_of_care: { revision: 'Your sugars are high. Metformin increased to 1000 mg twice daily.', contradiction: 'dose changed' } },
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Metformin increased to 1000 mg twice daily. Starting amlodipine 5mg once daily for the blood pressure.');
  });

  it('note text that restates the transcript in the third person is kept', () => {
    const applied = applyTurn(
      note(),
      turn({ presenting_complaints: 'The patient reported that the chest tightness was a bit better today.' }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'presenting_complaints')).toBe('The patient reported that the chest tightness was a bit better today.');
  });
});

describe('2. repeated paragraphs (L3 B after reload, L2 enc 2 follow-up)', () => {
  it('History of Illness: the ECG/troponin sentence reworded with "the" / "is" is not re-added', () => {
    const before = 'ECG was normal and troponin was 12, which is normal. The tightness is a bit better today.';
    let sections = note({ history_of_illness: before });
    for (const addition of [
      'ECG was normal and the troponin was 12, which is normal.',
      'ECG was normal and the troponin is 12, which is normal.',
      'ECG was normal and the troponin was 12, which is normal That is a relief The tightness is a bit better today.',
    ]) {
      sections = applyTurn(sections, turn({ history_of_illness: addition }), compiled, grounding).sections;
    }
    expect(bodyOf(sections, 'history_of_illness')).toBe(before);
  });

  it('two held sentences run together without a full stop are a repeat (no grounding needed)', () => {
    const before = 'ECG was normal and troponin was 12, which is normal.\n\nThe tightness is a bit better today.';
    const applied = applyTurn(
      note({ investigations: before }),
      turn({ investigations: 'ECG was normal and the troponin was 12, which is normal The tightness is a bit better today.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'investigations')).toBe(before);
    expect(applied.writes).toHaveLength(0);
  });

  it('Follow-up: the paragraph without its punctuation is the same paragraph', () => {
    const before = 'Review in four weeks, and come earlier if the chest pain gets worse.';
    const applied = applyTurn(
      note({ follow_up: before }),
      turn({ follow_up: 'Review in four weeks and come earlier if the chest pain gets worse' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'follow_up')).toBe(before);
  });

  it('one addition carrying the same sentence three ways is written once', () => {
    const applied = applyTurn(
      note(),
      turn({
        investigations:
          'ECG was normal and troponin was 12, which is normal. ECG was normal and the troponin was 12, which is normal. ECG was normal and the troponin is 12, which is normal.',
      }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'investigations')).toBe('ECG was normal and troponin was 12, which is normal.');
  });

  it('a contradiction revision collapses its own repeats', () => {
    const applied = applyTurn(
      note({ investigations: 'Troponin pending.' }),
      {
        investigations: {
          revision: 'ECG was normal and troponin was 12, which is normal. ECG was normal and the troponin was 12, which is normal.',
          contradiction: 'troponin resulted',
        },
      },
      compiled,
    );
    expect(bodyOf(applied.sections, 'investigations')).toBe('ECG was normal and troponin was 12, which is normal.');
  });

  it('a different number is never a repeat', () => {
    const before = 'ECG was normal and troponin was 12, which is normal.';
    const applied = applyTurn(
      note({ investigations: before }),
      turn({ investigations: 'ECG was normal and the troponin was 14, which is normal.' }),
      compiled,
    );
    expect(bodyOf(applied.sections, 'investigations')).toContain('troponin was 14');
  });

  it('a negation is never a repeat', () => {
    const before = 'The tightness is better today.';
    const applied = applyTurn(note({ history_of_illness: before }), turn({ history_of_illness: 'The tightness is not better today.' }), compiled);
    expect(bodyOf(applied.sections, 'history_of_illness')).toContain('not better');
  });
});

describe('3. clinic-record medicines and allergy are labelled', () => {
  const clinic: TurnGrounding = {
    transcript: `${ENC2} I am allergic to penicillin, it gives me a rash`,
    previousVisits:
      '2025-06-20 · Breast & Endocrine Surgery · Dr Rao · Case note\n' +
      'Medications: T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0 (to be replaced with amlodipine 10mg on the day of sx). ' +
      'Allergic to allopurinol, swelling of lips and skin peeling.',
  };

  it('Treatment History: the clinic medicine list carries the record and its date', () => {
    const applied = applyTurn(
      note(),
      turn({
        treatment_history:
          'Current medications include T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0 (to be replaced with amlodipine 10mg on the day of sx).',
      }),
      compiled,
      clinic,
    );
    expect(bodyOf(applied.sections, 'treatment_history')).toBe(
      'Earlier record (2025-06-20): Medications include T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0 (to be replaced with amlodipine 10mg on the day of sx).',
    );
  });

  it('the clinic allergy is labelled wherever it lands (Medications & Allergies, Family History)', () => {
    const applied = applyTurn(
      note(),
      turn({
        medications_allergies: 'Allergy: Allergic to allopurinol.',
        family_history: 'Allergic to allopurinol, swelling of lips and skin peeling.',
      }),
      compiled,
      clinic,
    );
    // (The spoken penicillin allergy is added beside it by the TASK-1075 stated-allergy rule.)
    expect(bodyOf(applied.sections, 'medications_allergies')).toMatch(/^Earlier record \(2025-06-20\): Allergy: Allergic to allopurinol\. /);
    expect(bodyOf(applied.sections, 'family_history')).toBe(
      'Earlier record (2025-06-20): Allergic to allopurinol, swelling of lips and skin peeling.',
    );
  });

  it("what today's transcript states is not labelled", () => {
    const applied = applyTurn(
      note(),
      turn({ medications_allergies: 'Allergic to penicillin, causing a rash.', plan_of_care: 'Metformin increased to 1000 mg twice daily.' }),
      compiled,
      clinic,
    );
    expect(bodyOf(applied.sections, 'medications_allergies')).toBe('Allergic to penicillin, causing a rash.');
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Metformin increased to 1000 mg twice daily. Starting amlodipine 5mg once daily for the blood pressure.');
  });

  it('the same clinic sentence written again unlabelled is not re-added', () => {
    const first = applyTurn(note(), turn({ medications_allergies: 'Allergy: Allergic to allopurinol.' }), compiled, clinic);
    const second = applyTurn(first.sections, turn({ medications_allergies: 'Allergy: Allergic to allopurinol.' }), compiled, clinic);
    expect(bodyOf(second.sections, 'medications_allergies')).toBe(bodyOf(first.sections, 'medications_allergies'));
    expect(second.writes.filter((write) => write.sectionKey === 'medications_allergies')).toHaveLength(0);
  });

  it('a sentence already labelled as an earlier record is not labelled twice', () => {
    const applied = applyTurn(note(), turn({ medications_allergies: 'Earlier record (2025-06-20): Allergic to allopurinol.' }), compiled, clinic);
    expect(bodyOf(applied.sections, 'medications_allergies')).toMatch(/^Earlier record \(2025-06-20\): Allergic to allopurinol\. /);
    expect(bodyOf(applied.sections, 'medications_allergies')).not.toContain('clinic record');
  });
});

describe('4. meta sentences are not content', () => {
  it.each([
    'The plan of care was updated to include orders for ECG and troponin testing.',
    'The patient education and consent section was updated to reflect the discussion regarding risks and benefits.',
    'Information about the medication change was added.',
    'Details regarding the allergy were added to this section.',
  ])('drops "%s"', (sentence) => {
    const applied = applyTurn(note(), turn({ patient_education: sentence }), compiled);
    expect(bodyOf(applied.sections, 'patient_education')).toBe('');
  });

  it.each(['Amlodipine 5 mg once daily was added for blood pressure.', 'Ibuprofen was added for pain.'])('keeps "%s"', (sentence) => {
    const applied = applyTurn(note(), turn({ plan_of_care: sentence }), compiled);
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe(sentence);
  });
});

describe('5. the interval followed by the template guidance', () => {
  const raw = (addition: string) =>
    JSON.stringify(
      Object.fromEntries(
        SECTIONS.map((section) => [
          section.key,
          section.key === 'interval_since_last_visit' ? { addition, revision: null, contradiction: null } : null,
        ]),
      ),
    );

  it('"Time elapsed and interim events (…) - 1 minute" — a dash lead-in is taken off like a colon', () => {
    const parsed = parseTurnJson(
      raw('1 minute\n\nTime elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions) - 1 minute'),
      compiled,
    );
    const applied = applyTurn(note(), parsed!, compiled);
    expect(bodyOf(applied.sections, 'interval_since_last_visit')).toBe('1 minute');
  });

  it('a hyphen inside clinical text is not a lead-in', () => {
    const parsed = parseTurnJson(raw('Interim events - none reported by the patient.'), compiled);
    expect(parsed?.interval_since_last_visit?.addition).toBe('Interim events - none reported by the patient.');
  });
});

describe('the whole-document degrade path applies the same hygiene', () => {
  it('copies, meta sentences and repeats do not reach a degrade write', () => {
    const applied = wholeDocumentAsTurn(
      note({
        plan_of_care:
          'Your sugars are high. The plan of care was updated to include orders for ECG. Metformin increased to 1000 mg twice daily. Metformin increased to 1000 mg twice daily',
        follow_up: 'Yes, review in four weeks, and come earlier if the chest pain gets worse',
      }),
      compiled,
      grounding,
    );
    expect(bodyOf(applied.sections, 'plan_of_care')).toBe('Metformin increased to 1000 mg twice daily.');
    expect(bodyOf(applied.sections, 'follow_up')).toBe('Review in four weeks, and come earlier if the chest pain gets worse');
    const plan = applied.writes.find((write) => write.sectionKey === 'plan_of_care');
    expect(plan?.content).toBe('Metformin increased to 1000 mg twice daily.');
  });
});
