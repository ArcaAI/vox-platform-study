// BUG-066 wave-2 review (orchestrator under owner delegation, 2026-10-31) — the reconnect policy
// is tenant-settable, so its bounds are named ONCE here and enforced by the settings validator,
// the gateway resolver, the SDK and the console alike.
import { describe, expect, it } from 'vitest';
import { MAX_TIMER_DELAY_MS, STT_RECONNECT_POLICY_BOUNDS, clampSttReconnectPolicy, sttReconnectPolicyProblem } from '../stt-reconnect-policy.js';

const FALLBACK = { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 15_000 };

describe('STT_RECONNECT_POLICY_BOUNDS', () => {
  it('pins the owner-delegated bounds', () => {
    expect(STT_RECONNECT_POLICY_BOUNDS).toEqual({
      maxAttempts: { min: 1, max: 10 },
      baseDelayMs: { min: 250, max: 10_000 },
      maxDelayMs: { min: 250, max: 30_000 },
    });
    expect(MAX_TIMER_DELAY_MS).toBe(2 ** 31 - 1);
  });
});

describe('clampSttReconnectPolicy', () => {
  it('leaves an in-bounds policy unchanged', () => {
    expect(clampSttReconnectPolicy(FALLBACK, FALLBACK)).toEqual(FALLBACK);
  });

  it('clamps every field into its bounds', () => {
    expect(clampSttReconnectPolicy({ maxAttempts: 99, baseDelayMs: 1, maxDelayMs: 10 ** 9, resumeGraceMs: 10 ** 12 }, FALLBACK)).toEqual({
      maxAttempts: 10,
      baseDelayMs: 250,
      maxDelayMs: 30_000,
      resumeGraceMs: MAX_TIMER_DELAY_MS,
    });
    expect(clampSttReconnectPolicy({ maxAttempts: 0, baseDelayMs: 99_999, maxDelayMs: 1, resumeGraceMs: 0 }, FALLBACK)).toEqual({
      maxAttempts: 1,
      baseDelayMs: 10_000,
      // never below the base delay
      maxDelayMs: 10_000,
      resumeGraceMs: 1,
    });
  });

  it('replaces a non-numeric or non-finite field with the fallback, then clamps', () => {
    const served = { maxAttempts: Number.NaN, baseDelayMs: 'x', maxDelayMs: Infinity, resumeGraceMs: null } as unknown as typeof FALLBACK;
    expect(clampSttReconnectPolicy(served, FALLBACK)).toEqual(FALLBACK);
  });

  it('rounds to whole numbers', () => {
    expect(clampSttReconnectPolicy({ ...FALLBACK, maxAttempts: 3.6, baseDelayMs: 1_000.4 }, FALLBACK)).toMatchObject({
      maxAttempts: 4,
      baseDelayMs: 1_000,
    });
  });
});

describe('sttReconnectPolicyProblem (the write-time validator)', () => {
  it.each([
    ['maxAttempts', 0],
    ['maxAttempts', 11],
    ['maxAttempts', 2.5],
    ['baseDelayMs', 249],
    ['baseDelayMs', 10_001],
    ['maxDelayMs', 249],
    ['maxDelayMs', 30_001],
  ] as const)('refuses %s = %s', (field, value) => {
    expect(sttReconnectPolicyProblem(field, value)).toEqual(expect.any(String));
  });

  it.each([
    ['maxAttempts', 1],
    ['maxAttempts', 10],
    ['baseDelayMs', 250],
    ['baseDelayMs', 10_000],
    ['maxDelayMs', 30_000],
  ] as const)('accepts %s = %s', (field, value) => {
    expect(sttReconnectPolicyProblem(field, value)).toBeUndefined();
  });
});
