/**
 * TASK-1102 (OD-12) — the workflow SET of one tier: every workflow with its default badge, add a
 * workflow, make one the default (PATCH :id/default + If-Match), remove one (DELETE + If-Match),
 * and the two 409 codes (WORKFLOW_ASSIGNMENT_DUPLICATE, WORKFLOW_DEFAULT_IN_USE).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { toast } from 'sonner';
import { renderWithProviders } from '@/test/render';
import type { WorkflowAssignment } from '../../../api/types';
import { WorkflowSetPanel } from '../workflow-set-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

function row(overrides: Partial<WorkflowAssignment> = {}): WorkflowAssignment {
  return {
    id: 'wa-1',
    tenantId: 'tnt-1',
    scope: 'DEPARTMENT',
    scopeId: 'dept-1',
    paletteKey: 'core',
    workflowDefinitionSlug: 'soap-note',
    selectorTags: [],
    isDefault: true,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    version: 3,
    ...overrides,
  };
}

const DEFAULT_ROW = row({ id: 'wa-default', workflowDefinitionSlug: 'soap-note', isDefault: true, version: 3 });
const SIBLING_ROW = row({ id: 'wa-sibling', workflowDefinitionSlug: 'discharge-note', isDefault: false, version: 5 });
const OPTIONS = [
  { slug: 'soap-note', name: 'SOAP note' },
  { slug: 'discharge-note', name: 'Discharge note' },
  { slug: 'referral-letter', name: 'Referral letter' },
];

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function stubFetch(custom: (call: Recorded) => Response | undefined = () => undefined): Recorded[] {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Recorded = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return custom(call) ?? Response.json({ items: [] });
    }),
  );
  return calls;
}

function renderPanel(rows: WorkflowAssignment[] = [DEFAULT_ROW, SIBLING_ROW]) {
  return renderWithProviders(
    <WorkflowSetPanel scope="DEPARTMENT" scopeId="dept-1" paletteKey="core" rows={rows} definitionOptions={OPTIONS} onChanged={vi.fn()} />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('WorkflowSetPanel (TASK-1102)', () => {
  it('lists every workflow of the set, default first, with a text Default badge on the default only', () => {
    stubFetch();
    renderPanel([SIBLING_ROW, DEFAULT_ROW]);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('soap-note');
    expect(within(items[0]).getByText('Default')).toBeDefined();
    expect(items[1].textContent).toContain('discharge-note');
    expect(within(items[1]).queryByText('Default')).toBeNull();
    // Only a non-default member offers "Make default".
    expect(screen.getByRole('button', { name: 'Make discharge-note the default' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Make soap-note the default' })).toBeNull();
  });

  it('shows an empty state when the tier has no workflows', () => {
    stubFetch();
    renderPanel([]);
    expect(screen.getByText('No workflows in this set')).toBeDefined();
  });

  it('makes a sibling the default: PATCH :id/default with If-Match of the row version', async () => {
    const calls = stubFetch((call) =>
      call.method === 'PATCH' ? Response.json({ ...SIBLING_ROW, isDefault: true, version: 6 }, { headers: { etag: '"6"' } }) : undefined,
    );
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Make discharge-note the default' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toBe('/api/hope/admin/workflow-assignments/wa-sibling/default');
    expect(patch?.headers.get('if-match')).toBe('"5"');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('adds a workflow with POST (no If-Match); options already in the set are not offered', async () => {
    const calls = stubFetch((call) =>
      call.method === 'POST'
        ? Response.json(row({ id: 'wa-new', workflowDefinitionSlug: 'referral-letter', isDefault: false }), { status: 201 })
        : undefined,
    );
    renderPanel();
    const trigger = screen.getByRole('combobox', { name: 'Add a workflow' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    expect(screen.queryByRole('option', { name: /soap-note/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /discharge-note/ })).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: /referral-letter/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to set' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.url).toBe('/api/hope/admin/workflow-assignments');
    expect(post?.headers.get('if-match')).toBeNull();
    expect(post?.body).toMatchObject({ scope: 'DEPARTMENT', scopeId: 'dept-1', paletteKey: 'core', workflowDefinitionSlug: 'referral-letter' });
  });

  it('removes a sibling: DELETE :id with If-Match after a confirmation', async () => {
    const calls = stubFetch((call) => (call.method === 'DELETE' ? Response.json(SIBLING_ROW) : undefined));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Remove discharge-note from the set' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^remove$/i }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    const deleted = calls.find((call) => call.method === 'DELETE');
    expect(deleted?.url).toBe('/api/hope/admin/workflow-assignments/wa-sibling');
    expect(deleted?.headers.get('if-match')).toBe('"5"');
  });

  it('WORKFLOW_DEFAULT_IN_USE: explains that another workflow must be made the default first', async () => {
    stubFetch((call) =>
      call.method === 'DELETE'
        ? Response.json(
            { statusCode: 409, message: 'This is the default workflow of a set that has other workflows.', code: 'WORKFLOW_DEFAULT_IN_USE' },
            { status: 409 },
          )
        : undefined,
    );
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Remove soap-note from the set' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^remove$/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toMatch(/make another workflow the default first/i);
  });

  it('WORKFLOW_ASSIGNMENT_DUPLICATE: says the workflow is already in the set', async () => {
    stubFetch((call) =>
      call.method === 'POST'
        ? Response.json({ statusCode: 409, message: 'already in set', code: 'WORKFLOW_ASSIGNMENT_DUPLICATE' }, { status: 409 })
        : undefined,
    );
    renderPanel();
    fireEvent.pointerDown(screen.getByRole('combobox', { name: 'Add a workflow' }), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: /referral-letter/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add to set' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toMatch(/already in this set/i);
  });

  it('412 on make-default shows the reload strip (no raw status text)', async () => {
    stubFetch((call) => (call.method === 'PATCH' ? Response.json({ statusCode: 412, message: 'stale' }, { status: 412 }) : undefined));
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Make discharge-note the default' }));
    expect(await screen.findByText(/changed by someone else/i)).toBeDefined();
  });

  it('has zero axe violations', async () => {
    stubFetch();
    const { container } = renderPanel();
    expect(await axe(container)).toHaveNoViolations();
  });
});
