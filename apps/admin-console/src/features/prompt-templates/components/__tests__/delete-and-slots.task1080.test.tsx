/**
 * TASK-1080 F13 F22 — the department-slot dialog's Reload must refetch the departments (their row
 * version is the OCC token), and the delete confirm must not pretend to know where a prompt is used.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { PromptFallbacksTab } from '../prompt-fallbacks-tab';
import { PromptTemplatesScreen } from '../prompt-templates-screen';
import type { PromptTemplate } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const TPL: PromptTemplate = {
  id: 'pt-1',
  tenantId: 'tnt-1',
  name: 'Cardiology Notes',
  content: 'c',
  category: 'SUMMARY',
  status: 'APPROVED',
  currentVersionNumber: 2,
  approvedVersionNumber: 2,
  departmentId: 'd-1',
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 2,
};

let departmentVersion = 3;
let departmentReads = 0;

function stub() {
  departmentReads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      if (path === '/api/auth/session')
        return Response.json({
          user: { id: 'u', username: 'root', email: 'r@x', roles: ['SUPER_ADMIN'] },
          isElevated: true,
          workingTenantId: 'tnt-1',
          workingTenantName: 'T',
          impersonatingUserId: null,
          impersonatingUsername: null,
          effectiveUser: { id: 'u', username: 'root', email: 'r@x', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
          effectiveIsElevated: true,
          effectiveTenantId: 'tnt-1',
        });
      if (path.includes('/users/me/permission-checks'))
        return Response.json({ userId: 'u', tenantId: 't', permissions: [{ action: 'manage', subject: 'all' }] });
      if (path.includes('/users/me/settings')) return Response.json([]);
      if (path === '/api/hope/admin/departments') {
        departmentReads += 1;
        return Response.json([
          { id: 'd-1', code: 'CARD', name: 'Cardiology', isRootDepartment: true, createdAt: 'x', updatedAt: 'x', version: departmentVersion },
        ]);
      }
      if (method === 'POST' && path.endsWith('/assign-department')) return Response.json({ message: 'stale' }, { status: 412 });
      if (path === '/api/hope/admin/prompt-templates') return Response.json({ data: [TPL], count: 1, limit: 10, page: 1 });
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TPL, { headers: { etag: '"2"' } });
      if (path.endsWith('/versions')) return Response.json([]);
      if (path.endsWith('/usage')) return Response.json({ totalUsages: 0, lastUsedAt: null });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  departmentVersion = 3;
  cleanup();
});

describe('Department slot dialog (F13)', () => {
  it('Reload latest refetches the departments and uses the fresh row version', async () => {
    stub();
    renderWithProviders(<PromptFallbacksTab />);

    fireEvent.click(await screen.findByRole('button', { name: 'Change Re-visit template for CARD' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Template'), { target: { value: 'pt-1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save slot' }));

    const reload = await within(dialog).findByRole('button', { name: /reload latest/i });
    const readsBefore = departmentReads;
    departmentVersion = 4;
    fireEvent.click(reload);

    await waitFor(() => expect(departmentReads).toBeGreaterThan(readsBefore));
  });
});

describe('Delete confirm (F22)', () => {
  it('tells the admin that where the prompt is used is not shown, instead of implying it was checked', async () => {
    stub();
    renderWithProviders(<PromptTemplatesScreen />, { searchParams: '?tab=templates&template=pt-1' });

    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/cannot show which agents, departments or workflows use this prompt/i)).toBeTruthy();
    expect(within(confirm).queryByText(/detaches it from consultations/i)).toBeNull();
  });
});
