/**
 * TASK-1092 N6 (e2e round 17, live note): with a thin transcript the live note streamed the template's
 * own guidance as clinical content -- "Menstrual history (menarche, LMP, cycle regularity...); Record a
 * G-P-L-A string only if the clinician stated it..." under Personal & Reproductive History (the guidance
 * line cut short with an ellipsis, two lines run into one), and "The consultation is still in progress."
 * under Plan (a statement about the consultation, not the patient). Neither is a record of the patient.
 *
 * The TASK-1066/1068/1073/1074 guard compared WHOLE guidance lines or sentences, so a guidance line the
 * model abbreviated ("...cycle regularity...") survived. A sentence made only of runs of a guidance line
 * is now dropped too; every other sentence stays verbatim.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { parseTurnJson } from '../turn-contract';

const SECTIONS = [
  {
    key: 'personal_reproductive_history',
    title: 'Personal & Reproductive History',
    instruction:
      "- SOURCE: today's transcript only. Omit any sub-item not elicited today; record only the individual data points that were actually given.\n" +
      '- Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT)\n' +
      '- Obstetric history (G-P-L-A, deliveries, age at last childbirth)\n' +
      '- Lactation history (duration, difficulties)\n' +
      '- Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it. Never assume menopausal status from age.',
  },
  {
    key: 'plan_of_care',
    title: 'Plan of Care',
    instruction: "- SOURCE: today's transcript only.\n- Management plan from this encounter: investigations ordered today, medication changes, referrals",
  },
] as const;

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'BULLETS' })),
} as never);

const turn = (key: string, addition: string) =>
  JSON.stringify(
    Object.fromEntries(SECTIONS.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );
const addition = (key: string, text: string) => (parseTurnJson(turn(key, text), compiled)?.[key] as { addition?: string } | undefined)?.addition;

describe('N6 -- an abbreviated guidance line is not content', () => {
  it('the live quote: two guidance lines, each cut short with an ellipsis', () => {
    expect(
      addition(
        'personal_reproductive_history',
        'Menstrual history (menarche, LMP, cycle regularity…); Record a G-P-L-A string only if the clinician stated it…',
      ),
    ).toBeUndefined();
  });

  it('the same quote with three ASCII dots', () => {
    expect(
      addition(
        'personal_reproductive_history',
        'Menstrual history (menarche, LMP, cycle regularity...); Record a G-P-L-A string only if the clinician stated it...',
      ),
    ).toBeUndefined();
  });

  it('a guidance line quoted without its first words', () => {
    expect(addition('personal_reproductive_history', 'Record a G-P-L-A string only if the clinician stated it or all four values were given.')).toBeUndefined();
  });

  it('a truncated guidance line is taken off, the clinical sentences beside it stay verbatim and in order', () => {
    expect(
      addition(
        'personal_reproductive_history',
        'Menarche at age 12. Menstrual history (menarche, LMP, cycle regularity…). LMP was three weeks ago.',
      ),
    ).toBe('Menarche at age 12. LMP was three weeks ago.');
  });

  it('clinical text that only shares a few words with the guidance stays', () => {
    for (const text of [
      'Menarche at age 12, cycles regular.',
      'Menstrual history is unremarkable, LMP last month.',
      'G2P1L1A0, last childbirth at age 28.',
      'Lactation lasted six months without difficulties.',
    ]) {
      expect(addition('personal_reproductive_history', text)).toBe(text);
    }
  });
});

describe('N6 -- a statement about the consultation itself is not content', () => {
  it.each([
    'The consultation is still in progress.',
    'Plan: The consultation is still in progress.',
    'The consultation is ongoing.',
    'This encounter is still underway at this point.',
    'The visit has not yet concluded.',
    'The consultation was still in progress when the transcript ended.',
  ])('drops %j', (text) => {
    expect(addition('plan_of_care', text)).toBeUndefined();
  });

  it('keeps a clinical sentence that merely mentions the consultation', () => {
    const text = 'Start amlodipine 5 mg once daily. Review in two weeks.';
    expect(addition('plan_of_care', `The consultation is still in progress. ${text}`)).toBe(text);
    const clinical = 'Chest pain was ongoing during the consultation, resolved with rest.';
    expect(addition('plan_of_care', clinical)).toBe(clinical);
  });
});
