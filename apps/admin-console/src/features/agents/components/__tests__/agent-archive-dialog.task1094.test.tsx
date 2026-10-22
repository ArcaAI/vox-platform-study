/**
 * TASK-1094 M11 (OD-1) — archiving an agent lineage: the confirm dialog states what archive does,
 * lists what is known to block it (assignments from the lineage row, then the server's 409
 * `AGENT_IN_USE` blockers), and only offers a re-check while blockers are listed.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders as render } from '@/test/render';
import { AgentArchiveDialog } from '../agent-archive-dialog';
import { archiveBlockersFrom } from '../../api';
import { GatewayError } from '@/shared/api';

afterEach(cleanup);

const BASE = {
  open: true,
  onOpenChange: () => undefined,
  name: 'Clinic summary',
  slug: 'clinic-summary',
  assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
  isPending: false,
};

describe('AgentArchiveDialog', () => {
  it('explains archive is reversible and confirms when nothing blocks it', async () => {
    const onConfirm = vi.fn();
    const { container } = render(<AgentArchiveDialog {...BASE} blockers={null} onConfirm={onConfirm} />);
    expect(screen.getByText(/Restore it from “Show archived”/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive agent' }));
    expect(onConfirm).toHaveBeenCalled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists known assignments and the server blockers, and offers only a re-check', () => {
    render(
      <AgentArchiveDialog
        {...BASE}
        assignment={{ tenantDefault: true, departmentCount: 2, selectorCount: 0 }}
        blockers={{
          assignments: [{ scope: 'TENANT', scopeId: null, task: 'TEXT_GENERATION', selectorKey: null }],
          workflows: [{ slug: 'soap-note', versionNumber: 3 }],
        }}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.getByText(/tenant default/i)).toBeTruthy();
    expect(screen.getByText(/soap-note v3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Archive agent' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });
});

describe('archiveBlockersFrom', () => {
  it('reads blockers off a 409 AGENT_IN_USE gateway error and ignores anything else', () => {
    const blockers = { assignments: [], workflows: [{ slug: 'w', versionNumber: 1 }] };
    expect(archiveBlockersFrom(new GatewayError(409, 'in use', 'Conflict', { code: 'AGENT_IN_USE', blockers }))).toEqual(blockers);
    expect(archiveBlockersFrom(new GatewayError(404, 'nope'))).toBeNull();
    expect(archiveBlockersFrom(new Error('x'))).toBeNull();
  });
});
