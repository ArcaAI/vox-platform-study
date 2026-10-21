/**
 * TASK-1080 F09 F17 F18 F19 — version history: pinned→current default diff, resolved author + reason,
 * +/− gutters and per-field blocks, Activate bound to its own row.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { toGutterLines } from '../version-timeline';
import { VersionsPanel as DrawerVersions } from '../version-diff-panel';
import { VersionsPanel as GovernanceVersions } from '../versions-panel';
import type { PromptTemplate, PromptVersion } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const USER_ID = '0190f3a2-7b1c-7d2e-8a4f-1234567890ab';

const TEMPLATE: PromptTemplate = {
  id: 'pt-1',
  name: 'Cardiology Notes',
  content: 'c',
  category: 'SUMMARY',
  status: 'APPROVED',
  currentVersionNumber: 5,
  approvedVersionNumber: 3,
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 5,
};

const versions: PromptVersion[] = [5, 4, 3, 2, 1].map((n) => ({
  id: `pv-${n}`,
  promptTemplateId: 'pt-1',
  versionNumber: n,
  content: `body ${n}`,
  changedBy: n === 5 ? USER_ID : 'minh.tran',
  changeReason: n === 5 ? 'Tightened the plan section' : undefined,
  createdAt: '2026-06-20T10:00:00.000Z',
}));

const DIFF = {
  promptTemplateId: 'pt-1',
  fromVersion: 3,
  toVersion: 5,
  fields: [
    {
      field: 'content',
      changed: true,
      changes: [{ value: 'Same\n' }, { value: 'Old line\n', removed: true }, { value: 'New line\n', added: true }],
      stats: { additions: 1, deletions: 1, unchanged: 1 },
    },
    {
      field: 'variables',
      changed: true,
      changes: [{ value: '[{"name":"topic"}]\n', added: true }],
      stats: { additions: 1, deletions: 0, unchanged: 0 },
    },
  ],
  changes: [],
  patch: '',
  stats: { additions: 2, deletions: 1, unchanged: 1 },
};

let calls: string[] = [];

function stub() {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/api/hope/admin/prompt-templates/pt-1/versions') return Response.json(versions);
      if (path.includes('/versions/') && path.includes('/diff/')) return Response.json(DIFF);
      if (path === `/api/hope/admin/users/${USER_ID}`) return Response.json({ id: USER_ID, username: 'dr.nguyen' });
      if (path.includes('/activate')) return Response.json({ ...TEMPLATE, currentVersionNumber: 6 });
      if (path.includes('/users/me/permission-checks')) return Response.json({ userId: 'u', tenantId: 't', permissions: [] });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('toGutterLines', () => {
  it('splits segments into one line each and tags the owning side', () => {
    expect(toGutterLines([{ value: 'a\nb\n' }, { value: 'c\n', removed: true }, { value: 'd\n', added: true }])).toEqual([
      { kind: 'context', text: 'a' },
      { kind: 'context', text: 'b' },
      { kind: 'removed', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
  });
});

describe('Versions panels', () => {
  it('opens the diff on serving → draft and renders gutters plus a block per changed field', async () => {
    stub();
    renderWithProviders(<GovernanceVersions template={TEMPLATE} />);

    await waitFor(() => expect(calls).toContain('GET /api/hope/admin/prompt-templates/pt-1/versions/3/diff/5'));
    const content = await screen.findByRole('group', { name: /Prompt content: v3 to v5/ });
    expect(within(content).getByText('Old line')).toBeTruthy();
    expect(within(content).getByText('Removed:')).toBeTruthy();
    expect(within(content).getByText('Added:')).toBeTruthy();
    expect(content.textContent).toContain('+');
    expect(content.textContent).toContain('−');
    expect(screen.getByRole('group', { name: /Variables: v3 to v5/ })).toBeTruthy();
  });

  it('resolves the author id to a username and shows the change reason', async () => {
    stub();
    renderWithProviders(<GovernanceVersions template={TEMPLATE} />);

    expect(await screen.findByText('dr.nguyen')).toBeTruthy();
    expect(screen.getByText('Tightened the plan section')).toBeTruthy();
    // A value that is already a name is shown as is, with no lookup.
    expect(screen.getAllByText('minh.tran').length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.includes('/admin/users/minh.tran'))).toHaveLength(0);
  });

  it('activates the version of the ROW clicked, not the diff picker side', async () => {
    stub();
    renderWithProviders(<DrawerVersions template={TEMPLATE} />);
    await screen.findByLabelText('Versions of Cardiology Notes');
    // Move the picker somewhere unrelated; the row button must still target its own version.
    fireEvent.change(await screen.findByLabelText('Diff from version'), { target: { value: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'Activate v2' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/does not approve it for clinical use/i)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Activate v2' }));

    await waitFor(() => expect(calls).toContain('POST /api/hope/admin/prompt-templates/pt-1/versions/2/activate'));
  });

  it('does not offer Activate for the current draft', async () => {
    stub();
    renderWithProviders(<DrawerVersions template={TEMPLATE} />);
    const button = (await screen.findByRole('button', { name: 'Activate v5' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
