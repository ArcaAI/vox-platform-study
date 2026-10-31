/**
 * TASK-1086 — the agent business plane writes the run LEDGER, and a run streams token frames.
 *
 *  - `POST /agents/:slug/invocations` (blocking, stream, NER) records ONE terminal `kind = AGENT` row
 *    per call (`runSource: 'invocation'`), with the input and output, best effort;
 *  - `?runKind=test` marks a console test run (`isSandbox`);
 *  - `POST /agents/:slug/runs` executes a TEXT_GENERATION agent in STREAM mode, so every TEXT `chunk`
 *    becomes an `output.text.delta` as it arrives, and a stream that ends in a guardrail block fails
 *    the run as `GUARDRAIL_BLOCKED` with the notices on `run.failed`.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { RUN_EVENTS_KEY, parseStoredRunEvent, runEventProblems } from '@arcaai/async-contract';
import { AgentController } from '../agent.controller';
import { AgentRunService } from '../agent-run.service';
import { FakeAgentRunRedis } from './fake-agent-run-redis';
import { FakeWorkflowRunRepository } from './fake-workflow-run-repository';
import { fakeTextStream, textFrame } from './fake-text-stream';

const TENANT = '50000000-0000-0000-0000-000000000000';
const overlay = JSON.parse(readFileSync(join(__dirname, '../../../../../../tests/contracts', 'guardrail-run-events.fixture.json'), 'utf-8'));
const blocked = (overlay.notices as Record<string, unknown>[]).find((notice) => notice.type === 'guardrail.blocked') as Record<string, unknown>;

const RESOLVED = {
  agentId: 'a1',
  agentVersionId: 'a1',
  slug: 'scribe',
  versionNumber: 2,
  task: 'TEXT_GENERATION',
  tenantId: TENANT,
  source: 'explicit',
  compiledConfig: {
    task: 'TEXT_GENERATION',
    service: 'llm',
    model: { id: 'm', slug: 'gpt-x', provider: 'lm-studio', taskType: 'TEXT_GENERATION' },
    fallbacks: [],
    instruction: null,
    resolvedPrompt: null,
    parameters: {},
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    tools: [],
  },
  models: [],
};

let redis: FakeAgentRunRedis;
let repository: FakeWorkflowRunRepository;
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function fakeRes() {
  const handlers: Record<string, () => void> = {};
  const res = {
    chunks: [] as string[],
    body: undefined as unknown,
    statusCode: 0,
    writableEnded: false,
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: unknown) => void res.chunks.push(String(chunk))),
    end: vi.fn(() => {
      res.writableEnded = true;
      handlers.close?.();
    }),
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => void (res.body = body)),
    on: vi.fn((event: string, handler: () => void) => void (handlers[event] = handler)),
    handlers,
  };
  return res;
}

function make(resolved: Record<string, unknown> = RESOLVED) {
  const resolver = { resolve: vi.fn(async () => resolved) };
  const invocation = {
    inputProblems: vi.fn(() => [] as string[]),
    invokeText: vi.fn(),
    invokeNer: vi.fn(),
  };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'u1' } : undefined)) };
  const runs = new AgentRunService(
    repository as never,
    redis as never,
    { resolvePlatform: () => ({ value: 24 }), resolve: () => ({ value: 30 }) } as never,
  );
  const controller = new AgentController(
    {} as never,
    resolver as never,
    invocation as never,
    cls as never,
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
    undefined,
    undefined,
    runs,
    undefined,
  );
  return { controller, invocation, runs };
}

function rows() {
  return [...repository.rows.values()] as Record<string, any>[];
}

function storedEvents(runId: string) {
  return (redis.streams.get(RUN_EVENTS_KEY(runId)) ?? []).map(([, fields]) => {
    const parsed = parseStoredRunEvent(runId, fields);
    if (parsed.kind !== 'event') throw new Error(`stored entry is ${parsed.kind}`);
    return parsed.event;
  });
}

beforeEach(() => {
  redis = new FakeAgentRunRedis();
  repository = new FakeWorkflowRunRepository();
});

describe('invocations write the run ledger', () => {
  it('a blocking call records one COMPLETED invocation row with its input and output', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({
      text: 'The note.',
      provider: 'lm-studio',
      model: 'gpt-x',
      usage: { promptTokens: 9, completionTokens: 3 },
      guardrailNotices: [],
    });
    const res = fakeRes();
    await controller.invoke('scribe', { message: 'Summarise.' }, res as never, undefined);
    await flush();
    expect((res.body as { output: unknown }).output).toEqual({ text: 'The note.' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      kind: 'AGENT',
      status: 'COMPLETED',
      isSandbox: false,
      agentSlug: 'scribe',
      agentVersionNumber: 2,
      resultRef: { kind: 'inline', value: { text: 'The note.' }, input: { message: 'Summarise.' } },
      metaData: { runSource: 'invocation', agentTask: 'TEXT_GENERATION', guardrail: { outcome: 'passed' } },
    });
  });

  it('?runKind=test records a sandbox (test) row', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({ text: 'x', provider: null, model: null, usage: null });
    await controller.invoke('scribe', { message: 'x' }, fakeRes() as never, undefined, 'test');
    await flush();
    expect(rows()[0].isSandbox).toBe(true);
  });

  it('a blocked call is recorded as FAILED / GUARDRAIL_BLOCKED and the caller still gets the 422', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockRejectedValue(new UnprocessableEntityException({ code: 'CONTENT_BLOCKED_NOT_MEDICAL' }));
    await expect(controller.invoke('scribe', { message: 'football scores' }, fakeRes() as never, undefined)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    await flush();
    expect(rows()[0]).toMatchObject({ status: 'FAILED', firstErrorCode: 'GUARDRAIL_BLOCKED', metaData: { guardrail: { outcome: 'blocked' } } });
  });

  it('a streamed call relays the bytes verbatim and records the accumulated text', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({ stream: fakeTextStream(['The ', 'note.']) });
    const res = fakeRes();
    await controller.invoke('scribe', { message: 'x' }, res as never, 'stream');
    await flush();
    expect(res.chunks.join('')).toContain('"content":"The "');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'COMPLETED', resultRef: { value: { text: 'The note.' } } });
  });

  it('a stream that ends in a guardrail block is recorded as blocked', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({
      stream: fakeTextStream(['partial'], null, [
        textFrame('guardrail.notice', { data: blocked }),
        textFrame('error', { data: { error: 'blocked', code: 'CONTENT_BLOCKED' } }),
      ]),
    });
    await controller.invoke('scribe', { message: 'x' }, fakeRes() as never, 'stream');
    await flush();
    expect(rows()[0]).toMatchObject({
      status: 'FAILED',
      firstErrorCode: 'GUARDRAIL_BLOCKED',
      metaData: { guardrail: { outcome: 'blocked', code: 'CONTENT_BLOCKED', notices: [blocked] } },
    });
  });

  it('a NER call is recorded with its entities', async () => {
    const { controller, invocation } = make({ ...RESOLVED, task: 'NAMED_ENTITY_RECOGNITION' });
    invocation.invokeNer.mockResolvedValue({ entities: [{ text: 'aspirin', label: 'DRUG', start: 0, end: 7 }], model: 'ner', charCount: 7 });
    await controller.invoke('scribe', { text: 'aspirin' }, fakeRes() as never, undefined);
    await flush();
    expect(rows()[0]).toMatchObject({
      status: 'COMPLETED',
      metaData: { agentTask: 'NAMED_ENTITY_RECOGNITION', runSource: 'invocation' },
      resultRef: { value: { entities: [{ text: 'aspirin' }] }, input: { text: 'aspirin' } },
    });
    expect(rows()[0].metaData.guardrail).toBeUndefined();
  });

  it('a ledger write failure never fails the call', async () => {
    const { controller, invocation } = make();
    repository.create = vi.fn(async () => {
      throw new Error('db down');
    }) as never;
    invocation.invokeText.mockResolvedValue({ text: 'ok', provider: null, model: null, usage: null });
    const res = fakeRes();
    await controller.invoke('scribe', { message: 'x' }, res as never, undefined);
    await flush();
    expect((res.body as { output: unknown }).output).toEqual({ text: 'ok' });
  });
});

describe('POST runs — token frames and guardrail details', () => {
  it('a TEXT run calls TEXT in stream mode and emits one output.text.delta per chunk, in order', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({ stream: fakeTextStream(['The ', 'note', '.'], { prompt_tokens: 9, completion_tokens: 3 }) });
    const { runId } = await controller.startRun('scribe', { message: 'x' }, undefined);
    await flush();
    expect(invocation.invokeText).toHaveBeenCalledWith(RESOLVED, TENANT, { message: 'x' }, 'stream', { signal: expect.any(AbortSignal) });
    const events = storedEvents(runId);
    const deltas = events.filter((event) => event.type === 'output.text.delta').map((event) => (event.data as { text: string }).text);
    expect(deltas).toEqual(['The ', 'note', '.']);
    expect(events.at(-1)).toMatchObject({ type: 'run.completed', data: { tokens: { in: 9, out: 3 }, result: { value: { text: 'The note.' } } } });
    // TASK-1114 OD-6 — the run also stores its admin model events; each must conform on its own plane.
    const adminTypes = new Set(['prompt.composed', 'model.request', 'model.response']);
    for (const event of events) {
      expect(runEventProblems(event, { runKind: 'agent', plane: adminTypes.has(event.type) ? 'admin' : 'public' })).toEqual([]);
    }
    expect(events.filter((event) => adminTypes.has(event.type)).map((event) => event.type)).toEqual(['model.request', 'model.response']);
  });

  it('a stream that ends in a block fails the run as GUARDRAIL_BLOCKED with the notices on run.failed', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({
      stream: fakeTextStream([], null, [textFrame('guardrail.notice', { data: blocked }), textFrame('error', { data: { code: 'CONTENT_BLOCKED' } })]),
    });
    const { runId } = await controller.startRun('scribe', { message: 'x' }, undefined);
    await flush();
    const failed = storedEvents(runId).find((event) => event.type === 'run.failed');
    expect(failed?.data).toMatchObject({ error: { code: 'GUARDRAIL_BLOCKED' }, guardrailNotices: [blocked] });
  });

  it('a stream that ends in a plain error fails the run as MODEL_ERROR', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({ stream: fakeTextStream(['x'], null, [textFrame('error', { data: { error: 'boom' } })]) });
    const { runId } = await controller.startRun('scribe', { message: 'x' }, undefined);
    await flush();
    expect(storedEvents(runId).find((event) => event.type === 'run.failed')?.data).toMatchObject({ error: { code: 'MODEL_ERROR' } });
  });

  it('?runKind=test on a run records a sandbox row', async () => {
    const { controller, invocation } = make();
    invocation.invokeText.mockResolvedValue({ stream: fakeTextStream(['x']) });
    const { runId } = await controller.startRun('scribe', { message: 'x' }, undefined, 'test');
    await flush();
    expect(repository.rowOf(runId)?.isSandbox).toBe(true);
  });
});
