/**
 * TASK-1079 N2-B — two sentences of the finalization prompt that pulled a sampled (regenerated)
 * note toward losing content, corrected. Seed-owned: they reach a tenant on the next seed or
 * republish of `casenote-finalization` (a published agent freezes its instruction).
 *
 * 1. COMPLETENESS asked for "every ABNORMAL vital or result": a normal ECG spoken in the
 *    consultation was droppable, and e2e r8 dropped it from Investigations. It now asks for every
 *    vital stated and every result discussed, normal included, and for every instruction to return.
 * 2. The `Not discussed` marker had no counterweight: with "a statement you cannot support is not
 *    written" beside it, the small model wrote it under Treatment History and Diagnosis the
 *    transcript covered. The marker is now only for a heading nothing in the input speaks to.
 *
 * The heading structure and every other rule are untouched (the document template is frozen).
 */
import { describe, expect, it } from 'vitest';

import { CASENOTE_FINALIZATION_SYSTEM_PROMPT } from '../25-agents';

describe('TASK-1079 — the finalization prompt keeps what the consultation states', () => {
  it('asks for every result discussed, normal ones included, never only the abnormal ones', () => {
    const prompt = CASENOTE_FINALIZATION_SYSTEM_PROMPT;
    expect(prompt).not.toContain('every abnormal vital or result');
    expect(prompt).toContain('every vital stated and every result discussed, normal ones included');
  });

  it('asks for every order and every instruction to return, not only "the follow-up"', () => {
    expect(CASENOTE_FINALIZATION_SYSTEM_PROMPT).toContain(
      'every order, and every follow-up or instruction to return (such as to come back with results)',
    );
  });

  it('keeps the literal marker, and reserves it for a heading no source states a fact for', () => {
    const prompt = CASENOTE_FINALIZATION_SYSTEM_PROMPT;
    expect(prompt).toContain('gets exactly the line `Not discussed`');
    // TASK-1079 decision 4 — "speaks to it" let a tangential mention count; a stated fact is the test.
    expect(prompt).toContain('only when no source states a fact for this heading');
    expect(prompt).not.toContain('speaks to it');
    expect(prompt).not.toContain('A heading with nothing recorded for it gets exactly the line');
  });

  // TASK-1079 P2 (owner-approved) — the same body serves the whole-note call (response format
  // `case_note`) and a plan call constrained to its own section keys: the contract and the heading
  // rule are worded for both, so a plan call is never told to return a `case_note` it cannot write
  // or to restate the headings another call owns.
  it('asks for the JSON the response format asks for, never unconditionally for `case_note`', () => {
    const prompt = CASENOTE_FINALIZATION_SYSTEM_PROMPT;
    expect(prompt).not.toContain('Return a JSON object with `case_note`');
    expect(prompt).toContain('Return the JSON object the response format asks for');
    expect(prompt).toContain('when it asks for `case_note`, that field holds the finalized Markdown note');
    expect(prompt).toContain('when it asks for one field per heading, each field holds that heading`s text, without the heading line');
    expect(prompt).toContain('the note`s sources and redactions are read from its own citations and placeholders, so never list them');
  });

  it('a call asked for some headings writes only those, each once', () => {
    expect(CASENOTE_FINALIZATION_SYSTEM_PROMPT).toContain(
      'when you are asked for only some of the headings, write only those, each exactly once, and nothing that belongs under the others',
    );
  });

  // TASK-1079 P3 (owner-approved) — the governed lane carried no counterpart of the harness-doc
  // lane's "Clinician-edited sections … keep their meaning" (NOTE_INPUTS_GUIDANCE), while the body
  // said "never from the draft": a clinician's own edit could be dropped as unsupported.
  it('keeps the meaning of a clinician-edited section; the AI draft is never a source', () => {
    const prompt = CASENOTE_FINALIZATION_SYSTEM_PROMPT;
    expect(prompt).toContain("A clinician-edited section is the clinician's own wording: keep its meaning");
    expect(prompt).toContain("the AI's earlier draft is only a draft to check against the transcript, never a source on its own");
    expect(prompt).toContain('supported by a transcript line, a ledger fact, a result or a clinician-edited section in the input');
  });
});
