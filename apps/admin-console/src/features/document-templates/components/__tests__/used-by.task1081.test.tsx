/**
 * TASK-1081 — document templates show what depends on them: in the delete confirm (so an admin sees
 * the consequence before removing a shape agents and workflows produce documents against) and in a
 * "Used by" tab of the detail drawer. A failed lookup says so in words and never blocks the delete.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { DocumentTemplate } from '../../api/types';
import { DocumentTemplatesScreen } from '../document-templates-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const TEMPLATE: DocumentTemplate = {
  id: 't-1',
  tenantId: 'tnt-1',
  slug: 'discharge_summary',
  name: 'Discharge Summary',
  description: null,
  status: 'PUBLISHED',
  pinnedVersionNumber: 1,
  isDefault: false,
  sourceTemplateSlug: null,
  templateLocked: false,
  version: 1,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-01T10:00:00.000Z',
};

/** `null` = the lookup fails with a 500. */
let usage: unknown;
const deletes: string[] = [];

function stub() {
  deletes.length = 0;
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
      if (path.includes('/users/me/settings')) return Response.json([]);
      if (path.includes('/users/me/permission-checks')) return Response.json({ userId: 'u', tenantId: 't', permissions: [] });
      if (path === '/api/hope/tenants/me/document-template')
        return Response.json({
          templateId: 't-1',
          slug: 'discharge_summary',
          name: 'Discharge Summary',
          versionNumber: 1,
          documentTemplateVersionId: 'v-1',
          checksum: 'x',
          shape: {},
          compiled: {},
          etag: '"1"',
        });
      if (path === '/api/hope/admin/document-templates') return Response.json([TEMPLATE]);
      if (path === '/api/hope/admin/document-templates/t-1/usage')
        return usage === null ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json(usage);
      if (path === '/api/hope/admin/document-templates/t-1/versions') return Response.json([]);
      if (path === '/api/hope/admin/document-templates/t-1' && method === 'DELETE') {
        deletes.push(path);
        return Response.json({ ...TEMPLATE, resourceStatus: 'DELETED' });
      }
      if (path === '/api/hope/admin/document-templates/t-1') return Response.json(TEMPLATE, { headers: { etag: '"1"' } });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

async function openDeleteConfirm() {
  stub();
  renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=settings' });
  fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
  return screen.findByRole('alertdialog');
}

describe('Document template delete confirm — Used by (TASK-1081)', () => {
  it('shows the agents and workflows that produce this document, counted and linked', async () => {
    usage = {
      count: 2,
      isTenantDefault: false,
      agents: [{ slug: 'discharge-scribe', versionNumber: 3, status: 'PUBLISHED' }],
      workflows: [{ id: 'wf-1', slug: 'discharge-flow', versionNumber: 2 }],
    };
    const confirm = await openDeleteConfirm();

    expect(await within(confirm).findByText('Used by 2')).toBeTruthy();
    expect(within(confirm).getByRole('link', { name: 'discharge-scribe' }).getAttribute('href')).toBe('/agents?slug=discharge-scribe');
    expect(within(confirm).getByRole('link', { name: 'discharge-flow' }).getAttribute('href')).toBe('/workflow-studio/wf-1');
  });

  it('says when the template is the tenant default generation falls back to', async () => {
    usage = { count: 1, isTenantDefault: true, agents: [], workflows: [] };
    const confirm = await openDeleteConfirm();

    expect(await within(confirm).findByText('Used by 1')).toBeTruthy();
    expect(within(confirm).getByText(/default for this tenant/i)).toBeTruthy();
  });

  it('says it could not check — and still lets the admin delete — when the lookup fails', async () => {
    usage = null;
    const confirm = await openDeleteConfirm();

    expect(await within(confirm).findByText(/couldn.t check where this document template is used/i)).toBeTruthy();
    expect(within(confirm).queryByText(/nothing uses/i)).toBeNull();

    fireEvent.change(within(confirm).getByRole('textbox'), { target: { value: 'Discharge Summary' } });
    const action = within(confirm).getByRole('button', { name: 'Delete template' }) as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    fireEvent.click(action);
    await waitFor(() => expect(deletes).toHaveLength(1));
  });
});

describe('Document template detail drawer — Used by tab (TASK-1081)', () => {
  it('lists what uses the template, with the count in the tab label', async () => {
    usage = { count: 1, isTenantDefault: false, agents: [{ slug: 'discharge-scribe', versionNumber: 3, status: 'PUBLISHED' }], workflows: [] };
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=used-by' });

    expect(await screen.findByRole('link', { name: 'discharge-scribe' })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Used by (1)' })).toBeTruthy());
  });

  it('says plainly when nothing uses it', async () => {
    usage = { count: 0, isTenantDefault: false, agents: [], workflows: [] };
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=used-by' });

    expect(await screen.findByText(/nothing uses this document template right now/i)).toBeTruthy();
  });
});
