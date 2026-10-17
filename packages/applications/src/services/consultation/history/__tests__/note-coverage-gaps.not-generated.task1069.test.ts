/**
 * TASK-1069 P-5 — a final note whose section GROUP failed is stored with a placeholder line in each
 * of that group's sections and an `ungrounded` gap per section ("<Title> could not be generated: its
 * section group failed after a retry. Regenerate this section before signing."). Nothing was written
 * there, so the gap is safety-critical whatever the section; the reviewer regenerates the section
 * (`generateSummary({ sectionKeys })`, TASK-1045 D-22).
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCoverageGaps } from '../note-coverage-gaps';

const NOT_GENERATED = 'Plan could not be generated: its section group failed after a retry. Regenerate this section before signing.';

describe('a section its group failed to write', () => {
  it('is safety-critical and placed at its section', () => {
    const gaps = buildNoteCoverageGaps({
      noteId: 'note-1',
      consultationId: 'c-1',
      encounterSeq: 1,
      noteContent: '## Assessment\nHypertension.\n\n## Plan\nNot generated — this section could not be written automatically.',
      report: {
        schema: 'hope.note_coverage.v1',
        status: 'gaps',
        repairPasses: 1,
        criticalFacts: { total: 0, present: 0, missing: [] },
        numbers: { total: 0, matched: 0, unsupported: 0 },
        citations: { total: 0, resolved: 0, unresolved: [] },
        gaps: [{ kind: 'ungrounded', sectionKey: 'plan', detail: NOT_GENERATED }],
      },
    });

    expect(gaps.counts).toEqual({ total: 1, safetyCritical: 1 });
    expect(gaps.gaps[0]).toMatchObject({ kind: 'ungrounded', safetyCritical: true, sectionKey: 'plan', sectionTitle: 'Plan' });
  });
});
