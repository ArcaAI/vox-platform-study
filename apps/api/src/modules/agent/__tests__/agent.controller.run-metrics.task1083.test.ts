/**
 * TASK-1083 — a published agent invocation reports its SERVER-measured run metrics.
 *
 *  - BLOCKING: the JSON answer gains a `metrics` object (latency, ttft, tokens, cost estimate,
 *    provider, model) read off TEXT's own usage block;
 *  - STREAMING: TEXT's terminal `done` frame already carries `usage.total_ms` / `usage.ttft_ms`; the
 *    gateway appends ONE `metrics` frame after it with the price-book cost estimate, which only the
 *    gateway can compute. The relayed bytes are never rewritten, and a stream that produced no
 *    usage block gets no metrics frame.
 *
 * Metrics decorate a call that already succeeded: a failing metrics service must never fail it or
 * leave the stream open.
 */
import 'reflect-metadata';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';

const TENANT = '50000000-0000-0000-0000-000000000000';

const RESOLVED = {
  agentId: 'a1',
  agentVersionId: 'a1',
  slug: 'clinic-summarizer',
  versionNumber: 2,
  task: 'TEXT_GENERATION',
  tenantId: TENANT,
  source: 'explicit',
  fundingTier: 'platform',
  compiledConfig: {
    task: 'TEXT_GENERATION',
    service: 'llm',
    model: { id: 'm', slug: 'lms-gemma-4-e2b-it-qat', provider: 'lm-studio', taskType: 'TEXT_GENERATION' },
    fallbacks: [],
    instruction: null,
    resolvedPrompt: null,
    parameters: {},
    inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    outputSchema: { type: 'object' },
    tools: [],
  },
  models: [],
  guardrail: { enabled: true },
};

const USAGE_DETAIL = {
  task_id: 'text-task-77',
  provider: 'lm-studio',
  model: 'gemma',
  endpoint_kind: 'openai.chat',
  occurred_at: '2026-10-21T10:00:00.000Z',
  prompt_tokens: 120,
  completion_tokens: 40,
  total_ms: 2500,
  ttft_ms: 300,
};

const METRICS = {
  latencyMs: 2500,
  ttftMs: 300,
  inputTokens: 120,
  outputTokens: 40,
  costEstimate: { amount: 0.001, currency: 'USD' },
  provider: 'lm-studio',
  model: 'gemma',
};

function fakeRes() {
  const writes: string[] = [];
  const res = {
    writes,
    statusCode: 0,
    body: undefined as unknown,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: unknown) => void writes.push(String(chunk))),
    end: vi.fn(),
    status: vi.fn(function (this: unknown, code: number) {
      (res as { statusCode: number }).statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => void ((res as { body: unknown }).body = body)),
    on: vi.fn(),
  };
  return res;
}

function make(runMetrics?: unknown) {
  const invocation = {
    inputProblems: vi.fn(() => []),
    invokeText: vi.fn(async (): Promise<unknown> => ({})),
    guardrailDisposition: vi.fn(async (): Promise<'screened'> => 'screened'),
  };
  const controller = new AgentController(
    { listPublished: vi.fn(), getPublishedBySlug: vi.fn() } as never,
    { resolve: vi.fn(async () => RESOLVED) } as never,
    invocation as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'u1' } : undefined)) } as never,
    {} as never,
    { getConfigValue: () => 'http://tts' } as never,
    undefined,
    undefined,
    { assertMeterQuota: vi.fn(async () => undefined) } as never,
    { recordUsage: vi.fn(async () => ({ written: 1 })) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { assertSpendLimit: vi.fn(async () => undefined) } as never,
    { resolve: vi.fn(async () => 'cpu') } as never,
    undefined, // agentRuns
    undefined, // runEventHub
    undefined, // tenantBuckets
    undefined, // blobStorage
    undefined, // tenantSettings
    undefined, // streamTicketService
    undefined, // runAccess
    runMetrics as never,
  );
  return { controller, invocation };
}

const blockingResult = () => ({
  text: 'hello',
  provider: 'lm-studio',
  model: 'gemma',
  usage: { promptTokens: 120, completionTokens: 40 },
  usageDetail: USAGE_DETAIL,
  guardrailUsage: null,
  promptFragments: null,
});

