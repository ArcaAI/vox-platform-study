/**
 * TASK-1102 (AC-1, AC-2, AC-13, AC-17) — the Assignments tab of /document-templates: the binding matrix, the
 * create / change / delete drawer, the resolve preview, and the department-admin refusals. `fetch` is stubbed at
 * the network boundary, matching the house idiom.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { toast } from 'sonner';
import { renderWithProviders } from '@/test/render';
import type { DocumentTemplate, DocumentTemplateAssignment, DocumentTemplateAssignmentResolution } from '../../api/types';
import { DocumentTemplatesScreen } from '../document-templates-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}
type FetchHandler = (call: RecordedCall) => Response | undefined;

function stubFetch(handler: FetchHandler): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
      };
      calls.push(call);
      const response = handler(call);
      if (!response) throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
      return response;
    }),
  );
  return calls;
}

const pathOf = (call: RecordedCall) => new URL(call.url, 'http://test.local').pathname;
const queryOf = (call: RecordedCall) => Object.fromEntries(new URL(call.url, 'http://test.local').searchParams.entries());

function sessionBody() {
  const user = { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'] };
  return {
    user,
    isElevated: true,
    workingTenantId: 'tnt-1',
    workingTenantName: 'Sunrise Medical Group',
    impersonatingUserId: null,
    impersonatingUsername: null,
    effectiveUser: { ...user, tenantId: null, departmentId: null },
    effectiveIsElevated: true,
    effectiveTenantId: 'tnt-1',
  };
}

function template(overrides: Partial<DocumentTemplate> = {}): DocumentTemplate {
  return {
    id: 't-1',
    tenantId: 'tnt-1',
    slug: 'soap_note',
    name: 'SOAP Note',
    description: null,
    status: 'PUBLISHED',
    pinnedVersionNumber: 1,
    isDefault: true,
    sourceTemplateSlug: null,
    templateLocked: false,
    version: 1,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-01T10:00:00.000Z',
    ...overrides,
  };
}

const TEMPLATES = [
  template(),
  template({ id: 't-2', slug: 'cardiology_new_visit', name: 'Cardiology New Visit', isDefault: false }),
  template({ id: 't-3', slug: 'draft_only', name: 'Draft Only', isDefault: false, status: 'DRAFT', pinnedVersionNumber: null }),
];

const DEPARTMENTS = [
  { id: 'd-1', name: 'Cardiology', code: 'CARD' },
  { id: 'd-2', name: 'Oncology', code: 'ONC' },
];

const USERS = { data: [{ id: 'u-9', username: 'dr.rao' }], count: 1, limit: 500, page: 1 };

function assignment(overrides: Partial<DocumentTemplateAssignment> = {}): DocumentTemplateAssignment {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    scope: 'DEPARTMENT',
    scopeId: 'd-1',
    departmentId: null,
    visitTypeKey: 'new-visit',
    documentTemplateSlug: 'cardiology_new_visit',
    createdAt: '2026-10-30T10:00:00.000Z',
    updatedAt: '2026-10-30T10:00:00.000Z',
    version: 3,
    ...overrides,
  };
}

function resolution(overrides: Partial<DocumentTemplateAssignmentResolution> = {}): DocumentTemplateAssignmentResolution {
  return {
    slug: 'cardiology_new_visit',
    name: 'Cardiology New Visit',
    templateId: 't-2',
    versionNumber: 1,
    resolvedFrom: 'department',
    resolvedVia: 'binding',
    matchedVisitTypeKey: 'new-visit',
    visitTypeKey: 'new-visit',
    enforced: true,
    ...overrides,
  };
}

/** Everything the Assignments tab reads, with `assignments` as the live rows. */
function handler(assignments: DocumentTemplateAssignment[], extra: FetchHandler = () => undefined): FetchHandler {
  return (call) => {
    const path = pathOf(call);
    const custom = extra(call);
    if (custom) return custom;
    if (path === '/api/auth/session') return Response.json(sessionBody());
    if (path.includes('/users/me/settings')) return Response.json([]);
    if (path === '/api/hope/admin/document-template-assignments' && call.method === 'GET') return Response.json(assignments);
    if (path === '/api/hope/admin/document-templates' && call.method === 'GET') return Response.json(TEMPLATES);
    if (path === '/api/hope/admin/departments') return Response.json(DEPARTMENTS);
    if (path === '/api/hope/admin/users') return Response.json(USERS);
    return undefined;
  };
}

const ASSIGNMENTS_URL = '?view=assignments';

