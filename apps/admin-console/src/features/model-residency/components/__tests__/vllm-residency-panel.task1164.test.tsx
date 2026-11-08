/**
 * TASK-1164 lane C (AC-3 / AC-4, console half) — the vLLM panel of the model-residency screen:
 * pools with budget, per-replica resident GiB, pins and evictions; every model with its status per
 * replica; Load / Pin / Unpin / Unload; the `heartbeat: 'unavailable'` degraded state; each named
 * refusal; force unload after `ENGINE_PINNED`; and the post-change convergence poll.
 */

import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { VllmResidencyView } from '../../api/types';
import { VllmResidencyPanel } from '../vllm-residency-panel';
import { makePool, makeView, POD_A, POD_B, refusal, TURBO, viewWith, WHISPER } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

const VIEW_URL = '/api/hope/admin/model-residency/vllm';

function stubFetch(handle: (call: Call) => Response | unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = { url: String(input), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      if (call.url.includes('action-confirmations')) return Response.json({ items: [] });
      const result = handle(call);
      if (result === undefined) throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return calls;
}

const views = (calls: Call[]) => calls.filter((call) => call.url === VIEW_URL && call.method === 'GET').length;

function change(outcome: string, modelRef = WHISPER) {
  return { outcome, pool: 'asr', modelRef, pins: [WHISPER], evict: [], heartbeat: 'live', replicas: [] };
}

async function renderPanel(view: VllmResidencyView | (() => VllmResidencyView) = makeView(), extra?: (call: Call) => Response | unknown) {
  const calls = stubFetch((call) => {
    if (call.url === VIEW_URL && call.method === 'GET') return typeof view === 'function' ? view() : view;
    return extra?.(call);
  });
  const result = renderWithProviders(<VllmResidencyPanel />);
  await screen.findByRole('heading', { name: 'Pool asr' });
  return { calls, ...result };
}

function modelRow(modelRef: string) {
  return within(screen.getByRole('table', { name: 'Models in pool asr' })).getByRole('row', { name: new RegExp(modelRef) });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('VllmResidencyPanel — render', () => {
  it('shows a skeleton while the first read is in flight', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    renderWithProviders(<VllmResidencyPanel />);
    expect(screen.getByTestId('vllm-residency-skeleton')).toBeDefined();
    expect(screen.queryByRole('heading', { name: /Pool / })).toBeNull();
  });

  it('shows each pool with its budget, resident GiB per replica, pins and evictions', async () => {
    await renderPanel();
    const pool = screen.getByRole('article', { name: 'Pool asr' });
    expect(within(pool).getByText('Accepts asr · budget 40 GiB · up to 3 engines')).toBeDefined();
    const replicas = within(pool).getByRole('list', { name: 'Replicas in pool asr' });
    const items = within(replicas).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain(POD_A);
    expect(items[0].textContent).toContain('12.5 of 40 GiB');
    expect(items[1].textContent).toContain('20 of 40 GiB');
    expect(within(pool).getByText(`Pinned: ${WHISPER}`)).toBeDefined();
    expect(within(pool).getByText(`Evicted: ${TURBO}`)).toBeDefined();
  });

  it('shows every model with its status on each replica', async () => {
    await renderPanel();
    const whisper = modelRow(WHISPER);
    expect(within(whisper).getByText('Pinned')).toBeDefined();
    expect(within(whisper).getByText(`${POD_A}: Loaded`)).toBeDefined();
    expect(within(whisper).getByText(`${POD_B}: Loading`)).toBeDefined();
    const turbo = modelRow(TURBO);
    expect(within(turbo).getByText('Evicted')).toBeDefined();
    expect(within(turbo).getByText(`${POD_A}: Not loaded`)).toBeDefined();
    expect(within(turbo).getByText(`${POD_B}: Unloading`)).toBeDefined();
  });

  it('says a live pool with no heartbeat has no live replica', async () => {
    await renderPanel(makeView({ pools: [makePool({ replicas: [], models: [] })] }));
    expect(screen.getByText('No replica has a live heartbeat.')).toBeDefined();
  });

  it("shows heartbeat 'unavailable' as a degraded state — replica state unknown, never 'no replicas'", async () => {
    const pool = makePool({ replicas: [], models: makePool().models.map((m) => ({ ...m, replicas: [] })) });
    await renderPanel(makeView({ heartbeat: 'unavailable', pools: [pool] }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Replica state unknown');
    expect(screen.queryByText('No replica has a live heartbeat.')).toBeNull();
    expect(within(modelRow(WHISPER)).getByText('Unknown on every replica')).toBeDefined();
  });

  it('shows an error state with retry when the first read fails', async () => {
    stubFetch(() => refusal(500, { message: 'boom' }));
    renderWithProviders(<VllmResidencyPanel />);
    expect(await screen.findByText('Couldn’t load the vLLM pools')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDefined();
  });
});

describe('VllmResidencyPanel — pin / unpin', () => {
  it('unpins a pinned model and says it stays loaded until evicted (no convergence wait)', async () => {
    const { calls } = await renderPanel(makeView(), (call) => (call.url.endsWith('/vllm/pins') ? change('unpinned') : undefined));
    fireEvent.click(within(modelRow(WHISPER)).getByRole('button', { name: `Unpin ${WHISPER}` }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(calls.find((call) => call.url.endsWith('/vllm/pins'))).toMatchObject({ method: 'PUT', body: { modelRef: WHISPER, pool: 'asr', pinned: false } });
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe(`${WHISPER} unpinned. It stays loaded until the pool evicts it.`);
  });

  it('names a refused pin in the toast (VRAM_BUDGET_EXCEEDED with the numbers)', async () => {
    await renderPanel(makeView(), (call) =>
      call.url.endsWith('/vllm/pins')
        ? refusal(409, { code: 'VRAM_BUDGET_EXCEEDED', message: 'x', pool: 'asr', vramGiB: 48, vramBudgetGiB: 40 })
        : undefined,
    );
    fireEvent.click(within(modelRow(TURBO)).getByRole('button', { name: `Pin ${TURBO}` }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const [title, options] = vi.mocked(toast.error).mock.calls[0];
    expect(title).toBe(`Couldn't pin ${TURBO}: too large for the pool`);
    expect((options as { description: string }).description).toBe('It needs 48 GiB; pool asr has a budget of 40 GiB. Nothing was changed.');
  });

  it('refreshes and asks for a retry on a concurrent edit (412)', async () => {
    const { calls } = await renderPanel(makeView(), (call) => (call.url.endsWith('/vllm/pins') ? refusal(412, { message: 'stale' }) : undefined));
    const before = views(calls);
    fireEvent.click(within(modelRow(WHISPER)).getByRole('button', { name: `Unpin ${WHISPER}` }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe(`Couldn't unpin ${WHISPER}: changed by another admin`);
    expect((vi.mocked(toast.error).mock.calls[0][1] as { description: string }).description).toBe(
      'Another admin changed the vLLM pools at the same time. The view was refreshed — try again.',
    );
    await waitFor(() => expect(views(calls)).toBeGreaterThan(before));
  });
});

describe('VllmResidencyPanel — load dialog refusals', () => {
  async function submitLoad(response: Response, slug = 'some-model') {
    const result = await renderPanel(makeView(), (call) => (call.url.endsWith('/vllm/load') ? response : undefined));
    fireEvent.click(screen.getByRole('button', { name: 'Load model' }));
    const dialog = await screen.findByRole('dialog', { name: 'Load a vLLM model' });
    fireEvent.change(within(dialog).getByLabelText('Model slug'), { target: { value: slug } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Load' }));
    const alert = await within(dialog).findByRole('alert');
    return { ...result, dialog, alert };
  }

  it.each([
    [
      'VRAM_BUDGET_EXCEEDED',
      refusal(409, { code: 'VRAM_BUDGET_EXCEEDED', message: 'm', pool: 'asr', vramGiB: 48, vramBudgetGiB: 40 }),
      'Too large for the pool. It needs 48 GiB; pool asr has a budget of 40 GiB. Nothing was changed.',
    ],
    ['MODEL_UNKNOWN', refusal(404, { code: 'MODEL_UNKNOWN', message: 'm' }), 'Unknown model. No platform catalogue model is named some-model.'],
    ['POOL_UNKNOWN', refusal(404, { code: 'POOL_UNKNOWN', message: 'm', pool: 'tts' }), 'Unknown pool. vllm.pools declares no pool tts.'],
    [
      'KIND_NOT_ACCEPTED',
      refusal(409, { code: 'KIND_NOT_ACCEPTED', message: "Pool asr accepts asr; 'some-model' is llm.", pool: 'asr', kind: 'llm' }),
      "Pool doesn't accept this kind. Pool asr accepts asr; 'some-model' is llm.",
    ],
    [
      'MODEL_NOT_SERVABLE',
      refusal(409, { code: 'MODEL_NOT_SERVABLE', message: "vLLM cannot serve 'some-model' (no engine spec).", reason: 'no engine spec' }),
      "vLLM can't serve this model. vLLM cannot serve 'some-model' (no engine spec).",
    ],
    [
      'POOL_UNAVAILABLE',
      refusal(409, { code: 'POOL_UNAVAILABLE', message: 'No vLLM pool accepts llm models.', kind: 'llm' }),
      'No pool accepts this model. No vLLM pool accepts llm models.',
    ],
    [
      'POOL_REQUIRED',
      refusal(400, { code: 'POOL_REQUIRED', message: 'm', pools: ['asr', 'asr-b'] }),
      'Choose a pool. Several pools accept some-model: asr, asr-b.',
    ],
    ['412', refusal(412, { message: 'stale' }), 'Changed by another admin. Another admin changed the vLLM pools at the same time. The view was refreshed — try again.'],
  ])('names %s in the dialog', async (_code, response, text) => {
    const { alert, dialog } = await submitLoad(response);
    expect(alert.textContent).toBe(text);
    // The dialog stays open on a refusal.
    expect(dialog.isConnected).toBe(true);
  });

  it('sends the chosen pool and reason, and starts waiting for the replicas', async () => {
    const result = await renderPanel(makeView(), (call) => (call.url.endsWith('/vllm/load') ? change('pinned', TURBO) : undefined));
    fireEvent.click(within(modelRow(TURBO)).getByRole('button', { name: `Load ${TURBO}` }));
    const dialog = await screen.findByRole('dialog', { name: `Load ${TURBO}` });
    expect((within(dialog).getByLabelText('Model slug') as HTMLInputElement).value).toBe(TURBO);
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'bench' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Load' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(result.calls.find((call) => call.url.endsWith('/vllm/load'))?.body).toEqual({ modelRef: TURBO, pool: 'asr', reason: 'bench' });
    expect(screen.getByTestId('vllm-changes').textContent).toContain(`Loading ${TURBO} on pool asr: 0 of 2 replicas loaded.`);
  });
});

describe('VllmResidencyPanel — unload', () => {
  it('offers force unload after ENGINE_PINNED, and force unpins and unloads with a reason', async () => {
    // The view is stale: it says not pinned, the gateway says pinned.
    const stale = viewWith(WHISPER, { [POD_A]: 'loaded', [POD_B]: 'loaded' }, { pinned: false });
    const unloads: Call[] = [];
    await renderPanel(stale, (call) => {
      if (!call.url.endsWith('/vllm/unload')) return undefined;
      unloads.push(call);
      return call.body?.force ? change('evicted') : refusal(409, { code: 'ENGINE_PINNED', message: 'pinned', pool: 'asr' });
    });
    fireEvent.click(within(modelRow(WHISPER)).getByRole('button', { name: `Unload ${WHISPER}` }));
    const dialog = await screen.findByRole('dialog', { name: `Unload ${WHISPER}` });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unload' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(`Pinned. ${WHISPER} is pinned on pool asr. Force unload removes the pin and unloads it.`);
    expect(unloads[0].body).toEqual({ modelRef: WHISPER, pool: 'asr' });

    // Force needs a reason (the reason policy's "risky" path).
    const force = within(dialog).getByRole('button', { name: 'Force unload' });
    expect(force.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'free VRAM for the bench' } });
    fireEvent.click(force);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(unloads[1].body).toEqual({ modelRef: WHISPER, pool: 'asr', force: true, reason: 'free VRAM for the bench' });
  });

  it('a model the view already shows pinned opens straight on force unload', async () => {
    await renderPanel();
    fireEvent.click(within(modelRow(WHISPER)).getByRole('button', { name: `Unload ${WHISPER}` }));
    const dialog = await screen.findByRole('dialog', { name: `Unload ${WHISPER}` });
    expect(within(dialog).getByRole('button', { name: 'Force unload' })).toBeDefined();
    expect(within(dialog).getByText(`${WHISPER} is pinned. Force unload removes the pin and unloads it from every replica.`)).toBeDefined();
  });
});

describe('VllmResidencyPanel — convergence after a change', () => {
  it('polls fast until every replica reports the target, then stops and shows the per-replica outcome', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let current = makeView();
    const { calls } = await renderPanel(
      () => current,
      (call) => (call.url.endsWith('/vllm/pins') ? change('pinned', TURBO) : undefined),
    );
    current = viewWith(TURBO, { [POD_A]: 'loading', [POD_B]: 'absent' }, { evicted: false, pinned: true });
    fireEvent.click(within(modelRow(TURBO)).getByRole('button', { name: `Pin ${TURBO}` }));
    await waitFor(() => expect(screen.getByTestId('vllm-changes').textContent).toContain(`Loading ${TURBO} on pool asr: 0 of 2 replicas loaded.`));

    current = viewWith(TURBO, { [POD_A]: 'loaded', [POD_B]: 'loading' }, { evicted: false, pinned: true });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(screen.getByTestId('vllm-changes').textContent).toContain('1 of 2 replicas loaded.'));

    current = viewWith(TURBO, { [POD_A]: 'loaded', [POD_B]: 'loaded' }, { evicted: false, pinned: true });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(screen.getByTestId('vllm-changes').textContent).toContain(`${TURBO} is loaded on all 2 replicas of pool asr.`));
    const outcome = within(screen.getByTestId('vllm-changes')).getByRole('list', { name: `Replicas for ${TURBO}` });
    expect(outcome.textContent).toContain(`${POD_A}: Loaded`);
    expect(outcome.textContent).toContain(`${POD_B}: Loaded`);

    // Back on the ordinary 10 s refresh: no fast poll after convergence.
    const settled = views(calls);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(views(calls)).toBe(settled);
  });

  it('gives up after 60 s and shows each replica where it stands — never a fake done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const stuck = viewWith(WHISPER, { [POD_A]: 'absent', [POD_B]: 'unloading' }, { pinned: false, evicted: true });
    let current = makeView();
    const { calls } = await renderPanel(
      () => current,
      (call) => (call.url.endsWith('/vllm/unload') ? change('evicted') : undefined),
    );
    current = stuck;
    fireEvent.click(within(modelRow(WHISPER)).getByRole('button', { name: `Unload ${WHISPER}` }));
    const dialog = await screen.findByRole('dialog', { name: `Unload ${WHISPER}` });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'free VRAM for the bench' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Force unload' }));
    await waitFor(() => expect(screen.getByTestId('vllm-changes').textContent).toContain(`Unloading ${WHISPER} from pool asr: 1 of 2 replicas unloaded.`));

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const changes = screen.getByTestId('vllm-changes');
    await waitFor(() => expect(changes.textContent).toContain(`${WHISPER} did not finish unloading on every replica of pool asr within 60 s.`));
    expect(changes.textContent).not.toContain('is unloaded from all');
    const outcome = within(changes).getByRole('list', { name: `Replicas for ${WHISPER}` });
    expect(outcome.textContent).toContain(`${POD_A}: Not loaded`);
    expect(outcome.textContent).toContain(`${POD_B}: Unloading`);

    const settled = views(calls);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(views(calls)).toBe(settled);
  });
});
