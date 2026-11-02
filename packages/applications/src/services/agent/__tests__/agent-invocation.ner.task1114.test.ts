/**
 * TASK-1114 OD-12 / AC-16 — the NER mapping keeps what apps/nlp already returns: each entity's
 * `assertion`, `normalizedText` and ontology `codes`, plus the response's `vitals` and
 * `model_version`. Additive only: an entity whose wire carries none of them maps exactly as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { AgentInvocationService, nerRunMetrics } from '../agent-invocation.service';

const TENANT = '50000000-0000-0000-0000-000000000001';

const post = vi.fn();
const httpService = { axiosRef: { post } } as never;
const configService = {
  get: vi.fn((key: string) => (key === 'NLP_URL' ? 'http://nlp.test' : 'http://text.test')),
} as never;
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
  applyGuardrailDecision: vi.fn((body: Record<string, unknown>) => body),
} as never;

function service(): AgentInvocationService {
  return new AgentInvocationService(httpService, configService, enrichment);
}

function nerPrimary(over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel {
  return {
    role: 'primary',
    slug: 'medical-ner',
    sourceUri: 'blaze999/Medical-NER',
    sourceRevision: 'main',
    localPath: '/mnt/models-bucket/medical-ner',
    wireModelId: null,
    checksum: null,
    format: 'SAFETENSOR',
    computeType: 'float32',
    provider: 'built-in',
    tenantId: '00000000-0000-0000-0000-000000000000',
    ...over,
  };
}

function nerAgent(
  over: { instruction?: Record<string, unknown> | null; parameters?: Record<string, unknown>; models?: ResolvedAgentModel[] } = {},
): ResolvedAgent {
  return {
    agentId: 'a1',
    agentVersionId: 'a1',
    slug: 'medical-ner',
    versionNumber: 1,
    task: 'NAMED_ENTITY_RECOGNITION',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'NAMED_ENTITY_RECOGNITION',
      service: null,
      model: { id: 'm1', slug: 'medical-ner', provider: 'built-in', taskType: 'TOKEN_CLASSIFICATION', wireModelId: null },
      fallbacks: [],
      instruction: over.instruction ?? null,
      resolvedPrompt: null,
      parameters: over.parameters ?? {},
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      outputSchema: { type: 'object', properties: { entities: { type: 'array' } }, required: ['entities'] },
      tools: [],
    },
    models: over.models ?? [nerPrimary()],
    guardrail: { enabled: true },
  } as unknown as ResolvedAgent;
}

const RICH_ENTITY = {
  id: 'e1',
  text: 'Metformin',
  normalized_text: 'metformin',
  entity_type: 'MEDICATION',
  confidence: 0.94,
  position: { start: 11, end: 20 },
  umls_cui: 'C0025598',
  snomed_code: '109081006',
  rxnorm_code: '6809',
  icd_code: null,
  loinc_code: null,
  assertion: 'HISTORICAL',
};

beforeEach(() => post.mockReset());

describe('TASK-1114 — invokeNer keeps assertion, codes, normalized text, vitals and model version', () => {
  it('maps assertion, normalizedText and the non-null ontology codes onto each entity', async () => {
    post.mockResolvedValue({
      data: { entities: [RICH_ENTITY], assertion_computed: true, model_version: 'medical-ner@2', inference_ms: 12, device: 'cpu' },
    });

    const result = await service().invokeNer(nerAgent(), TENANT, { text: 'Prescribed Metformin 500mg.' });

    expect(result.entities).toEqual([
      {
        text: 'Metformin',
        label: 'MEDICATION',
        start: 11,
        end: 20,
        score: 0.94,
        assertion: 'HISTORICAL',
        normalizedText: 'metformin',
        codes: { umls: 'C0025598', snomed: '109081006', rxnorm: '6809' },
      },
    ]);
    expect(result.modelVersion).toBe('medical-ner@2');
  });

  it('an assertion outside the closed vocabulary is dropped rather than relayed', async () => {
    post.mockResolvedValue({ data: { entities: [{ ...RICH_ENTITY, assertion: 'MAYBE' }], assertion_computed: true, model_version: 'v' } });
    const [entity] = (await service().invokeNer(nerAgent(), TENANT, { text: 'x' })).entities;
    expect(entity).not.toHaveProperty('assertion');
  });

  it('returns vitals as name / value / unit, and null when apps/nlp found none', async () => {
    post.mockResolvedValue({
      data: {
        entities: [],
        model_version: 'v',
        vitals: { systolic: 120, diastolic: 80, heart_rate: 72, spo2: null, temperature_c: 37.2, weight_kg: null },
      },
    });
    const result = await service().invokeNer(nerAgent(), TENANT, { text: 'BP 120/80, HR 72, T 37.2' });
    expect(result.vitals).toEqual([
      { name: 'systolic', value: 120, unit: 'mmHg' },
      { name: 'diastolic', value: 80, unit: 'mmHg' },
      { name: 'heart_rate', value: 72, unit: 'bpm' },
      { name: 'temperature_c', value: 37.2, unit: '°C' },
    ]);

    post.mockResolvedValue({ data: { entities: [], model_version: 'v', vitals: null } });
    expect((await service().invokeNer(nerAgent(), TENANT, { text: 'x' })).vitals).toBeNull();
  });
});

describe('TASK-1114 — nerRunMetrics', () => {
  it('reports latency, inference time, device, characters and model version; no tokens and no cost', async () => {
    post.mockResolvedValue({ data: { entities: [], model_version: 'medical-ner@2', inference_ms: 12, device: 'cuda' } });
    const result = await service().invokeNer(nerAgent(), TENANT, { text: 'Prescribed Metformin.' });

    expect(nerRunMetrics(result, 'built-in')).toEqual({
      latencyMs: result.totalMs,
      ttftMs: null,
      inputTokens: null,
      outputTokens: null,
      costEstimate: null,
      provider: 'built-in',
      model: 'blaze999/Medical-NER',
      inferenceMs: 12,
      device: 'cuda',
      charCount: 'Prescribed Metformin.'.length,
      modelVersion: 'medical-ner@2',
    });
  });
});
