/**
 * TASK-1178 wave 2, lane CU (F-5 + C-2 amendment) — the console follow-ups:
 *  - Pause on the live indicator stops every residency poll; Resume starts them again.
 *  - The Operations tab counts placement requests in flight.
 *  - The service sheet's Activity tab lists that service's latest operations.
 *  - "Place instance here" on a GPU card with room opens New vLLM instance on that card.
 *  - vLLM concurrency (`concurrency: { inflight, limit }`) on Services, the sheet and Overview.
 * Data: the frozen C-1 / C-2 fixtures in tests/contracts/.
 */

import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import capacityFixture from '../../../../../../../tests/contracts/model-residency-capacity.fixture.json';
import servicesFixture from '../../../../../../../tests/contracts/model-residency-services.fixture.json';
import type { ResidencyHistoryEntry, VllmPlacementView } from '../../api/types';
import type { CapacityResponse, ServicesResponse } from '../../api/workspace-types';
import { ModelResidencyScreen } from '../model-residency-screen';
import { NewInstanceSheet } from '../new-instance/new-instance-sheet';
import { OverviewTab } from '../overview/overview-tab';
import { ServicesTab } from '../services/services-tab';
import { makeCatalogue } from './residency-test-data';
import { PLACEMENT_VIEW, readRoutes, stubFetch as stubC2Fetch } from './task1178-c2-test-data';
import { makePlacementRequest } from './vllm-test-data';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const CAPACITY = capacityFixture.response as CapacityResponse;
const SERVICES = servicesFixture.response as ServicesResponse;

function entry(overrides: Partial<ResidencyHistoryEntry> & Pick<ResidencyHistoryEntry, 'id' | 'action'>): ResidencyHistoryEntry {
  return {
    at: '2026-11-03T08:55:00Z',
    actor: { kind: 'user', id: 'u-1', displayName: 'Ana Admin' },
    service: null,
    modelKey: null,
    device: null,
    reason: null,
    outcome: 'succeeded',
    detail: null,
    durationMs: null,
    operationId: null,
    ...overrides,
  } as ResidencyHistoryEntry;
}

const HISTORY: ResidencyHistoryEntry[] = [
  entry({ id: 'h1', action: 'model-residency.vllm.placement.apply', service: 'vllm', device: 'asr', reason: 'Second replica for the morning peak', outcome: 'applied' }),
  entry({ id: 'h2', action: 'model-residency.load.succeeded', service: 'lm-studio', modelKey: 'medgemma-7b-q4' }),
  entry({ id: 'h3', action: 'model-residency.vllm.pool.upsert', service: 'vllm', device: 'chat', reason: 'New chat pool', outcome: 'applied' }),
  entry({ id: 'h4', action: 'model-residency.autoscale.update', service: 'vllm', device: 'asr', reason: 'Tighter p95 target', outcome: 'applied' }),
  entry({ id: 'h5', action: 'model-residency.unload.succeeded', service: 'tts', modelKey: 'kokoro-82m', outcome: 'unloaded' }),
];

interface ShellOptions {
  placement?: VllmPlacementView | Response;
  history?: ResidencyHistoryEntry[] | 'pending';
}

function stubShellFetch({ placement = Response.json({ message: 'not here' }, { status: 404 }), history = HISTORY }: ShellOptions = {}) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      const path = url.replace(/\?.*$/, '');
      if (url.includes('/users/me/settings')) return Response.json([]);
      if (url.includes('/admin/model-residency/capacity')) return Response.json(CAPACITY);
      if (path.endsWith('/admin/model-residency/services')) return Response.json(SERVICES);
      if (path.endsWith('/admin/model-residency/catalogue')) return Response.json(makeCatalogue());
      if (path.endsWith('/admin/model-residency/vllm/placement')) return placement instanceof Response ? placement.clone() : Response.json(placement);
      if (path.endsWith('/admin/model-residency/history')) {
        if (history === 'pending') return new Promise<Response>(() => undefined);
        // The server applies `service` / `device` (TASK-1178 w3), so the stub does too.
        const params = new URL(url, 'http://x').searchParams;
        const service = params.get('service');
        const device = params.get('device');
        const data = history.filter((h) => (!service || h.service === service) && (!device || h.device === device));
        return Response.json({ data, nextCursor: null, hasMore: false, limit: 25 });
      }
      if (path.endsWith('/admin/model-residency/vllm')) return Response.json({ message: 'not here' }, { status: 404 });
      if (path.endsWith('/admin/model-residency/readiness')) return Response.json({ message: 'not here' }, { status: 404 });
      if (path.endsWith('/admin/ai-models')) return Response.json([]);
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const count = (urls: string[], suffix: string) => urls.filter((url) => url.replace(/\?.*$/, '').endsWith(suffix)).length;

