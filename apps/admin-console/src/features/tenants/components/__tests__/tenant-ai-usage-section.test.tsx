/**
 * TASK-1166 — the "AI usage" section of the tenant Usage tab: the tenant's endpoints, requests,
 * failure rate, and a link to Inference activity filtered to that tenant.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { TenantAiUsageSection } from '../tenant-ai-usage-section';

const TENANT = 'tnt-nilavu';

const SUMMARY = {
  from: '2026-11-07T09:00:00.000Z',
  to: '2026-11-08T09:00:00.000Z',
  bucketSeconds: 3600,
  requests: 6410,
  attempts: 6802,
  failedRequests: 34,
  failurePct: 0.5,
  fallbackServedPct: 0.9,
  p95LatencyMs: 2300,
  buckets: [],
};

const ATTEMPTS = {
  from: SUMMARY.from,
  to: SUMMARY.to,
  truncated: false,
  data: [
    { connectionId: 'c1', provider: 'openai-compatible', service: 'llm', slug: 'nilavu-gpu', name: 'Nilavu GPU server', kind: 'tenant', tenantId: TENANT, tenantName: 'Nilavu Care Hospital', attempts: 4812, errors: 25, errorRatePct: 0.5, p95LatencyMs: 2400 },
    { connectionId: 'c2', provider: 'azure', service: 'llm', slug: 'nilavu-azure', name: 'Nilavu Azure', kind: 'tenant', tenantId: TENANT, tenantName: 'Nilavu Care Hospital', attempts: 1120, errors: 3, errorRatePct: 0.3, p95LatencyMs: 2000 },
    { connectionId: 'c9', provider: 'llama-cpp', service: 'llm', slug: 'llama-cpp', name: 'HOPE llama.cpp', kind: 'built-in', tenantId: '0', tenantName: null, attempts: 670, errors: 6, errorRatePct: 0.9, p95LatencyMs: 3100 },
  ],
};

const CONNECTIONS: Record<string, unknown[]> = {
  llm: [
    { id: 'c1', tenantId: TENANT, service: 'llm', slug: 'nilavu-gpu', provider: 'openai-compatible', providerType: 'custom', name: 'Nilavu GPU server', enabled: true, healthStatus: 'HEALTHY' },
    { id: 'c2', tenantId: TENANT, service: 'llm', slug: 'nilavu-azure', provider: 'azure', providerType: null, name: 'Nilavu Azure', enabled: true, healthStatus: 'DEGRADED' },
    { id: 'c9', tenantId: '0', service: 'llm', slug: 'llama-cpp', provider: 'llama-cpp', name: 'HOPE llama.cpp', enabled: true, managedBy: 'platform', healthStatus: 'HEALTHY' },
  ],
  stt: [],
  tts: [],
  embeddings: [],
};

interface Stub {
  summary?: unknown;
  attempts?: unknown;
  connections?: Record<string, unknown[]>;
  fail?: string[];
  seen?: string[];
}

function stubFetch({ summary = SUMMARY, attempts = ATTEMPTS, connections = CONNECTIONS, fail = [], seen }: Stub = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost');
      seen?.push(url.pathname + url.search);
      if (fail.some((fragment) => url.pathname.includes(fragment))) return Response.json({ message: 'Down' }, { status: 503 });
      if (url.pathname === '/api/hope/admin/inference-activity/summary') return Response.json(summary);
      if (url.pathname === '/api/hope/admin/inference-activity/providers') return Response.json(attempts);
      if (url.pathname.startsWith('/api/hope/admin/providers/')) return Response.json(connections[url.pathname.split('/').pop()!] ?? []);
      throw new Error(`Unhandled fetch: ${url.pathname}`);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TenantAiUsageSection', () => {
  it("shows the tenant's requests, failure rate and fallback share for the last 24 hours", async () => {
    const seen: string[] = [];
    stubFetch({ seen });
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    const section = await screen.findByRole('region', { name: 'AI usage' });
    expect(await within(section).findByText('6,410')).toBeDefined();
    expect(within(section).getAllByText('0.5%').length).toBeGreaterThan(0);
    expect(within(section).getByText('0.9%')).toBeDefined();
    expect(within(section).getByText('2.3 s')).toBeDefined();
    expect(seen.some((entry) => entry.includes('inference-activity/summary') && entry.includes(`tenantId=${TENANT}`))).toBe(true);
  });

  it("lists only the tenant's own endpoints, with status, attempts and failures", async () => {
    stubFetch();
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    const table = await screen.findByRole('table', { name: 'Tenant providers' });
    const gpu = within(table).getByRole('row', { name: /Nilavu GPU server/ });
    expect(within(gpu).getByText('Healthy')).toBeDefined();
    expect(within(gpu).getByText('4,812')).toBeDefined();
    expect(within(gpu).getByText('Self-hosted')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Nilavu Azure/ })).getByText('Degraded')).toBeDefined();
    expect(within(table).queryByText('HOPE llama.cpp')).toBeNull();
  });

  it('links to Inference activity filtered to the tenant and to Providers', async () => {
    stubFetch();
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    const link = await screen.findByRole('link', { name: 'View in Inference activity' });
    expect(link.getAttribute('href')).toBe(`/ai-activity?tenant=${TENANT}`);
    expect((await screen.findByRole('link', { name: 'Open in Providers' })).getAttribute('href')).toBe('/ai-providers');
  });

  it('says the tenant has no endpoints of its own', async () => {
    stubFetch({ connections: { llm: [], stt: [], tts: [], embeddings: [] } });
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    expect(await screen.findByText('No tenant providers')).toBeDefined();
  });

  it('shows skeletons while loading', () => {
    stubFetch();
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    expect(screen.getByRole('status', { name: 'Loading AI usage' })).toBeDefined();
  });

  it('shows an error with Try again when the summary cannot be read', async () => {
    stubFetch({ fail: ['inference-activity/summary'] });
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('says there was no activity when the tenant made no requests', async () => {
    stubFetch({ summary: { ...SUMMARY, requests: 0, attempts: 0, failedRequests: 0, failurePct: null, fallbackServedPct: null, p95LatencyMs: null }, attempts: { ...ATTEMPTS, data: [] } });
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    expect(await screen.findByText('No inference requests in the last 24 hours')).toBeDefined();
  });

  // TASK-1166 F-7: "1 requests" / "1 attempts".
  it('says "1 request" and "1 attempt" in the singular', async () => {
    stubFetch({ summary: { ...SUMMARY, requests: 1, attempts: 1, failedRequests: 1 } });
    renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    expect(await screen.findByText('1 attempt')).toBeDefined();
    expect(screen.getByText('1 request')).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubFetch();
    const { container } = renderWithProviders(<TenantAiUsageSection tenantId={TENANT} />);
    await screen.findByRole('table', { name: 'Tenant providers' });
    expect((await axe(container)).violations).toEqual([]);
  });
});
