/**
 * TASK-1119 AC-7 — a stopped drug's gap is safety-critical. The wording is the harness's
 * (`medication_status_guard.py`), each form it writes.
 */
import { describe, expect, it } from 'vitest';

import { buildNoteCoverageGaps, categorizeCoverageGap } from '../note-coverage-gaps';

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

describe('buildNoteCoverageGaps — what the guards removed or kept is safety-critical', () => {
  it.each([
    "Removed a statement of another person's illness (neighbour: TB): no line of this consultation takes it up, and it is not this patient's history. Check before signing.",
    "States another person's illness (neighbour: TB) beside a relative's, and is kept as written. Check whose it is before signing.",
    'Removed the name of another person (neighbour) from this sentence.',
    "Names diabetic and a friend in one clause, and is kept as written. Check it is not another person's before signing.",
    'States morphine as prescribed or taken; a line of this consultation refused to record it. Removed from the note: check before signing.',
    'States morphine with a dose beside a request a line of this consultation refused to record. The dose was removed: check before signing.',
    'History stated "bone pain" as present, but S2 E1 answers it no ("no bone pain"). Removed from the note: check before signing.',
    'History states "fever" as present, but S2 E1 answers it no ("no"), and a later line mentions it with no denial. Kept in the note: check before signing.',
    'History states "dry eyes" from a spoken list with no answer ("dry eyes dry mouth") [S9 E1]; it may be a question, not a finding: check before signing.',
    'History states an allergy to "Penicillin", but S1 E1 holds no allergy wording. Kept in the note: check before signing.',
  ])('%s', (detail) => {
    const built = buildNoteCoverageGaps({
      noteId: 'n',
      consultationId: 'c',
      encounterSeq: 1,
      noteContent: '## History\nx',
      report: {
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 0,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 0, resolved: 0, unresolved: [] },
        gaps: [{ kind: 'ungrounded', sectionKey: 'history', detail }],
      },
    });
    expect(built.counts.safetyCritical).toBe(1);
    expect(built.reviewRequired).toBe(true);
  });

  it('another ungrounded gap stays as it was', () => {
    const built = buildNoteCoverageGaps({
      noteId: 'n',
      consultationId: 'c',
      encounterSeq: 1,
      noteContent: '## History\nx',
      report: {
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 0,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 0, resolved: 0, unresolved: [] },
        gaps: [{ kind: 'ungrounded', sectionKey: 'history', detail: 'History states something else.' }],
      },
    });
    expect(built.counts.safetyCritical).toBe(0);
  });
});
