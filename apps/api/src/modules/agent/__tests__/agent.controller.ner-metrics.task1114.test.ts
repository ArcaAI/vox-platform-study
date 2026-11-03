/**
 * TASK-1114 OD-12 / AC-16 — the published NER answer (`POST /agents/:slug/invocations`) carries
 * `vitals` and `metrics{latencyMs, inferenceMs, device, charCount, modelVersion}` next to the
 * unchanged `output.entities`. Additive only: the envelope's existing fields are untouched.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';

const TENANT = '50000000-0000-0000-0000-000000000000';
const RESOLVED = {
  agentId: 'a-ner',
  agentVersionId: 'a-ner',
  slug: 'medical-ner',
  versionNumber: 1,
  task: 'NAMED_ENTITY_RECOGNITION',
  tenantId: TENANT,
  source: 'explicit',
  compiledConfig: { model: { slug: 'medical-ner', provider: 'built-in' }, parameters: {} },
  models: [],
};

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => void (res.body = body)),
  };
  return res;
}

describe('POST /agents/:slug/invocations — NER vitals and metrics (TASK-1114)', () => {
  it('answers vitals and the NER run metrics beside the unchanged entities', async () => {
    const entities = [{ text: 'BP', label: 'VITAL', start: 0, end: 2, assertion: 'PRESENT' }];
    const invocation = {
      inputProblems: vi.fn(() => []),
      invokeNer: vi.fn(async () => ({
        entities,
        model: 'blaze999/Medical-NER',
        charCount: 10,
        inferenceMs: 12,
        totalMs: 30,
        device: 'cpu',
        vitals: [{ name: 'systolic', value: 120, unit: 'mmHg' }],
        modelVersion: 'medical-ner@2',
      })),
    };
    const controller = new AgentController(
      {} as never,
      { resolve: vi.fn(async () => RESOLVED) } as never,
      invocation as never,
      { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)) } as never,
      {} as never,
      { getConfigValue: () => '' } as never,
    );
    const res = fakeRes();
    await controller.invoke('medical-ner', { text: 'BP 120/80.' }, res as never, undefined);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      agentSlug: 'medical-ner',
      output: { entities },
      provider: 'built-in',
      model: 'blaze999/Medical-NER',
      usage: null,
      vitals: [{ name: 'systolic', value: 120, unit: 'mmHg' }],
      metrics: {
        latencyMs: 30,
        ttftMs: null,
        inputTokens: null,
        outputTokens: null,
        costEstimate: null,
        provider: 'built-in',
        model: 'blaze999/Medical-NER',
        inferenceMs: 12,
        device: 'cpu',
        charCount: 10,
        modelVersion: 'medical-ner@2',
      },
    });
  });

  it('TASK-1123 OD-3 — says whether the assertion pass ran, and carries spans the validators removed', async () => {
    const rejected = { text: 'Not', label: 'LAB_VALUE', start: 0, end: 3 };
    const invocation = {
      inputProblems: vi.fn(() => []),
      invokeNer: vi.fn(async () => ({
        entities: [],
        model: 'blaze999/Medical-NER',
        charCount: 3,
        inferenceMs: 1,
        totalMs: 2,
        device: 'cpu',
        vitals: null,
        modelVersion: null,
        assertionComputed: false,
        rejectedEntities: [rejected],
      })),
    };
    const controller = new AgentController(
      {} as never,
      { resolve: vi.fn(async () => RESOLVED) } as never,
      invocation as never,
      { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)) } as never,
      {} as never,
      { getConfigValue: () => '' } as never,
    );
    const res = fakeRes();
    await controller.invoke('medical-ner', { text: 'Not' }, res as never, undefined);
    expect(res.body).toMatchObject({ assertionComputed: false, rejectedEntities: [rejected] });
  });
});
