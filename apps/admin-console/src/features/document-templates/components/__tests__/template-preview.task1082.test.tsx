/**
 * TASK-1082 — the Preview tab: a dry-run view of a published version, plus a client-side draft pane
 * when the editor is dirty. Nothing is written.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { DocumentTemplate } from '../../api/types';
import { buildDraftPreview } from '../../lib/draft-preview';
import { DocumentTemplatesScreen } from '../document-templates-screen';
import { TemplatePreviewPanel } from '../template-preview-panel';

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
  pinnedVersionNumber: 2,
  isDefault: false,
  sourceTemplateSlug: null,
  templateLocked: false,
  version: 1,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-01T10:00:00.000Z',
};

const SHAPE = {
  schemaVersion: '1.0',
  title: 'Discharge Summary',
  sections: [{ key: 'admission_reason', title: 'Reason for Admission', form: 'PROSE', required: true }],
};

const version = (n: number) => ({
  id: `v-${n}`,
  templateId: 't-1',
  versionNumber: n,
  shape: SHAPE,
  compiled: {},
  compilerVersion: '1.0.0',
  checksum: 'x',
  changeReason: null,
  createdBy: null,
  createdAt: '2026-08-01T10:00:00.000Z',
});

const previewBodies: unknown[] = [];
let previewFails = false;
const writes: string[] = [];

function stub() {
  previewBodies.length = 0;
  writes.length = 0;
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
        return Response.json({ templateId: 't-1', slug: 'x', name: 'x', versionNumber: 2, documentTemplateVersionId: 'v-2', checksum: 'x', shape: {}, compiled: {}, etag: '"1"' });
      if (path === '/api/hope/admin/document-templates') return Response.json([TEMPLATE]);
      if (path === '/api/hope/admin/document-templates/t-1/usage') return Response.json({ count: 0, isTenantDefault: false, agents: [], workflows: [] });
      if (path === '/api/hope/admin/document-templates/t-1/versions') return Response.json([version(2), version(1)]);
      if (path === '/api/hope/admin/document-templates/t-1/preview') {
        previewBodies.push(JSON.parse(String(init?.body ?? '{}')));
        if (previewFails) return Response.json({ message: 'boom' }, { status: 500 });
        const n = (previewBodies.at(-1) as { versionNumber?: number }).versionNumber ?? 2;
        return Response.json({
          versionNumber: n,
          compiledSchema: { type: 'object', title: 'Discharge Summary' },
          sections: [{ key: 'admission_reason', title: 'Reason for Admission', required: true, fields: [{ path: 'admission_reason', type: 'string', required: true }] }],
          example: { admission_reason: '<string>' },
        });
      }
      if (method !== 'GET') writes.push(`${method} ${path}`);
      if (path === '/api/hope/admin/document-templates/t-1') return Response.json(TEMPLATE, { headers: { etag: '"1"' } });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  previewFails = false;
});

describe('buildDraftPreview', () => {
  it('derives outline and placeholder example from the shape alone, tolerating a half-edited shape', () => {
    const out = buildDraftPreview({
      ...SHAPE,
      sections: [
        { key: 'plan', title: 'Plan', form: 'BULLETS' },
        { key: 'vitals', title: 'Vitals', form: 'STRUCTURED', fields: { type: 'object', properties: { pulse: { type: 'integer' }, mood: { enum: ['ok', 'low'] } } } },
        { key: '', title: 'half-typed', form: 'PROSE' },
      ],
    } as never);
    expect(out.sections.map((s) => s.key)).toEqual(['plan', 'vitals']);
    expect(out.example).toEqual({ plan: '- <string>\n- <string>', vitals: { pulse: 0, mood: 'ok' } });
  });
});

describe('TemplatePreviewPanel — dirty editor (TASK-1082)', () => {
  it('shows the pinned version and the unpublished draft side by side, the draft computed in the browser', async () => {
    stub();
    const draft = { ...SHAPE, sections: [...SHAPE.sections, { key: 'follow_up', title: 'Follow-up', form: 'PROSE' }] } as never;
    renderWithProviders(<TemplatePreviewPanel template={TEMPLATE} versions={[version(2)] as never} draft={draft} dirty />);

    expect(await screen.findByRole('region', { name: 'Version 2 (pinned)' })).toBeTruthy();
    const draftPane = screen.getByRole('region', { name: 'Unpublished draft' });
    expect(within(draftPane).getByText('Follow-up')).toBeTruthy();
    expect(within(draftPane).getByText(/produced when you publish/i)).toBeTruthy();
    expect(previewBodies).toHaveLength(1);
    expect(writes).toEqual([]);
  });
});

describe('Document template detail drawer — Preview tab (TASK-1082)', () => {
  it('previews the PINNED version through the dry-run route and writes nothing', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=preview' });

    const tab = await screen.findByRole('tab', { name: 'Preview' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Reason for Admission')).toBeTruthy();
    expect(screen.getAllByLabelText(/example document/i).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText(/compiled schema/i).length).toBeGreaterThan(0);
    expect(previewBodies[0]).toEqual({ versionNumber: 2 });
    expect(writes).toEqual([]);
  });

  it('TASK-1092: does not repeat the version label beside the version picker (heading stays for assistive tech only)', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=preview' });

    const heading = await screen.findByRole('heading', { name: 'Version 2 (pinned)' });
    expect(heading.className).toContain('sr-only');
  });

  it('re-previews when another version is picked', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=preview' });
    const select = (await screen.findByLabelText('Version')) as HTMLSelectElement;
    await screen.findByText('Reason for Admission');
    fireEvent.change(select, { target: { value: '1' } });
    await waitFor(() => expect(previewBodies.at(-1)).toEqual({ versionNumber: 1 }));
  });

  it('says it failed and offers Retry', async () => {
    previewFails = true;
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=preview' });
    const alert = await screen.findByRole('alert');
    previewFails = false;
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Reason for Admission')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    stub();
    renderWithProviders(<DocumentTemplatesScreen />, { searchParams: '?template=t-1&dttab=preview' });
    await screen.findByText('Reason for Admission');
    // The drawer is modal: the rest of the page is aria-hidden by design, so scan the dialog itself.
    expect(await axe(screen.getByRole('dialog'))).toHaveNoViolations();
  });
});