function openMatrix() {
  return renderWithProviders(<DocumentTemplatesScreen />, { searchParams: ASSIGNMENTS_URL });
}

async function pickOption(triggerName: RegExp, optionName: RegExp) {
  const trigger = await screen.findByRole('combobox', { name: triggerName });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  cleanup();
});

describe('Assignments tab — matrix', () => {
  it('adds an Assignments tab next to the catalog, and the catalog stays the default view (no assignment query fired)', async () => {
    const calls = stubFetch(handler([]));
    renderWithProviders(<DocumentTemplatesScreen />);

    expect(await screen.findByRole('tab', { name: 'Catalog' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Assignments' })).toBeDefined();
    expect(await screen.findByText(/Document templates \(3\)/)).toBeDefined();
    expect(calls.some((call) => pathOf(call).includes('document-template-assignments'))).toBe(false);
  });

  it('opens the matrix from the tab: Tenant and department rows, three visit-type columns, bound cells name the template and slug', async () => {
    stubFetch(handler([assignment()]));
    openMatrix();

    const table = await screen.findByRole('table', { name: /template bindings/i });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Who', 'New visit', 'Revisit', 'Any visit type']);
    const rowHeaders = within(table)
      .getAllByRole('rowheader')
      .map((h) => h.textContent);
    expect(rowHeaders[0]).toContain('Tenant (hospital)');
    expect(rowHeaders.some((text) => text?.includes('Cardiology'))).toBe(true);
    expect(rowHeaders.some((text) => text?.includes('Oncology'))).toBe(true);

    const bound = within(table).getByRole('button', { name: /Cardiology.*New visit.*Cardiology New Visit/ });
    expect(bound.textContent).toContain('Cardiology New Visit');
    expect(bound.textContent).toContain('cardiology_new_visit');
    expect(within(table).getAllByRole('button', { name: /no binding/i }).length).toBeGreaterThan(0);
  });

  it('shows a doctor row only for doctors that hold bindings, labelled with the department or "General"', async () => {
    stubFetch(
      handler([
        assignment({ id: 'a-2', scope: 'DOCTOR', scopeId: 'u-9', departmentId: 'd-2', visitTypeKey: 'revisit', documentTemplateSlug: 'soap_note' }),
        assignment({ id: 'a-3', scope: 'DOCTOR', scopeId: 'u-9', departmentId: null, visitTypeKey: '', documentTemplateSlug: 'soap_note' }),
      ]),
    );
    openMatrix();

    const table = await screen.findByRole('table', { name: /template bindings/i });
    const doctorRows = within(table)
      .getAllByRole('rowheader')
      .filter((header) => header.textContent?.includes('dr.rao'));
    expect(doctorRows.map((header) => header.textContent)).toEqual([expect.stringContaining('Oncology'), expect.stringContaining('General')]);
  });

  it('renders skeletons while loading, with no spinner or "Loading" text', async () => {
    stubFetch((call) =>
      pathOf(call).includes('document-template-assignments') ? (new Promise<Response>(() => {}) as unknown as Response) : handler([])(call),
    );
    const { container } = openMatrix();

    await screen.findByRole('tab', { name: 'Assignments' });
    await waitFor(() => expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull());
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it('shows a plain empty note when no binding exists — the matrix stays usable and the fall-through is named', async () => {
    stubFetch(handler([]));
    openMatrix();

    expect(await screen.findByText('No bindings yet')).toBeDefined();
    expect(screen.getByText(/workflow’s own template, then the tenant default/)).toBeDefined();
    expect(screen.getByRole('table', { name: /template bindings/i })).toBeDefined();
  });

  it('shows an error state with Retry when the bindings cannot be read', async () => {
    stubFetch(
      handler([], (call) =>
        pathOf(call).endsWith('document-template-assignments') ? Response.json({ message: 'down' }, { status: 500 }) : undefined,
      ),
    );
    openMatrix();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: /retry/i })).toBeDefined();
  });
});

describe('Assignments tab — drawer', () => {
  it('creates a binding from an empty cell: POST with the cell key and the chosen servable template (a draft is not offered)', async () => {
    const calls = stubFetch(
      handler([], (call) =>
        pathOf(call).endsWith('document-template-assignments') && call.method === 'POST'
          ? Response.json(assignment({ scope: 'TENANT', scopeId: null }))
          : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Tenant \(hospital\), Revisit: no binding/i }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText(/Tenant \(hospital\)/)).toBeDefined();

    const trigger = within(drawer).getByRole('combobox', { name: /document template/i });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    const options = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
    expect(options.some((text) => text.includes('Draft Only'))).toBe(false);
    fireEvent.click(await screen.findByRole('option', { name: /Cardiology New Visit/ }));

    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST');
    expect(pathOf(post!)).toBe('/api/hope/admin/document-template-assignments');
    expect(post!.body).toEqual({ scope: 'TENANT', visitTypeKey: 'revisit', documentTemplateSlug: 'cardiology_new_visit' });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('changes the template with PATCH and If-Match from the row version; the body is the slug alone', async () => {
    const calls = stubFetch(
      handler([assignment()], (call) =>
        call.method === 'PATCH' ? Response.json(assignment({ documentTemplateSlug: 'soap_note', version: 4 })) : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Cardiology.*New visit.*Cardiology New Visit/ }));
    const drawer = await screen.findByRole('dialog');
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(pathOf(patch!)).toBe('/api/hope/admin/document-template-assignments/a-1');
    expect(patch!.headers['if-match']).toBe('"3"');
    expect(patch!.body).toEqual({ documentTemplateSlug: 'soap_note' });
  });

  it('deletes only after a confirm, with If-Match', async () => {
    const calls = stubFetch(handler([assignment()], (call) => (call.method === 'DELETE' ? Response.json(assignment()) : undefined)));
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Cardiology.*New visit.*Cardiology New Visit/ }));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(within(drawer).getByRole('button', { name: /remove binding/i }));
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /remove binding/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    const del = calls.find((call) => call.method === 'DELETE');
    expect(pathOf(del!)).toBe('/api/hope/admin/document-template-assignments/a-1');
    expect(del!.headers['if-match']).toBe('"3"');
  });

  it('adds a doctor binding from the toolbar: doctor, department (or General) and visit type are chosen in the drawer', async () => {
    const calls = stubFetch(
      handler([], (call) => (call.method === 'POST' ? Response.json(assignment({ scope: 'DOCTOR', scopeId: 'u-9' })) : undefined)),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /add doctor binding/i }));
    await screen.findByRole('dialog');
    await pickOption(/^doctor$/i, /dr\.rao/);
    await pickOption(/^department$/i, /Oncology/);
    await pickOption(/^visit type$/i, /New visit/);
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toEqual({
      scope: 'DOCTOR',
      scopeId: 'u-9',
      departmentId: 'd-2',
      visitTypeKey: 'new-visit',
      documentTemplateSlug: 'soap_note',
    });
  });

  it.each([
    ['DOCUMENT_TEMPLATE_NOT_SERVABLE', 400, /published and pinned/i],
    ['DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS', 409, /already exists/i],
    ['DEPARTMENT_NOT_ASSIGNED', 400, /does not belong to that department/i],
    ['VISIT_TYPE_INVALID', 400, /unknown visit type/i],
  ])('maps the %s refusal to a readable message in the drawer and a toast', async (code, status, expected) => {
    stubFetch(
      handler([], (call) =>
        call.method === 'POST' ? Response.json({ statusCode: status, code, message: 'raw backend text' }, { status }) : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Tenant \(hospital\), Any visit type: no binding/i }));
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));

    expect(await within(screen.getByRole('dialog')).findByText(expected)).toBeDefined();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(expected));
  });

  it('403 DEPARTMENT_ADMIN_SCOPE on the tenant row says only tenant administrators can change the hospital tier', async () => {
    stubFetch(
      handler([], (call) =>
        call.method === 'POST' ? Response.json({ statusCode: 403, code: 'DEPARTMENT_ADMIN_SCOPE', message: 'x' }, { status: 403 }) : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Tenant \(hospital\), New visit: no binding/i }));
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));

    expect(await within(screen.getByRole('dialog')).findByText(/only tenant administrators can change the hospital tier/i)).toBeDefined();
  });

  it('403 DEPARTMENT_ADMIN_SCOPE on a department row says the caller administers other departments', async () => {
    stubFetch(
      handler([], (call) =>
        call.method === 'POST' ? Response.json({ statusCode: 403, code: 'DEPARTMENT_ADMIN_SCOPE', message: 'x' }, { status: 403 }) : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Oncology, New visit: no binding/i }));
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));

    expect(await within(screen.getByRole('dialog')).findByText(/administer other departments/i)).toBeDefined();
  });

  it('412 on save offers a reload instead of a raw error', async () => {
    stubFetch(
      handler([assignment()], (call) =>
        call.method === 'PATCH' ? Response.json({ statusCode: 412, message: 'stale' }, { status: 412 }) : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /Cardiology.*New visit.*Cardiology New Visit/ }));
    await pickOption(/document template/i, /SOAP Note/);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/changed by someone else/i)).toBeDefined();
  });
});

