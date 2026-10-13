/**
 * Live (verify run V1f, consultation 01a134fc…, NOTE@3): the repair copied its own instructions into
 * "Prepared By & Signatories" instead of writing the two facts they asked for. The harness now takes
 * the copied text out and reports an `ungrounded` gap ("Prepared By & Signatories repeated the repair
 * instructions as note text; they were removed from the note."). Facts the clinician asked about
 * were lost, so the gap is safety-critical, whatever section it sits in; its category stays `other`.
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCoverageGaps, categorizeCoverageGap } from '../note-coverage-gaps';

const LEAK = 'Prepared By & Signatories repeated the repair instructions as note text; they were removed from the note.';
const CITATION = 'Citation [Details section] in Clinical Examination Updates does not resolve.';

function report(gaps: Array<{ kind: string; sectionKey: string; detail: string }>) {
  return {
    schema: 'hope.note_coverage.v1',
    status: 'gaps',
    repairPasses: 1,
    criticalFacts: { total: 0, present: 0, missing: [] },
    numbers: { total: 0, matched: 0, unsupported: 0 },
    citations: { total: 0, resolved: 0, unresolved: [] },
    gaps,
  };
}

describe('repair instructions copied into the note', () => {
  it('is an `other` gap', () => {
    expect(categorizeCoverageGap({ kind: 'ungrounded', sectionKey: 'prepared_by_signatories', detail: LEAK })).toBe('other');
  });

  it('is counted safety-critical and sorts before the non-critical gaps', () => {
    const gaps = buildNoteCoverageGaps({
      noteId: 'note-3',
      consultationId: '01a134fc-970a-739f-9090-b4726940b3d0',
      encounterSeq: 3,
      noteContent:
        '## Clinical Examination Updates\nPulse was 89 B/M.\n\n## Prepared By & Signatories\nPrepared By: Dr. Menon. Signatories: Not specified.',
      report: report([
        { kind: 'unresolved_citation', sectionKey: 'clinical_examination_updates', detail: CITATION },
        { kind: 'ungrounded', sectionKey: 'prepared_by_signatories', detail: LEAK },
      ]),
    });

    expect(gaps.counts).toEqual({ total: 2, safetyCritical: 1 });
    expect(gaps.gaps[0]).toMatchObject({ category: 'other', safetyCritical: true, sectionTitle: 'Prepared By & Signatories', detail: LEAK });
    expect(gaps.gaps[1]).toMatchObject({ category: 'other', safetyCritical: false });
  });

  it('an ordinary `other` gap stays non-critical', () => {
    const gaps = buildNoteCoverageGaps({
      noteId: 'note-3',
      consultationId: 'c-1',
      encounterSeq: 3,
      noteContent: null,
      report: report([{ kind: 'unresolved_citation', sectionKey: 'clinical_examination_updates', detail: CITATION }]),
    });

    expect(gaps.counts).toEqual({ total: 1, safetyCritical: 0 });
  });
});
