/**
 * TASK-1178 lane C1 — the Model residency tab shell (OD-2): five tabs, the tab in the URL,
 * the header (mode, live indicator, New vLLM instance), Workload / Operations from the C-5 seams.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import capacityFixture from '../../../../../../../tests/contracts/model-residency-capacity.fixture.json';
import servicesFixture from '../../../../../../../tests/contracts/model-residency-services.fixture.json';
import { ModelResidencyScreen } from '../model-residency-screen';
import { makeCatalogue } from './residency-test-data';

function stubFetch() {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/users/me/settings')) return Response.json([]);
      if (url.includes('/admin/model-residency/capacity')) return Response.json(capacityFixture.response);
      if (url.endsWith('/admin/model-residency/services')) return Response.json(servicesFixture.response);
      if (url.endsWith('/admin/model-residency/catalogue')) return Response.json(makeCatalogue());
      if (url.endsWith('/admin/model-residency/vllm')) return Response.json({ message: 'not here' }, { status: 404 });
      if (url.endsWith('/admin/model-residency/readiness')) return Response.json({ message: 'not here' }, { status: 404 });
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

function renderShell(searchParams = '', onUrlUpdate?: (event: { searchParams: URLSearchParams }) => void) {
  const urls = stubFetch();
  return { urls, ...renderWithProviders(<ModelResidencyScreen />, { searchParams, onUrlUpdate }) };
}

describe('Model residency shell — tabs (OD-2)', () => {
  it('opens on Overview with the five tabs in order and the counts once known', async () => {
    renderShell();
    const tabs = screen.getByRole('tablist', { name: 'Model residency sections' });
    expect(within(tabs).getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Capacity by node' })).toBeDefined();
    expect(await within(tabs).findByRole('tab', { name: 'Services 11' })).toBeDefined();
    expect(await within(tabs).findByRole('tab', { name: /^Models \d+$/ })).toBeDefined();
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.textContent?.replace(/\s*\d+$/, ''))).toEqual([
      'Overview',
      'Services',
      'Models',
      'Workload',
      'Operations',
    ]);
  });

  it('opens the tab named in the URL', async () => {
    renderShell('?tab=services');
    expect(screen.getByRole('tab', { name: /^Services/ }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('table', { name: 'Services' })).toBeDefined();
  });

  it('writes the tab to the URL so it can be linked', async () => {
    const onUrlUpdate = vi.fn();
    renderShell('', onUrlUpdate);
    const models = screen.getByRole('tab', { name: /^Models/ });
    fireEvent.mouseDown(models);
    fireEvent.click(models);
    // `NuqsTestingAdapter` (no memory) reports the write via `onUrlUpdate` and resyncs from its store on the next
    // async update, so the write is asserted here and the rendered tab by mounting with `?tab=` (test above).
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    expect(onUrlUpdate.mock.calls.at(-1)![0].searchParams.get('tab')).toBe('models');
  });

  it('renders the Models catalogue under ?tab=models', async () => {
    renderShell('?tab=models');
    expect(await screen.findByRole('table', { name: 'Models' })).toBeDefined();
  });

  it('falls back to Overview for an unknown tab', () => {
    renderShell('?tab=nope');
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  });

  it('Workload and Operations render the C3 seams', () => {
    const { container } = renderShell('?tab=workload');
    expect(container.querySelector('[data-slot="workload-tab"]')).not.toBeNull();
    cleanup();
    const second = renderShell('?tab=operations');
    expect(second.container.querySelector('[data-slot="operations-tab"]')).not.toBeNull();
  });
});

describe('Model residency shell — header', () => {
  it('shows the title, meta line, shadow-mode badge and live indicator', async () => {
    renderShell();
    expect(screen.getByRole('heading', { level: 1, name: 'Model residency' })).toBeDefined();
    expect(screen.getByText('Compute, models and workload for every HOPE inference service')).toBeDefined();
    expect(await screen.findByText('Shadow mode — recommends, never acts')).toBeDefined();
    expect(screen.getByTestId('residency-live').textContent).toMatch(/Live · refreshes every 10 s/);
  });

  it('New vLLM instance opens the C2 sheet', async () => {
    const { container } = renderShell();
    expect(container.ownerDocument.querySelector('[data-slot="new-instance-sheet"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New vLLM instance' }));
    expect(container.ownerDocument.querySelector('[data-slot="new-instance-sheet"]')).not.toBeNull();
  });
});