const terminalFrame = () => `id: 9\r\nevent: done\r\ndata: ${JSON.stringify({ type: 'done', data: { finish_reason: 'stop', usage: USAGE_DETAIL } })}\r\n\r\n`;

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => vi.clearAllMocks());

describe('TASK-1083 — blocking invocation metrics', () => {
  it('adds a `metrics` object measured from TEXT`s usage block', async () => {
    const measureFromTextUsage = vi.fn().mockResolvedValue(METRICS);
    const { controller, invocation } = make({ measureFromTextUsage });
    invocation.invokeText.mockResolvedValue(blockingResult());
    const res = fakeRes();

    await controller.invoke('clinic-summarizer', { text: 'hi' }, res as never, undefined);

    expect(res.body).toMatchObject({ output: { text: 'hello' }, provider: 'lm-studio', metrics: METRICS });
    expect(measureFromTextUsage).toHaveBeenCalledWith(TENANT, USAGE_DETAIL, expect.objectContaining({ provider: 'lm-studio', model: 'gemma', inputTokens: 120, outputTokens: 40 }));
  });

  it('omits `metrics` when the service is not wired, and when it throws', async () => {
    for (const runMetrics of [undefined, { measureFromTextUsage: vi.fn().mockRejectedValue(new Error('boom')) }]) {
      const { controller, invocation } = make(runMetrics);
      invocation.invokeText.mockResolvedValue(blockingResult());
      const res = fakeRes();

      await controller.invoke('clinic-summarizer', { text: 'hi' }, res as never, undefined);

      expect(res.body).toMatchObject({ output: { text: 'hello' } });
      expect((res.body as Record<string, unknown>).metrics).toBeUndefined();
    }
  });
});

describe('TASK-1083 — streaming invocation metrics', () => {
  it('relays TEXT`s frames untouched, then appends one `metrics` frame with the cost estimate, before ending', async () => {
    const measureFromTextUsage = vi.fn().mockResolvedValue(METRICS);
    const { controller, invocation } = make({ measureFromTextUsage });
    const stream = new PassThrough();
    invocation.invokeText.mockResolvedValue({ stream });
    const res = fakeRes();

    await controller.invoke('clinic-summarizer', { text: 'hi' }, res as never, 'stream');
    stream.write(terminalFrame());
    stream.end();
    await settle();

    expect(res.writes[0]).toBe(terminalFrame());
    const metricsFrame = res.writes.find((w) => w.startsWith('event: metrics'));
    expect(metricsFrame).toBe(`event: metrics\ndata: ${JSON.stringify(METRICS)}\n\n`);
    expect(measureFromTextUsage).toHaveBeenCalledWith(TENANT, USAGE_DETAIL);
    expect(res.write.mock.invocationCallOrder.at(-1)!).toBeLessThan(res.end.mock.invocationCallOrder[0]);
  });

  it('appends nothing when the stream produced no usage block, and still ends', async () => {
    const measureFromTextUsage = vi.fn().mockResolvedValue(METRICS);
    const { controller, invocation } = make({ measureFromTextUsage });
    const stream = new PassThrough();
    invocation.invokeText.mockResolvedValue({ stream });
    const res = fakeRes();

    await controller.invoke('clinic-summarizer', { text: 'hi' }, res as never, 'stream');
    stream.write('data: {"type":"chunk","content":"tok"}\r\n\r\n');
    stream.end();
    await settle();

    expect(res.writes.some((w) => w.startsWith('event: metrics'))).toBe(false);
    expect(measureFromTextUsage).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('still ends the stream when measuring throws', async () => {
    const { controller, invocation } = make({ measureFromTextUsage: vi.fn().mockRejectedValue(new Error('boom')) });
    const stream = new PassThrough();
    invocation.invokeText.mockResolvedValue({ stream });
    const res = fakeRes();

    await controller.invoke('clinic-summarizer', { text: 'hi' }, res as never, 'stream');
    stream.write(terminalFrame());
    stream.end();
    await settle();

    expect(res.writes.some((w) => w.startsWith('event: metrics'))).toBe(false);
    expect(res.end).toHaveBeenCalledTimes(1);
  });
});
