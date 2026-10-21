/**
 * TASK-1080 C1 #7 #8 #27 #28 #29 — the draft bench: Stop really cancels, reasoning and the finish
 * reason are visible, a failed run stays on screen with a Retry, and a model override is a pair.
 * The TEXT task stream is mocked at the hook (its transport is tested in `shared/streams`).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { TaskStreamState } from '@/shared/streams';
import type { Agent } from '../../api/types';
import { DraftTestPanel } from '../draft-test-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const stream = vi.hoisted(() => ({
  state: null as Partial<TaskStreamState> | null,
  close: vi.fn(),
}));

vi.mock('@/shared/streams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/streams')>()),
  useTaskStream: (taskId: string | null) => ({
    status: 'idle',
    content: '',
    reasoning: '',
    chunkCount: 0,
    usage: null,
    finishReason: null,
    error: null,
    guardrailNotices: [],
    reopen: vi.fn(),
    close: stream.close,
    ...(taskId ? stream.state : {}),
  }),
}));

function agent(): Agent {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 2,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'DRAFT',
    isActive: false,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'lms-gemma',
    fallbacks: [],
    instruction: { systemPrompt: 'You are a scribe.' },
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: null,
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: null,
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
  };
}

const STREAM_ACK = {
  mode: 'stream',
  findings: [],
  assembledSystemPrompt: 'You are a scribe.',
  assembledUserPrompt: 'hi',
  resolved: { provider: 'lm-studio', model: 'gemma-4', fundingTier: 'tenant', source: 'row' },
  taskId: 't-1',
  streamUrl: '/x',
};

interface Call {
  path: string;
  method: string;
  body: unknown;
}

function stubFetch(handler: (call: Call) => Response | undefined): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call = { path: new URL(String(input), 'http://test.local').pathname, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      return handler(call) ?? Response.json({});
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  stream.state = null;
});

describe('DraftTestPanel — TASK-1080', () => {
  it('#7 a live run shows the reasoning and Stop cancels the TEXT task', async () => {
    stream.state = { status: 'streaming', content: 'Partial note', reasoning: 'Thinking about the cough' };
    const calls = stubFetch((call) => (call.path === '/api/hope/admin/agents/a-1/test' ? Response.json(STREAM_ACK) : undefined));
    renderWithProviders(<DraftTestPanel agent={agent()} />);

    fireEvent.click(screen.getByLabelText('Dry run'));
    expect(screen.getByText(/billed/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    expect(await screen.findByText('Partial note')).toBeTruthy();
    expect(screen.getByText('Model reasoning')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(calls.some((call) => call.path === '/api/hope/text-generations/tasks/t-1/cancel' && call.method === 'POST')).toBe(true));
    expect(stream.close).toHaveBeenCalled();
  });

  it('#7 names the finish reason when the output was cut off', async () => {
    stream.state = { status: 'done', content: 'Cut', finishReason: 'length' };
    stubFetch((call) => {
      if (call.path === '/api/hope/admin/agents/a-1/test') return Response.json(STREAM_ACK);
      if (call.path === '/api/hope/admin/agents/a-1/test/finalize') return Response.json({ output: 'Cut', provider: 'lm-studio', model: 'gemma-4', usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 } });
      return undefined;
    });
    renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.click(screen.getByLabelText('Dry run'));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText(/cut off/)).toBeTruthy();
  });

  it('TASK-1083 shows the server-measured latency and a cost estimate from the finalize answer', async () => {
    stream.state = { status: 'done', content: 'Note', finishReason: 'stop' };
    stubFetch((call) => {
      if (call.path === '/api/hope/admin/agents/a-1/test') return Response.json(STREAM_ACK);
      if (call.path === '/api/hope/admin/agents/a-1/test/finalize')
        return Response.json({
          output: 'Note',
          provider: 'lm-studio',
          model: 'gemma-4',
          usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 },
          runMetrics: { latencyMs: 4200, ttftMs: 310, inputTokens: 120, outputTokens: 40, costEstimate: { amount: 0.0021, currency: 'USD' }, provider: 'lm-studio', model: 'gemma-4' },
        });
      return undefined;
    });
    renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.click(screen.getByLabelText('Dry run'));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    const summary = await screen.findByLabelText('Run summary');
    await waitFor(() => expect(summary.textContent).toMatch(/4\.2 s/));
    expect(summary.textContent).toMatch(/first text after 0\.3 s/);
    expect(summary.textContent).toMatch(/120 in · 40 out/);
    expect(summary.textContent).toMatch(/≈ \$0\.0021/);
    expect(summary.textContent).toMatch(/estimate/i);
  });

  it('#8 a refused run stays on screen with a Retry instead of a toast', async () => {
    stubFetch((call) => (call.path === '/api/hope/admin/agents/a-1/test' ? Response.json({ statusCode: 429, message: 'Too Many Requests' }, { status: 429 }) : undefined));
    renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByRole('button', { name: /retry/i })).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('#8 a guardrail block renders the shared block panel', async () => {
    stubFetch((call) =>
      call.path === '/api/hope/admin/agents/a-1/test' ? Response.json({ statusCode: 422, type: 'urn:hope:problem:guardrail-blocked', code: 'CONTENT_BLOCKED_INBOUND', message: 'x' }, { status: 422 }) : undefined,
    );
    renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(document.querySelector('[data-slot="guardrail-block-panel"]')).toBeTruthy());
  });

  it('#28 a model override is sent as a provider + model pair, and half a pair blocks Run with a reason', async () => {
    const calls = stubFetch((call) => (call.path === '/api/hope/admin/agents/a-1/test' ? Response.json({ ...STREAM_ACK, mode: 'dry-run', taskId: undefined }) : undefined));
    renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.change(screen.getByLabelText('Override provider'), { target: { value: 'openai' } });
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/both a provider and a model/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Override model id'), { target: { value: 'gpt-4o-mini' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(calls[0]?.body).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' }));
  });

  it('has no axe violations with the overrides open', async () => {
    stubFetch(() => undefined);
    const { container } = renderWithProviders(<DraftTestPanel agent={agent()} />);
    fireEvent.click(screen.getByText('More test inputs'));
    expect(await axe(container)).toHaveNoViolations();
  });
});
