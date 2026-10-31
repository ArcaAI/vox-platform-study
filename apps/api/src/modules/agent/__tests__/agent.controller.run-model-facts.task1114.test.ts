/**
 * TASK-1114 OD-6 — `POST /agents/:slug/runs` hands the run what its admin `model.request` /
 * `model.response` need: the resolved model target before the call, and (NER) the call's own
 * runtime facts at settle. Without them a failed TEXT run and every NER run emitted no model events.
 */
import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';
import { AgentRunService, type StartAgentRunInput } from '../agent-run.service';
import { FakeAgentRunRedis } from './fake-agent-run-redis';
import { FakeWorkflowRunRepository } from './fake-workflow-run-repository';
import { modeAwareInvokeText } from './fake-text-stream';

const TENANT = '50000000-0000-0000-0000-000000000000';

function resolvedFor(task: 'TEXT_GENERATION' | 'NAMED_ENTITY_RECOGNITION', fundingTier?: 'tenant' | 'platform') {
  const model =
    task === 'TEXT_GENERATION'
      ? { id: 'm', slug: 'gpt-x', provider: 'lm-studio', taskType: task }
      : { id: 'n', slug: 'medical-ner', provider: 'hope-nlp', taskType: task };
  return {
    agentId: 'a1',
    agentVersionId: 'a1',
    slug: 'scribe',
    versionNumber: 2,
    task,
    tenantId: TENANT,
    source: 'explicit',
    fundingTier,
    compiledConfig: {
      task,
      service: task === 'TEXT_GENERATION' ? 'llm' : null,
      model,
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
}

let redis: FakeAgentRunRedis;
let repository: FakeWorkflowRunRepository;

function make(resolved: ReturnType<typeof resolvedFor>) {
  const resolver = { resolve: vi.fn(async () => resolved) };
  const invocation = {
    inputProblems: vi.fn(() => [] as string[]),
    invokeText: vi.fn(modeAwareInvokeText({ text: 'The note.', provider: 'lm-studio', model: 'gpt-x', usage: { promptTokens: 10, completionTokens: 3 } })),
    invokeNer: vi.fn(async () => ({
      entities: [],
      vitals: null,
      model: 'medical-ner',
      charCount: 12,
      inferenceMs: 84,
      totalMs: 140,
      device: 'cpu',
      modelVersion: 'v3',
    })),
  };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'u1' } : undefined)) };
  const runs = new AgentRunService(repository as never, redis as never, { resolvePlatform: () => ({ value: 24 }), resolve: () => ({ value: 30 }) } as never);
  const start = vi.spyOn(runs, 'start');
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
    { available: () => true, readNow: vi.fn(async () => []), read: vi.fn(async () => []) } as never,
  );
  return { controller, start };
}

const startInput = (start: ReturnType<typeof make>['start']): StartAgentRunInput => start.mock.calls[0]![0] as StartAgentRunInput;

beforeEach(() => {
  redis = new FakeAgentRunRedis();
  repository = new FakeWorkflowRunRepository();
});

describe('POST /agents/:slug/runs — model facts for the admin model events', () => {
  it('a TEXT run names its resolved model target before the call (platform funding, streamed)', async () => {
    const { controller, start } = make(resolvedFor('TEXT_GENERATION'));
    await controller.startRun('scribe', { message: 'Summarise.' }, undefined);
    expect(startInput(start).model).toEqual({ provider: 'lm-studio', model: 'gpt-x', stream: true, fundingTier: 'platform' });
  });

  it('a tenant-funded agent is reported as BYO key', async () => {
    const { controller, start } = make(resolvedFor('TEXT_GENERATION', 'tenant'));
    await controller.startRun('scribe', { message: 'Summarise.' }, undefined);
    expect(startInput(start).model).toMatchObject({ fundingTier: 'byok' });
  });

  it('a NER run names its model and settles with the runtime facts', async () => {
    const { controller, start } = make(resolvedFor('NAMED_ENTITY_RECOGNITION'));
    await controller.startRun('scribe', { text: 'Chest pain.' }, undefined);
    const input = startInput(start);
    expect(input.model).toEqual({ provider: 'hope-nlp', model: 'medical-ner', stream: false, fundingTier: 'platform' });
    const outcome = await input.execute(new AbortController().signal, { textDelta: () => undefined });
    expect(outcome.call).toEqual({ provider: 'hope-nlp', model: 'medical-ner', inferenceMs: 84, device: 'cpu', modelVersion: 'v3' });
    expect(outcome.metrics).toMatchObject({ latencyMs: 140, inferenceMs: 84 });
  });
});
