/**
 * TASK-1119 AC-7 — a stopped drug's gap is safety-critical. The wording is the harness's
 * (`medication_status_guard.py`), each form it writes.
 */
import { describe, expect, it } from 'vitest';

import { categorizeCoverageGap } from '../note-coverage-gaps';

describe('categorizeCoverageGap — a stopped drug', () => {
  it.each([
    'Plan of Care stated glimepiride as current ("Continue Glimepiride 2 mg OD"); an earlier record stopped it on 2026-07-14 and nothing since restarts it. Removed from the note: check before signing.',
    'Plan of Care states glimepiride as current; an earlier record stopped it on 2026-07-14, and nothing since restarts it: check before signing.',
    'Plan of Care states pantoprazole as current; an earlier record (2026-02-17) planned to stop it by 2026-03-03, and nothing since restarts it: check before signing.',
    'Plan of Care states pantoprazole as current; an earlier record (2026-02-17) planned to stop it, and nothing since restarts it: check before signing.',
  ])('%s', (detail) => {
    expect(categorizeCoverageGap({ kind: 'ungrounded', detail, sectionKey: 'plan_of_care' })).toBe('medication');
  });

  it('another ungrounded gap in the same section keeps its own category', () => {
    expect(categorizeCoverageGap({ kind: 'ungrounded', detail: 'Plan of Care states something else.', sectionKey: 'plan_of_care' })).toBe('other');
  });
});
