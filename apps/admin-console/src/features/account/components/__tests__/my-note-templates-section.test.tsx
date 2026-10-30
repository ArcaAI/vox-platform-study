/**
 * TASK-1102 (AC-13, OD-4 a) — "My note templates" on /account: a visit-type x department matrix of
 * the clinician's own template bindings. fetch is stubbed at the network boundary.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserDepartment } from '@/features/users/api/types';
import { renderWithProviders } from '@/test/render';
import type { MyNoteTemplateBinding, SelectableDocumentTemplateList } from '../../api/types';
import { MyNoteTemplatesSection } from '../my-note-templates-section';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DEPARTMENTS: UserDepartment[] = [
  { id: 'ud-1', userId: 'u-1', departmentId: 'dept-1', departmentName: 'Cardiology', isPrimary: true, tenantId: 't', createdAt: '', updatedAt: '', version: 1 },
  { id: 'ud-2', userId: 'u-1', departmentId: 'dept-2', departmentName: 'Surgery', isPrimary: false, tenantId: 't', createdAt: '', updatedAt: '', version: 1 },
];

const TEMPLATES: SelectableDocumentTemplateList = {
  data: [
    { slug: 'soap_note', name: 'SOAP note', tier: 'tenant', visitTypeKeys: [''], isTenantDefault: true },
    { slug: 'surg_soap', name: 'Surgical SOAP', tier: 'catalog', visitTypeKeys: [], isTenantDefault: false },
    { slug: 'builtin', name: 'Built-in default', tier: 'default', visitTypeKeys: [], isTenantDefault: false },
  ],
  departmentId: null,
  overrideSlug: null,
};

const BINDING: MyNoteTemplateBinding = {
  id: 'b-1',
  clinicianUserId: 'u-1',
  departmentId: 'dept-1',
  visitTypeKey: 'new-visit',
  documentTemplateSlug: 'soap_note',
  version: 4,
  createdAt: '',
  updatedAt: '',
};

interface Call {
  url: string;
  method: string;
  ifMatch: string | null;
  body: unknown;
}

function stubFetch(options: { bindings?: MyNoteTemplateBinding[]; bindingsError?: boolean; writeResponse?: () => Response; departments?: UserDepartment[]; pending?: boolean } = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method, ifMatch: new Headers(init?.headers).get('if-match'), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (options.pending) return new Promise<Response>(() => undefined);
      if (url.includes('/users/me/departments')) return Response.json(options.departments ?? DEPARTMENTS);
      if (url.includes('/tenants/me/document-templates')) return Response.json(TEMPLATES);
      if (url.includes('/users/me/document-template-assignments')) {
        if (method !== 'GET') return (options.writeResponse ?? (() => Response.json(BINDING)))();
        if (options.bindingsError) return Response.json({ message: 'boom' }, { status: 500 });
        return Response.json(options.bindings ?? [BINDING]);
      }
      throw new Error(`Unexpected fetch in test: ${method} ${url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('MyNoteTemplatesSection', () => {
  it('shows a skeleton while the bindings load', () => {
    stubFetch({ pending: true });
    renderWithProviders(<MyNoteTemplatesSection />);
    expect(screen.getByRole('region', { name: 'My note templates' })).toBeDefined();
    expect(screen.getByTestId('my-note-templates-skeleton')).toBeDefined();
  });

  it('renders one row per department plus "All my departments", with the bound template shown', async () => {
    stubFetch();
    renderWithProviders(<MyNoteTemplatesSection />);
    const table = await screen.findByRole('table', { name: 'My note templates' });
    expect(within(table).getByRole('rowheader', { name: 'All my departments' })).toBeDefined();
    expect(within(table).getByRole('rowheader', { name: 'Cardiology' })).toBeDefined();
    expect(within(table).getByRole('rowheader', { name: 'Surgery' })).toBeDefined();
    for (const column of ['New visit', 'Revisit', 'Any visit type']) {
      expect(within(table).getByRole('columnheader', { name: column })).toBeDefined();
    }
    const cell = screen.getByLabelText('Cardiology, New visit') as HTMLSelectElement;
    expect(cell.value).toBe('soap_note');
    // The built-in default is not bindable (it is not a servable catalog template).
    expect(within(cell).queryByText('Built-in default')).toBeNull();
  });

  it('creates a binding with If-Match "0" and a department on the query', async () => {
    const calls = stubFetch({ bindings: [] });
    renderWithProviders(<MyNoteTemplatesSection />);
    const cell = (await screen.findByLabelText('Surgery, Revisit')) as HTMLSelectElement;
    fireEvent.change(cell, { target: { value: 'surg_soap' } });
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.method === 'PUT');
    expect(put).toMatchObject({ url: '/api/hope/users/me/document-template-assignments/revisit?departmentId=dept-2', ifMatch: '"0"', body: { documentTemplateSlug: 'surg_soap' } });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('replaces with the row version, and clears with DELETE', async () => {
    const calls = stubFetch();
    renderWithProviders(<MyNoteTemplatesSection />);
    const cell = (await screen.findByLabelText('Cardiology, New visit')) as HTMLSelectElement;
    fireEvent.change(cell, { target: { value: 'surg_soap' } });
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')?.ifMatch).toBe('"4"');

    fireEvent.change(cell, { target: { value: '' } });
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(calls.find((call) => call.method === 'DELETE')).toMatchObject({
      url: '/api/hope/users/me/document-template-assignments/new-visit?departmentId=dept-1',
      ifMatch: '"4"',
    });
  });

  it('turns read-only with an explanation on 403 CLINICIAN_ROLE_REQUIRED', async () => {
    stubFetch({ bindings: [], writeResponse: () => Response.json({ code: 'CLINICIAN_ROLE_REQUIRED', message: 'no clinical role' }, { status: 403 }) });
    renderWithProviders(<MyNoteTemplatesSection />);
    const cell = (await screen.findByLabelText('All my departments, Any visit type')) as HTMLSelectElement;
    fireEvent.change(cell, { target: { value: 'soap_note' } });
    expect(await screen.findByText(/clinical role/i, { selector: '[role="alert"] *' })).toBeDefined();
    await waitFor(() => expect((screen.getByLabelText('All my departments, Any visit type') as HTMLSelectElement).disabled).toBe(true));
  });

  it('explains DOCUMENT_TEMPLATE_NOT_SERVABLE and refetches on a stale version (412)', async () => {
    const calls = stubFetch({ writeResponse: () => Response.json({ code: 'DOCUMENT_TEMPLATE_NOT_SERVABLE', message: 'x' }, { status: 400 }) });
    renderWithProviders(<MyNoteTemplatesSection />);
    fireEvent.change(await screen.findByLabelText('Cardiology, New visit'), { target: { value: 'surg_soap' } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0]?.[0])).toMatch(/published|servable/i);

    cleanup();
    vi.mocked(toast.error).mockClear();
    const calls2 = stubFetch({ writeResponse: () => Response.json({ message: 'stale' }, { status: 412 }) });
    renderWithProviders(<MyNoteTemplatesSection />);
    fireEvent.change(await screen.findByLabelText('Cardiology, New visit'), { target: { value: 'surg_soap' } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(calls2.filter((call) => call.method === 'GET' && call.url.endsWith('/document-template-assignments')).length).toBeGreaterThan(1));
    expect(calls.length).toBeGreaterThan(0);
  });

  it('shows an error state with retry when the bindings cannot be read', async () => {
    stubFetch({ bindingsError: true });
    renderWithProviders(<MyNoteTemplatesSection />);
    expect(await screen.findByRole('alert')).toBeDefined();
  });

  it('has no axe violations', async () => {
    stubFetch();
    const { container } = renderWithProviders(<MyNoteTemplatesSection />);
    await screen.findByRole('table', { name: 'My note templates' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
