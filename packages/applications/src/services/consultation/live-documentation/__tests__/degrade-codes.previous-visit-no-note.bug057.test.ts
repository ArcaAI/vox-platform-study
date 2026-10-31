/**
 * BUG-057 (OD-2, 2026-10-31, Tap Huynh) — a revisit whose named previous visit has no saved note
 * degrades as its own code, not as the benign `no_case_notes`.
 */
import { describe, expect, it } from 'vitest';

import { LIVE_DEGRADE_CODES, PRE_SUMMARY_DEGRADE_FALLBACK, PREVIOUS_VISIT_NO_NOTE, degradeCode } from '../degrade-codes';

describe('BUG-057 — previous_visit_no_note', () => {
  it('is part of the closed vocabulary', () => {
    expect(PREVIOUS_VISIT_NO_NOTE).toBe('previous_visit_no_note');
    expect(LIVE_DEGRADE_CODES).toContain(PREVIOUS_VISIT_NO_NOTE);
  });

  it('classifies the pre-summary refusal and leaves no_case_notes alone', () => {
    expect(degradeCode(new Error('The previous visit has no saved note for pre-summary generation'), PRE_SUMMARY_DEGRADE_FALLBACK)).toBe(
      'previous_visit_no_note',
    );
    expect(degradeCode(new Error('No case notes found for pre-summary generation'), PRE_SUMMARY_DEGRADE_FALLBACK)).toBe('no_case_notes');
  });
});