describe('Assignments tab — resolve preview', () => {
  it('calls the dry run with the chosen doctor, department and visit type, then shows the winner, its tier chip and the ordered chain with the winner marked', async () => {
    const calls = stubFetch(handler([assignment()], (call) => (pathOf(call).endsWith('/resolve') ? Response.json(resolution()) : undefined)));
    openMatrix();

    await screen.findByRole('table', { name: /template bindings/i });
    await pickOption(/doctor \(optional\)/i, /dr\.rao/);
    await pickOption(/department \(optional\)/i, /Cardiology/);
    await pickOption(/visit type \(optional\)/i, /New visit/);
    fireEvent.click(screen.getByRole('button', { name: /resolve/i }));

    await waitFor(() => expect(calls.some((call) => pathOf(call).endsWith('/resolve'))).toBe(true));
    expect(queryOf(calls.find((call) => pathOf(call).endsWith('/resolve'))!)).toEqual({
      doctorId: 'u-9',
      departmentId: 'd-1',
      visitTypeKey: 'new-visit',
    });

    const result = await screen.findByRole('region', { name: /resolve preview result/i });
    expect(within(result).getByText('Cardiology New Visit')).toBeDefined();
    expect(within(result).getByText('cardiology_new_visit')).toBeDefined();
    expect(within(result).getByText(/from department/i)).toBeDefined();
    expect(within(result).getByText(/via binding/i)).toBeDefined();

    const steps = within(result).getAllByRole('listitem');
    expect(steps).toHaveLength(9);
    expect(steps[0]!.textContent).toMatch(/explicit choice/i);
    expect(steps[8]!.textContent).toMatch(/built-in SOAP/i);
    const winner = steps.filter((step) => step.getAttribute('aria-current') === 'step');
    expect(winner).toHaveLength(1);
    expect(winner[0]!.textContent).toMatch(/Department binding/);
    expect(steps.filter((step) => /workflow/i.test(step.textContent ?? '')).every((step) => /not evaluated/i.test(step.textContent ?? ''))).toBe(
      true,
    );
  });

  it('sends no empty filters: with nothing chosen the dry run carries only what was picked', async () => {
    const calls = stubFetch(
      handler([], (call) =>
        pathOf(call).endsWith('/resolve')
          ? Response.json(resolution({ resolvedFrom: 'none', resolvedVia: 'builtin', slug: 'soap', name: 'SOAP' }))
          : undefined,
      ),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /resolve/i }));
    await waitFor(() => expect(calls.some((call) => pathOf(call).endsWith('/resolve'))).toBe(true));
    expect(queryOf(calls.find((call) => pathOf(call).endsWith('/resolve'))!)).toEqual({});
  });

  it('shows a readable error when what was asked for no longer exists (404)', async () => {
    stubFetch(
      handler([], (call) => (pathOf(call).endsWith('/resolve') ? Response.json({ statusCode: 404, message: 'nope' }, { status: 404 }) : undefined)),
    );
    openMatrix();

    fireEvent.click(await screen.findByRole('button', { name: /resolve/i }));
    expect(await screen.findByText(/no longer exists/i)).toBeDefined();
  });
});

describe('Resolve preview — announcements (E4)', () => {
  it('announces the result in a status region and keeps Resolve focusable while fetching', async () => {
    stubFetch(
      handler([], (call) =>
        pathOf(call).endsWith('/resolve')
          ? Response.json(resolution({ resolvedFrom: 'none', resolvedVia: 'builtin', slug: 'soap', name: 'SOAP' }))
          : undefined,
      ),
    );
    openMatrix();
    const button = await screen.findByRole('button', { name: /resolve/i });
    fireEvent.click(button);
    const status = await screen.findByRole('status');
    await waitFor(() => expect(status.textContent).toContain('SOAP'));
    expect(button.hasAttribute('disabled')).toBe(false);
  });
});

describe('Assignments tab — accessibility', () => {
  it('has no axe violations (matrix, then the drawer)', async () => {
    stubFetch(handler([assignment()]));
    const { container } = openMatrix();

    await screen.findByRole('table', { name: /template bindings/i });
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(await screen.findByRole('button', { name: /Cardiology.*New visit.*Cardiology New Visit/ }));
    expect(await axe(await screen.findByRole('dialog'))).toHaveNoViolations();
  });
});