describe('Pause on the live indicator (F-5)', () => {
  it('pauses every residency poll and says so; Resume starts them again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const urls = stubShellFetch();
    renderWithProviders(<ModelResidencyScreen />);
    await screen.findByRole('heading', { name: 'Capacity by node' });
    await waitFor(() => expect(count(urls, '/admin/model-residency/services')).toBeGreaterThan(0));

    const pause = screen.getByRole('button', { name: 'Pause live refresh' });
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('residency-live').textContent).toMatch(/Live · refreshes every 10 s/);

    // Polling runs while live.
    const liveBefore = count(urls, '/admin/model-residency/catalogue');
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    await waitFor(() => expect(count(urls, '/admin/model-residency/catalogue')).toBeGreaterThan(liveBefore));

    fireEvent.click(pause);
    expect(screen.getByRole('button', { name: 'Pause live refresh' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('residency-live').textContent).toBe('Paused');

    const pausedAt = {
      catalogue: count(urls, '/admin/model-residency/catalogue'),
      services: count(urls, '/admin/model-residency/services'),
      capacity: urls.filter((url) => url.includes('/admin/model-residency/capacity')).length,
    };
    await act(() => vi.advanceTimersByTimeAsync(35_000));
    expect(count(urls, '/admin/model-residency/catalogue')).toBe(pausedAt.catalogue);
    expect(count(urls, '/admin/model-residency/services')).toBe(pausedAt.services);
    expect(urls.filter((url) => url.includes('/admin/model-residency/capacity')).length).toBe(pausedAt.capacity);

    fireEvent.click(screen.getByRole('button', { name: 'Pause live refresh' }));
    expect(screen.getByTestId('residency-live').textContent).toMatch(/Live · refreshes every 10 s/);
    await act(() => vi.advanceTimersByTimeAsync(10_500));
    await waitFor(() => expect(count(urls, '/admin/model-residency/catalogue')).toBeGreaterThan(pausedAt.catalogue));
  });
});

describe('Operations count on the tab strip (F-5)', () => {
  it('counts a placement request in flight', async () => {
    stubShellFetch({ placement: { ...PLACEMENT_VIEW, request: makePlacementRequest({ status: 'merged' }) } });
    renderWithProviders(<ModelResidencyScreen />);
    const tabs = screen.getByRole('tablist', { name: 'Model residency sections' });
    expect(await within(tabs).findByRole('tab', { name: 'Operations 1' })).toBeDefined();
  });

  it('shows no count when nothing is in flight', async () => {
    const urls = stubShellFetch({ placement: { ...PLACEMENT_VIEW, request: makePlacementRequest({ status: 'running' }) } });
    renderWithProviders(<ModelResidencyScreen />);
    await waitFor(() => expect(count(urls, '/admin/model-residency/vllm/placement')).toBeGreaterThan(0));
    await screen.findByRole('heading', { name: 'Capacity by node' });
    expect(screen.getByRole('tab', { name: 'Operations' })).toBeDefined();
  });
});

async function openActivity(sheetKey: string, history: ShellOptions['history'] = HISTORY) {
  const urls = stubShellFetch({ history });
  const onUrlUpdate = vi.fn();
  renderWithProviders(<ServicesTab />, { searchParams: `?sheet=${sheetKey}`, onUrlUpdate });
  const name = SERVICES.data.find((row) => row.key === sheetKey)!.name;
  const sheet = await screen.findByRole('dialog', { name });
  const tab = within(sheet).getByRole('tab', { name: 'Activity' });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
  return { sheet, onUrlUpdate, urls };
}

