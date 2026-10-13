/**
 * Live (consultation 01a134a7…, encounter 3): the note listed "Metformin 500 milligrams … Amlodipine
 * 5 milligrams" as the patient's regular medications after this visit changed them to 1000 mg / 10 mg.
 * The harness now reports such a line as an `ungrounded` gap ("… states metformin 500 mg as current;
 * this visit changed it to 1000 mg [S56 E3].") — a medication gap, safety-critical in whatever section
 * it sits ("Treatment History & Response" names no medication).
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCoverageGaps, categorizeCoverageGap } from '../note-coverage-gaps';

const STALE = 'Treatment History & Response states metformin 500 mg as current; this visit changed it to 1000 mg [S56 E3].';

describe('a superseded dose stated as current', () => {
  it('is a medication gap in a section that names no medication', () => {
    expect(categorizeCoverageGap({ kind: 'ungrounded', sectionKey: 'treatment_history_response', detail: STALE })).toBe('medication');
  });

  it('is counted safety-critical in the live report', () => {
    const gaps = buildNoteCoverageGaps({
      noteId: 'note-3',
      consultationId: 'c-1',
      encounterSeq: 3,
      noteContent: '## Treatment History & Response\nRegular medications include Metformin 500 milligrams twice daily [S33].',
      report: {
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 1,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 1, resolved: 1, unresolved: [] },
        gaps: [{ kind: 'ungrounded', sectionKey: 'treatment_history_response', detail: STALE }],
      },
    });

    expect(gaps.counts).toEqual({ total: 1, safetyCritical: 1 });
    expect(gaps.gaps[0]).toMatchObject({ category: 'medication', safetyCritical: true, sectionTitle: 'Treatment History & Response' });
  });
});
