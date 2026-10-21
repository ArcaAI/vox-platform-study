/**
 * TASK-1080 C1 #25 #35 #34 — a "Test" action on every row deep-links the drawer's Test tab
 * (`?slug=…&tab=test`), the footer carries no endpoint string, and the search box's scope is said
 * out loud (it matches the slug only).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { AgentLineage } from '../../api/types';
import { AgentsScreen } from '../agents-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function lineage(slug: string, name: string, task: AgentLineage['task'], id: string): AgentLineage {
  return {
    slug,
    name,
    task,
    versionCount: 1,
    latestVersionNumber: 1,
    deprecatedCount: 0,
    active: { id, versionNumber: 1, publishedAt: '2026-09-02T10:00:00.000Z', publishedBy: null, modelSlug: 'lms-gemma-4-e2b-it-qat', compiledConfigChecksum: null },
    draft: null,
    assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
    origin: { sourceTenantId: null, sourceSlug: null },
    tags: [],
    updatedAt: '2026-09-02T10:00:00.000Z',
    hidden: false,
  };
}

const LINEAGES: AgentLineage[] = [
  lineage('clinic-summarizer', 'Clinic summarizer', 'TEXT_GENERATION', 'a-1'),
  lineage('clinic-transcription', 'Clinic transcription', 'SPEECH_TO_TEXT', 'a-2'),
  lineage('clinic-tts', 'Clinic TTS', 'TEXT_TO_SPEECH', 'a-3'),
];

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

function stubAgents() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const path = url.pathname;
      if (path.includes('/users/me/settings')) return Response.json([]);
      if ((init?.method ?? 'GET') !== 'GET') return Response.json({ ok: true });
      if (path === '/api/auth/session') return Response.json(session());
      if (path === '/api/hope/admin/agents/lineages') {
        const task = url.searchParams.get('task');
        const data = LINEAGES.filter((row) => !task || row.task === task);
        return Response.json({ count: data.length, page: 1, limit: 25, data });
      }
      if (path === '/api/hope/admin/agent-assignments') return Response.json([]);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json({ providers: [], models: [] });
      // `CreateAgentWizard` (rendered unconditionally alongside the grid, `open`-gated) resolves
      // these regardless of dialog visibility — arrays/envelopes, matching `agents-screen.test.tsx`.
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

describe('AgentsScreen — TASK-1080', () => {
  it('#25 the row Test action opens the drawer on the Test tab', async () => {
    stubAgents();
    const onUrlUpdate = vi.fn();
    renderWithProviders(<AgentsScreen />, { onUrlUpdate });
    fireEvent.click(await screen.findByRole('button', { name: 'Test Clinic summarizer' }));
    await waitFor(() => {
      const last = onUrlUpdate.mock.calls.at(-1)?.[0] as { searchParams: URLSearchParams };
      expect(last.searchParams.get('slug')).toBe('clinic-summarizer');
      expect(last.searchParams.get('tab')).toBe('test');
    });
  });

  it('#34 #35 says what search matches and prints no endpoint in the chrome', async () => {
    stubAgents();
    renderWithProviders(<AgentsScreen />);
    await screen.findByText('Clinic summarizer');
    expect(screen.getByText(/search matches the agent's slug/i)).toBeTruthy();
    expect(screen.queryByText(/GET \/admin\/agents\/lineages/)).toBeNull();
  });
});
