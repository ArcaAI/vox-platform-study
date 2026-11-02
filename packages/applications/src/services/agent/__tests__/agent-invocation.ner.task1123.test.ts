/**
 * TASK-1123 AC-1, AC-2, AC-7, AC-9, AC-11 — the agent route forwards the model row's clinical
 * taxonomy, asks for label validation, and says when the assertion pass did not run (OD-3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { AgentInvocationService } from '../agent-invocation.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const TAXONOMY = {
  tokenClassifier: { assertionEnabled: true },
  assertion: { triggers: { ABSENT: ['no'] } },
  labelValidators: { LAB_VALUE: { acceptDigits: true } },
};

const post = vi.fn();
const service = (): AgentInvocationService =>
  new AgentInvocationService(
    { axiosRef: { post } } as never,
    { get: vi.fn((key: string) => (key === 'NLP_URL' ? 'http://nlp.test' : 'http://text.test')) } as never,
    {
      applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
      applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
      applyGuardrailDecision: vi.fn((body: Record<string, unknown>) => body),
    } as never,
  );

function agent(metaData?: unknown): ResolvedAgent {
  const primary = {
    role: 'primary',
    slug: 'medical-ner',
    sourceUri: 'blaze999/Medical-NER',
    sourceRevision: 'main',
    localPath: null,
    wireModelId: null,
    checksum: null,
    format: 'SAFETENSOR',
    computeType: 'float32',
    provider: 'built-in',
    tenantId: '00000000-0000-0000-0000-000000000000',
    ...(metaData ? { metaData } : {}),
  } as unknown as ResolvedAgentModel;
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
      instruction: null,
      resolvedPrompt: null,
      parameters: {},
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      outputSchema: { type: 'object', properties: { entities: { type: 'array' } }, required: ['entities'] },
      tools: [],
    },
    models: [primary],
    guardrail: { enabled: true },
  } as unknown as ResolvedAgent;
}

const WIRE_ENTITY = { text: 'wounds', entity_type: 'SIGN_SYMPTOM', confidence: 0.9, position: { start: 3, end: 9 }, assertion: 'ABSENT' };
const answer = (over: Record<string, unknown> = {}) => ({
  data: { entities: [WIRE_ENTITY], model_version: 'v', vitals: null, inference_ms: 4, device: 'cpu', ...over },
});
const bodySent = () => post.mock.calls[0]![1] as Record<string, unknown>;

beforeEach(() => post.mockReset());

describe('TASK-1123 — invokeNer', () => {
  it('AC-1 sends the row taxonomy unchanged and asks for label validation', async () => {
    post.mockResolvedValue(answer({ assertion_computed: true }));
    await service().invokeNer(agent({ clinicalTaxonomy: TAXONOMY }), TENANT, { text: 'No wounds' });
    expect(bodySent().clinical_taxonomy).toEqual(TAXONOMY);
    expect(bodySent().apply_label_validators).toBe(true);
  });

  it('AC-2 a row with no taxonomy sends none, and the response shows the pass did not run', async () => {
    post.mockResolvedValue(answer());
    const result = await service().invokeNer(agent(), TENANT, { text: 'No wounds' });
    expect(bodySent()).not.toHaveProperty('clinical_taxonomy');
    expect(bodySent()).not.toHaveProperty('apply_label_validators');
    expect(result.assertionComputed).toBe(false);
    // The schema default must not read as a finding.
    expect(result.entities[0]).not.toHaveProperty('assertion');
  });

  it('AC-2 keeps the assertion when the pass ran', async () => {
    post.mockResolvedValue(answer({ assertion_computed: true }));
    const result = await service().invokeNer(agent({ clinicalTaxonomy: TAXONOMY }), TENANT, { text: 'No wounds' });
    expect(result.assertionComputed).toBe(true);
    expect(result.entities[0]?.assertion).toBe('ABSENT');
  });

  it('AC-7 carries the spans the validators removed, so nothing is lost silently', async () => {
    const rejected = { text: 'Not', entity_type: 'LAB_VALUE', confidence: 0.46, position: { start: 0, end: 3 } };
    post.mockResolvedValue(answer({ assertion_computed: true, rejected_entities: [rejected] }));
    const result = await service().invokeNer(agent({ clinicalTaxonomy: TAXONOMY }), TENANT, { text: 'Not good' });
    expect(result.rejectedEntities).toEqual([{ text: 'Not', label: 'LAB_VALUE', start: 0, end: 3, score: 0.46 }]);
  });

  it('AC-9 no rejected spans means an empty list', async () => {
    post.mockResolvedValue(answer());
    const result = await service().invokeNer(agent(), TENANT, { text: 'No wounds' });
    expect(result.rejectedEntities).toEqual([]);
  });

  it('AC-11 maps codes and vitals once a taxonomy reaches the route', async () => {
    post.mockResolvedValue(answer({ assertion_computed: true, entities: [{ ...WIRE_ENTITY, rxnorm_code: '6809' }], vitals: { systolic: 138 } }));
    const result = await service().invokeNer(agent({ clinicalTaxonomy: TAXONOMY }), TENANT, { text: 'No wounds' });
    expect(result.entities[0]?.codes).toEqual({ rxnorm: '6809' });
    expect(result.vitals).toEqual([{ name: 'systolic', value: 138, unit: 'mmHg' }]);
  });
});
