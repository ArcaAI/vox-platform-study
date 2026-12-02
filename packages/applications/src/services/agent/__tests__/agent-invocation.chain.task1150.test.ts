/**
 * TASK-1150 AC-20 — a direct agent invocation falls back like every other text lane: the primary,
 * then the resolved chain. The chain is resolved only after a failure, so a call that works costs
 * no extra read, and a guardrail stop is never walked around.
 */
import { PassThrough, Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent } from '@arcaai/types';
import { AgentInvocationService } from '../agent-invocation.service';
import { PlatformDefaultsOffException } from '../platform-defaults-off.exception';

const TENANT = '50000000-0000-0000-0000-000000000001';
const post = vi.fn();
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
};
const textAgents = { resolveFromAgent: vi.fn(), admitPrimary: vi.fn() };

const agent = {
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
    model: { id: 'm2', slug: 'tenant-llm', provider: 'openai-compatible', taskType: 'TEXT_GENERATION', wireModelId: 'tenant-llm' },
    fallbacks: [],
    instruction: null,
    resolvedPrompt: null,
    parameters: { generation: { temperature: 0.2 } },
    inputSchema: { type: 'object' },
    outputSchema: { type: 'string' },
    tools: [],
  },
  models: [{ role: 'primary', slug: 'tenant-llm', wireModelId: 'tenant-llm', provider: 'openai-compatible', deploymentKind: 'SELF_HOSTED', tenantId: TENANT }],
} as unknown as ResolvedAgent;

const candidate = (kind: string, provider: string, deploymentKind: string, over: Record<string, unknown> = {}) => ({
  kind,
  agent: { slug: 'scribe', versionId: 'a2', versionNumber: 1, tenantId: TENANT, source: 'tenant' },
  modelSlug: `${provider}-model`,
  provider,
  model: `${provider}-wire`,
  deploymentKind,
  resolvedPrompt: null,
  instruction: null,
  parameters: { generation: { temperature: 0.2 } },
  tools: [],
  fundingTier: 'tenant',
  contextSchema: null,
  outputSchema: null,
  ...over,
});

const spec = (over: Record<string, unknown> = {}) => ({
  primary: {},
  fallback: {
    autoSwitch: true,
    chain: [
      candidate('tenant-default', 'openai', 'CLOUD', { providerOverride: { provider: 'openai', api_key: 'own', funding: 'tenant' } }),
      candidate('platform-default', 'lm-studio', 'SELF_HOSTED'),
    ],
    retry: { batch: { maxRetries: 3, totalBudgetMs: 600000 }, live: { maxRetries: 1, totalBudgetMs: 50 } },
    ...over,
  },
});

const providerDown = () => Object.assign(new Error('down'), { response: { status: 502, data: {} } });
const guardrailBlock = () =>
  Object.assign(new Error('blocked'), { response: { status: 422, data: { type: 'urn:hope:problem:guardrail-blocked' } } });
const ok = { data: { content: 'note', provider: 'p', model: 'm' } };

const settings = {
  resolveEffective: vi.fn(async (key: string) => ({ value: key.includes('live.totalBudgetMs') ? 2000 : key.includes('totalBudgetMs') ? 600000 : 1 })),
};

const service = (withChain = true) =>
  new AgentInvocationService(
    { axiosRef: { post } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    enrichment as never,
    { getSecretOptional: vi.fn().mockResolvedValue('t') } as never,
    undefined,
    undefined,
    undefined,
    settings as never,
    withChain ? (textAgents as never) : undefined,
  );

const bodies = () => post.mock.calls.map((call) => call[1] as Record<string, unknown>);
const hints = () => enrichment.applyTenantProviderOverrides.mock.calls.map((call) => call[1] as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks();
  textAgents.resolveFromAgent.mockResolvedValue(spec());
  textAgents.admitPrimary.mockResolvedValue({ available: true });
});

describe('TASK-1188 Phase 0 finding 7 — the PRIMARY passes the tenant model gate before it is called', () => {
  it('a primary the tenant may not use is never called; the chain serves (autoSwitch on)', async () => {
    textAgents.admitPrimary.mockResolvedValue({ available: false, reason: 'NOT_IN_PLAN' });
    post.mockResolvedValueOnce(ok);
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking');
    expect(textAgents.admitPrimary).toHaveBeenCalledWith(agent, TENANT);
    expect(bodies().map((b) => [b.provider, b.model])).toEqual([['openai', 'openai-wire']]);
    expect(result.candidateKind).toBe('tenant-default');
  });

  it('autoSwitch off: the refusal propagates and nothing is called', async () => {
    const refusal = Object.assign(new Error('MODEL_NOT_IN_PLAN'), { status: 409 });
    textAgents.admitPrimary.mockRejectedValue(refusal);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(refusal);
    expect(post).not.toHaveBeenCalled();
  });

  it('a refused primary with no candidate left fails as MODEL_NOT_IN_PLAN, never by calling the primary', async () => {
    textAgents.admitPrimary.mockResolvedValue({ available: false, reason: 'NOT_IN_PLAN' });
    textAgents.resolveFromAgent.mockResolvedValue(spec({ chain: [] }));
    const error = await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking').catch((e: unknown) => e);
    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(409);
    expect((error as { reason?: string }).reason).toBe('NOT_IN_PLAN');
    expect(post).not.toHaveBeenCalled();
  });

  it('a refused primary whose candidates all fail surfaces the last candidate failure, not a primary call', async () => {
    textAgents.admitPrimary.mockResolvedValue({ available: false, reason: 'MODEL_OPTED_OUT' });
    const last = providerDown();
    post.mockRejectedValueOnce(providerDown()).mockRejectedValueOnce(last);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(last);
    expect(bodies().map((b) => b.provider)).toEqual(['openai', 'lm-studio']);
  });
});

