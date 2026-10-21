/**
 * TASK-1091 — the console's view of a pre-summary agent: which agents carry the gateway's recorded-allergy
 * guard (the same rule as `isPreSummaryAgent` in the applications layer), and whether a test request's
 * records state an allergy (client-derived; drives the "Allergies checked against prior records" marker).
 */
import { describe, expect, it } from 'vitest';
import { isPreSummaryAgent, recordsStateAllergy } from '../pre-summary';

describe('isPreSummaryAgent', () => {
  it('is the platform warm-start slug, or any agent tagged with the pre-summary capability', () => {
    expect(isPreSummaryAgent({ slug: 'case-notes-pre-summary', tags: [] })).toBe(true);
    expect(isPreSummaryAgent({ slug: 'dermatology-pre-summary', tags: ['task:llm', 'capability:pre-summary'] })).toBe(true);
    expect(isPreSummaryAgent({ slug: 'dermatology-pre-summary', tags: ['phase:pre-summary'] })).toBe(false);
    expect(isPreSummaryAgent({ slug: 'casenote-finalization', tags: ['capability:finalization'] })).toBe(false);
  });
});

describe('recordsStateAllergy — reads the string values of `variables` and `context`, as the gateway does', () => {
  it('finds a stated allergy in a variable or the context', () => {
    expect(recordsStateAllergy({ variables: { formatted_previous_visits: '2025-11-14: Fever. Allergy: penicillin (rash).' } })).toBe(true);
    expect(recordsStateAllergy({ context: { notes: 'She is allergic to sulfa drugs.' } })).toBe(true);
  });

  it('a negated or empty allergy is not one', () => {
    expect(recordsStateAllergy({ variables: { notes: 'No known allergies. NKDA. Allergies: nil. Denies drug allergies.' } })).toBe(false);
    expect(recordsStateAllergy({ variables: { notes: 'Allergy: none known' } })).toBe(false);
  });

  it('never reads the instruction turn or a non-string value', () => {
    expect(
      recordsStateAllergy({
        message: 'Allergy: penicillin',
        text: 'allergic to sulfa',
        variables: { n: 3 },
        context: { nested: { a: 'Allergy: latex' } },
      }),
    ).toBe(false);
  });
});
