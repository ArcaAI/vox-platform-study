/**
 * TASK-1069 S1 — the finalizer writes the note only; code derives `sources` and `redactions`.
 *
 * Measured on the production directive, `sources` were 38 % and `redactions` 22 % of a finalize
 * answer's output tokens, and the reasoning-off leak appeared only on calls asked for them. The
 * harness now constrains each plan call to its section keys and reads the sources off the note's
 * inline citations and the redactions off its placeholders, so the prompt stops asking for either
 * list — while it still asks for the inline citation and the placeholder those are read from.
 */
import { describe, expect, it } from 'vitest';

import { CASENOTE_FINALIZATION_SYSTEM_PROMPT, CASENOTE_OUTPUT_SCHEMA } from '../25-agents';

describe('TASK-1069 S1 — the finalization prompt asks for the note only', () => {
  const prompt = CASENOTE_FINALIZATION_SYSTEM_PROMPT;

  it('never asks the model to list its redactions or its sources', () => {
    expect(prompt).not.toContain('list each redaction');
    expect(prompt).not.toContain('`redactions` (an array');
    expect(prompt).not.toContain('`sources` (an array');
    expect(prompt).not.toContain('sectionKey');
  });

  it('still asks for the placeholder and the inline citation the harness reads them from', () => {
    expect(prompt).toContain('with a bracketed placeholder such as [NAME] or [ID]');
    expect(prompt).toContain('Every statement ends with the label of its source line, such as [S4].');
    // TASK-1079 P2 — path-neutral: the whole-note call answers `case_note`, a plan call its section keys.
    expect(prompt).toContain('when it asks for `case_note`, that field holds the finalized Markdown note');
    expect(prompt).toContain('the note`s sources and redactions are read from its own citations and placeholders');
  });

  it('keeps the output contract the persistence and redaction audit read', () => {
    const schema = CASENOTE_OUTPUT_SCHEMA as { required: string[]; properties: Record<string, unknown> };
    expect(schema.required).toEqual(['case_note', 'redactions']);
    expect(Object.keys(schema.properties)).toEqual(['case_note', 'redactions', 'sources']);
  });
});
