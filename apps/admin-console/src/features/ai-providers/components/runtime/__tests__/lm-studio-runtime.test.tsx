/**
 * TASK-996 Phase 5 — Serving Control (owner decisions D-1, D-2, D-6), moved by TASK-1166 from the
 * retired `/ai-services/lm-studio` screen to the LM Studio provider's Runtime tab.
 *
 * The rest is about not lying to the operator. Four claims this screen makes are
 * load-bearing and each is asserted here rather than left to prose:
 *
 *   - Nothing applies silently. Context, parallel, flash attention and GPU split
 *     are LOAD-TIME parameters, so a change is an unload + reload that drops
 *     in-flight clinical generations. The confirmation names that (D-2).
 *   - Unload is ADVISORY. JIT loading cannot be disabled on this build, so the
 *     next inference request brings the model straight back (ticket §2.5).
 *   - The VRAM figure is an ESTIMATE derived from `context x parallel`, never a
 *     measurement, and it is visible BEFORE the action is armed — a 409 that
 *     arrives afterwards is a worse way to learn the same thing (D-6).
 *   - Per-THREAD VRAM does not exist. CUDA attributes memory to a process, so
 *     the screen shows per-device and per-model and says why there is no third
 *     column (D-5).
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { toast } from 'sonner';
import { renderWithProviders } from '@/test/render';
import type { LmStudioRuntimeResponse } from '../../../api/runtime-types';
import { LmStudioRuntime } from '../lm-studio-runtime';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const RUNTIME: LmStudioRuntimeResponse = {
  engine: { reachable: true, version: '0.3.31' },
  devices: [
    { index: 0, name: 'NVIDIA RTX 2000 Ada', totalMib: 16_380, usedMib: 2_668, freeMib: 13_712 },
    { index: 1, name: 'NVIDIA RTX 2000 Ada', totalMib: 16_380, usedMib: 4_814, freeMib: 11_566 },
  ],
  loaded: [
    {
      identifier: 'gemma-4-e2b-it-qat',
      modelKey: 'gemma-4-e2b-it-qat',
      weightsBytes: 3_350_000_000,
      status: 'ACTIVE',
      effective: {
        contextLength: 65_536,
        parallel: 4,
        flashAttention: true,
        kvCacheQuant: { k: 'q8_0', v: 'q8_0' },
        gpuSplit: { strategy: 'evenly' },
      },
      kvCacheEstimateBytes: 2_000_000_000,
    },
  ],
  platformDefault: { contextLength: 32_768, parallel: 4, flashAttention: true },
};

const DISCOVERY_ENTRIES = [
  { provider: 'lm-studio', modelName: 'gemma-4-e2b-it-qat', status: 'registered', loadState: 'loaded' },
  { provider: 'lm-studio', modelName: 'qwen3-8b', status: 'discovered', loadState: 'not-loaded' },
];

const ARTIFACTS = [
  { key: 'lm-studio/gemma-4-e2b-it-qat-Q4_0.gguf', size: 3_200_000_000, lastModified: '2026-11-01T08:00:00.000Z' },
  { key: 'lm-studio/qwen3-8b-Q4_K_M.gguf', size: 5_000_000_000 },
];

interface StubOptions {
  runtime?: LmStudioRuntimeResponse;
  discovery?: unknown[];
  artifacts?: unknown[];
  custom?: (call: { url: string; method: string; body: unknown }) => Response | undefined;
}

function stubFetch({ runtime = RUNTIME, discovery = DISCOVERY_ENTRIES, artifacts = ARTIFACTS, custom }: StubOptions = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const handled = custom?.(call);
      if (handled) return handled;
      const url = new URL(call.url, 'http://test');
      if (url.pathname === '/api/hope/admin/inference-engines/lm-studio/runtime') return Response.json(runtime);
      if (url.pathname === '/api/hope/admin/ai-models/discovery') {
        return Response.json({ entries: discovery, probes: [{ provider: url.searchParams.get('provider'), probeStatus: 'ok' }], probedAt: '2026-11-08T08:00:00.000Z' });
      }
      if (url.pathname === '/api/hope/storage/buckets/hope-models/files') return Response.json(artifacts);
      throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
    }),
  );
  return calls;
}

/** Open the serving-profile editor for the one loaded model. */
async function openEditor() {
  fireEvent.click(await screen.findByRole('button', { name: /Serving profile for gemma-4-e2b-it-qat/i }));
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('LmStudioRuntime — VRAM, at the granularities that exist', () => {
  it('shows content-shaped skeletons while the runtime read is in flight — never a spinner', () => {
    stubFetch();
    const { container } = renderWithProviders(<LmStudioRuntime />);

    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Loading/i)).toBeNull();
  });

  it('reports every device with its own free headroom', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const devices = await screen.findByRole('list', { name: /GPU memory/i });
    const rows = within(devices).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(/GPU 0/)).toBeDefined();
    expect(within(rows[1]!).getByText(/GPU 1/)).toBeDefined();
  });

  it('says per-thread VRAM cannot exist, rather than leaving an empty column', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    expect(await screen.findByText(/the GPU reports memory per running program/i)).toBeDefined();
    expect(screen.queryByText(/per thread/i)).not.toBeNull();
    expect(screen.queryByText(/CUDA/)).toBeNull();
  });

  it('F-11: the row actions wrap instead of clipping at a narrow width', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const table = await screen.findByRole('table', { name: /Models on the runtime/i });
    await within(table).findByText('qwen3-8b');
    const actions = within(table).getByRole('button', { name: /Serving profile for qwen3-8b/i }).parentElement!;
    expect(actions.className).toContain('flex-wrap');
  });

  it('labels the per-model KV figure as a derived estimate, never as a measurement', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    await screen.findByText('gemma-4-e2b-it-qat');
    expect(screen.getByText(/KV cache \(estimate\)/i)).toBeDefined();
    expect(screen.getByText(/derived from context × parallel/i)).toBeDefined();
  });

  it('points to Model residency, the one screen that controls every service, not just LM Studio', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const link = await screen.findByRole('link', { name: /model residency/i });
    expect(link.getAttribute('href')).toBe('/model-residency');
  });
});

