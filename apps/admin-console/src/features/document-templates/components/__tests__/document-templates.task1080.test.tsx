/**
 * TASK-1080 F10 F11 F12 F30 F31 F32 F33 F39 F40 — document-template authoring safety: publish and pin
 * confirm what goes live, the editor seeds from the PINNED version, settings changes state their effective
 * result, the banner prefers the server's answer, past shapes are viewable/diffable, unpublished edits are
 * guarded, and sections have stable identity.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { reconcileEffective } from '../../lib/effective-template';
import type { DocumentTemplate, DocumentTemplateVersion, EffectiveDocumentTemplateBundle } from '../../api/types';
import { DocumentTemplatesScreen } from '../document-templates-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

function template(overrides: Partial<DocumentTemplate> = {}): DocumentTemplate {
  return {
    id: 't-1',
    tenantId: 'tnt-1',
    slug: 'discharge_summary',
    name: 'Discharge Summary',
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

function versionRow(
  n: number,
  sections: { key: string; title: string }[],
  overrides: Partial<DocumentTemplateVersion> = {},
): DocumentTemplateVersion {
  return {
    id: `v-${n}`,
    templateId: 't-1',
    versionNumber: n,
    shape: { schemaVersion: '1.0', title: 'Discharge Summary', sections: sections.map((s) => ({ ...s, form: 'PROSE' as const })) },
    compiled: {},
    compilerVersion: '1',
    checksum: `sha-${n}`,
    changeReason: n === 1 ? 'initial publish' : null,
    createdBy: 'u-1',
    createdAt: '2026-08-01T10:00:00.000Z',
    ...overrides,
  };
}

const V1 = versionRow(1, [
  { key: 'reason', title: 'Reason' },
  { key: 'meds', title: 'Medications' },
]);
const V2 = versionRow(2, [
  { key: 'reason', title: 'Reason' },
  { key: 'meds', title: 'Medications' },
  { key: 'follow_up', title: 'Follow-up' },
]);

interface Call {
  path: string;
  method: string;
  body: unknown;
}
let calls: Call[] = [];

function stub(
  opts: {
    templates?: DocumentTemplate[];
    versions?: DocumentTemplateVersion[];
    detail?: DocumentTemplate;
    effective?: EffectiveDocumentTemplateBundle | 'error';
    extra?: (path: string, method: string, body: unknown) => Response | undefined;
  } = {},
) {
  calls = [];
  const detail = opts.detail ?? template();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ path, method, body });
      const custom = opts.extra?.(path, method, body);
      if (custom) return custom;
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
      if (path === '/api/hope/tenants/me/document-template') {
        if (opts.effective === 'error') return Response.json({ message: 'boom' }, { status: 500 });
        return Response.json(
          opts.effective ?? {
            templateId: 't-1',
            slug: 'discharge_summary',
            name: 'Discharge Summary',
            versionNumber: 1,
            documentTemplateVersionId: 'v-1',
            checksum: 'x',
            shape: {},
            compiled: {},
            etag: '"1"',
          },
        );
      }
      if (path === '/api/hope/admin/document-templates') return Response.json(opts.templates ?? [detail]);
      if (path === '/api/hope/admin/document-templates/t-1' && method === 'GET') return Response.json(detail, { headers: { etag: '"1"' } });
      if (path === '/api/hope/admin/document-templates/t-1/versions') return Response.json(opts.versions ?? [V1]);
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const postsTo = (suffix: string) => calls.filter((call) => call.method === 'POST' && call.path.endsWith(suffix));

describe('effective banner reconciles with the server (F31)', () => {
  const bundle = (over: Partial<EffectiveDocumentTemplateBundle> = {}): EffectiveDocumentTemplateBundle => ({
    templateId: 't-1',
    slug: 's',
    name: 'Discharge Summary',
    versionNumber: 1,
    documentTemplateVersionId: 'v',
    checksum: 'c',
    shape: {},
    compiled: {},
    etag: '"1"',
    ...over,
  });

  it('reconcileEffective: server wins and flags a mismatch', () => {
    const none = reconcileEffective([template({ isDefault: false })], { data: bundle(), isError: false });
    expect(none.effective.kind).toBe('SERVING');
    expect(none.mismatch).toBe(true);
    const agree = reconcileEffective([template()], { data: bundle(), isError: false });
    expect(agree.mismatch).toBe(false);
    const down = reconcileEffective([template()], { isError: true });
    expect(down.serverUnavailable).toBe(true);
  });

  it('shows the server answer and warns when the console estimate differs', async () => {
    // Client derivation: no default → platform fallback. Server says it serves t-1 v1.
    stub({ templates: [template({ isDefault: false })] });
    renderWithProviders(<DocumentTemplatesScreen />);
    expect(await screen.findByText(/Generating “Discharge Summary” \(v1\)/)).toBeTruthy();
    expect(screen.getByText(/differs from what the server resolves/i)).toBeTruthy();
  });

  it('falls back to the estimate with a note when the server cannot be asked', async () => {
    stub({ effective: 'error' });
    renderWithProviders(<DocumentTemplatesScreen />);
    expect(await screen.findByText(/Generating “Discharge Summary” \(v1\)/)).toBeTruthy();
    expect(await screen.findByText(/could not confirm this with the server/i)).toBeTruthy();
  });
});

describe('publish confirm (F10)', () => {
  it('shows the diff against the pinned version and states that it goes live, and only publishes on confirm', async () => {
    stub({
      versions: [V1],
      extra: (path, method) => (method === 'POST' && path.endsWith('/publish') ? Response.json(template({ pinnedVersionNumber: 2 })) : undefined),
    });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=shape' });

    fireEvent.click(await screen.findByRole('button', { name: /Add section/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/live consultations will use it/i)).toBeTruthy();
    expect(within(dialog).getByRole('group', { name: /changes from pinned v1/i })).toBeTruthy();
    expect(postsTo('/publish')).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: /publish and pin/i }));
    await waitFor(() => expect(postsTo('/publish')).toHaveLength(1));
  });

  it('cancelling the confirm publishes nothing', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=shape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Publish' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(postsTo('/publish')).toHaveLength(0);
  });
});

describe('pin confirm (F11)', () => {
  const pinnedV2 = () => template({ pinnedVersionNumber: 2 });

  it('confirms before moving the pin', async () => {
    stub({
      detail: pinnedV2(),
      versions: [V2, V1],
      extra: (path, method) => (method === 'POST' && path.endsWith('/pin') ? Response.json(template()) : undefined),
    });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=versions' });

    fireEvent.click(await screen.findByRole('button', { name: 'Pin version 1' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/will serve v1 from now on/i)).toBeTruthy();
    expect(postsTo('/pin')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: /pin v1/i }));
    await waitFor(() => expect(postsTo('/pin')).toHaveLength(1));
  });

  it('requires an acknowledgement when the skew is BREAKING', async () => {
    stub({
      detail: pinnedV2(),
      versions: [V2, { ...V1, versionSkew: 'BREAKING' }],
      extra: (path, method) => (method === 'POST' && path.endsWith('/pin') ? Response.json(template()) : undefined),
    });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=versions' });

    fireEvent.click(await screen.findByRole('button', { name: 'Pin version 1' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: /pin v1/i }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox'));
    expect(confirm.disabled).toBe(false);
  });
});

describe('editor seeds from the pinned version (F12)', () => {
  it('opens the PINNED shape, not the newest one, and offers to open the latest', async () => {
    // Pinned v1 (2 sections) while a newer v2 (3 sections) exists.
    stub({ versions: [V2, V1] });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=shape' });

    expect(await screen.findByText('reason')).toBeTruthy();
    expect(screen.queryByText('follow_up')).toBeNull();
    expect(screen.getByText(/editing from pinned v1/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /open latest \(v2\)/i }));
    expect(await screen.findByText('follow_up')).toBeTruthy();
  });
});

describe('settings confirm (F30)', () => {
  it('states the effective result before saving a status change', async () => {
    stub({
      extra: (path, method) =>
        method === 'PATCH' && path === '/api/hope/admin/document-templates/t-1'
          ? Response.json(template({ status: 'DRAFT' }), { headers: { etag: '"2"' } })
          : undefined,
    });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=settings' });

    const trigger = await screen.findByRole('combobox', { name: 'Status' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: 'DRAFT' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/fall back to the platform SOAP Note shape/i)).toBeTruthy();
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
  });

  it('does not interrupt a metadata-only edit', async () => {
    stub({ extra: (path, method) => (method === 'PATCH' ? Response.json(template({ name: 'Renamed' }), { headers: { etag: '"2"' } }) : undefined) });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=settings' });
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('version viewer + diff (F32, F40)', () => {
  it('opens a past version and diffs it against another, client-side', async () => {
    stub({ detail: template({ pinnedVersionNumber: 2 }), versions: [V2, V1] });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=versions' });

    fireEvent.click(await screen.findByRole('button', { name: 'View version 1' }));
    const dialog = await screen.findByRole('dialog', { name: /version 1/i });
    expect(within(dialog).getByText('Medications')).toBeTruthy();
    // Default comparison: against the pinned v2.
    const diff = await within(dialog).findByRole('group', { name: /changes from v1 to v2/i });
    expect(diff.textContent).toContain('follow_up');
    expect(calls.some((call) => call.path.includes('diff'))).toBe(false);
  });

  it('formats the timestamp with the shared formatter', async () => {
    stub({ versions: [V1] });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=versions' });
    expect((await screen.findAllByText(/Aug 1, 2026/)).length).toBeGreaterThan(0);
  });
});

describe('unpublished-changes guard (F33)', () => {
  it('marks the draft as unpublished and asks before the drawer closes', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=shape' });

    expect(screen.queryByText(/unpublished changes/i)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /Add section/ }));
    expect((await screen.findAllByText(/unpublished changes/i)).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/discard unpublished changes/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: /Add section/ })).toBeTruthy();
  });
});

describe('stable section identity (F39)', () => {
  it('keeps a later section expanded when an earlier one is removed', async () => {
    const V3 = versionRow(3, [
      { key: 'alpha', title: 'Alpha' },
      { key: 'beta', title: 'Beta' },
      { key: 'gamma', title: 'Gamma' },
    ]);
    stub({ detail: template({ pinnedVersionNumber: 3 }), versions: [V3] });
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=shape' });

    fireEvent.click(await screen.findByRole('button', { name: /alpha/ }));
    fireEvent.click(screen.getByRole('button', { name: /gamma/ }));
    // Remove the FIRST (alpha); gamma moves from index 2 to index 1 and must stay open.
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove/i })[0]!);
    await waitFor(() => expect(screen.queryByRole('button', { name: /alpha/ })).toBeNull());
    expect(screen.getByRole('button', { name: /gamma/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /beta/ }).getAttribute('aria-expanded')).toBe('false');
  });
});
