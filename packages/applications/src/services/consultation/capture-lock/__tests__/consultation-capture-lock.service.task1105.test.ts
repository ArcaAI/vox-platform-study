/**
 * TASK-1105 L1 (T1) — `ConsultationCaptureLockService` over a MOCKED `eval`: which script runs with
 * which keys/args, how each Lua reply maps onto the frozen result unions, the stale-holder steal
 * (AC-7), and the failure posture (no method throws; Redis down ⇒ `unavailable`).
 *
 * The Lua itself (cjson, membership, TTL, SET NX arbitration) is proved against a REAL Redis in
 * `integration/capture-lock.redis.test.ts` — a mocked eval cannot prove it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationCaptureLockService } from '../consultation-capture-lock.service';
import {
  CAPTURE_CLAIM_SCRIPT,
  CAPTURE_PEEK_SCRIPT,
  CAPTURE_RELEASE_ALL_SCRIPT,
  CAPTURE_RELEASE_MEMBERS_SCRIPT,
  CAPTURE_RENEW_SCRIPT,
  CAPTURE_STEAL_SCRIPT,
} from '../capture-lock.scripts';
import { captureLockRedisKey } from '../capture-lock.keys';
import {
  CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
  CONSULTATION_CAPTURE_LEASE_SECONDS_KEY,
} from '../../../settings-registry/descriptors/consultation-lifecycle.descriptors';

const NOW = new Date('2026-11-01T10:00:00.000Z');
const TARGET = { tenantId: 'tenant-1', consultationId: 'c-1' };
const KEY = 'consultation:capture:tenant-1:c-1';
const DOCTOR = { credentialClass: 'jwt' as const, principalId: 'u-doctor' };
const SA = { credentialClass: 'service-account' as const, principalId: 'sa-1' };

const redis = { eval: vi.fn() };
const settings = { resolveEffective: vi.fn() };
const sessions = { getSessionStatus: vi.fn() };

function stored(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    holderKey: 'session:s-a',
    sids: ['s-a'],
    credentialClass: 'jwt',
    principalId: 'u-doctor',
    since: '2026-11-01T09:59:00.000Z',
    ...over,
  });
}

function make(over: { redis?: unknown; settings?: unknown; sessions?: unknown } = {}) {
  return new ConsultationCaptureLockService(
    ('redis' in over ? over.redis : redis) as never,
    ('settings' in over ? over.settings : settings) as never,
    ('sessions' in over ? over.sessions : sessions) as never,
  );
}

function scriptCalls(script: string) {
  return redis.eval.mock.calls.filter(([s]) => s === script);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  settings.resolveEffective.mockImplementation(async (key: string) => {
    if (key === CONSULTATION_CAPTURE_EXCLUSIVE_KEY) return { value: true };
    if (key === CONSULTATION_CAPTURE_LEASE_SECONDS_KEY) return { value: 45 };
    throw new Error(`unexpected key ${key}`);
  });
  sessions.getSessionStatus.mockResolvedValue({ status: 'active' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('key', () => {
  it('carries the tenant id and the consultation id (rule 09)', () => {
    expect(captureLockRedisKey(TARGET)).toBe(KEY);
  });
});

describe('claim', () => {
  it('free → acquired: one CLAIM eval on the tenant key, the claimant value, the lease TTL, no takeover', async () => {
    redis.eval.mockResolvedValueOnce(['acquired', stored({ since: NOW.toISOString() }), 45_000]);

    const result = await make().claim(TARGET, { sessionIds: ['s-a'], principal: DOCTOR });

    expect(redis.eval).toHaveBeenCalledTimes(1);
    const [script, numKeys, key, claimantJson, ttl, takeover] = redis.eval.mock.calls[0];
    expect(script).toBe(CAPTURE_CLAIM_SCRIPT);
    expect(numKeys).toBe(1);
    expect(key).toBe(KEY);
    expect(JSON.parse(claimantJson as string)).toEqual({
      holderKey: 'session:s-a',
      sids: ['s-a'],
      credentialClass: 'jwt',
      principalId: 'u-doctor',
      since: NOW.toISOString(),
    });
    expect(ttl).toBe(45);
    expect(takeover).toBe('0');
    expect(result).toEqual({
      outcome: 'acquired',
      lease: {
        holderKey: 'session:s-a',
        sessionIds: ['s-a'],
        principal: DOCTOR,
        since: NOW.toISOString(),
        leaseExpiresAt: '2026-11-01T10:00:45.000Z',
      },
    });
  });

  it('a group claimant holds as its group and stores the group id', async () => {
    redis.eval.mockResolvedValueOnce(['acquired', stored({ holderKey: 'group:g-1', captureGroupId: 'g-1', sids: ['s-a', 's-b'] }), 45_000]);

    const result = await make().claim(TARGET, { sessionIds: ['s-a', 's-b'], captureGroupId: 'g-1', principal: DOCTOR });

    expect(JSON.parse(redis.eval.mock.calls[0][3] as string)).toMatchObject({ holderKey: 'group:g-1', captureGroupId: 'g-1', sids: ['s-a', 's-b'] });
    expect(result).toMatchObject({ outcome: 'acquired', lease: { holderKey: 'group:g-1', captureGroupId: 'g-1', sessionIds: ['s-a', 's-b'] } });
  });

  it('same holder → joined (the stored principal and since are kept)', async () => {
    redis.eval.mockResolvedValueOnce(['joined', stored({ sids: ['s-a'] }), 44_000]);

    const result = await make().claim(TARGET, { sessionIds: ['s-a'], principal: SA });

    expect(result).toEqual({
      outcome: 'joined',
      lease: expect.objectContaining({ principal: DOCTOR, since: '2026-11-01T09:59:00.000Z', leaseExpiresAt: '2026-11-01T10:00:44.000Z' }),
    });
  });

  it('a different LIVE holder → held; apps/stt is asked about every member, nothing is stolen', async () => {
    redis.eval.mockResolvedValueOnce(['held', stored({ holderKey: 'group:g-9', captureGroupId: 'g-9', sids: ['s-x', 's-y'] }), 30_000]);
    sessions.getSessionStatus.mockImplementation(async (sid: string) => ({ status: sid === 's-y' ? 'active' : 'closed' }));

    const result = await make().claim(TARGET, { sessionIds: ['s-b'], principal: DOCTOR });

    expect(result).toEqual({
      outcome: 'held',
      holder: expect.objectContaining({ holderKey: 'group:g-9', sessionIds: ['s-x', 's-y'], leaseExpiresAt: '2026-11-01T10:00:30.000Z' }),
    });
    expect(sessions.getSessionStatus).toHaveBeenCalledWith('s-x', 'tenant-1');
    expect(sessions.getSessionStatus).toHaveBeenCalledWith('s-y', 'tenant-1');
    expect(scriptCalls(CAPTURE_STEAL_SCRIPT)).toHaveLength(0);
  });

  it('a STALE holder (no member reported active, AC-7) is replaced by CAS → acquired with replaced', async () => {
    const previous = stored({ sids: ['s-a'] });
    redis.eval
      .mockResolvedValueOnce(['held', previous, 30_000])
      .mockResolvedValueOnce(['acquired', stored({ holderKey: 'session:s-b', sids: ['s-b'] }), 45_000]);
    sessions.getSessionStatus.mockResolvedValue(null);

    const result = await make().claim(TARGET, { sessionIds: ['s-b'], principal: DOCTOR });

    const [steal] = scriptCalls(CAPTURE_STEAL_SCRIPT);
    expect(steal).toBeDefined();
    expect(steal[2]).toBe(KEY);
    expect(steal[3]).toBe(previous);
    expect(JSON.parse(steal[4] as string)).toMatchObject({ holderKey: 'session:s-b', sids: ['s-b'] });
    expect(steal[5]).toBe(45);
    expect(result).toMatchObject({
      outcome: 'acquired',
      lease: { holderKey: 'session:s-b', sessionIds: ['s-b'] },
      replaced: { holderKey: 'session:s-a', sessionIds: ['s-a'] },
    });
  });

  it('a holder apps/stt could NOT be asked about is not stale (never steal what is not verified)', async () => {
    redis.eval.mockResolvedValueOnce(['held', stored(), 30_000]);
    sessions.getSessionStatus.mockRejectedValue(new Error('stt down'));

    const result = await make().claim(TARGET, { sessionIds: ['s-b'], principal: DOCTOR });

    expect(result.outcome).toBe('held');
    expect(scriptCalls(CAPTURE_STEAL_SCRIPT)).toHaveLength(0);
  });

  it('no session-status reader wired ⇒ no stale check, held', async () => {
    redis.eval.mockResolvedValueOnce(['held', stored(), 30_000]);

    const result = await make({ sessions: undefined }).claim(TARGET, { sessionIds: ['s-b'], principal: DOCTOR });

    expect(result.outcome).toBe('held');
  });

  it('a steal that lost the race (the value changed) re-claims once and answers what that says', async () => {
    redis.eval
      .mockResolvedValueOnce(['held', stored(), 30_000])
      .mockResolvedValueOnce(['changed'])
      .mockResolvedValueOnce(['held', stored({ holderKey: 'session:s-z', sids: ['s-z'] }), 45_000]);
    sessions.getSessionStatus.mockResolvedValueOnce({ status: 'closed' });

    const result = await make().claim(TARGET, { sessionIds: ['s-b'], principal: DOCTOR });

    expect(scriptCalls(CAPTURE_CLAIM_SCRIPT)).toHaveLength(2);
    expect(result).toMatchObject({ outcome: 'held', holder: { holderKey: 'session:s-z' } });
  });

  it('takeover → taken_over with the replaced live holder', async () => {
    redis.eval.mockResolvedValueOnce(['taken_over', stored({ holderKey: 'session:s-b', sids: ['s-b'] }), 45_000, stored()]);

    const result = await make().claim(TARGET, { sessionIds: ['s-b'], principal: SA }, { takeover: true });

    expect(redis.eval.mock.calls[0][5]).toBe('1');
    expect(result).toMatchObject({
      outcome: 'taken_over',
      lease: { holderKey: 'session:s-b' },
      replaced: { holderKey: 'session:s-a', sessionIds: ['s-a'], principal: DOCTOR },
    });
    expect(sessions.getSessionStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['eval resolves null (Redis disconnected or failed)', () => redis.eval.mockResolvedValueOnce(null)],
    ['eval throws', () => redis.eval.mockRejectedValueOnce(new Error('ECONNRESET'))],
    ['an unreadable reply', () => redis.eval.mockResolvedValueOnce(['acquired', '{not json', 1])],
  ])('%s → unavailable, never a throw', async (_label, arrange) => {
    arrange();
    const result = await make().claim(TARGET, { sessionIds: ['s-a'], principal: DOCTOR });
    expect(result).toEqual({ outcome: 'unavailable', reason: expect.any(String) });
  });

  it('no Redis wired → unavailable', async () => {
    const result = await make({ redis: undefined }).claim(TARGET, { sessionIds: ['s-a'], principal: DOCTOR });
    expect(result.outcome).toBe('unavailable');
  });

  it('no session named → unavailable (nothing to hold with)', async () => {
    const result = await make().claim(TARGET, { sessionIds: [], principal: DOCTOR });
    expect(result.outcome).toBe('unavailable');
    expect(redis.eval).not.toHaveBeenCalled();
  });
});

describe('renew', () => {
  it('passes the member sid, its holder key and the TTL; renewed → the new expiry', async () => {
    redis.eval.mockResolvedValueOnce(['renewed', 45_000]);

    const result = await make().renew(TARGET, { sessionId: 's-b', captureGroupId: 'g-1' });

    expect(redis.eval.mock.calls[0]).toEqual([CAPTURE_RENEW_SCRIPT, 1, KEY, 's-b', 'group:g-1', 45]);
    expect(result).toEqual({ outcome: 'renewed', leaseExpiresAt: '2026-11-01T10:00:45.000Z' });
  });

  it.each([
    [['lost'], { outcome: 'lost' }],
    [['absent'], { outcome: 'absent' }],
  ])('%j → %j', async (reply, expected) => {
    redis.eval.mockResolvedValueOnce(reply);
    expect(await make().renew(TARGET, { sessionId: 's-a' })).toEqual(expected);
  });

  it('Redis failure → unavailable', async () => {
    redis.eval.mockResolvedValueOnce(null);
    expect((await make().renew(TARGET, { sessionId: 's-a' })).outcome).toBe('unavailable');
  });
});

describe('release', () => {
  it('scoped: the member sids as a JSON array; retained → the remaining lease', async () => {
    redis.eval.mockResolvedValueOnce(['retained', stored({ holderKey: 'group:g-1', captureGroupId: 'g-1', sids: ['s-b'] }), 20_000]);

    const result = await make().release(TARGET, { sessionIds: ['s-a'] });

    expect(redis.eval.mock.calls[0]).toEqual([CAPTURE_RELEASE_MEMBERS_SCRIPT, 1, KEY, '["s-a"]']);
    expect(result).toMatchObject({ outcome: 'retained', lease: { sessionIds: ['s-b'], leaseExpiresAt: '2026-11-01T10:00:20.000Z' } });
  });

  it.each([
    [['released'], 'released'],
    [['not_holder'], 'not_holder'],
    [['absent'], 'absent'],
  ])('scoped %j → %s', async (reply, outcome) => {
    redis.eval.mockResolvedValueOnce(reply);
    expect(await make().release(TARGET, { sessionIds: ['s-a'] })).toEqual({ outcome });
  });

  it('unconditional (stop / close / approve) uses the delete script', async () => {
    redis.eval.mockResolvedValueOnce(['released']);

    expect(await make().release(TARGET)).toEqual({ outcome: 'released' });
    expect(redis.eval.mock.calls[0]).toEqual([CAPTURE_RELEASE_ALL_SCRIPT, 1, KEY]);
  });

  it('Redis failure → unavailable', async () => {
    redis.eval.mockRejectedValueOnce(new Error('down'));
    expect((await make().release(TARGET)).outcome).toBe('unavailable');
  });
});

describe('peek', () => {
  it('held → the lease; free → free; Redis failure → unavailable', async () => {
    redis.eval.mockResolvedValueOnce(['held', stored(), 10_000]).mockResolvedValueOnce(['free']).mockResolvedValueOnce(null);
    const service = make();

    expect(await service.peek(TARGET)).toEqual({
      outcome: 'held',
      lease: {
        holderKey: 'session:s-a',
        sessionIds: ['s-a'],
        principal: DOCTOR,
        since: '2026-11-01T09:59:00.000Z',
        leaseExpiresAt: '2026-11-01T10:00:10.000Z',
      },
    });
    expect(redis.eval.mock.calls[0]).toEqual([CAPTURE_PEEK_SCRIPT, 1, KEY]);
    expect(await service.peek(TARGET)).toEqual({ outcome: 'free' });
    expect((await service.peek(TARGET)).outcome).toBe('unavailable');
  });
});

describe('resolvePolicy (tenant → SYSTEM → code default, open-to-default)', () => {
  it('reads both keys for the tenant', async () => {
    expect(await make().resolvePolicy('tenant-1')).toEqual({ exclusive: true, leaseSeconds: 45 });
    expect(settings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_CAPTURE_EXCLUSIVE_KEY, { tenantId: 'tenant-1' });
    expect(settings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY, { tenantId: 'tenant-1' });
  });

  it('exclusive is on only for a literal true; an unusable lease length serves the default', async () => {
    settings.resolveEffective.mockImplementation(async (key: string) => ({ value: key === CONSULTATION_CAPTURE_EXCLUSIVE_KEY ? 'true' : 7 }));
    expect(await make().resolvePolicy('tenant-1')).toEqual({ exclusive: false, leaseSeconds: 180 });
  });

  it('an accepted custom lease length is served', async () => {
    settings.resolveEffective.mockImplementation(async (key: string) => ({ value: key === CONSULTATION_CAPTURE_EXCLUSIVE_KEY ? true : 90 }));
    expect(await make().resolvePolicy('tenant-1')).toEqual({ exclusive: true, leaseSeconds: 90 });
  });

  it('settings unreadable or unwired ⇒ the code defaults (off, 180 s)', async () => {
    settings.resolveEffective.mockRejectedValue(new Error('registry down'));
    expect(await make().resolvePolicy('tenant-1')).toEqual({ exclusive: false, leaseSeconds: 180 });
    expect(await make({ settings: undefined }).resolvePolicy('tenant-1')).toEqual({ exclusive: false, leaseSeconds: 180 });
  });

  it('claim uses the resolved lease length as the TTL', async () => {
    settings.resolveEffective.mockImplementation(async (key: string) => ({ value: key === CONSULTATION_CAPTURE_EXCLUSIVE_KEY ? true : 120 }));
    redis.eval.mockResolvedValueOnce(['acquired', stored(), 120_000]);

    await make().claim(TARGET, { sessionIds: ['s-a'], principal: DOCTOR });

    expect(redis.eval.mock.calls[0][4]).toBe(120);
  });
});
