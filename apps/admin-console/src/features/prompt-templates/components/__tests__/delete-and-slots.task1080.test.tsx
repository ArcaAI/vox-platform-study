/**
 * TASK-1080 F13 F22 — the department-slot dialog's Reload must refetch the departments (their row
 * version is the OCC token), and the delete confirm must not pretend to know where a prompt is used.
 *
 * TASK-1081 — F22 left a sentence admitting HOPE could not say; `GET :id/where-used` now can, so the
 * confirm shows the real referrers, and says "couldn't check" (while still allowing the delete) when
 * the lookup fails.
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
/** `null` = the where-used lookup fails with a 500. */
let whereUsed: unknown = { count: 0, agents: [], workflows: [], departments: [] };
const deletes: string[] = [];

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
      if (method === 'DELETE' && path === '/api/hope/admin/prompt-templates/pt-1') {
        deletes.push(path);
        return Response.json({ ...TPL, resourceStatus: 'DELETED' });
      }
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TPL, { headers: { etag: '"2"' } });
      if (path.endsWith('/versions')) return Response.json([]);
      if (path.endsWith('/where-used')) return whereUsed === null ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json(whereUsed);
      if (path.endsWith('/usage')) return Response.json({ totalUsages: 0, lastUsedAt: null });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  departmentVersion = 3;
  whereUsed = { count: 0, agents: [], workflows: [], departments: [] };
  deletes.length = 0;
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

describe('Delete confirm (F22, TASK-1081)', () => {
  async function openConfirm() {
    stub();
    renderWithProviders(<PromptTemplatesScreen />, { searchParams: '?tab=templates&template=pt-1' });
    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
    return screen.findByRole('alertdialog');
  }

  it('shows what still uses the prompt — counted, named and linked — instead of admitting it cannot say', async () => {
    whereUsed = {
      count: 3,
      agents: [{ slug: 'scribe', versionNumber: 2, status: 'PUBLISHED' }],
      workflows: [{ id: 'wf-1', slug: 'soap', versionNumber: 4 }],
      departments: [{ id: 'd-1', name: 'Cardiology', slots: ['revisit'] }],
    };
    const confirm = await openConfirm();

    expect(await within(confirm).findByText('Used by 3')).toBeTruthy();
    expect(within(confirm).getByRole('link', { name: 'scribe' }).getAttribute('href')).toBe('/agents?slug=scribe');
    expect(within(confirm).getByRole('link', { name: 'soap' }).getAttribute('href')).toBe('/workflow-studio/wf-1');
    expect(within(confirm).getByRole('link', { name: 'Cardiology' }).getAttribute('href')).toBe('/departments?dept=d-1');
    expect(within(confirm).queryByText(/cannot show which agents/i)).toBeNull();
    expect(within(confirm).queryByText(/detaches it from consultations/i)).toBeNull();
  });

  it('says so when nothing uses it', async () => {
    const confirm = await openConfirm();

    expect(await within(confirm).findByText(/nothing uses this prompt right now/i)).toBeTruthy();
  });

  it('says it could not check — and still lets the admin delete — when the lookup fails', async () => {
    whereUsed = null;
    const confirm = await openConfirm();

    expect(await within(confirm).findByText(/couldn.t check where this prompt is used/i)).toBeTruthy();
    expect(within(confirm).queryByText(/nothing uses/i)).toBeNull();

    fireEvent.change(within(confirm).getByRole('textbox'), { target: { value: 'Cardiology Notes' } });
    const action = within(confirm).getByRole('button', { name: 'Delete Prompt' }) as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    fireEvent.click(action);
    await waitFor(() => expect(deletes).toHaveLength(1));
  });
});
