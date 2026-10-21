/**
 * TASK-1083 — the test run's metrics strip prefers the SERVER-measured metrics (from the finalize
 * answer), falling back per value to what this browser timed; cost is always labelled an estimate;
 * and the "Recent runs" list shows the persisted metrics as columns.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { PromptTemplate } from '../../api/types';
import { TestRunPanel } from '../test-run-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const TEMPLATE: PromptTemplate = {
  id: 'pt-1',
  name: 'Cardiology Notes',
  content: 'You are a clinical scribe.',
  category: 'SUMMARY',
  status: 'PUBLISHED',
  currentVersionNumber: 2,
  declaredVariables: [],
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 2,
};

const SERVER_METRICS = {
  latencyMs: 3200,
  ttftMs: 410,
  inputTokens: 1000,
  outputTokens: 200,
  costEstimate: { amount: 0.0042, currency: 'USD' },
  provider: 'lm-studio',
  model: 'medgemma-27b',
};

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  onopen: (() => void) | null = null;
  onerror: ((event?: Event) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data } as MessageEvent);
  }
}

function stub(opts: { finalize?: Record<string, unknown>; records?: unknown[] } = {}) {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TEMPLATE, { headers: { etag: '"2"' } });
      if (path === '/api/hope/admin/prompt-templates/pt-1/usage') return Response.json({ totalUsages: 0, lastUsedAt: null });
      if (path === '/api/hope/admin/prompt-templates/analytics/usage') return Response.json({ totalUsages: 0, byDepartment: [], byDoctor: [], byDay: [] });
      if (path === '/api/hope/admin/prompt-templates/usage-records') {
        const data = opts.records ?? [];
        return Response.json({ data, count: data.length, limit: 5, page: 0 });
      }
      if (path.endsWith('/versions')) return Response.json([]);
      if (path === '/api/hope/admin/departments') return Response.json([]);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json({ providers: [], models: [] });
      if (method === 'POST' && path.endsWith('/test/finalize'))
        return Response.json({ id: 'tr', score: 0.9, output: 'note', testedAt: '2026-08-01T00:00:00.000Z', version: 3, ...(opts.finalize ?? {}) });
      if (method === 'POST' && path.endsWith('/test'))
        return Response.json({ mode: 'stream', provider: 'lm-studio', model: 'medgemma', assembledPrompt: 'P', taskId: 'task-9', streamUrl: 'x' });
      if (path === '/api/auth/stream-ticket') return Response.json({ ticket: 't', expiresAt: Date.now() + 30000, scope: 'text_task:task-9' });
      return Response.json({});
    }),
  );
}

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  FakeEventSource.instances = [];
  cleanup();
});

async function finishStreamingRun() {
  renderWithProviders(<TestRunPanel template={TEMPLATE} />);
  await waitFor(() => expect(screen.getByRole('button', { name: /run test/i })).toHaveProperty('disabled', false));
  fireEvent.click(await screen.findByRole('switch', { name: 'Dry run' }));
  fireEvent.click(screen.getByRole('button', { name: /run test/i }));
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  const source = FakeEventSource.instances[0]!;
  act(() => source.onopen?.());
  act(() => source.emit('chunk', JSON.stringify({ type: 'chunk', content: 'note' })));
  act(() => source.emit('usage', JSON.stringify({ type: 'usage', data: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } })));
  act(() => source.emit('done', JSON.stringify({ type: 'done', data: { finish_reason: 'stop' } })));
}

describe('metrics strip — server metrics preferred (TASK-1083)', () => {
  it('shows the server latency, first token, tokens, cost estimate and served-by once finalize answers', async () => {
    stub({ finalize: { runMetrics: SERVER_METRICS } });
    await finishStreamingRun();

    await waitFor(() => expect(screen.getByRole('group', { name: /run metrics/i }).textContent).toMatch(/3\.2 s/));
    const strip = screen.getByRole('group', { name: /run metrics/i });
    expect(strip.textContent).toMatch(/410 ms/); // first token — NOT the browser's near-zero reading
    expect(strip.textContent).toMatch(/1,200 tokens \(1,000 in, 200 out\)/); // NOT the stream's 30
    expect(strip.textContent).toMatch(/≈ \$0\.0042/);
    expect(strip.textContent).toMatch(/estimate/i);
    expect(strip.textContent).toMatch(/lm-studio \/ medgemma-27b/);
  });

  it('falls back to the browser timing and the stream tokens when finalize carries no server metrics, and shows no cost', async () => {
    stub();
    await finishStreamingRun();

    await waitFor(() => expect(screen.getByRole('group', { name: /run metrics/i }).textContent).toMatch(/30 tokens/));
    const strip = screen.getByRole('group', { name: /run metrics/i });
    expect(strip.textContent).toMatch(/first token/i);
    expect(strip.textContent).toMatch(/duration/i);
    expect(strip.textContent).not.toMatch(/estimate/i);
    expect(strip.textContent).not.toMatch(/≈/);
  });

  it('falls back per value: a null server first-token keeps the browser one while the rest comes from the server', async () => {
    stub({ finalize: { runMetrics: { ...SERVER_METRICS, ttftMs: null, costEstimate: null } } });
    await finishStreamingRun();

    await waitFor(() => expect(screen.getByRole('group', { name: /run metrics/i }).textContent).toMatch(/3\.2 s/));
    const strip = screen.getByRole('group', { name: /run metrics/i });
    expect(strip.textContent).toMatch(/first token/i);
    expect(strip.textContent).not.toMatch(/410 ms/);
    expect(strip.textContent).not.toMatch(/≈/);
  });
});

describe('recent runs — metrics columns (TASK-1083)', () => {
  const RECORDS = [
    { id: 'r-1', promptTemplateId: 'pt-1', promptVersionNumber: 2, createdAt: '2026-10-21T09:00:00.000Z', source: 'PROMPT_TEST', runMetrics: SERVER_METRICS },
    { id: 'r-2', promptTemplateId: 'pt-1', promptVersionNumber: 1, createdAt: '2026-10-20T09:00:00.000Z', source: null, runMetrics: null },
  ];

  it('lists version, latency, tokens and the estimated cost for a test run, with dashes for a row that has none', async () => {
    stub({ records: RECORDS });
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);

    const table = await screen.findByRole('table', { name: /recent runs/i });
    const headers = within(table).getAllByRole('columnheader').map((cell) => cell.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Version', 'When', 'Latency', 'Tokens', 'Cost (estimate)']));

    const [, first, second] = within(table).getAllByRole('row');
    expect(first!.textContent).toMatch(/v2/);
    expect(first!.textContent).toMatch(/3\.2 s/);
    expect(first!.textContent).toMatch(/1,200/);
    expect(first!.textContent).toMatch(/≈ \$0\.0042/);
    expect(second!.textContent).toMatch(/v1/);
    expect(second!.textContent).not.toMatch(/≈/);
  });

  it('keeps the empty state', async () => {
    stub({ records: [] });
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);

    expect(await screen.findByText(/no runs recorded yet/i)).toBeTruthy();
  });
});
