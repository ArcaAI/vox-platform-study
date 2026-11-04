/**
 * TASK-1150 AC-13, AC-27 — the selection a text caller holds carries the connection its agent's model
 * is bound to, and the walk states the budget of the task it walks.
 */
import { describe, expect, it, vi } from 'vitest';
import { HarnessPolicyService } from '../harness-policy.service';

const TENANT = 'tenant-1';
const override = { provider: 'openai-compatible', api_key: 'k', funding: 'tenant', base_url: 'https://sibling.example.com/v1', connection_id: 'conn-sibling' };
const retry = { batch: { maxRetries: 3, totalBudgetMs: 300000 }, live: { maxRetries: 1, totalBudgetMs: 20000 } };

function make(primary: Record<string, unknown>) {
  const textAgents = {
    resolve: vi.fn(async () => ({
      primary: { provider: 'openai-compatible', model: 'qwen3', agent: { slug: 'a' }, parameters: {}, ...primary },
      fallback: { autoSwitch: true, retry, chain: [{ kind: 'tenant-default', provider: 'openai', model: 'gpt', agent: { slug: 'a' }, parameters: {} }] },
    })),
  };
  return new HarnessPolicyService(
    {} as never,
    {} as never,
    {} as never,
    { get: vi.fn() } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    textAgents as never,
  );
}

describe('resolveTextSelection', () => {
  it('returns the bound connection, so a caller can forward it', async () => {
    await expect(make({ providerOverride: override }).resolveTextSelection(TENANT, 'live')).resolves.toMatchObject({ providerOverride: override });
  });

  it('has no such key for a candidate with no connection, so its callers see the shape they always did', async () => {
    const selection = await make({}).resolveTextSelection(TENANT, 'live');
    expect('providerOverride' in selection).toBe(false);
  });
});

describe('resolveTextFallbackWalk', () => {
  it('states the live budget on the live task', async () => {
    await expect(make({}).resolveTextFallbackWalk(TENANT, 'live')).resolves.toMatchObject({ retry: retry.live });
  });

  it('states the batch budget on the finalize task', async () => {
    await expect(make({}).resolveTextFallbackWalk(TENANT, 'finalize')).resolves.toMatchObject({ retry: retry.batch });
  });
});
