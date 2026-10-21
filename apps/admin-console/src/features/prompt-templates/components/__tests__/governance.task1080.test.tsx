/**
 * TASK-1080 F08 F09 F20 F23 F37 — approval ergonomics: the diff since the served version sits above
 * Approve, an OCC Reload refetches, the list shows the draft version and pages past 50, the drawer
 * header offers Approve when serving ≠ draft, and the pin explains itself without hover.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ApprovalPin } from '../approval-pin';
import { AgentDetailDrawer } from '../agent-detail';
import { ApprovePanel, GovernanceTab } from '../governance-tab';
import type { PromptTemplate } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const DRIFTED: PromptTemplate = {
  id: 'pt-1',
  tenantId: 'tnt-1',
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

const SESSION = {
  user: { id: 'u-1', username: 'root', email: 'r@x', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: 'tnt-1',
  workingTenantName: 'T',
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'root', email: 'r@x', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: 'tnt-1',
};

const DIFF = {
  promptTemplateId: 'pt-1',
  fromVersion: 3,
  toVersion: 5,
  fields: [
    {
      field: 'content',
      changed: true,
      changes: [
        { value: 'Dropped\n', removed: true },
        { value: 'Added\n', added: true },
      ],
      stats: { additions: 1, deletions: 1, unchanged: 0 },
    },
  ],
  changes: [],
  patch: '',
  stats: { additions: 1, deletions: 1, unchanged: 0 },
};

let calls: string[] = [];
let listRows = 1;

function stub(overrides: (path: string, method: string) => Response | undefined = () => undefined) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url.pathname}${url.search}`);
      const custom = overrides(url.pathname, method);
      if (custom) return custom;
      const path = url.pathname;
      if (path === '/api/auth/session') return Response.json(SESSION);
      if (path.includes('/users/me/permission-checks'))
        return Response.json({ userId: 'u', tenantId: 't', permissions: [{ action: 'manage', subject: 'all' }] });
      if (path.includes('/diff/')) return Response.json(DIFF);
      if (path === '/api/hope/admin/prompt-templates') {
        const rows = Array.from({ length: listRows }, (_, i) => ({ ...DRIFTED, id: `pt-${i + 1}`, name: `Prompt ${i + 1}` }));
        return Response.json({ data: rows.slice(0, Number(url.searchParams.get('limit') ?? 50)), count: listRows, limit: 50, page: 1 });
      }
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(DRIFTED, { headers: { etag: '"5"' } });
      if (path.endsWith('/versions')) return Response.json([]);
      if (path === '/api/hope/admin/harness/golden-sets') return Response.json({ items: [], total: 0 });
      if (path === '/api/hope/admin/departments') return Response.json([]);
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  listRows = 1;
  cleanup();
});

describe('ApprovePanel (F08 F09)', () => {
  it('shows what changed since the served version, above the Approve button', async () => {
    stub();
    renderWithProviders(<ApprovePanel template={DRIFTED} etag='"5"' />);

    const heading = await screen.findByRole('heading', { name: /changes since served v3/i });
    const diff = await screen.findByRole('group', { name: /Prompt content: v3 to v5/ });
    const approve = screen.getByRole('button', { name: /approve for clinical use/i });
    expect(calls.some((call) => call.includes('/versions/3/diff/5'))).toBe(true);
    // DOM order: heading, diff, then the button.
    const order = [...document.body.querySelectorAll('*')];
    expect(order.indexOf(heading)).toBeLessThan(order.indexOf(diff));
    expect(order.indexOf(diff)).toBeLessThan(order.indexOf(approve));
  });

  it('says plainly that nothing is served yet for a never-approved template', async () => {
    stub();
    renderWithProviders(<ApprovePanel template={{ ...DRIFTED, status: 'PUBLISHED', approvedVersionNumber: null }} etag='"5"' />);
    expect(await screen.findByText(/nothing is served to clinical flows yet/i)).toBeTruthy();
  });

  it('Reload latest refetches via onReload instead of only clearing the error', async () => {
    stub((path, method) => (method === 'POST' && path.endsWith('/approve') ? Response.json({ message: 'stale' }, { status: 412 }) : undefined));
    const onReload = vi.fn();
    renderWithProviders(<ApprovePanel template={DRIFTED} etag='"5"' onReload={onReload} />);

    await screen.findByRole('heading', { name: /changes since served v3/i });
    await waitFor(() => expect((screen.getByRole('button', { name: /approve for clinical use/i }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /approve for clinical use/i }));
    fireEvent.click(await screen.findByRole('button', { name: /reload latest/i }));
    expect(onReload).toHaveBeenCalledOnce();
  });
});

describe('GovernanceList (F20)', () => {
  it('shows the draft version number, not the row concurrency counter', async () => {
    stub();
    renderWithProviders(<GovernanceTab />);
    await screen.findByText('Prompt 1');
    expect(screen.getByText('v5')).toBeTruthy();
  });

  it('offers Load more when the tenant has more prompts than the page', async () => {
    listRows = 120;
    stub();
    renderWithProviders(<GovernanceTab />);
    await screen.findByText('Prompt 1');
    expect(screen.getByText(/showing 50 of 120/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(calls.some((call) => call.includes('limit=100'))).toBe(true));
  });
});

describe('ApprovalPin (F37)', () => {
  it('carries its drift explanation as readable text, not only a hover title', () => {
    renderWithProviders(<ApprovalPin template={DRIFTED} />);
    expect(screen.getByText(/will not run until it is approved again/i)).toBeTruthy();
  });
});

describe('Drawer header Approve CTA (F23)', () => {
  function drawer() {
    renderWithProviders(
      <AgentDetailDrawer
        templateId="pt-1"
        creating={false}
        departmentLabel={null}
        onOpenChange={vi.fn()}
        onCreated={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );
  }

  it('offers Approve in the header when the served version differs from the draft, and opens the approval form', async () => {
    stub();
    drawer();
    fireEvent.click(await screen.findByRole('button', { name: /approve v5/i }));
    expect(await screen.findByRole('heading', { name: /changes since served v3/i })).toBeTruthy();
    expect(screen.getByText(/clinical flows keep serving v3/i)).toBeTruthy();
  });

  it('does not offer it when serving already equals the draft', async () => {
    stub((path) =>
      path === '/api/hope/admin/prompt-templates/pt-1'
        ? Response.json({ ...DRIFTED, approvedVersionNumber: 5 }, { headers: { etag: '"5"' } })
        : undefined,
    );
    drawer();
    await screen.findByRole('textbox', { name: 'Name' });
    expect(screen.queryByRole('button', { name: /approve v5/i })).toBeNull();
  });
});
