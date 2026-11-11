/**
 * TASK-1177 AC-7 — when the fact ledger is OFF for the consultation (its workflow, the tenant or the
 * platform default), the coverage check did not run on purpose. The note says so as neutral
 * information — not the "not checked" warning, which reads as a failure.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it } from 'vitest';

import { NoteCoverageWarning } from '../note-coverage-warning';
import type { NoteCoverage, NoteCoverageGap } from '../../../api/note-coverage';

afterEach(cleanup);

const gap = (kind: string, detail: string): NoteCoverageGap => ({
  kind,
  category: 'other',
  safetyCritical: false,
  sectionKey: null,
  sectionTitle: null,
  detail,
  source: null,
});

const unchecked = (gaps: NoteCoverageGap[]): NoteCoverage => ({
  noteId: 'note-1',
  consultationId: 'c-1',
  encounterSeq: 1,
  available: true,
  status: 'unchecked',
  reviewRequired: false,
  counts: { total: gaps.length, safetyCritical: 0 },
  gaps,
});

const OFF = gap('ledger_disabled', 'The fact ledger is off for this consultation, so the note was not checked.');

describe('NoteCoverageWarning — ledger off', () => {
  it('says the check is off, as information', async () => {
    const { container } = render(<NoteCoverageWarning coverage={unchecked([OFF])} />);

    expect(screen.getByRole('status').textContent).toContain('Coverage check is off for this consultation');
    expect(screen.queryByText('Coverage was not checked for this note')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('a stale-dose gap beside it is still listed', () => {
    render(<NoteCoverageWarning coverage={unchecked([OFF, gap('missing_fact', 'Metformin dose changed today.')])} />);

    expect(screen.getByRole('status').textContent).toContain('Metformin dose changed today.');
  });

  it('a ledger that was not available is still the warning', () => {
    render(<NoteCoverageWarning coverage={unchecked([gap('ledger_unavailable', 'The fact ledger was not available.')])} />);

    expect(screen.getByRole('status').textContent).toContain('Coverage was not checked for this note');
  });
});
