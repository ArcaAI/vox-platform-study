/**
 * TASK-1150 AC-13, AC-17, AC-20, AC-22, AC-23, AC-27 — the three assigned-agent live hops (the running
 * note, the grammar pass, the findings pass).
 *
 * The REAL `TextRequestEnrichmentService` runs, with a connection plane that answers by provider NAME
 * with the tenant's DEFAULT row. An agent bound to a named sibling must reach the sibling: raw PHI at
 * the default endpoint is the failure this file exists for.
 */
import { describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_BLOCKED_PROBLEM_TYPE } from '@arcaai/types';
import { LiveDocumentationService } from '../live-documentation.service';
import { TextRequestEnrichmentService } from '../../../text-request/text-request-enrichment.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const DEFAULT_URL = 'https://default.hospital.example.com/v1';
const SIBLING_URL = 'https://sibling.hospital.example.com/v1';
const BACKUP_URL = 'https://backup.hospital.example.com/v1';

const override = (url: string, connection: string) => ({
  provider: 'openai-compatible',
  api_key: `key-${connection}`,
  funding: 'tenant' as const,
  base_url: url,
  connection_id: connection,
  connection_slug: connection,
});

const PRIMARY = {
  provider: 'openai-compatible',
  model: 'qwen3',
  deploymentKind: 'SELF_HOSTED',
  generation: { reasoning: { enabled: false } },
  agentSlug: 'clinic-live',
  providerOverride: override(SIBLING_URL, 'conn-sibling'),
};

const providerFailure = (status = 502) => Object.assign(new Error('provider failed'), { response: { status, data: { detail: 'upstream' } } });
const guardrailBlock = () =>
  Object.assign(new Error('blocked'), { response: { status: 422, data: { type: GUARDRAIL_BLOCKED_PROBLEM_TYPE } } });

const parts = { instructions: 'Write the note.', instructionParts: [{ key: 'contract', text: 'Write the note.' }], blocks: [{ key: 'transcript', label: 'Transcript', content: 'Cough for three days.' }] };

function build(opts: { walk?: unknown; post?: (url: string, body: Record<string, unknown>) => Promise<unknown> } = {}) {
  const post = vi.fn(opts.post ?? (async () => ({ data: { summary: '{"corrections":[]}' } })));
  const settings: Record<string, number> = {
    'inference.retry.maxRetries': 3,
    'inference.retry.totalBudgetMs': 300000,
    'inference.retry.live.maxRetries': 1,
    'inference.retry.live.totalBudgetMs': 20000,
  };
  const enrichment = new TextRequestEnrichmentService(
    { get: vi.fn().mockReturnValue(TENANT) } as never,
    {
      // What enrichment answers by NAME: the tenant's default row, never the sibling.
      resolveTenantCloudOverrides: vi.fn(async () => ({
        overrides: { 'openai-compatible': { api_key: 'key-default', funding: 'tenant', base_url: DEFAULT_URL, connection_id: 'conn-default' } },
      })),
    } as never,
    { resolveEffective: vi.fn(async (key: string) => ({ value: settings[key] ?? null, sourceScope: 'system' })) } as never,
  );
  const harnessPolicyService = {
    resolveTextSelection: vi.fn(async () => PRIMARY),
    resolveTextFallbackWalk: vi.fn(async () => opts.walk ?? { selections: [] }),
  };
  const service = new LiveDocumentationService(
    { axiosRef: { post }, post } as never,
    { get: vi.fn() } as never,
    { get: vi.fn().mockResolvedValue(null), publish: vi.fn() } as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined,
    undefined,
    harnessPolicyService as never,
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined,
    { resolveEffective: vi.fn(async () => ({ value: undefined, sourceScope: 'code-default' })) } as never,
    undefined,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn() } as never,
    enrichment as never,
    undefined,
    { findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT, metadata: null })) } as never,
    undefined,
    undefined,
    undefined,
    { findById: vi.fn(async (id: string) => ({ id, status: 'APPROVED', content: `PROMPT ${id}` })) } as never,
  );
  const hops = service as unknown as {
    callText(promptParts: unknown, tenantId: string, signal?: AbortSignal): Promise<{ text: string; stats: Record<string, unknown> | null }>;
    proposeCorrections(input: unknown, consultationId: string, signal?: AbortSignal): Promise<unknown>;
    extractImportantFindings(input: unknown, signal?: AbortSignal, consultationId?: string | null): Promise<unknown>;
  };
  const input = { sourceText: 'Cough for three days.', context: [], entities: [], tenantId: TENANT, config: { promptTemplateId: 'tmpl-1' } };
  const run: Record<string, (signal?: AbortSignal) => Promise<unknown>> = {
    'the running note': (signal) => hops.callText(parts, TENANT, signal),
    'the grammar pass': (signal) => hops.proposeCorrections(input, 'c-1', signal),
    'the findings pass': (signal) => hops.extractImportantFindings(input, signal, 'c-1'),
  };
  const bodies = () => post.mock.calls.filter((call) => String(call[0]).includes('/generate')).map((call) => call[1] as Record<string, any>);
  return { run, bodies, harnessPolicyService, post, hops };
}

