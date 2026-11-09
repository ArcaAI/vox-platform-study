/** TASK-1166 F-4 / F-9 — the detail drawer names the plans a model is limited to, and its context length. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { modelWith } from './fixtures.task1019';
import { stubRoutes } from './fixtures.task1166';
import { ModelDetailDrawer } from '../model-detail-drawer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const actions = { onEdit: vi.fn(), onChangeAvailability: vi.fn(), onUnregister: vi.fn() };

function routes(patch: Record<string, unknown>) {
  const detail = modelWith('m-1', 'qwen3-32b-awq', 'SERVING', { slug: 'qwen3-32b-awq', ...patch });
  return stubRoutes(({ url, method }) => {
    if (url.endsWith('admin/ai-models/m-1') && method === 'GET') return new Response(JSON.stringify(detail), { headers: { 'content-type': 'application/json', etag: '"4"' } });
    if (url.endsWith('admin/ai-models/m-1/availability') && method === 'PATCH')
      return Response.json({ modelId: 'm-1', slug: 'qwen3-32b-awq', limitedToPlans: [], previousLimitedToPlans: ['PRO', 'ENTERPRISE'], losingPlans: [], applied: false, version: 4, impact: { tenantCount: 0, agentCount: 0, tenants: [], agents: [] } });
    if (url.includes('inference-activity/summary')) return Response.json({ requests: 0, attempts: 0, failedRequests: 0, failurePct: 0, fallbackServedPct: 0, p95LatencyMs: null, buckets: [] });
    return undefined;
  });
}

describe('ModelDetailDrawer — plans and context length', () => {
  it('names the plans when the list did not report them (F-4)', async () => {
    routes({});
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /qwen3-32b-awq/ });
    expect(await within(drawer).findByText('Clinical Pro, Enterprise')).toBeTruthy();
    expect(within(drawer).queryByText(/Open Change to see/)).toBeNull();
  });

  it('shows the context length when the model has one (F-9)', async () => {
    routes({ limitedToPlans: [], contextLength: 32768 });
    renderWithProviders(<ModelDetailDrawer modelId="m-1" open onOpenChange={() => {}} actions={actions} />);
    const drawer = await screen.findByRole('dialog', { name: /qwen3-32b-awq/ });
    expect(await within(drawer).findByText('32,768 tokens')).toBeTruthy();
  });
});
