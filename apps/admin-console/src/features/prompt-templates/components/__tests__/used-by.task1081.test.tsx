/**
 * TASK-1081 — the prompt detail drawer carries a "Used by" tab: what still depends on the prompt,
 * with the count in the tab label once it is known.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AgentDetailDrawer } from '../agent-detail';
import type { PromptTemplate } from '../../api/types';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const TEMPLATE: PromptTemplate = {
  id: 'pt-1',
  tenantId: 'tnt-1',
  name: 'Cardiology Notes',
  content: 'You are a clinical scribe.',
  category: 'SUMMARY',
  status: 'DRAFT',
  currentVersionNumber: 2,
  approvedVersionNumber: null,
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 2,
};

/** `null` = the lookup fails. */
let whereUsed: unknown;

function renderDrawer(atab: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TEMPLATE, { headers: { etag: '"2"' } });
      if (path.endsWith('/where-used')) return whereUsed === null ? Response.json({ message: 'boom' }, { status: 500 }) : Response.json(whereUsed);
      if (path.endsWith('/versions')) return Response.json([]);
      if (path.endsWith('/usage')) return Response.json({ totalUsages: 0, lastUsedAt: null });
      if (path.includes('/users/me/permission-checks')) return Response.json({ userId: 'u', tenantId: 't', permissions: [] });
      if (path === '/api/hope/admin/departments') return Response.json([]);
      return Response.json({});
    }),
  );
  renderWithProviders(
    <AgentDetailDrawer
      templateId="pt-1"
      creating={false}
      departmentLabel={null}
      onOpenChange={vi.fn()}
      onCreated={vi.fn()}
      onRequestDelete={vi.fn()}
    />,
    { searchParams: `?atab=${atab}` },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe('AgentDetailDrawer — Used by tab (TASK-1081)', () => {
  it('lists what uses the prompt and puts the count in the tab label', async () => {
    whereUsed = {
      count: 2,
      agents: [{ slug: 'scribe', versionNumber: 2, status: 'PUBLISHED' }],
      workflows: [],
      departments: [{ id: 'd-1', name: 'Cardiology', slots: ['preSummary'] }],
    };
    renderDrawer('used-by');

    expect(await screen.findByText('Used by 2')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'scribe' }).getAttribute('href')).toBe('/agents?slug=scribe');
    expect(screen.getByRole('link', { name: 'Cardiology' }).getAttribute('href')).toBe('/departments?dept=d-1');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Used by (2)' })).toBeTruthy());
  });

  it('says it could not check when the lookup fails, rather than claiming the prompt is unused', async () => {
    whereUsed = null;
    renderDrawer('used-by');

    expect(await screen.findByText(/couldn.t check where this prompt is used/i)).toBeTruthy();
    expect(screen.queryByText(/nothing uses/i)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Used by' })).toBeTruthy();
  });

  it('is reachable from the tab strip without a deep link', async () => {
    whereUsed = { count: 0, agents: [], workflows: [], departments: [] };
    renderDrawer('overview');

    const trigger = await screen.findByRole('tab', { name: /used by/i });
    fireEvent.mouseDown(trigger, { button: 0 });
    fireEvent.keyDown(trigger, { key: 'Enter' });

    expect(await screen.findByText(/nothing uses this prompt right now/i)).toBeTruthy();
  });
});
