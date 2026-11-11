import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../../../../../../../tests/contracts/inference-activity-breakdown.fixture.json';
import { renderWithProviders } from '@/test/render';
import type { ResidencyHistoryEntry } from '../../api/types';
import type { WorkloadBreakdownResponse } from '../../api/workspace-types';
import { makePlacementRequest, makePlacementView } from './vllm-test-data';

const getJson = vi.fn();
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: (...args: unknown[]) => getJson(...args),
}));

import { OperationsTab } from '../operations/operations-tab';
import { WorkloadTab } from '../workload/workload-tab';

const breakdown = fixture.response as unknown as WorkloadBreakdownResponse;

function entry(overrides: Partial<ResidencyHistoryEntry> = {}): ResidencyHistoryEntry {
  return {
    id: `e-${Math.random().toString(16).slice(2)}`,
    at: new Date(Date.now() - 5 * 60_000).toISOString(),
    actor: { kind: 'user', id: 'u-1', displayName: 'Meera Iyer' },
    action: 'model-residency.load.succeeded',
    service: 'tts',
    modelKey: 'kokoro-82m',
    device: null,
    reason: 'Voice read-back pilot',
    outcome: 'succeeded',
    detail: null,
    durationMs: 9000,
    operationId: null,
    ...overrides,
  };
}

beforeEach(() => getJson.mockReset());
afterEach(cleanup);

describe('WorkloadTab', () => {
  beforeEach(() => getJson.mockResolvedValue(breakdown));

  it('shows KPI tiles, top 8 + Other, a remote row and the Estimated label', async () => {
    renderWithProviders(<WorkloadTab />);
    expect(await screen.findByText('48,210')).toBeTruthy();
    expect(screen.getByText('1.9%')).toBeTruthy();
    expect(screen.getByText('2.8 s')).toBeTruthy();
    expect(screen.getAllByText('Estimated').length).toBeGreaterThan(0);
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(1 + 8 + 1);
    expect(within(table).getByText('Other')).toBeTruthy();
    const remote = within(table).getByText('gpt-4.1').closest('tr')!;
    expect(within(remote).getByText('Remote — no HOPE GPU')).toBeTruthy();
  });

  it('re-queries with the chosen group-by', async () => {
    renderWithProviders(<WorkloadTab />);
    await screen.findByText('48,210');
    expect(getJson).toHaveBeenLastCalledWith('admin/inference-activity/breakdown', expect.objectContaining({ groupBy: 'service' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Tenant' }));
    await waitFor(() => expect(getJson).toHaveBeenLastCalledWith('admin/inference-activity/breakdown', expect.objectContaining({ groupBy: 'tenant' })));
  });

  it('shows an error state', async () => {
    getJson.mockImplementation((path: unknown) => (typeof path === 'string' && path.includes('breakdown') ? Promise.reject(new Error('boom')) : Promise.resolve(undefined)));
    renderWithProviders(<WorkloadTab />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('OperationsTab', () => {
  function route(placement: unknown, history: unknown) {
    getJson.mockImplementation((path: unknown) => {
      if (typeof path !== 'string') return Promise.resolve(undefined);
      if (path.endsWith('/vllm/placement')) return Promise.resolve(placement);
      if (path.endsWith('/history')) return Promise.resolve(history);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
  }

  it('shows the in-flight placement stepper and the feed-wide history rows', async () => {
    route(makePlacementView({ request: makePlacementRequest({ status: 'synced', requestId: 'pl_4c1e90' }) }), {
      data: [
        entry(),
        entry({ action: 'model-residency.autoscale.update', modelKey: null, service: 'vllm', device: 'asr', reason: null, outcome: 'applied' }),
        entry({ action: 'model-residency.vllm.placement.apply', modelKey: null, service: 'vllm', device: 'chat', reason: 'Clinic peak', outcome: 'applied' }),
      ],
      nextCursor: null,
      hasMore: false,
      limit: 25,
    });
    renderWithProviders(<OperationsTab />);
    expect(await screen.findByLabelText('Placement request progress')).toBeTruthy();
    expect(screen.getByText('Requested')).toBeTruthy();
    expect(screen.getByText('Running')).toBeTruthy();
    expect(await screen.findByText('Autoscale policy')).toBeTruthy();
    expect(screen.getByText('Placement change')).toBeTruthy();
    expect(screen.getByText('vLLM · asr')).toBeTruthy();
    expect(screen.getByText('vLLM · chat')).toBeTruthy();
    expect(screen.getByText('Voice read-back pilot')).toBeTruthy();
    expect(getJson).toHaveBeenCalledWith('admin/model-residency/history', expect.not.objectContaining({ modelKey: expect.anything() }));
  });

  it('shows empty states', async () => {
    route(makePlacementView({ request: null }), { data: [], nextCursor: null, hasMore: false, limit: 25 });
    renderWithProviders(<OperationsTab />);
    expect(await screen.findByText('Nothing in progress.')).toBeTruthy();
    expect(await screen.findByText('No operations yet')).toBeTruthy();
  });

  it('shows a history error', async () => {
    route(makePlacementView({ request: null }), null);
    getJson.mockImplementation((path: unknown) => (typeof path === 'string' && path.endsWith('/history') ? Promise.reject(new Error('down')) : Promise.resolve(makePlacementView({ request: null }))));
    renderWithProviders(<OperationsTab />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