describe('AgentInvocationService.invokeText — blocking', () => {
  it('a call that works reads no chain', async () => {
    post.mockResolvedValueOnce(ok);
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking');
    expect(result.text).toBe('note');
    expect(textAgents.resolveFromAgent).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('candidateKind');
  });

  it('walks the chain in order, each candidate with its own model, provider and locality (AC-20, AC-17)', async () => {
    post.mockRejectedValueOnce(providerDown()).mockRejectedValueOnce(providerDown()).mockResolvedValueOnce(ok);
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking');
    expect(bodies().map((b) => [b.provider, b.model])).toEqual([
      ['openai-compatible', 'tenant-llm'],
      ['openai', 'openai-wire'],
      ['lm-studio', 'lm-studio-wire'],
    ]);
    expect(hints().map((h) => h.deploymentKind)).toEqual(['SELF_HOSTED', 'CLOUD', 'SELF_HOSTED']);
    expect(hints().map((h) => h.candidateKind ?? null)).toEqual([null, 'tenant-default', 'platform-default']);
    expect(result.candidateKind).toBe('platform-default');
  });

  it('a candidate spends its own connection', async () => {
    post.mockRejectedValueOnce(providerDown()).mockResolvedValueOnce(ok);
    await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking');
    expect(bodies()[1]?.provider_overrides).toEqual({ openai: { api_key: 'own', funding: 'tenant' } });
  });

  it('a fallback agent serves under its own prompt', async () => {
    textAgents.resolveFromAgent.mockResolvedValue(
      spec({
        chain: [
          candidate('fallback-agent', 'lm-studio', 'SELF_HOSTED', {
            agent: { slug: 'backup', versionId: 'b1', versionNumber: 4, tenantId: TENANT, source: 'tenant' },
            resolvedPrompt: { source: 'inline', content: 'BACKUP PROMPT' },
          }),
        ],
      }),
    );
    post.mockRejectedValueOnce(providerDown()).mockResolvedValueOnce(ok);
    await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking');
    expect(String(bodies()[1]?.system_prompt)).toContain('BACKUP PROMPT');
    expect(hints()[1]?.agentSlug).toBe('backup');
  });

  it('surfaces the ORIGINAL failure when every candidate loses', async () => {
    const original = providerDown();
    post.mockRejectedValueOnce(original).mockRejectedValue(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(original);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it('TASK-1168 AC-4 — every candidate lost with the platform default left out by the switch: PLATFORM_DEFAULTS_OFF', async () => {
    textAgents.resolveFromAgent.mockResolvedValue(spec({ chain: [candidate('tenant-default', 'openai', 'CLOUD')], platformDefaultsOff: true }));
    const original = providerDown();
    post.mockRejectedValueOnce(original).mockRejectedValue(providerDown());
    const error = await service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect((error as PlatformDefaultsOffException).getResponse()).toMatchObject({ code: 'PLATFORM_DEFAULTS_OFF', taskKey: 'text.generation' });
    expect((error as Error).cause).toBe(original);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('TASK-1168 — a chain the switch left empty is named PLATFORM_DEFAULTS_OFF too', async () => {
    textAgents.resolveFromAgent.mockRejectedValue(new PlatformDefaultsOffException('text.generation', 'scribe'));
    post.mockRejectedValueOnce(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBeInstanceOf(PlatformDefaultsOffException);
  });

  it('TASK-1168 — a spent budget is still named as the budget, not the switch', async () => {
    textAgents.resolveFromAgent.mockResolvedValue(
      spec({ platformDefaultsOff: true, retry: { batch: { maxRetries: 3, totalBudgetMs: 0 }, live: { maxRetries: 1, totalBudgetMs: 0 } } }),
    );
    post.mockRejectedValue(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toThrow('down');
  });

  it('never walks around a guardrail stop', async () => {
    const stop = guardrailBlock();
    post.mockRejectedValueOnce(stop);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(stop);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a guardrail stop on a fallback ends the walk too', async () => {
    const stop = guardrailBlock();
    post.mockRejectedValueOnce(providerDown()).mockRejectedValueOnce(stop);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(stop);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('does not walk when TEXT itself is unreachable, or when the caller aborted', async () => {
    const unreachable = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    post.mockRejectedValueOnce(unreachable);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(unreachable);
    const controller = new AbortController();
    controller.abort();
    post.mockRejectedValueOnce(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking', { signal: controller.signal })).rejects.toThrow('down');
    expect(textAgents.resolveFromAgent).not.toHaveBeenCalled();
  });

  it('autoSwitch off means no walk (AC-24)', async () => {
    textAgents.resolveFromAgent.mockResolvedValue(spec({ autoSwitch: false }));
    post.mockRejectedValue(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toThrow('down');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a spent budget starts no new candidate (AC-23)', async () => {
    textAgents.resolveFromAgent.mockResolvedValue(spec({ retry: { batch: { maxRetries: 3, totalBudgetMs: 0 }, live: { maxRetries: 1, totalBudgetMs: 0 } } }));
    post.mockRejectedValue(providerDown());
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toThrow('down');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a chain that will not resolve leaves the primary failure as it was', async () => {
    const original = providerDown();
    textAgents.resolveFromAgent.mockRejectedValue(new Error('resolver down'));
    post.mockRejectedValueOnce(original);
    await expect(service().invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toBe(original);
  });

  // TASK-1188 Phase 2 follow-up — with no text resolver wired there is no model gate, and the primary
  // used to be called unchecked. It now fails closed before anything is called.
  it('with no resolver wired nothing is called: 503 ELIGIBILITY_GATE_UNAVAILABLE', async () => {
    await expect(service(false).invokeText(agent, TENANT, { message: 'hi' }, 'blocking')).rejects.toMatchObject({
      status: 503,
      response: { code: 'ELIGIBILITY_GATE_UNAVAILABLE' },
    });
    expect(post).not.toHaveBeenCalled();
  });
});

const sse = (...frames: string[]) => Readable.from(frames.map((frame) => Buffer.from(frame)));
const read = async (stream: Readable) => {
  let out = '';
  for await (const chunk of stream) out += chunk.toString();
  return out;
};
const ERROR_FRAME = 'event: error\ndata: {"error":"Generation failed."}\n\n';
const CHUNK_FRAME = 'event: chunk\ndata: {"content":"hello"}\n\n';

describe('AgentInvocationService.invokeText — stream', () => {
  it('a refusal before the stream opens walks the chain', async () => {
    post.mockRejectedValueOnce(providerDown()).mockResolvedValueOnce({ data: sse(CHUNK_FRAME) });
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    expect(post).toHaveBeenCalledTimes(2);
    expect(result.candidateKind).toBe('tenant-default');
    expect(await read(result.stream as Readable)).toBe(CHUNK_FRAME);
  });

  it('a stream that fails before its first frame walks the chain, and the client sees only the one that served', async () => {
    post.mockResolvedValueOnce({ data: sse(ERROR_FRAME) }).mockResolvedValueOnce({ data: sse(': ping\n\n', CHUNK_FRAME) });
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    expect(post).toHaveBeenCalledTimes(2);
    expect(await read(result.stream as Readable)).toBe(`: ping\n\n${CHUNK_FRAME}`);
  });

  it('when every stream fails, the client gets the first error frame, as it always did', async () => {
    post.mockImplementation(async () => ({ data: sse(ERROR_FRAME) }));
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    expect(post).toHaveBeenCalledTimes(3);
    expect(await read(result.stream as Readable)).toBe(ERROR_FRAME);
    expect(result).not.toHaveProperty('candidateKind');
  });

  it('a guardrail rejection frame is never walked around', async () => {
    const rejected = 'event: error\ndata: {"error":"x","code":"GUARDRAIL_REJECTED"}\n\n';
    post.mockResolvedValueOnce({ data: sse(rejected) });
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    expect(post).toHaveBeenCalledTimes(1);
    expect(await read(result.stream as Readable)).toBe(rejected);
  });

  it('a failure after the first frame stays in the stream: nothing is switched mid-output', async () => {
    post.mockResolvedValueOnce({ data: sse(CHUNK_FRAME, ERROR_FRAME) });
    const result = await service().invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    expect(post).toHaveBeenCalledTimes(1);
    expect(await read(result.stream as Readable)).toBe(CHUNK_FRAME + ERROR_FRAME);
  });

  it('a first frame slower than the live budget is passed through, not held', async () => {
    const slow = new PassThrough();
    post.mockResolvedValueOnce({ data: slow });
    const shortLimit = {
      resolveEffective: vi.fn(async (key: string) => ({ value: key.includes('live.totalBudgetMs') ? 20 : key.includes('totalBudgetMs') ? 1000 : 1 })),
    };
    const svc = new AgentInvocationService(
      { axiosRef: { post } } as never,
      { get: vi.fn(() => 'http://text.test') } as never,
      enrichment as never,
      { getSecretOptional: vi.fn().mockResolvedValue('t') } as never,
      undefined,
      undefined,
      undefined,
      shortLimit as never,
      textAgents as never,
    );
    const result = await svc.invokeText(agent, TENANT, { message: 'hi' }, 'stream');
    slow.end(CHUNK_FRAME);
    expect(await read(result.stream as Readable)).toBe(CHUNK_FRAME);
  });
});
