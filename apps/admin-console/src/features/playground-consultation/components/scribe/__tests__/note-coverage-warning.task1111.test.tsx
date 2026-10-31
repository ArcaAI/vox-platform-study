/**
 * TASK-1111 — the case note warns when the harness's coverage check left gaps, or did not run.
 *
 * BUG-068: a note was persisted `unchecked` with one uncovered encounter and looked complete. The
 * warning is advisory (OD-4): it says what is missing and leaves signing to the clinician. Copy is
 * OD-2; the gap list is collapsed by default (OD-3).
 */
import { cleanup, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CaseNoteColumn } from '../case-note-column';
import { NoteCoverageWarning } from '../note-coverage-warning';
import type { NoteCoverage, NoteCoverageGap } from '../../../api/note-coverage';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

const gap = (overrides: Partial<NoteCoverageGap>): NoteCoverageGap => ({
  kind: 'missing_fact',
  category: 'other',
  safetyCritical: false,
  sectionKey: null,
  sectionTitle: null,
  detail: 'A fact is not stated in the note.',
  source: null,
  ...overrides,
});

const coverage = (overrides: Partial<NoteCoverage>): NoteCoverage => ({
  noteId: 'note-1',
  consultationId: 'c-1',
  encounterSeq: 1,
  available: true,
  status: 'complete',
  reviewRequired: false,
  counts: { total: 0, safetyCritical: 0 },
  gaps: [],
  ...overrides,
});

const GAPS = coverage({
  status: 'gaps',
  reviewRequired: true,
  counts: { total: 2, safetyCritical: 1 },
  gaps: [
    gap({
      category: 'allergy',
      safetyCritical: true,
      sectionTitle: 'Medications & Allergies',
      detail: 'allergy fact is not stated in the note: penicillin.',
    }),
    gap({ sectionTitle: 'History', detail: 'Elbow pain for two weeks is not stated.' }),
  ],
});

const UNCHECKED = coverage({
  status: 'unchecked',
  counts: { total: 1, safetyCritical: 0 },
  gaps: [gap({ kind: 'ledger_unavailable', detail: 'Encounter 1 has no fact ledger; it was carried verbatim.' })],
});

describe('NoteCoverageWarning (TASK-1111)', () => {
  it.each([
    ['no coverage read', null],
    ['no stored report', coverage({ available: false, status: null })],
    ['a complete report with no gaps', coverage({})],
  ])('renders nothing for %s (AC-3)', (_label, value) => {
    const { container } = render(<NoteCoverageWarning coverage={value} />);
    expect(container.innerHTML).toBe('');
  });

  it('warns with the gap and safety-critical counts (AC-1)', () => {
    render(<NoteCoverageWarning coverage={GAPS} />);
    const warning = screen.getByRole('status');
    expect(warning.textContent).toContain('This note may be missing content');
    expect(warning.textContent).toContain('2 items from the consultation are not covered (1 safety-critical). Review before signing.');
  });

  it('uses the singular for one gap and omits a zero safety-critical count', () => {
    render(<NoteCoverageWarning coverage={coverage({ status: 'gaps', counts: { total: 1, safetyCritical: 0 }, gaps: [gap({})] })} />);
    expect(screen.getByRole('status').textContent).toContain('1 item from the consultation is not covered. Review before signing.');
  });

  it('says coverage was not checked for an unchecked report, with or without gaps (AC-2)', () => {
    for (const value of [UNCHECKED, coverage({ status: 'unchecked' })]) {
      render(<NoteCoverageWarning coverage={value} />);
      const warning = screen.getByRole('status');
      expect(warning.textContent).toContain('Coverage was not checked for this note');
      expect(warning.textContent).toContain('it may not include everything said in the consultation. Review it against the transcript.');
      cleanup();
    }
  });

  it('lists the gaps, in the order given, behind a collapsed disclosure (AC-4, OD-3)', () => {
    render(<NoteCoverageWarning coverage={GAPS} />);
    const disclosure = screen.getByText('Show 2 gaps').closest('details');
    expect(disclosure?.open).toBe(false);
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([expect.stringContaining('Medications & Allergies'), expect.stringContaining('History')]);
    expect(items[0].textContent).toContain('Safety-critical');
    expect(items[0].textContent).toContain('allergy fact is not stated in the note: penicillin.');
  });

  it('has no list when an unchecked report carries no gaps', () => {
    render(<NoteCoverageWarning coverage={coverage({ status: 'unchecked' })} />);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('has no axe violations (AC-8)', async () => {
    const { container } = render(<NoteCoverageWarning coverage={GAPS} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('CaseNoteColumn — coverage warning (TASK-1111)', () => {
  const DRAFT = { id: 'note-1', consultationId: 'c-1', type: 'RAW_SUMMARY', content: '## History\nElbow pain.', version: 1 };

  function renderColumn(value?: NoteCoverage | null) {
    return render(
      <CaseNoteColumn
        hasConsultation
        isRecording={false}
        live={null}
        draft={DRAFT}
        draftLoading={false}
        progress={null}
        assurance={null}
        onGenerate={vi.fn()}
        generatePending={false}
        approved={false}
        coverage={value}
      />,
    );
  }

  it('shows the warning above the draft when coverage warns', () => {
    renderColumn(UNCHECKED);
    expect(screen.getByText('Coverage was not checked for this note')).toBeTruthy();
  });

  it('shows nothing when the coverage prop is absent or null (AC-7)', () => {
    renderColumn(undefined);
    expect(screen.queryByText(/Coverage was not checked|may be missing content/)).toBeNull();
    cleanup();
    renderColumn(null);
    expect(screen.queryByText(/Coverage was not checked|may be missing content/)).toBeNull();
  });
});
