/**
 * TASK-1092 lane DT — a `template_conformance` gap in the reviewer's view: a note written against
 * another Document template is safety-critical (every section may hold the wrong content); text kept
 * beside a section it matched no heading of is a review item, not a safety one.
 */
import { describe, expect, it } from 'vitest';

import { buildNoteCoverageGaps } from '../note-coverage-gaps';

const report = (gaps: unknown[]) => ({
  schema: 'hope.note_coverage.v1',
  status: 'gaps',
  repairPasses: 0,
  criticalFacts: { total: 0, present: 0, missing: [] },
  numbers: { total: 0, matched: 0, unsupported: 0 },
  citations: { total: 0, resolved: 0, unresolved: [] },
  gaps,
});

describe('TASK-1092 DT — template conformance gaps', () => {
  it('a template mismatch is safety-critical', () => {
    const view = buildNoteCoverageGaps({
      noteId: 'n',
      consultationId: 'c',
      encounterSeq: 2,
      noteContent: '## Patient Identifiers\nNot discussed',
      report: report([
        {
          kind: 'template_conformance',
          detail:
            "The note was not written in this consultation's document template (arcaai-bren-soap-revisit, revisit): it carried the headings Subjective, Objective, Assessment, Plan. Its text was moved under the template's headings — review every section before signing.",
        },
      ]),
    });
    expect(view.gaps[0]).toMatchObject({ kind: 'template_conformance', category: 'other', safetyCritical: true });
    expect(view.counts).toEqual({ total: 1, safetyCritical: 1 });
    expect(view.reviewRequired).toBe(true);
  });

  it('text kept beside a section is a review item, not safety-critical', () => {
    const view = buildNoteCoverageGaps({
      noteId: 'n',
      consultationId: 'c',
      encounterSeq: 2,
      noteContent: '## Clinical Examination Updates\nEncounter 1: ECG ordered.',
      report: report([
        {
          kind: 'template_conformance',
          sectionKey: 'clinical_examination_updates',
          detail:
            'Text written under "Encounter 1", which is not a heading of the document template x, was kept in Clinical Examination Updates — check it belongs there.',
        },
      ]),
    });
    expect(view.gaps[0]).toMatchObject({ safetyCritical: false, sectionTitle: 'Clinical Examination Updates' });
  });
});