describe('Service sheet Activity (F-5)', () => {
  it('lists the vLLM pool’s own operations only (service vllm, device = pool)', async () => {
    const { sheet } = await openActivity('vllm:asr');
    const list = await within(sheet).findByRole('list', { name: 'Recent operations on vLLM · asr' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/Placement change.*Second replica for the morning peak/),
      expect.stringMatching(/Autoscale policy.*Tighter p95 target/),
    ]);
  });

  it('asks the server for the pool’s entries (service=vllm, device=asr) rather than filtering a feed page', async () => {
    const { sheet, urls } = await openActivity('vllm:asr');
    await within(sheet).findByRole('list', { name: 'Recent operations on vLLM · asr' });
    const read = urls.find((url) => url.includes('/admin/model-residency/history'));
    const params = new URL(read!, 'http://x').searchParams;
    expect([params.get('service'), params.get('device'), params.get('limit')]).toEqual(['vllm', 'asr', '10']);
  });

  it('a service with no residency entries reads nothing and says so', async () => {
    const { sheet, urls } = await openActivity('harness');
    expect(await within(sheet).findByText('No recent operations on Harness.')).toBeDefined();
    expect(urls.some((url) => url.includes('/admin/model-residency/history'))).toBe(false);
  });

  it('maps an LM Studio row to the residency service name', async () => {
    const { sheet } = await openActivity('lmstudio:lab');
    const list = await within(sheet).findByRole('list', { name: 'Recent operations on LM Studio (lab)' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([expect.stringMatching(/medgemma-7b-q4/)]);
  });

  it('says when a service has no recent operations, and keeps the Operations link', async () => {
    const { sheet, onUrlUpdate } = await openActivity('harness');
    expect(await within(sheet).findByText('No recent operations on Harness.')).toBeDefined();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Open Operations' }));
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    expect(onUrlUpdate.mock.calls.at(-1)![0].searchParams.get('tab')).toBe('operations');
  });

  it('shows a skeleton while the history loads', async () => {
    const { sheet } = await openActivity('vllm:asr', 'pending');
    expect(sheet.querySelector('[data-slot="service-activity-skeleton"]')).not.toBeNull();
  });
});

describe('Place instance here (F-5)', () => {
  function stubOverview() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/admin/model-residency/capacity')) return Response.json(CAPACITY);
        if (url.endsWith('/admin/model-residency/services')) return Response.json(SERVICES);
        throw new Error(`Unhandled fetch: ${url}`);
      }),
    );
  }

  it('offers it on cards with room, not on the card over its line', async () => {
    stubOverview();
    const onPlace = vi.fn();
    renderWithProviders(<OverviewTab onPlaceInstance={onPlace} />);
    const gpu0 = await screen.findByRole('region', { name: 'GPU 0' });
    fireEvent.click(within(gpu0).getByRole('button', { name: 'Place instance here on GPU 0' }));
    expect(onPlace).toHaveBeenCalledWith(0);
    expect(within(screen.getByRole('region', { name: 'GPU 1' })).queryByRole('button', { name: /Place instance/ })).toBeNull();
  });

  it('the over-headroom alert points to the card with the most room', async () => {
    stubOverview();
    const onPlace = vi.fn();
    renderWithProviders(<OverviewTab onPlaceInstance={onPlace} />);
    const attention = await screen.findByRole('region', { name: /Needs attention/ });
    const over = within(attention).getAllByRole('listitem')[0]!;
    expect(over.textContent).toMatch(/GPU 1 is over its headroom line/);
    fireEvent.click(within(over).getByRole('button', { name: 'Place instance on GPU 2' }));
    expect(onPlace).toHaveBeenCalledWith(2);
  });

  it('opens New vLLM instance from the Overview', async () => {
    stubShellFetch();
    renderWithProviders(<ModelResidencyScreen />);
    const gpu0 = await screen.findByRole('region', { name: 'GPU 0' });
    fireEvent.click(within(gpu0).getByRole('button', { name: 'Place instance here on GPU 0' }));
    expect(await screen.findByRole('dialog', { name: 'New vLLM instance' })).toBeDefined();
  });

  it('the wizard’s Placement step starts on that card', async () => {
    stubC2Fetch(readRoutes);
    renderWithProviders(<NewInstanceSheet open onOpenChange={() => undefined} initialCard={1} />);
    const sheet = screen.getByRole('dialog', { name: 'New vLLM instance' });
    fireEvent.click(await within(sheet).findByRole('radio', { name: /qwen3-8b/ }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));
    fireEvent.click(within(sheet).getByRole('radio', { name: /New pool/ }));
    fireEvent.change(within(sheet).getByLabelText('Pool name'), { target: { value: 'chat' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Continue' }));
    // Without a card the best fit (GPU 2) is pre-selected; the card the admin came from wins.
    const gpu1 = await within(sheet).findByRole('radio', { name: /GPU 1/ });
    expect(gpu1.getAttribute('aria-checked')).toBe('true');
    expect(within(sheet).getByRole('radio', { name: /GPU 2/ }).getAttribute('aria-checked')).toBe('false');
  });
});

describe('vLLM concurrency (C-2 amendment)', () => {
  function stubServices() {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/admin/model-residency/services')) return Response.json(SERVICES);
        throw new Error(`Unhandled fetch: ${url}`);
      }),
    );
  }

  it('the Services load cell shows requests in flight against the limit, with a bar', async () => {
    stubServices();
    renderWithProviders(<ServicesTab />);
    const table = await screen.findByRole('table', { name: 'Services' });
    const asr = within(table).getByRole('row', { name: /^vLLM · asr/ });
    const load = within(asr).getAllByRole('cell')[4]!;
    expect(load.textContent).toMatch(/10\.6 req\/s/);
    expect(load.textContent).toMatch(/7 of 8 in flight/);
    expect(within(load).getByRole('progressbar', { name: 'In flight on vLLM · asr' })).toBeDefined();
    // Rows with no concurrency series show no bar.
    const lab = within(table).getByRole('row', { name: /^LM Studio \(lab\)/ });
    expect(within(lab).queryByRole('progressbar')).toBeNull();
  });

  it('a running pool with no engine loaded says so instead of "0 of 0", with no bar (TASK-1178 w3)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        const data = SERVICES.data.map((row) => (row.key === 'vllm:asr' ? { ...row, load: null, concurrency: { inflight: 0, limit: 0 } } : row));
        if (url.endsWith('/admin/model-residency/services')) return Response.json({ ...SERVICES, data });
        throw new Error(`Unhandled fetch: ${url}`);
      }),
    );
    renderWithProviders(<ServicesTab />);
    const table = await screen.findByRole('table', { name: 'Services' });
    const load = within(within(table).getByRole('row', { name: /^vLLM · asr/ })).getAllByRole('cell')[4]!;
    expect(load.textContent).toMatch(/No engine loaded/);
    expect(load.textContent).not.toMatch(/0 of 0/);
    expect(within(load).queryByRole('progressbar')).toBeNull();
  });

  it('the sheet’s Load now names the in-flight figure', async () => {
    stubServices();
    renderWithProviders(<ServicesTab />, { searchParams: '?sheet=vllm:asr' });
    const sheet = await screen.findByRole('dialog', { name: 'vLLM · asr' });
    const figure = within(sheet).getByText('Load now').parentElement!;
    expect(figure.textContent).toMatch(/10\.6 req\/s · 7 of 8 in flight \(88 %\)/);
  });

  it('a pool at 85 % of its limit or more needs attention; below it does not', async () => {
    const below: ServicesResponse = {
      ...SERVICES,
      data: SERVICES.data.map((row) => (row.key === 'vllm:asr' ? { ...row, concurrency: { inflight: 6, limit: 8 } } : row)),
    };
    for (const [services, expected] of [
      [SERVICES, true],
      [below, false],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url.includes('/admin/model-residency/capacity')) return Response.json(CAPACITY);
          if (url.endsWith('/admin/model-residency/services')) return Response.json(services);
          throw new Error(`Unhandled fetch: ${url}`);
        }),
      );
      renderWithProviders(<OverviewTab />);
      const attention = await screen.findByRole('region', { name: /Needs attention/ });
      await waitFor(() => expect(within(attention).getByText(/Ollama \(GPU-2\) is unreachable/)).toBeDefined());
      expect(within(attention).queryByText('vLLM · asr is near its limit') !== null).toBe(expected);
      if (expected) expect(attention.textContent).toMatch(/7 of 8 requests in flight \(88 %\) · scale up recommended/);
      cleanup();
    }
  });

  it('Busiest now shows the in-flight figure under the pool', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/admin/model-residency/capacity')) return Response.json(CAPACITY);
        if (url.endsWith('/admin/model-residency/services')) return Response.json(SERVICES);
        throw new Error(`Unhandled fetch: ${url}`);
      }),
    );
    renderWithProviders(<OverviewTab />);
    const busiest = await screen.findByRole('table', { name: 'Busiest now' });
    const first = within(busiest).getAllByRole('row')[1]!;
    expect(first.textContent).toMatch(/vLLM · asr.*7 of 8 in flight/);
  });
});
