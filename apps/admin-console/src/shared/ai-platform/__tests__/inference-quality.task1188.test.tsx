/**
 * TASK-1188 G3 / H6 / H4 — latency and errors per provider, and BYO activity with its guardrail verdicts. One pair
 * of panels, two sources: the tenant's own view (`tenants/me/*`) and the platform admin's (`admin/usage/*`).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ByoActivityCard, ProviderLatencyCard } from '../inference-quality-panels';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LATENCY = {
  from: '2026-11-16T00:00:00.000Z',
  to: '2026-11-23T00:00:00.000Z',
  rows: [
    { tenantId: 't-1', provider: 'openai', attempts: 1200, errors: 24, errorRatePct: 2, p50LatencyMs: 640, p95LatencyMs: 3400, p50TtftMs: 180, p95TtftMs: 420 },
    { tenantId: 't-1', provider: 'openai-compatible', attempts: 40, errors: 0, errorRatePct: 0, p50LatencyMs: 900, p95LatencyMs: null, p50TtftMs: null, p95TtftMs: null },
  ],
  limit: 50,
  offset: 0,
  hasMore: false,
};

function byoItem(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    requestId: `req-${id}`,
    startedAt: '2026-11-22T10:15:00.000Z',
    service: 'text',
    operation: 'summarize',
    provider: 'openai-compatible',
    connectionId: 'c-1',
    model: 'llama-3.1-70b',
    agentSlug: 'discharge-summary',
    deployment: 'BYOK',
    locality: 'local',
    status: 'ok',
    errorClass: null,
    totalMs: 1830,
    ttftMs: 220,
    inputTokens: 900,
    outputTokens: 300,
    requestBytes: 4096,
    responseBytes: 2048,
    cpuSeconds: 0.12,
    inboundDecision: 'ALLOW',
    outboundDecision: 'BLOCK',
    evaluationIds: ['ev-1', 'ev-2'],
    ...patch,
  };
}

interface Recorded {
  path: string;
  search: URLSearchParams;
}

function stub(handler: (call: Recorded) => Response | undefined) {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      const call = { path: url.pathname, search: url.searchParams };
      calls.push(call);
      return handler(call) ?? Response.json({ message: 'unhandled' }, { status: 500 });
    }),
  );
  return calls;
}

describe('ProviderLatencyCard', () => {
  it('reads the tenant’s own figures from tenants/me and shows p50, p95 and the error rate per provider', async () => {
    const calls = stub((call) => (call.path === '/api/hope/tenants/me/usage-latency' ? Response.json(LATENCY) : undefined));
    renderWithProviders(<ProviderLatencyCard source={{ scope: 'me' }} />);
    const table = await screen.findByRole('table', { name: 'Latency and errors by provider' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('openai');
    expect(rows[0]!.textContent).toContain('1,200');
    expect(rows[0]!.textContent).toContain('2%');
    expect(rows[0]!.textContent).toContain('640 ms');
    expect(rows[0]!.textContent).toContain('3.4 s');
    expect(rows[1]!.textContent).toContain('—');
    expect(calls.every((call) => !call.search.has('tenantId'))).toBe(true);
  });

  it('reads a named tenant from admin/usage/provider-latency for the platform admin', async () => {
    const calls = stub((call) => (call.path === '/api/hope/admin/usage/provider-latency' ? Response.json(LATENCY) : undefined));
    renderWithProviders(<ProviderLatencyCard source={{ scope: 'admin', tenantId: 't-1' }} />);
    await screen.findByRole('table', { name: 'Latency and errors by provider' });
    expect(calls[0]!.search.get('tenantId')).toBe('t-1');
  });

  it('shows a skeleton while loading, then an empty state', async () => {
    let release: (response: Response) => void = () => {};
    stub(() => undefined);
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (release = resolve))));
    renderWithProviders(<ProviderLatencyCard source={{ scope: 'me' }} />);
    expect(screen.getByRole('status', { name: 'Loading latency and errors' })).toBeTruthy();
    release(Response.json({ ...LATENCY, rows: [] }));
    expect(await screen.findByText('No inference calls in the last 7 days.')).toBeTruthy();
  });

  it('shows the error with a retry', async () => {
    stub(() => Response.json({ message: 'boom' }, { status: 500 }));
    renderWithProviders(<ProviderLatencyCard source={{ scope: 'me' }} />);
    expect(await screen.findByRole('button', { name: /try again|retry/i })).toBeTruthy();
  });
});

describe('ByoActivityCard', () => {
  it('lists the tenant’s BYO calls with the input and output check of each', async () => {
    stub((call) =>
      call.path === '/api/hope/tenants/me/byo-activity'
        ? Response.json({ from: LATENCY.from, to: LATENCY.to, data: [byoItem('a'), byoItem('b', { status: 'error', errorClass: 'Timeout', inboundDecision: null, outboundDecision: 'WARN' })], nextCursor: null, hasMore: false, limit: 25 })
        : undefined,
    );
    renderWithProviders(<ByoActivityCard source={{ scope: 'me' }} />);
    const table = await screen.findByRole('table', { name: 'Calls on the tenant’s own providers' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('discharge-summary');
    expect(rows[0]!.textContent).toContain('llama-3.1-70b');
    expect(rows[0]!.textContent).toContain('Allowed');
    expect(rows[0]!.textContent).toContain('Blocked');
    expect(rows[1]!.textContent).toContain('Failed');
    expect(rows[1]!.textContent).toContain('Not checked');
    expect(rows[1]!.textContent).toContain('Warned');
  });

  it('loads the next page with the cursor', async () => {
    const calls = stub((call) => {
      if (call.path !== '/api/hope/admin/usage/byo-activity') return undefined;
      return call.search.get('cursor') === 'next-1'
        ? Response.json({ from: LATENCY.from, to: LATENCY.to, data: [byoItem('c')], nextCursor: null, hasMore: false, limit: 25 })
        : Response.json({ from: LATENCY.from, to: LATENCY.to, data: [byoItem('a')], nextCursor: 'next-1', hasMore: true, limit: 25 });
    });
    renderWithProviders(<ByoActivityCard source={{ scope: 'admin', tenantId: 't-1' }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Calls on the tenant’s own providers' })).getAllByRole('row')).toHaveLength(3));
    expect(calls.map((call) => call.search.get('tenantId'))).toEqual(['t-1', 't-1']);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('says so when there are no BYO calls', async () => {
    stub(() => Response.json({ from: LATENCY.from, to: LATENCY.to, data: [], nextCursor: null, hasMore: false, limit: 25 }));
    renderWithProviders(<ByoActivityCard source={{ scope: 'me' }} />);
    expect(await screen.findByText('No calls on the tenant’s own providers in the last 7 days.')).toBeTruthy();
  });

  it('has no axe violations with rows rendered', async () => {
    stub((call) =>
      call.path.endsWith('usage-latency')
        ? Response.json(LATENCY)
        : Response.json({ from: LATENCY.from, to: LATENCY.to, data: [byoItem('a')], nextCursor: null, hasMore: false, limit: 25 }),
    );
    const { container } = renderWithProviders(
      <>
        <ProviderLatencyCard source={{ scope: 'me' }} />
        <ByoActivityCard source={{ scope: 'me' }} />
      </>,
    );
    await screen.findByRole('table', { name: 'Calls on the tenant’s own providers' });
    await screen.findByRole('table', { name: 'Latency and errors by provider' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