describe('LmStudioRuntime — models on the runtime and the weight store (TASK-1166)', () => {
  it('lists loaded and listed models in one table with their load state', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const table = await screen.findByRole('table', { name: /Models on the runtime/i });
    await within(table).findByText('qwen3-8b');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual(['gemma-4-e2b-it-qat', 'qwen3-8b']);
    expect(within(rows[0]!).getByText('Loaded')).toBeDefined();
    expect(within(rows[1]!).getByText('Not loaded')).toBeDefined();
    // A model that is not loaded can be loaded from its serving profile.
    expect(within(rows[1]!).getByRole('button', { name: /Serving profile for qwen3-8b/i })).toBeDefined();
  });

  it('lists the weight files under the engine prefix', async () => {
    const calls = stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const table = await screen.findByRole('table', { name: /Artifacts in the weight store/i });
    expect(await within(table).findByText('gemma-4-e2b-it-qat-Q4_0.gguf')).toBeDefined();
    expect(within(table).getByText('qwen3-8b-Q4_K_M.gguf')).toBeDefined();
    const listing = calls.find((call) => call.url.includes('/storage/buckets/hope-models/files'));
    expect(new URL(listing!.url, 'http://test').searchParams.get('prefix')).toBe('lm-studio/');
  });

  it('keeps the runtime on screen when the weight store read fails, with its own Try again', async () => {
    stubFetch({
      custom: (call) => (call.url.includes('/storage/buckets/') ? Response.json({ message: 'bucket offline' }, { status: 500 }) : undefined),
    });
    renderWithProviders(<LmStudioRuntime />);

    await screen.findByRole('table', { name: /Models on the runtime/i });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/weight store/i)).toBeDefined();
    expect(within(alert).getByRole('button', { name: /Try again/i })).toBeDefined();
  });

  it('shows the platform default as the serving profile', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const section = await screen.findByRole('region', { name: /Serving profile/i });
    expect(within(section).getByText(/32768 ctx · 4 parallel · flash attention on/)).toBeDefined();
  });
});

