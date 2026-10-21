/**
 * TASK-1080 F06 — switching drawer tabs must not discard the Overview edits or
 * the Test-run inputs: a visited tab stays mounted (hidden) instead of unmounting.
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

function stub() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TEMPLATE, { headers: { etag: '"2"' } });
      if (path.endsWith('/versions')) return Response.json([]);
      if (path.endsWith('/usage')) return Response.json({ totalUsages: 0, lastUsedAt: null });
      if (path.endsWith('/analytics/usage')) return Response.json({ totalUsages: 0, byDepartment: [], byDoctor: [], byDay: [] });
      if (path.endsWith('/usage-records')) return Response.json({ data: [], count: 0, limit: 5, page: 0 });
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json({ providers: [], models: [] });
      if (path === '/api/hope/admin/departments') return Response.json([]);
      if (path.includes('/users/me/permission-checks')) return Response.json({ userId: 'u', tenantId: 't', permissions: [] });
      return Response.json({});
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

function renderDrawer(atab: string) {
  stub();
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

const switchTab = (name: RegExp) => {
  const trigger = screen.getByRole('tab', { name });
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.keyDown(trigger, { key: 'Enter' });
};

describe('AgentDetailDrawer — tab state survives switching (F06)', () => {
  it('keeps an unsaved Overview edit after visiting Versions and coming back', async () => {
    renderDrawer('overview');
    const name = (await screen.findByRole('textbox', { name: 'Name' })) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'Half-typed rename' } });

    switchTab(/versions/i);
    await waitFor(() => expect(screen.getByRole('tab', { name: /versions/i }).getAttribute('data-state')).toBe('active'));
    switchTab(/overview/i);
    await waitFor(() => expect(screen.getByRole('tab', { name: /overview/i }).getAttribute('data-state')).toBe('active'));

    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Half-typed rename');
  });
});
