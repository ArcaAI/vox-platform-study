/**
 * TASK-1180 TS-15 — every log line written while an agent invocation runs
 * names the agent (`agentSlug`), without the call sites passing it: the
 * invocation binds it for its own duration, and it ends with the call.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent } from '@arcaai/types';
import { readAmbientContext } from '../../baseServices/logging/ambient-context';
import { AgentInvocationService } from '../agent-invocation.service';
import { admittingTextResolver } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '50000000-0000-0000-0000-000000000001';
const post = vi.fn();
const httpService = { axiosRef: { post } } as never;
const configService = { get: vi.fn((key: string) => (key === 'NLP_URL' ? 'http://nlp.test' : 'http://text.test')) } as never;
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
  applyGuardrailDecision: vi.fn((body: Record<string, unknown>) => body),
} as never;

const service = () => new AgentInvocationService(httpService, configService, enrichment, undefined, undefined, undefined, undefined, undefined, admittingTextResolver() as never);

const textAgent = {
  agentId: 'a2',
  agentVersionId: 'a2',
  slug: 'scribe',
  versionNumber: 1,
  task: 'TEXT_GENERATION',
  tenantId: TENANT,
  source: 'tenant',
  compiledConfig: {
    task: 'TEXT_GENERATION',
    service: 'llm',
    model: { id: 'm2', slug: 'lms-gemma', provider: 'lm-studio', taskType: 'TEXT_GENERATION', wireModelId: 'gemma-4' },
    fallbacks: [],
    instruction: null,
    resolvedPrompt: null,
    parameters: {},
    inputSchema: { type: 'object' },
    outputSchema: { type: 'string' },
    tools: [],
  },
  models: [],
  guardrail: { enabled: true },
} as unknown as ResolvedAgent;

const nerAgent = {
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
    outputSchema: { type: 'object' },
    tools: [],
  },
  models: [{ role: 'primary', slug: 'medical-ner', sourceUri: 'blaze999/Medical-NER', provider: 'built-in', tenantId: TENANT }],
  guardrail: { enabled: true },
} as unknown as ResolvedAgent;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('agentSlug is bound for the duration of an invocation (TASK-1180 TS-15)', () => {
  it('TEXT: lines written during the upstream call carry the agent slug; lines after do not', async () => {
    let during: string | undefined;
    post.mockImplementation(async () => {
      during = readAmbientContext().agentSlug;
      return { data: { content: 'ok' } };
    });

    await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking');

    expect(during).toBe('scribe');
    expect(readAmbientContext().agentSlug).toBeUndefined();
  });

  it('NER: the same', async () => {
    let during: string | undefined;
    post.mockImplementation(async () => {
      during = readAmbientContext().agentSlug;
      return { data: { entities: [] } };
    });

    await service().invokeNer(nerAgent, TENANT, { text: 'chest pain' });

    expect(during).toBe('medical-ner');
  });
});
