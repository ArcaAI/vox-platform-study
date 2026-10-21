/**
 * TASK-1086 — the agent run LEDGER and the run stream's two additions.
 *
 * Pinned here:
 *  - the row keeps the caller's input BESIDE the output (inside `resultRef`, so the OD-25 purge takes
 *    both), its source, metrics and guardrail outcome, and `isSandbox` for a test run;
 *  - an executor streams TOKEN frames: every piece it hands the sink is an `output.text.delta` the
 *    moment it arrives, and the whole text is not repeated at the end;
 *  - a guardrail block fails the run as `GUARDRAIL_BLOCKED` (not `INPUT_INVALID`) and `run.failed`
 *    carries the block's notices — every stored event still valid under the frozen contract;
 *  - `record()` writes a synchronous invocation as a terminal row in one write, and never throws.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { RUN_EVENTS_KEY, parseStoredRunEvent, runEventProblems } from '@arcaai/async-contract';
import { AgentRunService, type AgentRunOutcome } from '../agent-run.service';
import { AgentRunGuardrailBlockedError } from '../agent-run-guardrail';
import { FakeAgentRunRedis } from './fake-agent-run-redis';
import { FakeWorkflowRunRepository } from './fake-workflow-run-repository';

const TENANT = '50000000-0000-0000-0000-000000000000';
const overlay = JSON.parse(readFileSync(join(__dirname, '../../../../../../tests/contracts', 'guardrail-run-events.fixture.json'), 'utf-8'));
const warning = (overlay.notices as Record<string, unknown>[]).find((notice) => notice.type === 'guardrail.warning') as Record<string, unknown>;
const blocked = (overlay.notices as Record<string, unknown>[]).find((notice) => notice.type === 'guardrail.blocked') as Record<string, unknown>;

let redis: FakeAgentRunRedis;
let repository: FakeWorkflowRunRepository;
const settings = { resolvePlatform: vi.fn(() => ({ value: 24 })), resolve: vi.fn(() => ({ value: 30 })) };
const service = () => new AgentRunService(repository as never, redis as never, settings as never);
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

const metrics = {
  latencyMs: 812,
  ttftMs: 140,
  inputTokens: 12,
  outputTokens: 4,
  costEstimate: { amount: 0.0021, currency: 'USD' },
  provider: 'lm-studio',
  model: 'gemma',
};

function startInput(
  execute: AgentRunOutcome | ((signal: AbortSignal, sink: { textDelta(text: string): void }) => Promise<AgentRunOutcome>),
  over = {},
) {
  return {
    tenantId: TENANT,
    slug: 'scribe',
    agentVersionId: 'agent-v3',
    versionNumber: 3,
    task: 'TEXT_GENERATION' as const,
    body: { message: 'Patient Jane Roe has chest pain.' },
    principal: { type: 'user' as const, id: 'user-1' },
    execute: typeof execute === 'function' ? execute : async () => execute,
    ...over,
  };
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
  vi.clearAllMocks();
});

describe('the run row is a ledger entry', () => {
  it('keeps the input beside the output, the source, the metrics and a passed guardrail', async () => {
    const { state } = await service().start(
      startInput({ output: { text: 'The note.' }, tokens: { in: 12, out: 4 }, metrics, guardrail: { notices: [], blockedCode: null } }),
    );
    await flush();
    const row = repository.rowOf(state.runId) as Record<string, any>;
    expect(row.resultRef).toEqual({ kind: 'inline', value: { text: 'The note.' }, input: { message: 'Patient Jane Roe has chest pain.' } });
    expect(row.isSandbox).toBe(false);
    expect(row.metaData).toMatchObject({ runSource: 'run', runMetrics: metrics, guardrail: { outcome: 'passed', code: null, notices: [] } });
    // The run resource reads exactly what it read before.
    expect((await service().get(TENANT, 'scribe', state.runId)).output).toEqual({ text: 'The note.' });
  });

  it('records the input while RUNNING too (a stuck run still shows what it was asked)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { state } = await service().start(
      startInput(async () => {
        await gate;
        return { output: { text: 'x' }, tokens: { in: 1, out: 1 } };
      }),
    );
    expect((repository.rowOf(state.runId) as Record<string, any>).resultRef).toEqual({
      kind: 'inline',
      value: null,
      input: { message: 'Patient Jane Roe has chest pain.' },
    });
    release();
    await flush();
  });

  it('a test run is a sandbox row', async () => {
    const { state } = await service().start(startInput({ output: { text: 'x' }, tokens: { in: 1, out: 1 } }, { test: true }));
    await flush();
    expect((repository.rowOf(state.runId) as Record<string, any>).isSandbox).toBe(true);
  });

  it('warn notices land on the row and on run.completed', async () => {
    const { state } = await service().start(
      startInput({ output: { text: 'x' }, tokens: { in: 1, out: 1 }, guardrail: { notices: [warning], blockedCode: null } }),
    );
    await flush();
    expect((repository.rowOf(state.runId) as Record<string, any>).metaData.guardrail).toEqual({ outcome: 'warned', code: null, notices: [warning] });
    const completed = storedEvents(state.runId).find((event) => event.type === 'run.completed');
    expect((completed?.data as Record<string, unknown>).guardrailNotices).toEqual([warning]);
  });
});

describe('token frames', () => {
  it('streams every piece as an output.text.delta as it arrives, and does not repeat the text at the end', async () => {
    const { state } = await service().start(
      startInput(async (_signal, sink) => {
        sink.textDelta('The ');
        sink.textDelta('note');
        sink.textDelta('.');
        return { output: { text: 'The note.' }, tokens: { in: 3, out: 3 } };
      }),
    );
    await flush();
    const events = storedEvents(state.runId);
    expect(events.map((event) => event.type)).toEqual([
      'run.started',
      'node.started',
      'output.text.delta',
      'output.text.delta',
      'output.text.delta',
      'node.completed',
      'run.completed',
    ]);
    const text = events.filter((event) => event.type === 'output.text.delta').map((event) => (event.data as { text: string }).text);
    expect(text.join('')).toBe('The note.');
    for (const event of events) expect(runEventProblems(event, { runKind: 'agent', plane: 'public' })).toEqual([]);
  });

  it('an executor that streams nothing still gets the one whole-text delta (blocking executors are unchanged)', async () => {
    const { state } = await service().start(startInput({ output: { text: 'Whole.' }, tokens: { in: 1, out: 1 } }));
    await flush();
    const deltas = storedEvents(state.runId).filter((event) => event.type === 'output.text.delta');
    expect(deltas.map((event) => (event.data as { text: string }).text)).toEqual(['Whole.']);
  });

  it('a delta after the run left RUNNING is dropped', async () => {
    let sinkRef!: { textDelta(text: string): void };
    const { state } = await service().start(
      startInput(async (_signal, sink) => {
        sinkRef = sink;
        return { output: { text: 'a' }, tokens: { in: 1, out: 1 } };
      }),
    );
    await flush();
    sinkRef.textDelta('late');
    await flush();
    expect(storedEvents(state.runId).filter((event) => event.type === 'output.text.delta')).toHaveLength(1);
  });
});

describe('guardrail details on run.failed', () => {
  it('a blocked context judge (422 CONTENT_BLOCKED_NOT_MEDICAL) fails as GUARDRAIL_BLOCKED, not INPUT_INVALID', async () => {
    const { state } = await service().start(
      startInput(async () => {
        throw new UnprocessableEntityException({ code: 'CONTENT_BLOCKED_NOT_MEDICAL', message: 'blocked' });
      }),
    );
    await flush();
    const run = await service().get(TENANT, 'scribe', state.runId);
    expect(run.status).toBe('FAILED');
    expect(run.error?.code).toBe('GUARDRAIL_BLOCKED');
    const row = repository.rowOf(state.runId) as Record<string, any>;
    expect(row.metaData.guardrail).toEqual({ outcome: 'blocked', code: 'CONTENT_BLOCKED_NOT_MEDICAL', notices: [] });
    expect(row.resultRef).toEqual({ kind: 'inline', value: null, input: { message: 'Patient Jane Roe has chest pain.' } });
    const failed = storedEvents(state.runId).find((event) => event.type === 'run.failed');
    expect(failed?.data).toMatchObject({ error: { code: 'GUARDRAIL_BLOCKED' } });
  });

  it('a stream block carries its notices on run.failed — the frame stays valid', async () => {
    const { state } = await service().start(
      startInput(async () => {
        throw new AgentRunGuardrailBlockedError('CONTENT_BLOCKED', [blocked]);
      }),
    );
    await flush();
    const events = storedEvents(state.runId);
    const failed = events.find((event) => event.type === 'run.failed');
    expect(failed?.data).toMatchObject({ error: { code: 'GUARDRAIL_BLOCKED' }, guardrailNotices: [blocked] });
    for (const event of events) expect(runEventProblems(event, { runKind: 'agent', plane: 'public' })).toEqual([]);
    expect((repository.rowOf(state.runId) as Record<string, any>).metaData.guardrail).toEqual({
      outcome: 'blocked',
      code: 'CONTENT_BLOCKED',
      notices: [blocked],
    });
  });

  it('a TEXT 422 problem relayed as an axios error is a block with its notice', async () => {
    const { state } = await service().start(
      startInput(async () => {
        throw Object.assign(new Error('Request failed with status code 422'), {
          isAxiosError: true,
          response: { status: 422, data: { error_code: 'CONTENT_BLOCKED', type: 'urn:hope:problem:guardrail-blocked', guardrailNotice: blocked } },
        });
      }),
    );
    await flush();
    const failed = storedEvents(state.runId).find((event) => event.type === 'run.failed');
    expect(failed?.data).toMatchObject({ error: { code: 'GUARDRAIL_BLOCKED' }, guardrailNotices: [blocked] });
  });

  it('a non-guardrail failure is unchanged and carries no notices', async () => {
    const { state } = await service().start(
      startInput(async () => {
        throw new UnprocessableEntityException({ code: 'SOMETHING_ELSE' });
      }),
    );
    await flush();
    const failed = storedEvents(state.runId).find((event) => event.type === 'run.failed');
    expect(failed?.data).toMatchObject({ error: { code: 'INPUT_INVALID' } });
    expect((failed?.data as Record<string, unknown>).guardrailNotices).toBeUndefined();
  });
});

describe('record() — a synchronous invocation as a terminal ledger row', () => {
  it('writes one COMPLETED row with everything the history needs, and no stream events', async () => {
    const startedAt = new Date(Date.now() - 900);
    const runId = await service().record({
      tenantId: TENANT,
      slug: 'scribe',
      agentVersionId: 'agent-v3',
      versionNumber: 3,
      task: 'TEXT_GENERATION',
      body: { message: 'hi' },
      principal: { type: 'apiKey', id: 'key-1' },
      test: true,
      startedAt,
      outcome: { status: 'COMPLETED', output: { text: 'hello' }, metrics, guardrail: { notices: [warning], blockedCode: null } },
    });
    expect(typeof runId).toBe('string');
    const row = repository.rowOf(runId as string) as Record<string, any>;
    expect(row).toMatchObject({ kind: 'AGENT', status: 'COMPLETED', isSandbox: true, agentSlug: 'scribe', agentVersionNumber: 3 });
    expect(row.durationMs).toBeGreaterThanOrEqual(900);
    expect(row.resultRef).toEqual({ kind: 'inline', value: { text: 'hello' }, input: { message: 'hi' } });
    expect(row.metaData).toMatchObject({
      agentTask: 'TEXT_GENERATION',
      runSource: 'invocation',
      startedBy: { type: 'apiKey', id: 'key-1' },
      runMetrics: metrics,
      guardrail: { outcome: 'warned', notices: [warning] },
    });
    expect(redis.streams.size).toBe(0);
  });

  it('a failed invocation keeps its fixed code (a block becomes GUARDRAIL_BLOCKED)', async () => {
    const runId = await service().record({
      tenantId: TENANT,
      slug: 'scribe',
      agentVersionId: 'agent-v3',
      versionNumber: 3,
      task: 'TEXT_GENERATION',
      body: { message: 'hi' },
      principal: null,
      startedAt: new Date(),
      outcome: { status: 'FAILED', error: new UnprocessableEntityException({ code: 'CONTENT_BLOCKED_NOT_MEDICAL' }) },
    });
    const row = repository.rowOf(runId as string) as Record<string, any>;
    expect(row).toMatchObject({ status: 'FAILED', firstErrorCode: 'GUARDRAIL_BLOCKED', failedNodeCount: 1 });
    expect(row.metaData.guardrail).toMatchObject({ outcome: 'blocked', code: 'CONTENT_BLOCKED_NOT_MEDICAL' });
    expect(row.resultRef).toEqual({ kind: 'inline', value: null, input: { message: 'hi' } });
  });

  it('a client that hung up is CANCELED', async () => {
    const runId = await service().record({
      tenantId: TENANT,
      slug: 'scribe',
      agentVersionId: 'agent-v3',
      versionNumber: 3,
      task: 'TEXT_GENERATION',
      body: {},
      principal: null,
      startedAt: new Date(),
      outcome: { status: 'CANCELED', output: { text: 'partial' } },
    });
    expect(repository.rowOf(runId as string)).toMatchObject({ status: 'CANCELED' });
  });

  it('never throws: a ledger failure answers null', async () => {
    repository.create = vi.fn(async () => {
      throw new Error('db down');
    }) as never;
    await expect(
      service().record({
        tenantId: TENANT,
        slug: 'scribe',
        agentVersionId: 'agent-v3',
        versionNumber: 3,
        task: 'TEXT_GENERATION',
        body: {},
        principal: null,
        startedAt: new Date(),
        outcome: { status: 'COMPLETED', output: { text: 'x' } },
      }),
    ).resolves.toBeNull();
  });
});
