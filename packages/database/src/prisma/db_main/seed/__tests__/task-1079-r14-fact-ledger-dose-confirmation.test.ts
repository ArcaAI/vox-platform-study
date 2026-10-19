/**
 * TASK-1079 round 14 (lane C) — the extractor turned a dose clarification ("did you say twenty?" —
 * "No, ten") into a `dose_change` worded like the instruction's own example. The instruction now says
 * a queried, repeated or confirmed dose is a `medication` fact, and what a dose change needs. Code
 * (`fact-ledger-dose-change.ts`) enforces the same rule whatever the model returns.
 */
import { describe, expect, it } from 'vitest';
import { FACT_LEDGER_SYSTEM_PROMPT } from '../25-agents';

describe('fact-ledger instruction — a confirmed dose is not a dose change', () => {
  it('says a queried or confirmed dose is a medication fact at the confirmed dose', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).toContain(
      'A dose the clinician only asks about or repeats back, and the patient confirms or corrects, is a fact of kind `medication` at the confirmed dose, never a `dose_change`.',
    );
  });

  it('says what a dose change needs', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).toContain(
      'A `dose_change` needs a line that words the change (increase, reduce, change, start, stop) and, for a new dose, a dose different from the one before it; the same dose before and after is never a change.',
    );
  });

  it('carries no drug literal and no ticket', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).not.toMatch(/metformin|atorvastatin|penicillin|TASK-\d+/i);
  });
});