describe('LmStudioRuntime — the precheck is shown BEFORE the action is armed', () => {
  it('renders the projected footprint against free VRAM as soon as the editor opens', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    // No POST has happened: this estimate is the console's own projection.
    expect(within(editor).getByText(/Projected VRAM/i)).toBeDefined();
    expect(within(editor).getByText(/Free after reload/i)).toBeDefined();
  });

  it('flags an over-budget profile before the button is pressed', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    fireEvent.change(within(editor).getByLabelText(/Parallel/i), { target: { value: '64' } });

    expect(await within(editor).findByText(/exceeds the available VRAM/i)).toBeDefined();
  });
});

describe('LmStudioRuntime — nothing applies silently (D-2)', () => {
  it('does not POST until the disruption has been confirmed', async () => {
    const calls = stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    fireEvent.change(within(editor).getByLabelText(/Context length/i), { target: { value: '32768' } });
    fireEvent.click(within(editor).getByRole('button', { name: /Apply & reload/i }));

    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/drops every generation in flight/i)).toBeDefined();
  });

  it('posts to the model-residency load route with only the documented options — "replace: true" (TASK-1005 §5.1)', async () => {
    const calls = stubFetch({
      custom: (call) => {
        if (call.method === 'POST' && call.url.includes('/admin/model-residency/load')) {
          return Response.json(
            {
              outcome: 'accepted',
              operationId: 'op-1',
              model: { service: 'lm-studio', instance: 'gemma-4-e2b-it-qat', modelRef: 'gemma-4-e2b-it-qat', state: 'loading' },
            },
            { status: 202 },
          );
        }
        if (call.url.includes('/admin/model-residency/operations/op-1')) {
          return Response.json({
            id: 'op-1',
            action: 'load',
            service: 'lm-studio',
            modelRef: 'gemma-4-e2b-it-qat',
            status: 'running',
            error: null,
            startedAt: '2026-09-24T00:00:00Z',
            finishedAt: null,
          });
        }
        return undefined;
      },
    });
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    // Parallel is a REAL field on this profile but the reload route cannot
    // apply it — only contextLength/flashAttention should reach the wire.
    fireEvent.change(within(editor).getByLabelText(/Context length/i), { target: { value: '32768' } });
    fireEvent.click(within(editor).getByRole('button', { name: /Apply & reload/i }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Unload & reload/i }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const load = calls.find((call) => call.method === 'POST' && call.url.includes('/admin/model-residency/load'));
    expect(load).toBeDefined();
    expect(load?.body).toMatchObject({ service: 'lm-studio', modelRef: 'gemma-4-e2b-it-qat', replace: true, force: false });
    expect((load?.body as { options: Record<string, unknown> }).options).toEqual({ contextLength: 32_768, flashAttention: true });
  });

  it('names the restart-only fields instead of claiming they applied', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    fireEvent.change(within(editor).getByLabelText(/Parallel/i), { target: { value: '8' } });

    expect(within(editor).getByText(/Applies at the pod.s next restart only, not this reload/i)).toBeDefined();
    expect(within(editor).getAllByText(/Parallel slots/).length).toBeGreaterThan(0);
  });

  it('reports the operation status once the reload has been admitted', async () => {
    stubFetch({
      custom: (call) => {
        if (call.method === 'POST' && call.url.includes('/admin/model-residency/load')) {
          return Response.json(
            {
              outcome: 'accepted',
              operationId: 'op-2',
              model: { service: 'lm-studio', instance: 'gemma-4-e2b-it-qat', modelRef: 'gemma-4-e2b-it-qat', state: 'loading' },
            },
            { status: 202 },
          );
        }
        if (call.url.includes('/admin/model-residency/operations/op-2')) {
          return Response.json({
            id: 'op-2',
            action: 'load',
            service: 'lm-studio',
            modelRef: 'gemma-4-e2b-it-qat',
            status: 'running',
            error: null,
            startedAt: '2026-09-24T00:00:00Z',
            finishedAt: null,
          });
        }
        return undefined;
      },
    });
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    fireEvent.change(within(editor).getByLabelText(/Context length/i), { target: { value: '32768' } });
    fireEvent.click(within(editor).getByRole('button', { name: /Apply & reload/i }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Unload & reload/i }));

    expect(await screen.findByText(/Reload in progress/i)).toBeDefined();
  });
});

