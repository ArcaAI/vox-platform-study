/**
 * TASK-1111 — the coverage read names the stored report's STATUS, so a reader can tell an
 * `unchecked` note (the check never ran, or ran before the final transcript) from a `complete` one.
 * `reviewRequired` keeps its meaning (OD-1): only a `gaps` report asks for review.
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCoverageGaps } from '../note-coverage-gaps';

const base = { noteId: 'note-1', consultationId: 'c-1', encounterSeq: 1 };

const report = (status: string, gaps: Array<Record<string, unknown>> = []) => ({
  schema: 'hope.note_coverage.v1',
  status,
  repairPasses: 0,
  criticalFacts: { total: 0, present: 0, missing: [] },
  numbers: { total: 0, matched: 0, unsupported: 0 },
  citations: { total: 0, resolved: 0, unresolved: [] },
  gaps,
});

const LEDGER_GAP = { kind: 'ledger_unavailable', detail: 'Encounter 1 has no fact ledger; it was carried verbatim.' };

describe('buildNoteCoverageGaps — status (TASK-1111)', () => {
  it.each(['complete', 'gaps', 'unchecked'] as const)('passes the stored status %s through', (status) => {
    const out = buildNoteCoverageGaps({ ...base, noteContent: null, report: report(status, status === 'complete' ? [] : [LEDGER_GAP]) });
    expect(out.status).toBe(status);
  });

  it('is null when no report is stored', () => {
    expect(buildNoteCoverageGaps({ ...base, noteContent: null, report: null }).status).toBeNull();
  });

  it('an unchecked report with a gap is not review-required (OD-1 keeps reviewRequired = gaps only)', () => {
    const out = buildNoteCoverageGaps({ ...base, noteContent: null, report: report('unchecked', [LEDGER_GAP]) });
    expect(out).toMatchObject({ available: true, status: 'unchecked', reviewRequired: false, counts: { total: 1 } });
  });
});
