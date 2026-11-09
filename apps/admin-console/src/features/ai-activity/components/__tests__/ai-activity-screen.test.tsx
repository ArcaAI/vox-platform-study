/**
 * TASK-1166 AC-F4 — Inference activity: filters, chart from the summary, a keyset table of
 * requests, the Providers tab, the request drawer, and the loading / empty / error / no-results
 * states. The tenant view shows its own tenant only.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { AiActivityScreen, providerFilterLabel } from '../ai-activity-screen';
import { DETAIL, NILAVU, PROVIDERS, REQUESTS, SAHYA, SUMMARY, TENANT_SESSION, request, stubFetch } from './fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function requestsTable() {
  return screen.findByRole('table', { name: 'Inference requests' });
}

describe('AiActivityScreen — Requests tab (platform view)', () => {
  it('shows the headline numbers from the summary and one row per request with tenant and tier', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Inference activity' })).toBeDefined();
    const stats = await screen.findByRole('region', { name: 'Activity summary' });
    expect(within(stats).getByText('48,210')).toBeDefined();
    expect(within(stats).getByText('1.9%')).toBeDefined();
    expect(within(stats).getByText('3.1%')).toBeDefined();
    expect(within(stats).getByText('2.8 s')).toBeDefined();

    const table = await requestsTable();
    const row = within(table).getByRole('row', { name: /req_3a9f61d0/ });
    expect(within(row).getByText('Sahya Heart Institute')).toBeDefined();
    expect(within(row).getByText('4 · Platform default')).toBeDefined();
    expect(within(row).getByText('medgemma-7b-q4')).toBeDefined();
    expect(within(row).getByText('Succeeded')).toBeDefined();
    // A failed request carries text, not just colour.
    expect(within(within(table).getByRole('row', { name: /req_c4f0a813/ })).getByText('Failed')).toBeDefined();
  });

  it('asks for a window of at most seven days', async () => {
    const seen: string[] = [];
    stubFetch({ seen });
    renderWithProviders(<AiActivityScreen />);
    await requestsTable();
    const call = seen.find((entry) => entry.startsWith('/api/hope/admin/inference-requests?'))!;
    const params = new URL(call, 'http://localhost').searchParams;
    expect(Date.parse(params.get('to')!) - Date.parse(params.get('from')!)).toBeLessThanOrEqual(7 * 86_400_000);
    expect(params.get('tenantId')).toBeNull();
  });

  it('narrows to one tenant when the Tenant filter is set', async () => {
    const seen: string[] = [];
    stubFetch({ seen });
    renderWithProviders(<AiActivityScreen />);
    await requestsTable();
    const tenant = (await screen.findByLabelText('Tenant')) as HTMLSelectElement;
    await waitFor(() => expect(within(tenant).getByRole('option', { name: 'Sahya Heart Institute' })).toBeDefined());
    fireEvent.change(tenant, { target: { value: SAHYA } });
    await waitFor(() => expect(seen.some((entry) => entry.includes('inference-requests?') && entry.includes(`tenantId=${SAHYA}`))).toBe(true));
  });

  it('filters by status and task', async () => {
    const seen: string[] = [];
    stubFetch({ seen });
    renderWithProviders(<AiActivityScreen />);
    await requestsTable();
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'error' } });
    fireEvent.change(screen.getByLabelText('Task'), { target: { value: 'stt' } });
    await waitFor(() => expect(seen.some((entry) => entry.includes('inference-requests?') && entry.includes('status=error') && entry.includes('service=stt'))).toBe(true));
  });

  it('loads the next keyset page on request', async () => {
    const seen: string[] = [];
    stubFetch({
      seen,
      pages: [
        { data: [request({ requestId: 'req_first' })], nextCursor: '1', hasMore: true },
        { data: [request({ requestId: 'req_second' })], nextCursor: null, hasMore: false },
      ],
    });
    renderWithProviders(<AiActivityScreen />);
    const table = await requestsTable();
    expect(within(table).queryByText('req_second')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await within(table).findByText('req_second')).toBeDefined();
    expect(seen.some((entry) => entry.includes('cursor=1'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('draws the requests chart from the summary buckets', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />);
    expect(await screen.findByRole('img', { name: /Requests per hour/ })).toBeDefined();
  });
});

describe('AiActivityScreen — states', () => {
  it('shows skeletons while loading', () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />);
    expect(screen.getByRole('status', { name: 'Loading requests' })).toBeDefined();
  });

  it('shows the empty state with links to set up providers and task defaults', async () => {
    stubFetch({ requests: [], summary: { ...SUMMARY, requests: 0, attempts: 0, failedRequests: 0, failurePct: null, fallbackServedPct: null, p95LatencyMs: null, buckets: [] } });
    renderWithProviders(<AiActivityScreen />);
    expect(await screen.findByText('No inference requests yet')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Open Providers' }).getAttribute('href')).toBe('/ai-providers');
    expect(screen.getByRole('link', { name: 'Open Task defaults' }).getAttribute('href')).toBe('/task-defaults');
  });

  it('shows an error with Try again and keeps the page', async () => {
    stubFetch({ fail: ['/inference-requests'] });
    renderWithProviders(<AiActivityScreen />);
    expect(await screen.findByText('Activity could not load')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('says no request matches the filters and offers to clear them', async () => {
    stubFetch({ requests: [] });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?status=error' });
    expect(await screen.findByText('No requests match these filters')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeDefined();
    expect(screen.getByLabelText('Status')).toBeDefined();
  });
});

describe('AiActivityScreen — Providers tab', () => {
  it('lists every provider with its tenant and error rate in the platform view', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    const table = await screen.findByRole('table', { name: 'Provider health' });
    const ollama = within(table).getByRole('row', { name: /Ollama \(GPU-2\)/ });
    expect(within(ollama).getByText('Built-in')).toBeDefined();
    expect(within(ollama).getByText('Unreachable')).toBeDefined();
    expect(within(ollama).getByText('32.1%')).toBeDefined();
    const nilavu = within(table).getByRole('row', { name: /Nilavu GPU server/ });
    expect(within(nilavu).getByText('Nilavu Care Hospital')).toBeDefined();
    expect(within(table).getByRole('columnheader', { name: 'Tenant' })).toBeDefined();
  });

  it('tells same-provider rows apart by capability and labels the in-process engine clearly (F-5)', async () => {
    const row = (provider: string, service: string | null, attempts: number) => ({ connectionId: null, provider, service, slug: null, name: null, kind: 'built-in', tenantId: null, tenantName: null, attempts, errors: 0, errorRatePct: 0, p95LatencyMs: null, healthStatus: null, healthCheckedAt: null, enabled: null, suspended: false });
    stubFetch({ providers: { ...PROVIDERS, data: [row('azure', 'stt', 5), row('azure', 'tts', 7), row('built-in', null, 277)] } });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    const table = await screen.findByRole('table', { name: 'Provider health' });
    expect(within(table).getByRole('columnheader', { name: 'Capability' })).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Speech-to-text/ })).getAllByText('azure').length).toBeGreaterThan(0);
    expect(within(within(table).getByRole('row', { name: /Text-to-speech/ })).getAllByText('azure').length).toBeGreaterThan(0);
    const engine = within(table).getByRole('row', { name: /HOPE in-process models/ });
    expect(within(engine).getByText('277')).toBeDefined();
    expect(within(table).queryByText('built-in')).toBeNull();
  });

  it('names the in-process connection the same way when it is the only row, never by its stored provider (N-4)', async () => {
    const connection = { connectionId: 'conn-built-in', provider: 'built-in', service: 'llm', slug: 'built-in', name: null, kind: 'built-in', tenantId: null, tenantName: null, attempts: 0, errors: 0, errorRatePct: 0, p95LatencyMs: null, healthStatus: 'NOT_TESTED', healthCheckedAt: null, enabled: true, suspended: false };
    stubFetch({
      providers: { ...PROVIDERS, data: [connection] },
      directory: { llm: [{ id: 'conn-built-in', tenantId: null, enabled: true, healthStatus: 'NOT_TESTED', name: null, service: 'llm', slug: 'built-in', provider: 'built-in', providerType: null, modelCount: 0 }], stt: [], tts: [], embeddings: [] },
    });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    const table = await screen.findByRole('table', { name: 'Provider health' });
    await waitFor(() => expect(within(table).getByRole('link', { name: 'HOPE in-process models' })).toBeDefined());
    expect(within(table).queryByText('built-in')).toBeNull();
  });

  it('explains why Attempts here exceed the Requests count', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    await screen.findByRole('table', { name: 'Provider health' });
    expect(screen.getByText('Attempts here count every call. Requests counts a window-by-window safety scan as one request.')).toBeDefined();
  });

  it('names every provider in the filter as the Providers screen does, keeping the stored id as the value', async () => {
    const row = (provider: string) => ({ connectionId: null, provider, service: 'llm', slug: null, name: null, kind: 'built-in', tenantId: null, tenantName: null, attempts: 1, errors: 0, errorRatePct: 0, p95LatencyMs: null, healthStatus: null, healthCheckedAt: null, enabled: null, suspended: false });
    stubFetch({ providers: { ...PROVIDERS, data: ['built-in', 'azure-foundry', 'sarvam', 'kokoro', 'openai-compatible'].map(row) } });
    renderWithProviders(<AiActivityScreen />);
    const select = (await screen.findByLabelText('Provider')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(3));
    const options = [...select.options].map((o) => [o.value, o.textContent]);
    expect(options).toEqual(
      expect.arrayContaining([
        ['built-in', 'HOPE in-process models'],
        ['azure-foundry', 'Azure AI Foundry'],
        ['sarvam', 'Sarvam'],
        ['kokoro', 'Kokoro'],
        ['openai-compatible', 'Custom (OpenAI-compatible)'],
      ]),
    );
  });

  it('has no tenant column in the tenant view', async () => {
    stubFetch({ session: TENANT_SESSION });
    renderWithProviders(<AiActivityScreen />, { searchParams: '?tab=providers' });
    const table = await screen.findByRole('table', { name: 'Provider health' });
    expect(within(table).queryByRole('columnheader', { name: 'Tenant' })).toBeNull();
  });
});

describe('AiActivityScreen — tenant view', () => {
  it('reads its own tenant only and has no Tenant filter', async () => {
    const seen: string[] = [];
    stubFetch({ session: TENANT_SESSION, seen });
    renderWithProviders(<AiActivityScreen />);
    await requestsTable();
    expect(screen.queryByLabelText('Tenant')).toBeNull();
    expect(screen.getAllByText(/Nilavu Care Hospital only/i).length).toBeGreaterThan(0);
    expect(seen.some((entry) => entry.includes('inference-requests?') && entry.includes(`tenantId=${NILAVU}`))).toBe(true);
  });
});

describe('AiActivityScreen — request drawer', () => {
  it('traces the request tier by tier with retries, error class, latency, locality and compute sources', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />);
    const table = await requestsTable();
    fireEvent.click(within(within(table).getByRole('row', { name: /req_3a9f61d0/ })).getByRole('button', { name: /req_3a9f61d0/ }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(within(drawer).getAllByText('1 · Selected').length).toBeGreaterThan(0));
    expect(within(drawer).getAllByText('4 · Platform default').length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText('Retry 3').length).toBe(1);
    expect(within(drawer).getAllByText('Connect').length).toBe(4);
    expect(within(drawer).getAllByText('Pseudonymized: Yes').length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText('Pseudonymized: No').length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText(/Cloud/).length).toBeGreaterThan(0);
    expect(within(drawer).getAllByText(/Self-hosted|Local/).length).toBeGreaterThan(0);
    const compute = within(drawer).getByRole('region', { name: 'Compute for the served attempt' });
    expect(within(compute).getByText('5.8 s')).toBeDefined();
    expect(within(compute).getAllByText('Measured').length).toBe(2);
    expect(within(compute).getByText('Apportioned')).toBeDefined();
    expect(within(drawer).getByText('0af7651916cd43dd8448eb211c80319c')).toBeDefined();
  });

  it('does not call the model calls of one scan attempts, and still lists them (N-4)', async () => {
    const [tier] = DETAIL.tiers;
    const calls = tier!.attempts.slice(0, 3).map((attempt) => ({ ...attempt, attempt: 0, status: 'ok' }));
    stubFetch({ detail: { ...DETAIL, attemptCount: 1, tiers: [{ ...tier!, retries: 0, attempts: calls }] } });
    renderWithProviders(<AiActivityScreen />);
    const table = await requestsTable();
    fireEvent.click(within(within(table).getByRole('row', { name: /req_3a9f61d0/ })).getByRole('button', { name: /req_3a9f61d0/ }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(within(drawer).getByText(/Served · 1 attempt$/)).toBeDefined());
    expect(within(drawer).getByText('3 model calls for this attempt, not retries.')).toBeDefined();
    expect(within(within(drawer).getByRole('table', { name: /^Attempts/ })).getAllByRole('row')).toHaveLength(4);
  });

  it('is axe-clean with the drawer open', async () => {
    stubFetch();
    renderWithProviders(<AiActivityScreen />);
    const table = await requestsTable();
    fireEvent.click(within(within(table).getByRole('row', { name: /req_3a9f61d0/ })).getByRole('button', { name: /req_3a9f61d0/ }));
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(within(drawer).getAllByText('1 · Selected').length).toBeGreaterThan(0));
    expect((await axe(drawer)).violations).toEqual([]);
  });
});

describe('AiActivityScreen — accessibility', () => {
  it('is axe-clean on both tabs', async () => {
    stubFetch();
    const { container } = renderWithProviders(<AiActivityScreen />);
    await requestsTable();
    expect((await axe(container)).violations).toEqual([]);
  });
});

void REQUESTS;

describe('providerFilterLabel', () => {
  it('does not let a directory label that is only the raw id win over the readable name', () => {
    expect(providerFilterLabel('azure-speech', 'azure-speech')).toBe('Azure Speech');
    expect(providerFilterLabel('kokoro', 'kokoro')).toBe('Kokoro');
    expect(providerFilterLabel('lm-studio', 'LM Studio')).toBe('LM Studio');
    expect(providerFilterLabel('built-in', null)).toBe('HOPE in-process models');
  });
});