describe('LmStudioRuntime — a refused load renders its own numbers', () => {
  it('renders the IN_FLIGHT conflict and requires a reason before it can be forced', async () => {
    let attempt = 0;
    const calls = stubFetch({
      custom: (call) => {
        if (call.method === 'POST' && call.url.includes('/admin/model-residency/load')) {
          attempt += 1;
          if (attempt === 1) {
            return Response.json({ code: 'IN_FLIGHT', message: 'gemma-4-e2b-it-qat is serving 3 request(s)', inFlight: 3 }, { status: 409 });
          }
          return Response.json(
            {
              outcome: 'accepted',
              operationId: 'op-3',
              model: { service: 'lm-studio', instance: 'gemma-4-e2b-it-qat', modelRef: 'gemma-4-e2b-it-qat', state: 'loading' },
            },
            { status: 202 },
          );
        }
        if (call.url.includes('/admin/model-residency/operations/op-3')) {
          return Response.json({
            id: 'op-3',
            action: 'load',
            service: 'lm-studio',
            modelRef: 'gemma-4-e2b-it-qat',
            status: 'running',
            error: null,
            startedAt: '2026-09-24T00:00:00Z',
            finishedAt: null,
          });
        }
        return undefined;
      },
    });
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    fireEvent.change(within(editor).getByLabelText(/Context length/i), { target: { value: '32768' } });
    fireEvent.click(within(editor).getByRole('button', { name: /Apply & reload/i }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /Unload & reload/i }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/serving 3 request/i)).toBeDefined();
    const forceButton = within(alert).getByRole('button', { name: /Force reload/i });
    expect(forceButton).toHaveProperty('disabled', true);

    fireEvent.change(within(alert).getByLabelText(/Reason to force/i), { target: { value: 'Clinic is closing, safe to drop' } });
    expect(forceButton).toHaveProperty('disabled', false);
    fireEvent.click(forceButton);

    await waitFor(() => expect(calls.filter((call) => call.method === 'POST' && call.url.includes('/admin/model-residency/load'))).toHaveLength(2));
    const forced = calls.filter((call) => call.method === 'POST' && call.url.includes('/admin/model-residency/load'))[1];
    expect(forced?.body).toMatchObject({ force: true, reason: 'Clinic is closing, safe to drop' });
  });
});

describe('LmStudioRuntime — unload goes through the residency plane (TASK-1080 F01)', () => {
  it('offers a link to Model residency with the model preselected, never a direct unload', async () => {
    const calls = stubFetch();
    renderWithProviders(<LmStudioRuntime />);

    const link = await screen.findByRole('link', { name: /Unload gemma-4-e2b-it-qat/i });
    const href = link.getAttribute('href') ?? '';
    expect(href).toContain('/model-residency?');
    expect(href).toContain('unload=gemma-4-e2b-it-qat');
    expect(href).toContain('service=lm-studio');
    expect(screen.queryByRole('button', { name: /Unload gemma-4-e2b-it-qat/i })).toBeNull();
    expect(calls.some((call) => call.url.includes('/unload'))).toBe(false);
  });
});

describe('LmStudioRuntime — the engine is not reachable', () => {
  it('offers no load or unload control when there is nothing to call', async () => {
    stubFetch({ runtime: { engine: { reachable: false }, devices: [], loaded: [], platformDefault: {} } });
    renderWithProviders(<LmStudioRuntime />);

    expect(await screen.findByText(/did not answer/i)).toBeDefined();
    expect(screen.queryByRole('link', { name: /Unload/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Serving profile/i })).toBeNull();
  });
});

describe('LmStudioRuntime — accessibility', () => {
  it('has no axe violations on the tab', async () => {
    stubFetch();
    const { container } = renderWithProviders(<LmStudioRuntime />);
    await screen.findByText('gemma-4-e2b-it-qat');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations with the serving-profile editor open', async () => {
    stubFetch();
    renderWithProviders(<LmStudioRuntime />);
    const editor = await openEditor();

    // Scoped to the dialog rather than the whole body: while a Radix modal is
    // open the library plants its own `data-radix-focus-guard` spans and
    // aria-hides the background, both of which axe flags as `aria-hidden-focus`
    // in every Radix app. They are primitive behaviour, not markup this screen
    // authored, and the drawer's own content is what these tests exist to hold.
    expect(await axe(editor)).toHaveNoViolations();
  });
});