const urlOn = (body: Record<string, any>) => body.provider_overrides?.[body.provider]?.base_url;

const HOPS = ['the running note', 'the grammar pass', 'the findings pass'];

describe.each(HOPS)('%s', (hop) => {
  it('sends the body to the connection the agent is bound to, not the default row of that provider', async () => {
    const h = build();
    await h.run[hop]();
    expect(urlOn(h.bodies()[0])).toBe(SIBLING_URL);
    expect(h.bodies()[0].provider_overrides['openai-compatible'].provider).toBeUndefined();
  });

  it('states the live retry lane, and walks the chain in order when the selected model fails', async () => {
    const walk = {
      selections: [
        { ...PRIMARY, candidateKind: 'fallback-model', model: 'qwen3-small', providerOverride: override(BACKUP_URL, 'conn-backup') },
        { provider: 'azure-openai', model: 'gpt', deploymentKind: 'CLOUD', candidateKind: 'platform-default', providerOverride: { provider: 'azure-openai', api_key: 'k', funding: 'platform' as const } },
      ],
      retry: { maxRetries: 1, totalBudgetMs: 20000 },
    };
    const post = vi.fn().mockRejectedValueOnce(providerFailure()).mockRejectedValueOnce(providerFailure()).mockResolvedValue({ data: { summary: '{"corrections":[]}' } });
    const h = build({ walk, post });
    await h.run[hop]();
    expect(h.harnessPolicyService.resolveTextFallbackWalk).toHaveBeenCalledWith(TENANT, 'live');
    const bodies = h.bodies();
    expect(bodies.map((b) => [b.provider, b.model, b.candidate_kind])).toEqual([
      ['openai-compatible', 'qwen3', undefined],
      ['openai-compatible', 'qwen3-small', 'fallback-model'],
      ['azure-openai', 'gpt', 'platform-default'],
    ]);
    expect(urlOn(bodies[1])).toBe(BACKUP_URL);
    expect(bodies[0].retry_config).toEqual({ max_retries: 1, total_budget_ms: 20000 });
    // AC-17: each candidate keeps its own locality.
    expect(bodies.map((b) => b.provider_locality)).toEqual([{ 'openai-compatible': 'local' }, { 'openai-compatible': 'local' }, { 'azure-openai': 'cloud' }]);
  });

  it('a sibling with the same wire id on another connection is a real next candidate', async () => {
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', providerOverride: override(BACKUP_URL, 'conn-backup') }] };
    const h = build({ walk, post: vi.fn().mockRejectedValueOnce(providerFailure()).mockResolvedValue({ data: { summary: '{}' } }) });
    await h.run[hop]();
    expect(h.bodies().map(urlOn)).toEqual([SIBLING_URL, BACKUP_URL]);
  });

  it('a guardrail stop is never walked past, and the failure stands', async () => {
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }] };
    const h = build({ walk, post: vi.fn().mockRejectedValue(guardrailBlock()) });
    await expect(h.run[hop]()).rejects.toThrow('blocked');
    expect(h.bodies()).toHaveLength(1);
    expect(h.harnessPolicyService.resolveTextFallbackWalk).not.toHaveBeenCalled();
  });

  it('an aborted flush starts no other candidate', async () => {
    const controller = new AbortController();
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }] };
    const h = build({
      walk,
      post: vi.fn(async () => {
        controller.abort();
        throw providerFailure();
      }),
    });
    await expect(h.run[hop](controller.signal)).rejects.toThrow('provider failed');
    expect(h.bodies()).toHaveLength(1);
  });

  it('starts no new candidate once the live budget is spent (AC-23)', async () => {
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }], retry: { maxRetries: 1, totalBudgetMs: 0 } };
    const h = build({ walk, post: vi.fn().mockRejectedValue(providerFailure()) });
    await expect(h.run[hop]()).rejects.toThrow('provider failed');
    expect(h.bodies()).toHaveLength(1);
  });

  it('the first failure surfaces when every candidate loses', async () => {
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }] };
    const post = vi.fn().mockRejectedValueOnce(Object.assign(providerFailure(), { message: 'first' })).mockRejectedValue(Object.assign(providerFailure(), { message: 'second' }));
    const h = build({ walk, post });
    await expect(h.run[hop]()).rejects.toThrow('first');
    expect(h.bodies()).toHaveLength(2);
  });
});

describe('the running note, on a fallback', () => {
  it('names the fallback in its stats', async () => {
    const walk = { selections: [{ ...PRIMARY, candidateKind: 'tenant-default', model: 'other' }] };
    const h = build({ walk, post: vi.fn().mockRejectedValueOnce(providerFailure()).mockResolvedValue({ data: { summary: 'note', stats: { total_tokens: 1 } } }) });
    const result = await h.hops.callText(parts, TENANT);
    expect(result.stats).toMatchObject({ task_key: 'text.live', selection_source: 'agent-fallback' });
  });

  it('the selected model still reads as the assigned agent', async () => {
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'note', stats: { total_tokens: 1 } } }) });
    const result = await h.hops.callText(parts, TENANT);
    expect(result.stats).toMatchObject({ selection_source: 'assigned-agent' });
  });
});
