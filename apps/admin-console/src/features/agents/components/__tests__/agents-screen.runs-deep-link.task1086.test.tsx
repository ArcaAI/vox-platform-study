/**
 * TASK-1086 — the Runs tab is part of the agent link: `/agents?slug=…&tab=runs&run=<id>` opens the
 * drawer on the Runs tab with that run's detail, and opening / closing a run keeps `?run=` in the URL.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { AgentLineage } from '../../api/types';
import { AgentsScreen } from '../agents-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const LINEAGE: AgentLineage = {
  slug: 'clinic-summarizer',
  name: 'Clinic summarizer',
  task: 'TEXT_GENERATION',
  versionCount: 1,
  latestVersionNumber: 1,
  deprecatedCount: 0,
  active: {
    id: 'a-1',
    versionNumber: 1,
    publishedAt: '2026-09-02T10:00:00.000Z',
    publishedBy: null,
    modelSlug: 'lms-gemma',
    compiledConfigChecksum: null,
  },
  draft: null,
  assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
  origin: { sourceTenantId: null, sourceSlug: null },
  tags: [],
  updatedAt: '2026-09-02T10:00:00.000Z',
  hidden: false,
};

const RUN = {
  runId: 'r1',
  at: '2026-10-21T10:00:00.000Z',
  endedAt: '2026-10-21T10:00:01.000Z',
  kind: 'real',
  source: 'run',
  task: 'TEXT_GENERATION',
  versionNumber: 1,
  status: 'COMPLETED',
  errorCode: null,
  latencyMs: 800,
  ttftMs: null,
  tokens: null,
  costEstimate: null,
  provider: null,
  model: null,
  guardrailOutcome: 'passed',
  caller: null,
};

function session() {
  const base = {
    user: { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'] },
    isElevated: true,
    workingTenantId: 'tnt-1',
    workingTenantName: 'Sunrise Medical Group',
    impersonatingUserId: null,
    impersonatingUsername: null,
  };
  return { ...base, effectiveUser: { ...base.user, tenantId: null, departmentId: null }, effectiveIsElevated: true, effectiveTenantId: 'tnt-1' };
}

function stub() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const path = url.pathname;
      if (path.includes('/users/me/settings')) return Response.json([]);
      if ((init?.method ?? 'GET') !== 'GET') return Response.json({ ok: true });
      if (path === '/api/auth/session') return Response.json(session());
      if (path === '/api/hope/admin/agents/lineages') return Response.json({ count: 1, page: 1, limit: 25, data: [LINEAGE] });
      if (path === '/api/hope/admin/agents/clinic-summarizer/runs')
        return Response.json({ data: [RUN], nextCursor: null, hasMore: false, limit: 20 });
      if (path === '/api/hope/admin/agents/clinic-summarizer/runs/r1') {
        return Response.json({
          ...RUN,
          agentVersionId: 'a-1',
          masked: true,
          payload: 'present',
          input: { message: '[redacted · 5 chars]' },
          output: null,
          guardrail: null,
        });
      }
      if (path === '/api/hope/admin/agent-assignments') return Response.json([]);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json({ providers: [], models: [] });
      if (path === '/api/hope/admin/consultation-context-schemas') return Response.json([]);
      if (path === '/api/hope/admin/prompt-templates') return Response.json({ data: [] });
      return Response.json([]);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentsScreen — Runs deep link (TASK-1086)', () => {
  it('?tab=runs&run=r1 opens the drawer on the Runs tab with that run', async () => {
    stub();
    renderWithProviders(<AgentsScreen />, { searchParams: '?slug=clinic-summarizer&tab=runs&run=r1' });
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('tab', { name: 'Runs' }).getAttribute('aria-selected')).toBe('true');
    expect(await within(drawer).findByText(/\[redacted · 5 chars\]/)).toBeTruthy();
  });

  it('opening a run writes ?run=, and All runs clears it', async () => {
    stub();
    const onUrlUpdate = vi.fn();
    renderWithProviders(<AgentsScreen />, { searchParams: '?slug=clinic-summarizer&tab=runs', onUrlUpdate });
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(await within(drawer).findByRole('button', { name: /Open run r1/ }));
    await waitFor(() => {
      const last = onUrlUpdate.mock.calls.at(-1)?.[0] as { searchParams: URLSearchParams };
      expect(last.searchParams.get('run')).toBe('r1');
      expect(last.searchParams.get('tab')).toBe('runs');
    });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'All runs' }));
    await waitFor(() => {
      const last = onUrlUpdate.mock.calls.at(-1)?.[0] as { searchParams: URLSearchParams };
      expect(last.searchParams.get('run')).toBeNull();
    });
  });
});
