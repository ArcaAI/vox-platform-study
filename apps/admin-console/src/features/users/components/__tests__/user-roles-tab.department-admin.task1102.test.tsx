/**
 * TASK-1102 (AC-12, OD-3, D-W0-1 c) — assigning DEPARTMENT_ADMIN: a department multi-select limited
 * to the tenant's departments, sent as `scopeOverrides.departmentIds`; 400 = an invalid department
 * id; the roles tab shows which departments an assignment administers.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { UserRolesTab } from '../user-roles-tab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

const BASE_ROLE = {
  id: 'ra-1',
  userId: 'u-1',
  roleId: 'role-dept-admin',
  roleName: 'DEPARTMENT_ADMIN',
  tenantId: 't-1',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  resourceStatus: 'ENABLED',
};

interface Recorded {
  url: string;
  method: string;
  body: unknown;
}

function stub(assignments: unknown[] = [], custom: (call: Recorded) => Response | undefined = () => undefined): Recorded[] {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const call = { url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const handled = custom(call);
      if (handled) return handled;
      if (url === '/api/auth/session') return Response.json({ user: { id: 'sa' }, isElevated: true, workingTenantId: 't-1', effectiveTenantId: 't-1' });
      if (method === 'GET' && url.startsWith('/api/hope/admin/users/u-1/roles'))
        return Response.json({ data: assignments, count: assignments.length, limit: 25, page: 0 });
      if (method === 'GET' && url.startsWith('/api/hope/admin/tenants')) {
        return Response.json({
          data: [
            { id: '00000000-0000-0000-0000-000000000000', name: 'Global', key: 'SYSTEM' },
            { id: 't-1', name: 'Acme Clinic', key: 'acme' },
          ],
          count: 2,
          limit: 500,
          page: 0,
        });
      }
      if (method === 'GET' && url.startsWith('/api/hope/admin/rbac/roles')) {
        return Response.json({
          data: [
            { id: 'role-clinician', name: 'Clinician', isSystemRole: false },
            { id: 'role-dept-admin', name: 'DEPARTMENT_ADMIN', isSystemRole: true },
          ],
          total: 2,
          page: 1,
          pageSize: 500,
        });
      }
      if (method === 'GET' && url.startsWith('/api/hope/admin/departments')) {
        return Response.json([
          { id: 'dept-cardio', code: 'CARD', name: 'Cardiology', isRootDepartment: true },
          { id: 'dept-radio', code: 'RAD', name: 'Radiology', isRootDepartment: true },
        ]);
      }
      throw new Error(`Unhandled fetch: ${method} ${url}`);
    }),
  );
  return calls;
}

async function pick(trigger: HTMLElement, name: string | RegExp) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  const option = await screen.findByRole('option', { name });
  fireEvent.pointerUp(option, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(option);
}

async function openDialog() {
  fireEvent.click(await screen.findByRole('button', { name: /assign role/i }));
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UserRolesTab — DEPARTMENT_ADMIN assignment (TASK-1102)', () => {
  it('shows no department picker for an ordinary role', async () => {
    stub();
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'Clinician');
    expect(within(dialog).queryByRole('group', { name: /departments administered/i })).toBeNull();
  });

  it('offers the tenant’s departments as a multi-select once DEPARTMENT_ADMIN is chosen', async () => {
    stub();
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    const group = await within(dialog).findByRole('group', { name: /departments administered/i });
    expect(
      within(group)
        .getAllByRole('checkbox')
        .map((box) => box.getAttribute('aria-label') ?? box.id),
    ).toHaveLength(2);
    expect(within(group).getByText('Cardiology (CARD)')).toBeDefined();
    expect(within(group).getByText('Radiology (RAD)')).toBeDefined();
  });

  it('keeps Assign disabled, with a visible reason, until a tenant and at least one department are chosen', async () => {
    stub();
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    const assign = within(dialog).getByRole('button', { name: /^assign$/i }) as HTMLButtonElement;
    // Defaults to the global (SYSTEM) tenant, which cannot hold a department scope.
    expect(assign.disabled).toBe(true);
    expect(within(dialog).getByText(/choose a tenant/i)).toBeDefined();
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    expect(assign.disabled).toBe(true);
    expect(within(dialog).getByText(/choose at least one department/i)).toBeDefined();
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Cardiology (CARD)' }));
    expect(assign.disabled).toBe(false);
  });

  it('POSTs scopeOverrides.departmentIds with the chosen tenant', async () => {
    const calls = stub([], (call) => (call.method === 'POST' ? Response.json({ ...BASE_ROLE, id: 'ra-2' }, { status: 201 }) : undefined));
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Cardiology (CARD)' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Radiology (RAD)' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^assign$/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      roleId: 'role-dept-admin',
      tenantId: 't-1',
      scopeOverrides: { departmentIds: ['dept-cardio', 'dept-radio'] },
    });
  });

  it('400: shows the server’s invalid-department message inline and keeps the dialog open', async () => {
    stub([], (call) =>
      call.method === 'POST'
        ? Response.json(
            { statusCode: 400, message: 'scopeOverrides.departmentIds names departments that are not live in this tenant: dept-x' },
            { status: 400 },
          )
        : undefined,
    );
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Cardiology (CARD)' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^assign$/i }));
    expect(await within(dialog).findByText(/not live in this tenant/i)).toBeDefined();
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('shows the administered departments, by name, on a DEPARTMENT_ADMIN assignment', async () => {
    stub([{ ...BASE_ROLE, scopeOverrides: { departmentIds: ['dept-cardio', 'dept-radio'] } }]);
    renderWithProviders(<UserRolesTab id="u-1" />);
    expect(await screen.findByText(/Administers: Cardiology, Radiology/)).toBeDefined();
  });

  it('E1: disables the checklist with a reason when the target tenant is not the working tenant', async () => {
    stub([], (call) =>
      call.url === '/api/auth/session'
        ? Response.json({ user: { id: 'sa' }, isElevated: true, workingTenantId: 't-2', effectiveTenantId: 't-2', workingTenantName: 'Other Hospital' })
        : undefined,
    );
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    expect(await within(dialog).findByText(/switch the working tenant to Acme Clinic/i)).toBeDefined();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it('E1: clears chosen departments when the tenant changes', async () => {
    stub();
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Cardiology (CARD)' }));
    await pick(within(dialog).getByLabelText('Tenant'), 'Global');
    await pick(within(dialog).getByLabelText('Tenant'), 'Acme Clinic');
    const box = (await within(dialog).findByRole('checkbox', { name: 'Cardiology (CARD)' })) as HTMLElement;
    expect(box.getAttribute('aria-checked')).toBe('false');
  });

  it('has zero axe violations with the picker open', async () => {
    stub();
    renderWithProviders(<UserRolesTab id="u-1" />);
    const dialog = await openDialog();
    await pick(within(dialog).getByLabelText(/^role/i), 'DEPARTMENT_ADMIN');
    await within(dialog).findByRole('group', { name: /departments administered/i });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});
