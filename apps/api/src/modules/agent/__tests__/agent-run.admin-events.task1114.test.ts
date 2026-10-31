/**
 * TASK-1114 OD-6 / AC-5 / AC-6 — a gateway agent run writes the ADMIN debug events of its one model
 * call to its v2 stream, so the Studio's Run Inspector can show it:
 *
 *  - `prompt.composed` when the gateway recorded the composed prompt — SIZES and the record id,
 *    never content;
 *  - `model.request` once, when provider and model are known;
 *  - `model.response` EXACTLY ONCE per call settle (ok, error or cancelled), with the frozen schema
 *    fields the run has (latency, ttft, tokens, cost, NER runtime facts).
 *
 * Around the invocation the run sets a fresh uuidv7 in CLS `composedPromptId` (the gateway recorder
 * stores the record under it) and the SAME id rides on the events.
 *
 * These are admin-audience events: the PUBLIC plane (`toPublicRunEvent`, applied by the business
 * `GET /agents/:slug/runs/:runId/events` route to every stored event) never delivers them.
 *
 * `model.response` is not yet in this worktree's resolved `@arcaai/async-contract` (lane L-PROTO adds
 * it), so its append is asserted on what the service HANDS the sequencer (`events.append`).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClsServiceManager } from 'nestjs-cls';
import { RUN_EVENTS_KEY, parseStoredRunEvent, toPublicRunEvent, type RunEventV2 } from '@arcaai/async-contract';
import { AgentRunService, type AgentRunExecutor, type AgentRunOutcome } from '../agent-run.service';
import { FakeAgentRunRedis } from './fake-agent-run-redis';
import { FakeWorkflowRunRepository } from './fake-workflow-run-repository';

const TENANT = '50000000-0000-0000-0000-000000000000';
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ADMIN_TYPES = ['prompt.composed', 'model.request', 'model.response'];

let redis: FakeAgentRunRedis;
let repository: FakeWorkflowRunRepository;
const settings = { resolvePlatform: vi.fn(() => ({ value: 24 })), resolve: vi.fn(() => ({ value: 30 })) };
const cls = ClsServiceManager.getClsService();

type Appended = { type: string; nodeId?: string; data: Record<string, unknown>; dedupeKey?: string };

function service(): { svc: AgentRunService; appended: Appended[] } {
  const svc = new AgentRunService(repository as never, redis as never, settings as never, cls as never);
  const appended: Appended[] = [];
  const original = svc.events.append.bind(svc.events);
  vi.spyOn(svc.events, 'append').mockImplementation(async (input) => {
    appended.push(input as unknown as Appended);
    return original(input);
  });
  return { svc, appended };
}

const metrics = {
  latencyMs: 812,
  ttftMs: 140,
  inputTokens: 120,
  outputTokens: 40,
  costEstimate: { amount: 0.0042, currency: 'USD' },
  provider: 'lm-studio',
  model: 'gemma-3',
};

/** What the gateway's ComposedPromptRecorder does at egress: read the CLS id, tell the observer. */
function recordComposedPrompt(system: string, user: string): string | undefined {
  const id = cls.get('composedPromptId') as string | undefined;
  const observer = cls.get('composedPromptObserver') as ((o: unknown) => void) | undefined;
  if (id && observer) observer({ id, provider: 'lm-studio', locality: 'local', phase: 'invoke', systemChars: system.length, userChars: user.length });
  return id;
}

