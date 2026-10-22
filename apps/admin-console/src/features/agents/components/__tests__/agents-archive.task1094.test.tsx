/**
 * TASK-1094 M11 (OD-1) — the Agents screen archives and restores a lineage.
 *
 * Archive is a row action behind a confirm dialog; a 409 `AGENT_IN_USE` keeps the dialog open and
 * lists the blockers the gateway named. "Show archived" swaps the register for the archived one
 * (`?archived=true`), where the row action is Restore. fetch is stubbed at the network boundary.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { AgentLineage } from '../../api/types';
import { AgentsScreen } from '../agents-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ROW: AgentLineage = {
  slug: 'ward-triage',
  name: 'Ward triage',
  task: 'TEXT_GENERATION',
  versionCount: 2,
  latestVersionNumber: 2,
  deprecatedCount: 0,
  active: null,
  draft: null,
  assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
  origin: { sourceTenantId: null, sourceSlug: null },
  tags: [],
  updatedAt: '2026-09-05T09:00:00.000Z',
  hidden: false,
};

function session() {
  const base = {
    user: { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'] },
    isElevated: true,
    workingTenantId: 'tnt-1',
    workingTenantName: 'Global',
    impersonatingUserId: null,
    impersonatingUsername: null,
  };
  return { ...base, effectiveUser: { ...base.user, tenantId: null, departmentId: null }, effectiveIsElevated: true, effectiveTenantId: 'tnt-1' };
}

interface Call {
  url: string;
  method: string;
}

function stubFetch(archiveResponse: () => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), method: init?.method ?? 'GET' };
      calls.push(call);
      const url = new URL(call.url, 'http://test.local');
      if (call.url.includes('/users/me/settings')) return call.method === 'GET' ? Response.json([]) : Response.json({ ok: true });
      if (url.pathname === '/api/hope/admin/agents/ward-triage/archive') return archiveResponse();
      if (url.pathname === '/api/hope/admin/agents/ward-triage/restore')
        return Response.json({ slug: 'ward-triage', archived: false, versionCount: 2 });
      if (url.pathname === '/api/auth/session') return Response.json(session());
      if (url.pathname === '/api/hope/admin/agents/lineages') {
        const archived = url.searchParams.get('archived') === 'true';
        const data = [{ ...ROW, ...(archived ? { archived: true } : {}) }];
        return Response.json({ count: 1, page: 1, limit: 25, data });
      }
      return Response.json([]);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentsScreen — archive / restore (TASK-1094 M11)', () => {
  it('archives a lineage after confirmation', async () => {
    const calls = stubFetch(() => Response.json({ slug: 'ward-triage', archived: true, versionCount: 2 }));
    renderWithProviders(<AgentsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Ward triage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive agent' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url.includes('/admin/agents/ward-triage/archive'))).toBe(true));
  });

  it('keeps the dialog open and lists the blockers on a 409 AGENT_IN_USE', async () => {
    stubFetch(() =>
      Response.json(
        {
          statusCode: 409,
          message: 'in use',
          code: 'AGENT_IN_USE',
          blockers: { assignments: [], workflows: [{ slug: 'soap-note', versionNumber: 3 }] },
        },
        { status: 409 },
      ),
    );
    renderWithProviders(<AgentsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Archive Ward triage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive agent' }));
    expect(await screen.findByText(/soap-note v3/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });

  it('"Show archived" reads the archived register and offers Restore', async () => {
    const calls = stubFetch(() => Response.json({}));
    renderWithProviders(<AgentsScreen />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show archived' }));
    await waitFor(() => expect(calls.some((call) => call.url.includes('/admin/agents/lineages') && call.url.includes('archived=true'))).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore Ward triage' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url.includes('/admin/agents/ward-triage/restore'))).toBe(true));
  });
});
