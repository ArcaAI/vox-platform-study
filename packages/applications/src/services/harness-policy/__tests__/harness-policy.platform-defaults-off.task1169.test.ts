/** TASK-1169 AC-21, AC-26 — the policy reads carry, and survive, a platform-defaults-off resolve. */
import { describe, expect, it, vi } from 'vitest';
import { HarnessPolicyService } from '../harness-policy.service';
import { PlatformDefaultsOffException } from '../../agent';

const TENANT = 'tenant-1';
const candidate = { kind: 'fallback-model', provider: 'openai', model: 'gpt', agent: { slug: 'a' }, parameters: {} };

function make(resolve: () => Promise<unknown>) {
  const textAgents = { resolve: vi.fn(resolve) };
  const service = new HarnessPolicyService({} as never, {} as never, {} as never, { get: vi.fn() } as never, undefined, undefined, undefined, undefined, textAgents as never);
  return service;
}
const off = () => Promise.reject(new PlatformDefaultsOffException('text.generation', 'a'));

describe('resolveTextFallbackWalk', () => {
  it('carries platformDefaultsOff when the spec says so', async () => {
    const service = make(async () => ({ primary: candidate, fallback: { autoSwitch: true, platformDefaultsOff: true, chain: [candidate] } }));
    await expect(service.resolveTextFallbackWalk(TENANT, 'live')).resolves.toMatchObject({ platformDefaultsOff: true });
  });

  it('omits the field when the spec does not', async () => {
    const service = make(async () => ({ primary: candidate, fallback: { autoSwitch: true, chain: [candidate] } }));
    expect('platformDefaultsOff' in (await service.resolveTextFallbackWalk(TENANT, 'live'))).toBe(false);
  });

  it('answers an empty flagged walk when resolve throws PlatformDefaultsOffException', async () => {
    await expect(make(off).resolveTextFallbackWalk(TENANT, 'live')).resolves.toEqual({ selections: [], platformDefaultsOff: true });
  });

  it('keeps the fail-open empty walk for any other fault', async () => {
    await expect(make(() => Promise.reject(new Error('db'))).resolveTextFallbackWalk(TENANT, 'live')).resolves.toEqual({ selections: [] });
  });
});

describe('resolveTextSelectionOrNull (AC-26)', () => {
  it('answers null for a platform-defaults-off resolve instead of throwing', async () => {
    const call = (make(off) as unknown as { resolveTextSelectionOrNull(t: string): Promise<unknown> }).resolveTextSelectionOrNull(TENANT);
    await expect(call).resolves.toBeNull();
  });
});

describe('resolveTextFallbackChain (AC-26)', () => {
  it('answers an empty flagged chain when resolve throws PlatformDefaultsOffException', async () => {
    await expect(make(off).resolveTextFallbackChain(TENANT)).resolves.toEqual({ autoSwitch: true, chain: [], platformDefaultsOff: true });
  });

  it('still answers null for any other fault', async () => {
    await expect(make(() => Promise.reject(new Error('db'))).resolveTextFallbackChain(TENANT)).resolves.toBeNull();
  });
});
