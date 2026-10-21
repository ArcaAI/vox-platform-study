/**
 * TASK-1080 F14 F15 F16 F38 — Test run: announce start/finish (not every token), Stop + a metrics
 * strip, cold-load note for a self-hosted model, free-form variable shadowing a declared one.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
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
  declaredVariables: [{ name: 'topic', type: 'string', required: false }],
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 2,
};

const CATALOGUE = {
  providers: [
    { id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 2 },
  ],
  models: [
    {
      id: 'm-cold',
      slug: 'cold',
      name: 'MedGemma cold',
      description: null,
      taskType: 'TEXT_GENERATION',
      providerId: 'hope',
      provider: 'lm-studio',
      providerClass: 'engine-served',
      readiness: 'loadable',
      readinessCheckedAt: null,
      readinessDetail: null,
      usable: true,
    },
    {
      id: 'm-warm',
      slug: 'warm',
      name: 'MedGemma warm',
      description: null,
      taskType: 'TEXT_GENERATION',
      providerId: 'hope',
      provider: 'lm-studio',
      providerClass: 'engine-served',
      readiness: 'ready',
      readinessCheckedAt: null,
      readinessDetail: null,
      usable: true,
    },
  ],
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

function stub() {
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TEMPLATE, { headers: { etag: '"2"' } });
      if (path === '/api/hope/admin/prompt-templates/pt-1/usage') return Response.json({ totalUsages: 0, lastUsedAt: null });
      if (path === '/api/hope/admin/prompt-templates/analytics/usage')
        return Response.json({ totalUsages: 0, byDepartment: [], byDoctor: [], byDay: [] });
      if (path === '/api/hope/admin/prompt-templates/usage-records') return Response.json({ data: [], count: 0, limit: 5, page: 0 });
      if (path.endsWith('/versions')) return Response.json([]);
      if (path === '/api/hope/admin/departments') return Response.json([]);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(CATALOGUE);
      if (method === 'POST' && path.endsWith('/test/finalize'))
        return Response.json({ id: 'tr', score: 0.9, output: 'note', testedAt: '2026-08-01T00:00:00.000Z', version: 3 });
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

async function startStreamingRun() {
  renderWithProviders(<TestRunPanel template={TEMPLATE} />);
  await waitFor(() => expect(screen.getByRole('button', { name: /run test/i })).toHaveProperty('disabled', false));
  fireEvent.click(await screen.findByRole('switch', { name: 'Dry run' }));
  fireEvent.click(screen.getByRole('button', { name: /run test/i }));
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  const source = FakeEventSource.instances[0]!;
  act(() => source.onopen?.());
  return source;
}

describe('streamed output announcements (F14)', () => {
  it('does not put the token stream in a live region; announces start and finish once', async () => {
    stub();
    const source = await startStreamingRun();
    act(() => source.emit('chunk', JSON.stringify({ type: 'chunk', content: 'Hello ' })));

    const output = (await screen.findByText(/Hello/)).closest('pre')!;
    expect(output.getAttribute('aria-live')).toBeNull();
    const status = screen.getByRole('status', { name: /test run status/i });
    expect(status.textContent).toMatch(/running/i);

    act(() => source.emit('done', JSON.stringify({ type: 'done', data: { finish_reason: 'stop' } })));
    await waitFor(() => expect(status.textContent).toMatch(/finished/i));
  });
});

describe('Stop and metrics (F15)', () => {
  it('offers Stop while streaming and closes the stream, keeping what arrived', async () => {
    stub();
    const source = await startStreamingRun();
    act(() => source.emit('chunk', JSON.stringify({ type: 'chunk', content: 'partial text' })));

    fireEvent.click(await screen.findByRole('button', { name: /stop/i }));
    expect(source.closed).toBe(true);
    expect(screen.getByText(/partial text/)).toBeTruthy();
    expect(toast.info).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^stop/i })).toBeNull();
  });

  it('shows first-token time, duration and tokens from the stream once it finishes', async () => {
    stub();
    const source = await startStreamingRun();
    act(() => source.emit('chunk', JSON.stringify({ type: 'chunk', content: 'note' })));
    act(() => source.emit('usage', JSON.stringify({ type: 'usage', data: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } })));
    act(() => source.emit('done', JSON.stringify({ type: 'done', data: { finish_reason: 'stop' } })));

    const strip = await screen.findByRole('group', { name: /run metrics/i });
    expect(strip.textContent).toMatch(/first token/i);
    expect(strip.textContent).toMatch(/duration/i);
    expect(strip.textContent).toMatch(/30 tokens/i);
  });
});

describe('cold-load note (F16)', () => {
  async function pickModel(name: string) {
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);
    const provider = await screen.findByRole('combobox', { name: 'Provider' });
    fireEvent.pointerDown(provider, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: 'Hope provider' }));
    const model = await screen.findByRole('combobox', { name: 'Model' });
    fireEvent.pointerDown(model, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
  }

  it('warns that a real run on a not-loaded self-hosted model will cold-load it', async () => {
    stub();
    await pickModel('MedGemma cold');
    fireEvent.click(await screen.findByRole('switch', { name: 'Dry run' }));
    expect(await screen.findByText(/not loaded.*cold-load/i)).toBeTruthy();
  });

  it('stays quiet for a dry run and for a loaded model', async () => {
    stub();
    await pickModel('MedGemma cold');
    expect(screen.queryByText(/cold-load/i)).toBeNull(); // dry run is the default
    cleanup();
    await pickModel('MedGemma warm');
    fireEvent.click(await screen.findByRole('switch', { name: 'Dry run' }));
    expect(screen.queryByText(/cold-load/i)).toBeNull();
  });
});

describe('free-form variable shadowing (F38)', () => {
  it('warns when an ad-hoc variable reuses a declared name, since it wins at run time', async () => {
    stub();
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);
    fireEvent.click(await screen.findByRole('button', { name: /add variable/i }));
    fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'topic' } });
    expect(await screen.findByText(/overrides the declared variable/i)).toBeTruthy();
  });
});
