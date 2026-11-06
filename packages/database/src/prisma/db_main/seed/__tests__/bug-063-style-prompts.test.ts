/**
 * BUG-063 — the analyst's section order rule, as measured on the dev model (ticket, "Prompt
 * comparison"). A rule carrying an example made the model copy the example, and an abbreviation
 * rubric turned correct `high` answers into `low`, so neither belongs in the prompt.
 */
import { describe, expect, it } from 'vitest';
import { DNA_ANALYSIS_CONTENT_V3 } from '../07-prompt-template';

describe('BUG-063 analyst prompt', () => {
  it('asks for the headings the notes themselves use, with no example to copy', () => {
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('output only the section headings the notes themselves use, in the order they appear');
    expect(DNA_ANALYSIS_CONTENT_V3).not.toContain('Subjective, Objective, Assessment, Plan');
  });

  it('keeps the syntax and length limits of the rule', () => {
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('Never a sentence, never parentheses, arrows, Markdown or other syntax');
    expect(DNA_ANALYSIS_CONTENT_V3).toContain('never more than about 150 characters');
  });

  it('adds no abbreviation rubric', () => {
    expect(DNA_ANALYSIS_CONTENT_V3).not.toContain('For abbreviation frequency');
  });
});
