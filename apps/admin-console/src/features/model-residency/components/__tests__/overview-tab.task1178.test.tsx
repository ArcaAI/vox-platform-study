/**
 * TASK-1178 lane C1 — Overview tab (AC-1 capacity, AC-2 capacity unavailable).
 * Data: the frozen C-1 / C-2 contract fixtures in tests/contracts/.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import capacityFixture from '../../../../../../../tests/contracts/model-residency-capacity.fixture.json';
import servicesFixture from '../../../../../../../tests/contracts/model-residency-services.fixture.json';
import type { CapacityResponse, ServicesResponse } from '../../api/workspace-types';
import { OverviewTab } from '../overview/overview-tab';

const CAPACITY = capacityFixture.response as CapacityResponse;
const UNAVAILABLE = capacityFixture.$unavailableExample as CapacityResponse;
const SERVICES = servicesFixture.response as ServicesResponse;

function stubFetch(capacity: CapacityResponse, services: ServicesResponse | Response = SERVICES) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/admin/model-residency/capacity')) return Response.json(capacity);
      if (url.endsWith('/admin/model-residency/services')) return services instanceof Response ? services : Response.json(services);
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function tile(label: string) {
  return within(screen.getByRole('list', { name: 'Capacity totals' })).getByRole('listitem', { name: label });
}

describe('OverviewTab — AC-1 capacity', () => {
  it('feeds the six KPI tiles from the totals and the services read', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    await screen.findByRole('heading', { name: 'Capacity by node' });
    expect(tile('GPU memory').textContent).toMatch(/72\.5\s*\/ 128 GiB/);
    expect(tile('GPU memory').textContent).toMatch(/57 % · 3 cards/);
    expect(tile('GPU busy').textContent).toMatch(/43\s*%/);
    expect(tile('CPU').textContent).toMatch(/34\s*%.*of 128 cores/);
    expect(tile('Host memory').textContent).toMatch(/188\s*\/ 512 GiB/);
    await waitFor(() => expect(tile('Instances').textContent).toMatch(/13\s*ready.*1 starting/));
    // req/s rows count ×60, req/min rows as-is; sessions and jobs are not requests.
    expect(tile('Requests').textContent).toMatch(/913\s*\/min/);
  });

  it('draws a 1 h sparkline on the tiles that have a series', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    await screen.findByRole('heading', { name: 'Capacity by node' });
    expect(tile('GPU memory').querySelector('[data-slot="sparkline"]')).not.toBeNull();
    expect(tile('CPU').querySelector('[data-slot="sparkline"]')).not.toBeNull();
  });

  it('shows each card with used / total, headroom, utilisation, temperature and free — GPU 1 over its line', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    const gpu1 = await screen.findByRole('region', { name: 'GPU 1' });
    expect(gpu1.getAttribute('data-over-headroom')).toBe('true');
    expect(within(gpu1).getByText('Over headroom by 0.9 GiB')).toBeDefined();
    expect(gpu1.textContent).toMatch(/36\.9\s*\/ 40 GiB/);
    expect(gpu1.textContent).toMatch(/Headroom line 36 GiB/);
    expect(gpu1.textContent).toMatch(/58 %/);
    expect(gpu1.textContent).toMatch(/64 °C/);
    expect(gpu1.textContent).toMatch(/3\.1 GiB free/);

    const gpu0 = screen.getByRole('region', { name: 'GPU 0' });
    expect(gpu0.getAttribute('data-over-headroom')).toBe('false');
    expect(within(gpu0).getByText('Room for 9.5 GiB')).toBeDefined();
    // The headroom marker sits at line / total.
    const marker = gpu0.querySelector<HTMLElement>('[data-slot="headroom-line"]');
    expect(marker?.style.left).toBe('90%');
  });

  it('attributes each card’s memory to the services reserving it, the rest to other workloads', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    const gpu0 = await screen.findByRole('region', { name: 'GPU 0' });
    await waitFor(() => expect(within(gpu0).getByRole('list', { name: 'Memory on GPU 0' })).toBeDefined());
    const items = within(within(gpu0).getByRole('list', { name: 'Memory on GPU 0' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/vLLM · asr.*10 GiB/),
      expect.stringMatching(/LM Studio \(lab\).*8\.8 GiB/),
      expect.stringMatching(/Other workloads.*7\.7 GiB/),
    ]);
  });

  it('shows CPU and host memory per node, GPU nodes and the CPU-only node alike', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    const hosts = await screen.findByRole('region', { name: 'CPU & host memory' });
    const cpuNode = within(hosts).getByRole('listitem', { name: 'node-cpu-01' });
    expect(cpuNode.textContent).toMatch(/41\s*%.*of 32 cores/);
    expect(cpuNode.textContent).toMatch(/40\s*\/ 128 GiB/);
    expect(within(hosts).getAllByRole('listitem')).toHaveLength(3);
  });

  it('lists what needs attention: the over-line card, the pool near its concurrency limit, the unreachable server, the stale service', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    const attention = await screen.findByRole('region', { name: /Needs attention/ });
    await waitFor(() => expect(within(attention).getAllByRole('listitem')).toHaveLength(4));
    const titles = within(attention)
      .getAllByRole('listitem')
      .map((item) => item.querySelector('[data-slot="attention-title"]')?.textContent);
    expect(titles).toEqual([
      'GPU 1 is over its headroom line',
      'vLLM · asr is near its limit',
      'Ollama (GPU-2) is unreachable',
      'NLP stopped reporting',
    ]);
  });

  it('ranks the five busiest services by request rate', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    const busiest = await screen.findByRole('table', { name: 'Busiest now' });
    const rows = within(busiest).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual([
      expect.stringContaining('vLLM · asr'),
      expect.stringContaining('Text'),
      expect.stringContaining('Guardrail'),
      expect.stringContaining('LM Studio (lab)'),
      expect.stringContaining('NLP'),
    ]);
    // C-2 amendment: load.limit is null; the pool's in-flight figure is shown instead.
    expect(rows[0]!.textContent).toMatch(/7 of 8 in flight/);
  });

  it('says when the figures were observed', async () => {
    stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    expect(await screen.findByText(/Observed \d{2}:\d{2}:\d{2}/)).toBeDefined();
  });

  it('switches the window and refetches for it', async () => {
    const urls = stubFetch(CAPACITY);
    renderWithProviders(<OverviewTab />);
    await screen.findByRole('heading', { name: 'Capacity by node' });
    expect(urls.some((url) => url.endsWith('capacity?window=1h'))).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: '6 h' }));
    await waitFor(() => expect(urls.some((url) => url.endsWith('capacity?window=6h'))).toBe(true));
  });

  it('shows skeletons while the first read is in flight', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    renderWithProviders(<OverviewTab />);
    expect(screen.getByTestId('overview-skeleton')).toBeDefined();
  });

  it('has no axe violations', async () => {
    stubFetch(CAPACITY);
    const { container } = renderWithProviders(<OverviewTab />);
    await screen.findByRole('table', { name: 'Busiest now' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('OverviewTab — AC-2 GPU figures unavailable', () => {
  it('says why, marks the GPU tiles unavailable and still renders the host figures', async () => {
    stubFetch(UNAVAILABLE);
    renderWithProviders(<OverviewTab />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/GPU figures unavailable/);
    expect(alert.textContent).toMatch(/No DCGM series in Prometheus for the last 5 minutes/);
    expect(tile('GPU memory').textContent).toMatch(/Unavailable/);
    expect(tile('GPU busy').textContent).toMatch(/Unavailable/);
    expect(tile('CPU').textContent).toMatch(/41\s*%.*of 32 cores/);
    expect(tile('Host memory').textContent).toMatch(/40\s*\/ 128 GiB/);
    expect(screen.getByRole('region', { name: 'CPU & host memory' })).toBeDefined();
    expect(screen.queryByRole('region', { name: /^GPU \d/ })).toBeNull();
  });

  it('a cluster with no GPU nodes says so instead of showing empty cards', async () => {
    stubFetch({
      ...UNAVAILABLE,
      sources: { gpu: 'available', host: 'available', reason: null },
      totals: { ...UNAVAILABLE.totals, gpuMemUsedMiB: 0, gpuMemTotalMiB: 0 },
    });
    renderWithProviders(<OverviewTab />);
    expect(await screen.findByText('No GPU nodes in this cluster')).toBeDefined();
    expect(tile('GPU memory').textContent).toMatch(/No GPU nodes/);
  });

  it('keeps the capacity figures when the services read fails', async () => {
    stubFetch(CAPACITY, Response.json({ message: 'boom' }, { status: 500 }));
    renderWithProviders(<OverviewTab />);
    expect(await screen.findByRole('region', { name: 'GPU 1' })).toBeDefined();
    expect(tile('GPU memory').textContent).toMatch(/72\.5/);
  });
});