function startInput(execute: AgentRunExecutor, over: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    slug: 'scribe',
    agentVersionId: 'agent-v3',
    versionNumber: 3,
    task: 'TEXT_GENERATION' as const,
    body: { message: 'Patient Jane Roe has chest pain.' },
    execute,
    ...over,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function stored(runId: string): RunEventV2[] {
  return (redis.streams.get(RUN_EVENTS_KEY(runId)) ?? []).map(([, fields]) => {
    const parsed = parseStoredRunEvent(runId, fields);
    if (parsed.kind !== 'event') throw new Error(`stored entry is ${parsed.kind}`);
    return parsed.event;
  });
}

const ofType = (appended: Appended[], type: string) => appended.filter((event) => event.type === type);

beforeEach(() => {
  redis = new FakeAgentRunRedis();
  repository = new FakeWorkflowRunRepository();
  vi.clearAllMocks();
});

describe('TEXT_GENERATION run — ok', () => {
  it('emits prompt.composed (sizes + id) at egress, then model.request + ONE model.response at settle (model named by the metrics)', async () => {
    const { svc, appended } = service();
    let recordedUnder: string | undefined;
    const { state } = await svc.start(
      startInput(async (_signal, sink) => {
        recordedUnder = recordComposedPrompt('SYSTEM: you are a scribe for Jane Roe', 'Patient Jane Roe has chest pain.');
        sink.textDelta('The ');
        sink.textDelta('note.');
        return { output: { text: 'The note.' }, tokens: { in: 120, out: 40 }, metrics };
      }),
    );
    await flush();

    expect(recordedUnder).toMatch(UUID_V7);
    const types = appended.map((event) => event.type);
    expect(types).toEqual([
      'run.started',
      'node.started',
      'prompt.composed',
      'output.text.delta',
      'output.text.delta',
      // No up-front target: the model is known only once TEXT reports who served the call.
      'model.request',
      'model.response',
      'node.completed',
      'run.completed',
    ]);
    for (const event of appended.filter((e) => ADMIN_TYPES.includes(e.type))) expect(event.nodeId).toBe('agent');

    const [composed] = ofType(appended, 'prompt.composed');
    expect(composed.data).toEqual({
      layers: [
        { name: 'instruction', chars: 'SYSTEM: you are a scribe for Jane Roe'.length },
        { name: 'data', chars: 'Patient Jane Roe has chest pain.'.length },
      ],
      charsTotal: 'SYSTEM: you are a scribe for Jane Roe'.length + 'Patient Jane Roe has chest pain.'.length,
      selected: [],
      excluded: [],
      blocks: [],
      composedPromptId: recordedUnder,
    });
    // Sizes and ids only — never content.
    expect(JSON.stringify(ofType(appended, 'prompt.composed'))).not.toContain('Jane Roe');

    expect(ofType(appended, 'model.request')[0].data).toEqual({ provider: 'lm-studio', model: 'gemma-3', attempt: 1, fallback: false, stream: true });
    const responses = ofType(appended, 'model.response');
    expect(responses).toHaveLength(1);
    expect(responses[0].data).toEqual({
      attempt: 1,
      provider: 'lm-studio',
      model: 'gemma-3',
      outcome: 'ok',
      ttftMs: 140,
      latencyMs: 812,
      tokens: { in: 120, out: 40 },
      costEstimate: { amount: 0.0042, currency: 'USD' },
      composedPromptId: recordedUnder,
    });
  });

  it('a fresh composedPromptId per invocation; the CLS key is scoped to the invocation', async () => {
    const { svc } = service();
    const ids: (string | undefined)[] = [];
    const exec: AgentRunExecutor = async () => {
      ids.push(recordComposedPrompt('s', 'u'));
      return { output: { text: 'x' }, tokens: { in: 1, out: 1 }, metrics };
    };
    await cls.run(async () => {
      await svc.start(startInput(exec));
      await svc.start(startInput(exec));
      await flush();
      expect(cls.get('composedPromptId')).toBeUndefined();
    });
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(UUID_V7);
    expect(ids[1]).toMatch(UUID_V7);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('the stored admin events are valid v2 events and are NEVER delivered on the public plane', async () => {
    const { svc, appended } = service();
    const { state } = await svc.start(
      startInput(async () => {
        recordComposedPrompt('s', 'u');
        return { output: { text: 'x' }, tokens: { in: 1, out: 1 }, metrics };
      }),
    );
    await flush();
    const events = stored(state.runId);
    // prompt.composed and model.request are stored (vis=admin) by the sequencer…
    expect(events.map((event) => event.type)).toEqual(expect.arrayContaining(['prompt.composed', 'model.request']));
    const vis = redis.entries(RUN_EVENTS_KEY(state.runId)).filter((entry) => ADMIN_TYPES.includes(entry.type));
    for (const entry of vis) expect(entry.vis).toBe('admin');
    // …and the business plane's filter drops every one of them; model.response included.
    for (const event of events.filter((e) => ADMIN_TYPES.includes(e.type))) expect(toPublicRunEvent(event)).toBeNull();
    const [response] = ofType(appended, 'model.response');
    expect(toPublicRunEvent({ seq: 99, runId: state.runId, ts: new Date().toISOString(), ...response } as unknown as RunEventV2)).toBeNull();
    // The public events the run always wrote still pass.
    const publicTypes = events.map((event) => toPublicRunEvent(event)).filter((event): event is RunEventV2 => event !== null).map((event) => event.type);
    expect(publicTypes).toEqual(['run.started', 'node.started', 'output.text.delta', 'node.completed', 'run.completed']);
  });

  it('a target the executor declares up front supplies model.request before the result; connection facts ride on model.response', async () => {
    const { svc, appended } = service();
    await svc.start(
      startInput(
        async () => {
          recordComposedPrompt('s', 'u');
          return {
            output: { text: 'x' },
            tokens: { in: 1, out: 1 },
            metrics: { ...metrics, provider: null, model: null },
            call: { finishReason: 'stop', requestId: 'req-1' },
          } satisfies AgentRunOutcome;
        },
        { model: { provider: 'azure', model: 'gpt-4o', stream: true, connectionId: 'conn-1', fundingTier: 'byok' } },
      ),
    );
    await flush();
    expect(ofType(appended, 'model.request')[0].data).toEqual({ provider: 'azure', model: 'gpt-4o', attempt: 1, fallback: false, stream: true });
    expect(ofType(appended, 'model.response')[0].data).toMatchObject({
      provider: 'azure',
      model: 'gpt-4o',
      connectionId: 'conn-1',
      fundingTier: 'byok',
      finishReason: 'stop',
      requestId: 'req-1',
      outcome: 'ok',
    });
  });
});

describe('TEXT_GENERATION run — error and cancel', () => {
  it('a failed call settles ONE model.response { outcome: error, errorCode } before node.failed', async () => {
    const { svc, appended } = service();
    await svc.start(
      startInput(
        async () => {
          recordComposedPrompt('s', 'u');
          throw new Error('provider exploded with Jane Roe');
        },
        { model: { provider: 'azure', model: 'gpt-4o', stream: true } },
      ),
    );
    await flush();
    const types = appended.map((event) => event.type);
    expect(types.indexOf('model.response')).toBeLessThan(types.indexOf('node.failed'));
    const responses = ofType(appended, 'model.response');
    expect(responses).toHaveLength(1);
    expect(responses[0].data).toMatchObject({ outcome: 'error', errorCode: 'INTERNAL_ERROR', provider: 'azure', model: 'gpt-4o', attempt: 1 });
    expect(typeof responses[0].data.latencyMs).toBe('number');
    expect(JSON.stringify(responses)).not.toContain('Jane Roe');
  });

  it('a cancelled call settles ONE model.response { outcome: cancelled } before run.cancelled', async () => {
    const { svc, appended } = service();
    const { state } = await svc.start(
      startInput(
        (signal) =>
          new Promise<AgentRunOutcome>((_resolve, reject) => {
            recordComposedPrompt('s', 'u');
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
        { model: { provider: 'azure', model: 'gpt-4o', stream: true } },
      ),
    );
    await flush();
    await svc.cancel(TENANT, 'scribe', state.runId);
    await flush();
    const types = appended.map((event) => event.type);
    expect(ofType(appended, 'model.response')).toHaveLength(1);
    expect(ofType(appended, 'model.response')[0].data).toMatchObject({ outcome: 'cancelled' });
    expect(types.indexOf('model.response')).toBeLessThan(types.indexOf('run.cancelled'));
  });

  it('a run that cannot name its model emits no model.request / model.response — nothing is invented', async () => {
    const { svc, appended } = service();
    await svc.start(startInput(async () => ({ output: { text: 'x' }, tokens: { in: 1, out: 1 } })));
    await flush();
    expect(appended.map((event) => event.type)).toEqual(['run.started', 'node.started', 'output.text.delta', 'node.completed', 'run.completed']);
  });
});

describe('NAMED_ENTITY_RECOGNITION run', () => {
  it('model.request + ONE model.response with the NER runtime facts; no prompt.composed and no token count', async () => {
    const { svc, appended } = service();
    await svc.start(
      startInput(
        async () =>
          ({
            output: { entities: [] },
            tokens: { in: 0, out: 0 },
            call: { inferenceMs: 37, device: 'cuda', modelVersion: 'ner-v4' },
          }) satisfies AgentRunOutcome,
        { task: 'NAMED_ENTITY_RECOGNITION', model: { provider: 'hope-nlp', model: 'clinical-ner', stream: false } },
      ),
    );
    await flush();
    const types = appended.map((event) => event.type);
    expect(types).not.toContain('prompt.composed');
    expect(types.indexOf('model.request')).toBeLessThan(types.indexOf('model.response'));
    expect(ofType(appended, 'model.request')[0].data).toEqual({ provider: 'hope-nlp', model: 'clinical-ner', attempt: 1, fallback: false, stream: false });
    const responses = ofType(appended, 'model.response');
    expect(responses).toHaveLength(1);
    expect(responses[0].data).toMatchObject({ outcome: 'ok', inferenceMs: 37, device: 'cuda', modelVersion: 'ner-v4', provider: 'hope-nlp' });
    expect(responses[0].data).not.toHaveProperty('tokens');
    expect(responses[0].data).not.toHaveProperty('composedPromptId');
  });
});
