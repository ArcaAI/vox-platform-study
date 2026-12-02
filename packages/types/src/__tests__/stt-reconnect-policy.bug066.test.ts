// BUG-066 wave-2 review (orchestrator under owner delegation, 2026-10-31) — the reconnect policy
// is tenant-settable, so its bounds are named ONCE here and enforced by the settings validator,
// the gateway resolver, the SDK and the console alike.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STT_ACK_STALL_TIMEOUT_MS,
  DEFAULT_STT_CONNECT_TIMEOUT_MS,
  DEFAULT_STT_IDLE_PING_INTERVAL_MS,
  MAX_TIMER_DELAY_MS,
  REPLAY_WINDOW_BYTES,
  STT_ACK_STALL_CLOSE_CODE,
  STT_ACK_STALL_CLOSE_REASON,
  STT_CONNECT_TIMEOUT_CLOSE_CODE,
  STT_CONNECT_TIMEOUT_CLOSE_REASON,
  STT_RECONNECT_POLICY_BOUNDS,
  clampSttReconnectPolicy,
  sttReconnectPolicyProblem,
} from '../stt-reconnect-policy.js';

const FALLBACK = { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 15_000 };

describe('STT_RECONNECT_POLICY_BOUNDS', () => {
  it('pins the owner-delegated bounds', () => {
    expect(STT_RECONNECT_POLICY_BOUNDS).toEqual({
      maxAttempts: { min: 1, max: 10 },
      baseDelayMs: { min: 250, max: 10_000 },
      maxDelayMs: { min: 250, max: 30_000 },
      // TASK-1184 W8 E1 (OD-W7-34) — the client ack-stall liveness timeout.
      ackStallTimeoutMs: { min: 2_000, max: 60_000 },
      // TASK-1184 W8 E2 (OD-W7-37) — the client connect/handshake timeout.
      connectTimeoutMs: { min: 1_000, max: 30_000 },
      // TASK-1184 OD-W7-60 (F-E6-11) — the client idle ping interval.
      idlePingIntervalMs: { min: 5_000, max: 60_000 },
    });
    expect(DEFAULT_STT_IDLE_PING_INTERVAL_MS).toBe(15_000);
    expect(MAX_TIMER_DELAY_MS).toBe(2 ** 31 - 1);
    expect(DEFAULT_STT_CONNECT_TIMEOUT_MS).toBe(10_000);
    expect(STT_CONNECT_TIMEOUT_CLOSE_CODE).toBe(4408);
    expect(STT_CONNECT_TIMEOUT_CLOSE_REASON).toBe('CONNECT_TIMEOUT');
    // TASK-1184 W8 E2 (OD-W7-38) — the paced resume replay window: a constant, not a setting.
    expect(REPLAY_WINDOW_BYTES).toBe(131_072);
    expect(DEFAULT_STT_ACK_STALL_TIMEOUT_MS).toBe(10_000);
    expect(STT_ACK_STALL_CLOSE_CODE).toBe(4504);
    expect(STT_ACK_STALL_CLOSE_REASON).toBe('ACK_STALL');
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

  // TASK-1184 W8 E1 (OD-W7-34) — additive: a policy without the field stays without it (an older
  // gateway's served policy), one with it is clamped into the bounds, falling to the fallback's.
  it('clamps ackStallTimeoutMs into 2 s .. 60 s', () => {
    expect(clampSttReconnectPolicy({ ...FALLBACK, ackStallTimeoutMs: 1_999 }, FALLBACK).ackStallTimeoutMs).toBe(2_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, ackStallTimeoutMs: 60_001 }, FALLBACK).ackStallTimeoutMs).toBe(60_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, ackStallTimeoutMs: 12_345.6 }, FALLBACK).ackStallTimeoutMs).toBe(12_346);
  });

  it('a missing or unusable ackStallTimeoutMs takes the fallback, and stays absent when neither has one', () => {
    const withStall = { ...FALLBACK, ackStallTimeoutMs: 15_000 };
    expect(clampSttReconnectPolicy(FALLBACK, withStall).ackStallTimeoutMs).toBe(15_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, ackStallTimeoutMs: Number.NaN }, withStall).ackStallTimeoutMs).toBe(15_000);
    expect(clampSttReconnectPolicy(FALLBACK, FALLBACK)).not.toHaveProperty('ackStallTimeoutMs');
    expect(clampSttReconnectPolicy({ ...FALLBACK, ackStallTimeoutMs: Number.NaN }, FALLBACK)).not.toHaveProperty('ackStallTimeoutMs');
  });

  // TASK-1184 W8 E2 (OD-W7-37) — additive exactly like ackStallTimeoutMs.
  it('clamps connectTimeoutMs into 1 s .. 30 s', () => {
    expect(clampSttReconnectPolicy({ ...FALLBACK, connectTimeoutMs: 999 }, FALLBACK).connectTimeoutMs).toBe(1_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, connectTimeoutMs: 30_001 }, FALLBACK).connectTimeoutMs).toBe(30_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, connectTimeoutMs: 4_321.4 }, FALLBACK).connectTimeoutMs).toBe(4_321);
  });

  it('a missing or unusable connectTimeoutMs takes the fallback, and stays absent when neither has one', () => {
    const withConnect = { ...FALLBACK, connectTimeoutMs: 7_000 };
    expect(clampSttReconnectPolicy(FALLBACK, withConnect).connectTimeoutMs).toBe(7_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, connectTimeoutMs: Number.NaN }, withConnect).connectTimeoutMs).toBe(7_000);
    expect(clampSttReconnectPolicy(FALLBACK, FALLBACK)).not.toHaveProperty('connectTimeoutMs');
  });

  // TASK-1184 OD-W7-60 (F-E6-11) — additive exactly like ackStallTimeoutMs.
  it('clamps idlePingIntervalMs into 5 s .. 60 s', () => {
    expect(clampSttReconnectPolicy({ ...FALLBACK, idlePingIntervalMs: 4_999 }, FALLBACK).idlePingIntervalMs).toBe(5_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, idlePingIntervalMs: 60_001 }, FALLBACK).idlePingIntervalMs).toBe(60_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, idlePingIntervalMs: 20_000.4 }, FALLBACK).idlePingIntervalMs).toBe(20_000);
  });

  it('a missing or unusable idlePingIntervalMs takes the fallback, and stays absent when neither has one', () => {
    const withPing = { ...FALLBACK, idlePingIntervalMs: 30_000 };
    expect(clampSttReconnectPolicy(FALLBACK, withPing).idlePingIntervalMs).toBe(30_000);
    expect(clampSttReconnectPolicy({ ...FALLBACK, idlePingIntervalMs: Number.NaN }, withPing).idlePingIntervalMs).toBe(30_000);
    expect(clampSttReconnectPolicy(FALLBACK, FALLBACK)).not.toHaveProperty('idlePingIntervalMs');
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
    ['ackStallTimeoutMs', 1_999],
    ['ackStallTimeoutMs', 60_001],
    ['ackStallTimeoutMs', 2_000.5],
    ['connectTimeoutMs', 999],
    ['connectTimeoutMs', 30_001],
    ['connectTimeoutMs', 1_000.5],
    ['idlePingIntervalMs', 4_999],
    ['idlePingIntervalMs', 60_001],
    ['idlePingIntervalMs', 5_000.5],
  ] as const)('refuses %s = %s', (field, value) => {
    expect(sttReconnectPolicyProblem(field, value)).toEqual(expect.any(String));
  });

  it.each([
    ['maxAttempts', 1],
    ['maxAttempts', 10],
    ['baseDelayMs', 250],
    ['baseDelayMs', 10_000],
    ['maxDelayMs', 30_000],
    ['ackStallTimeoutMs', 2_000],
    ['ackStallTimeoutMs', 60_000],
    ['connectTimeoutMs', 1_000],
    ['connectTimeoutMs', 30_000],
    ['idlePingIntervalMs', 5_000],
    ['idlePingIntervalMs', 60_000],
  ] as const)('accepts %s = %s', (field, value) => {
    expect(sttReconnectPolicyProblem(field, value)).toBeUndefined();
  });
});
