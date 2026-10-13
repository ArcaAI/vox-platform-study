/**
 * A live turn that echoes the template's own section guidance is not content.
 *
 * Observed on the cluster (2026-10-13, revisit encounter, gemma-4-e2b, `arcaai-bren-summary-revisit`):
 * the live draft read "Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed, nodes)
 * with trend", "Prepared By: [Clinician Name & Role], Signatories: [Co-signers & Dates]: Not
 * supplied." and "Time elapsed and interim events (…): Not supplied." — each line the section's own
 * guidance from the template, copied as if it were the patient's record.
 *
 * A line that only restates a guidance line of its own section (optionally followed by a "not
 * supplied" tail), and a sentence carrying a bracketed placeholder the template declares, are
 * dropped exactly like a "nothing stated" placeholder. Clinical text that merely shares words with
 * the guidance survives.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { parseTurnJson } from '../turn-contract';

const SECTIONS = [
  {
    key: 'interval_since_last_visit',
    title: 'Interval Since Last Visit',
    instruction:
      "- SOURCE: encounter metadata and the prior record for the previous visit date; today's transcript for interim events.\n- Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions)\n- State the interval only if the previous visit date is known.",
  },
  {
    key: 'investigations_compared',
    title: 'Investigations Compared',
    instruction:
      "- SOURCE: today's transcript for the current result.\n- Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed, nodes) with trend\n- Pathology addenda if any; margins, nodes, receptor conversions\n- Labs: thyroid panel (TSH/FT4/T3), Tg/TgAb if applicable; Ca/iCa/PTH/Vit D; tumor markers; show trend (↑/↓/stable) with dates",
  },
  {
    key: 'plan_of_care_current',
    title: 'Plan of Care – Current',
    instruction:
      "- SOURCE: today's transcript only.\n- Management plan from **this** encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, **investigations ordered today**",
  },
  {
    key: 'prepared_by_signatories',
    title: 'Prepared By & Signatories',
    instruction: '- SOURCE: encounter metadata only.\n- Prepared By: [Clinician Name & Role]\n- Signatories: [Co-signers & Dates]',
  },
] as const;

const compiled = compileDocumentTemplate({
  title: 'Breast & Endocrine Consultation Note — Follow-up / Review Visit',
  sections: SECTIONS.map((section) => ({ ...section, form: 'BULLETS' })),
} as never);

const turn = (key: string, addition: string) =>
  JSON.stringify(
    Object.fromEntries(SECTIONS.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );

describe('template guidance echoed into a live turn is not content', () => {
  it('drops a line that only restates its section guidance', () => {
    const parsed = parseTurnJson(
      turn(
        'investigations_compared',
        'Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed, nodes) with trend\nLabs: thyroid panel (TSH/FT4/T3), Tg/TgAb if applicable; Ca/iCa/PTH/Vit D; tumor markers; show trend (↑/↓/stable) with dates',
      ),
      compiled,
    );
    expect(parsed).toEqual({});
  });

  it('drops a guidance line followed by a "not supplied" tail', () => {
    const parsed = parseTurnJson(
      turn(
        'interval_since_last_visit',
        'Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions): Not supplied.',
      ),
      compiled,
    );
    expect(parsed).toEqual({});
  });

  it('drops a guidance line whose markdown emphasis was stripped', () => {
    const parsed = parseTurnJson(
      turn(
        'plan_of_care_current',
        'Management plan from this encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, investigations ordered today',
      ),
      compiled,
    );
    expect(parsed).toEqual({});
  });

  it('drops a sentence carrying a bracketed placeholder the template declares', () => {
    const parsed = parseTurnJson(
      turn('prepared_by_signatories', 'Prepared By: [Clinician Name & Role], Signatories: [Co-signers & Dates]: Not supplied.'),
      compiled,
    );
    expect(parsed).toEqual({});
  });

  it('keeps the clinical lines beside an echoed guidance line', () => {
    const parsed = parseTurnJson(
      turn(
        'investigations_compared',
        'Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed, nodes) with trend\nECG was normal and troponin was negative.\nHbA1c was 8.2.',
      ),
      compiled,
    );
    expect(parsed?.investigations_compared?.addition).toBe('ECG was normal and troponin was negative.\nHbA1c was 8.2.');
  });

  it('keeps clinical text that shares words with the guidance', () => {
    const text = 'Neck US showed no new nodule in the thyroid bed (2026-10-13).';
    expect(parseTurnJson(turn('investigations_compared', text), compiled)?.investigations_compared?.addition).toBe(text);
    const plan = 'Metformin increased to 1000 mg twice daily; review in 4 weeks.';
    expect(parseTurnJson(turn('plan_of_care_current', plan), compiled)?.plan_of_care_current?.addition).toBe(plan);
  });

  it('keeps a citation label, which is not a template placeholder', () => {
    const text = 'Prepared By: Dr. Aneesh Sugunan [S3 E2].';
    expect(parseTurnJson(turn('prepared_by_signatories', text), compiled)?.prepared_by_signatories?.addition).toBe(text);
  });
});
