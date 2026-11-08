/**
 * TASK-1165 lane C (AC-4, console half) — reservation changes in the vLLM panel: per model, the
 * desired shape against the shape each replica BUILT; a `reloading` replica starts a watch that polls
 * fast until every replica runs the new shape, or gives up after 120 s and shows where each stands.
 * Also: the panel mounts the GPU cards, the pool controls and the placement status.
 */

import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { VllmEngineShape, VllmPoolModel, VllmResidencyView } from '../../api/types';
import { VllmResidencyPanel } from '../vllm-residency-panel';
import { makeCard, makeModel, makePlacementRequest, makePlacementView, makePool, makeView, POD_A, POD_B, WHISPER } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const VIEW_URL = '/api/hope/admin/model-residency/vllm';
const PLACEMENT_URL = '/api/hope/admin/model-residency/vllm/placement';

const OLD: VllmEngineShape = { vramGiB: 5, maxNumSeqs: 64, enforceEager: false };
const NEW: VllmEngineShape = { vramGiB: 6, maxNumSeqs: 64, enforceEager: false };

type ReplicaState = 'current' | 'reloading' | 'stale';

/** WHISPER in pool asr, desired NEW, each pod in the given state. */
function reshapeView(states: Record<string, ReplicaState>): VllmResidencyView {
  const model: VllmPoolModel = {
    ...makeModel(WHISPER, {}, { pinned: true }),
    desiredShape: NEW,
    replicas: Object.entries(states).map(([pod, state]) => ({
      pod,
      status: state === 'reloading' ? 'reloading' : 'loaded',
      builtShape: state === 'current' ? NEW : OLD,
      shapeCurrent: state === 'current',
    })),
  };
  return makeView({ pools: [makePool({ evict: [], models: [model] })] });
}

function stub(view: () => VllmResidencyView, placement = makePlacementView()) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url === VIEW_URL) return Response.json(view());
      if (url === PLACEMENT_URL) return Response.json(placement);
      if (url.includes('action-confirmations')) return Response.json({ items: [] });
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return calls;
}

const views = (calls: string[]) => calls.filter((url) => url === VIEW_URL).length;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('VllmResidencyPanel — desired vs built shape', () => {
  it('shows the desired shape and what each replica built', async () => {
    stub(() => reshapeView({ [POD_A]: 'current', [POD_B]: 'stale' }));
    renderWithProviders(<VllmResidencyPanel />);
    const shapes = await screen.findByRole('list', { name: `Engine size of ${WHISPER} per replica` });
    expect(screen.getByText('Desired: 6 GiB · 64 sequences · CUDA graphs')).toBeDefined();
    expect(shapes.textContent).toContain(`${POD_A}: built 6 GiB · 64 sequences · CUDA graphs — current`);
    expect(shapes.textContent).toContain(`${POD_B}: built 5 GiB · 64 sequences · CUDA graphs — out of date`);
  });
});

describe('VllmResidencyPanel — reloading convergence', () => {
  it('watches a reloading model, polls fast, and settles once every replica runs the new shape', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current = reshapeView({ [POD_A]: 'reloading', [POD_B]: 'stale' });
    const calls = stub(() => current);
    renderWithProviders(<VllmResidencyPanel />);
    const changes = await screen.findByTestId('vllm-changes');
    await waitFor(() => expect(changes.textContent).toContain(`Reloading ${WHISPER} on pool asr with its new size: 0 of 2 replicas on the new size.`));
    expect(within(changes).getByRole('list', { name: `Replicas for ${WHISPER}` }).textContent).toContain(`${POD_A}: Reloading`);

    current = reshapeView({ [POD_A]: 'current', [POD_B]: 'reloading' });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(changes.textContent).toContain('1 of 2 replicas on the new size.'));

    current = reshapeView({ [POD_A]: 'current', [POD_B]: 'current' });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(changes.textContent).toContain(`${WHISPER} runs its new size on all 2 replicas of pool asr.`));

    // Back on the 10 s refresh.
    const settled = views(calls);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(views(calls)).toBe(settled);
  });

  it('gives up after 120 s (not 60) and shows where each replica stands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stub(() => reshapeView({ [POD_A]: 'current', [POD_B]: 'reloading' }));
    renderWithProviders(<VllmResidencyPanel />);
    const changes = await screen.findByTestId('vllm-changes');
    await waitFor(() => expect(changes.textContent).toContain('1 of 2 replicas on the new size.'));

    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(changes.textContent).not.toContain('did not finish');

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await waitFor(() => expect(changes.textContent).toContain(`${WHISPER} did not finish reloading on every replica of pool asr within 120 s.`));
    expect(within(changes).getByRole('list', { name: `Replicas for ${WHISPER}` }).textContent).toContain(`${POD_B}: Reloading`);
  });
});

describe('VllmResidencyPanel — TASK-1165 sections', () => {
  it('mounts the GPU cards, the pool controls, the placement of each pool and the placement status', async () => {
    stub(
      () => makeView({ cards: [makeCard()] }),
      makePlacementView({ request: makePlacementRequest({ status: 'merged' }) }),
    );
    renderWithProviders(<VllmResidencyPanel />);
    expect(await screen.findByRole('article', { name: 'GPU 0 · NVIDIA RTX 2000 Ada' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'New pool' })).toBeDefined();
    const pool = screen.getByRole('article', { name: 'Pool asr' });
    expect(within(pool).getByRole('button', { name: 'Edit pool asr' })).toBeDefined();
    expect(within(pool).getByRole('button', { name: 'Delete pool asr' })).toBeDefined();
    expect(await within(pool).findByText('Placed on GPU 0 × 1 replica')).toBeDefined();
    expect(within(pool).getByRole('button', { name: 'Place pool asr' })).toBeDefined();
    expect(await screen.findByRole('list', { name: 'Placement request progress' })).toBeDefined();
  });
});
