/**
 * TASK-1068 D-2 (e2e 2026-10-14, consultation 01a1398f…, encounter 2): the live note's section read
 * "Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications,
 * admissions): The previous visit was on 2025-06-18. …" — the section's own guidance line used as
 * a lead-in to real content. The whole-line echo guard kept it (the line is not ONLY guidance), and
 * live NER then tagged a SYMPTOM out of the guidance (", pain, swelling, wound issues, voice change,
 * hypocalcemic symptoms): The patient reported…"). A guidance line used as a lead-in is taken off;
 * the content after it stays.
 */
import { describe, expect, it } from 'vitest';

import { compileDocumentTemplate } from '../../../../document-template/document-template-compiler';
import { parseTurnJson } from '../turn-contract';

const SECTIONS = [
  {
    key: 'interval_since_last_visit',
    title: 'Interval Since Last Visit',
    instruction:
      "- SOURCE: encounter metadata and the prior record for the previous visit date; today's transcript for interim events.\n- Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions)",
  },
  {
    key: 'presenting_complaints',
    title: 'Presenting Complaints & Updates',
    instruction: "- SOURCE: today's transcript only.\n- New complaints (fever, pain, swelling, wound issues, voice change, hypocalcemic symptoms)",
  },
] as const;

const compiled = compileDocumentTemplate({
  title: 'Follow-up Note',
  sections: SECTIONS.map((section) => ({ ...section, form: 'BULLETS' })),
} as never);

const turn = (key: string, addition: string) =>
  JSON.stringify(
    Object.fromEntries(SECTIONS.map((section) => [section.key, section.key === key ? { addition, revision: null, contradiction: null } : null])),
  );

describe('a guidance line used as a lead-in is not content', () => {
  it('takes the guidance off and keeps what follows it', () => {
    const parsed = parseTurnJson(
      turn(
        'interval_since_last_visit',
        'Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions): The previous visit was on 2026-10-14. No interim events.',
      ),
      compiled,
    );
    expect(parsed?.interval_since_last_visit?.addition).toBe('The previous visit was on 2026-10-14. No interim events.');
  });

  it('keeps a bullet marker and clinical lines beside it', () => {
    const parsed = parseTurnJson(
      turn(
        'presenting_complaints',
        '- New complaints (fever, pain, swelling, wound issues, voice change, hypocalcemic symptoms): The patient reported tightness is a bit better.\n- No fever.',
      ),
      compiled,
    );
    expect(parsed?.presenting_complaints?.addition).toBe('- The patient reported tightness is a bit better.\n- No fever.');
  });

  it('leaves a clinical lead-in that is not a guidance line alone', () => {
    const text = 'New complaints: chest tightness on stairs.';
    expect(parseTurnJson(turn('presenting_complaints', text), compiled)?.presenting_complaints?.addition).toBe(text);
  });
});
