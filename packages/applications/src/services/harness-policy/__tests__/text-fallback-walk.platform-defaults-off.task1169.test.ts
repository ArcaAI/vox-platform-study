/** TASK-1169 AC-22 — a walk that ran out with the platform default left out says so. */
import { describe, expect, it, vi } from 'vitest';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { PlatformDefaultsOffException } from '../../agent';
import { walkTextFallbacks } from '../text-fallback-walk';
import type { TextFallbackWalk } from '../harness-policy.service';

const logger = { warn: vi.fn() };
const sel = (model: string) => ({ provider: 'openai', model, candidateKind: 'fallback-model' }) as never;
const run = (walk: TextFallbackWalk, attempt: () => Promise<string>, extra: Record<string, unknown> = {}) =>
  walkTextFallbacks({ failed: { provider: 'x', model: 'primary' }, walk, startedAtMs: Date.now(), lane: 'live', logger, attempt, ...extra });

describe('walkTextFallbacks — platform defaults off', () => {
  it('throws PlatformDefaultsOffException when every selection failed', async () => {
    const walk = { selections: [sel('a'), sel('b')], platformDefaultsOff: true as const };
    const error = await run(walk, () => Promise.reject(new Error('boom'))).catch((e) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect(error.getResponse()).toMatchObject({ code: PLATFORM_DEFAULTS_OFF, taskKey: 'text.generation' });
  });

  it('throws when the walk had no selection left to try', async () => {
    await expect(run({ selections: [], platformDefaultsOff: true }, () => Promise.resolve('x'))).rejects.toBeInstanceOf(PlatformDefaultsOffException);
  });

  it('returns null without the flag, as before', async () => {
    await expect(run({ selections: [sel('a')] }, () => Promise.reject(new Error('boom')))).resolves.toBeNull();
  });

  it('does not throw when the budget stopped the walk', async () => {
    const walk = { selections: [sel('a')], platformDefaultsOff: true as const, retry: { maxRetries: 1, totalBudgetMs: 0 } };
    await expect(run(walk, () => Promise.resolve('x'))).resolves.toBeNull();
  });

  it('does not throw when mayContinue stopped the walk', async () => {
    const walk = { selections: [sel('a'), sel('b')], platformDefaultsOff: true as const };
    await expect(run(walk, () => Promise.reject(new Error('boom')), { mayContinue: () => false })).resolves.toBeNull();
  });

  it('returns the value when a candidate serves', async () => {
    await expect(run({ selections: [sel('a')], platformDefaultsOff: true }, () => Promise.resolve('ok'))).resolves.toEqual({ value: 'ok' });
  });
});
