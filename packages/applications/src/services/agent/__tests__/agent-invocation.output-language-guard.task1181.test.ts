/**
 * TASK-1181 (§5.2, AC-3) — `invokeText` sends `output_language` ONLY when its caller says the
 * invocation writes a NOTE (`options.outputLanguage`, today the comprehensive summary), and hands
 * TEXT's `stats.output_language.status` back so that caller can flag the note it persists. Every
 * other invocation (the fact ledger, the agent playground and the public invoke route) sends nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent } from '@arcaai/types';
import { AgentInvocationService } from '../agent-invocation.service';
import { admittingTextResolver } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '50000000-0000-0000-0000-000000000001';
const post = vi.fn();
const httpService = { axiosRef: { post } } as never;
const configService = { get: vi.fn(() => 'http://text.test') } as never;
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
};

const service = () => new AgentInvocationService(httpService, configService, enrichment as never, undefined, undefined, undefined, undefined, undefined, admittingTextResolver() as never);

const textAgent = {
  agentId: 'a2',
  agentVersionId: 'a2',
  slug: 'fact-ledger-extraction',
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

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: { content: 'ok' } });
});

describe('invokeText — TASK-1181 output_language', () => {
  it('a note-writing caller: the body carries the field it was given', async () => {
    await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking', { outputLanguage: { tag: 'en', enforce: true } });
    expect((post.mock.calls.at(-1)?.[1] as Record<string, unknown>).output_language).toEqual({ tag: 'en', enforce: true });
  });

  it('any other caller: no field', async () => {
    await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking', { attribution: { consultationId: 'c-1' } });
    expect(post.mock.calls.at(-1)?.[1]).not.toHaveProperty('output_language');
    await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking');
    expect(post.mock.calls.at(-1)?.[1]).not.toHaveProperty('output_language');
  });

  it('returns TEXT`s verdict', async () => {
    post.mockResolvedValue({ data: { content: 'ok', stats: { output_language: { status: 'unresolved' } } } });
    const result = await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking', { outputLanguage: { tag: 'en', enforce: true } });
    expect(result.outputLanguageStatus).toBe('unresolved');
  });

  it('no verdict answered → null', async () => {
    const result = await service().invokeText(textAgent, TENANT, { message: 'hi' }, 'blocking');
    expect(result.outputLanguageStatus).toBeNull();
  });
});
