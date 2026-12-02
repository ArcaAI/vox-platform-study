import { describe, expect, it, vi } from 'vitest';
import { keyHashSlot } from '../../../baseServices/redis/connection/redis-slot';
import { SttStreamKeyResolver, sttStreamKeys } from '../stt-stream-keys';

/**
 * TASK-1184 W5b (OD-6, Q-3) — the STT session keys carry the session id as their Redis Cluster
 * hash tag: `stt:{<sid>}:audio|result|control|session`, one slot per session (no hot slot: sessions
 * spread). A session whose pre-W5b hash `stt:session:<sid>` exists keeps the legacy keys until it
 * ends (W5B-LEGACY-KEYS). The same rule runs in apps/stt (`redis_streams.py`), pinned by the
 * shared fixture `tests/contracts/redis-wire-keys.fixture.json`.
 */
describe('sttStreamKeys', () => {
  it('tags every key of a session with the session id (one Cluster slot)', () => {
    const keys = sttStreamKeys('s1');
    expect(keys).toEqual({ audio: 'stt:{s1}:audio', result: 'stt:{s1}:result', control: 'stt:{s1}:control', session: 'stt:{s1}:session' });
    expect(new Set(Object.values(keys).map((k) => keyHashSlot(k))).size).toBe(1);
  });

  it('keeps the pre-W5b names in the legacy layout', () => {
    expect(sttStreamKeys('s1', 'legacy')).toEqual({
      audio: 'stt:audio:s1',
      result: 'stt:result:s1',
      control: 'stt:control:s1',
      session: 'stt:session:s1',
    });
  });
});

describe('SttStreamKeyResolver', () => {
  const resolver = (present: string[]) => {
    const exists = vi.fn(async (key: string) => present.includes(key));
    return { exists, resolver: new SttStreamKeyResolver(() => exists) };
  };

  it('a session created by a W5b worker (tagged hash) is tagged, and the answer is cached', async () => {
    const { exists, resolver: r } = resolver(['stt:{s1}:session']);
    expect(await r.layoutFor('s1')).toBe('tagged');
    expect(await r.layoutFor('s1')).toBe('tagged');
    expect(exists).toHaveBeenCalledTimes(1);
  });

  it('a session created before W5b (legacy hash) stays legacy', async () => {
    const { resolver: r } = resolver(['stt:session:s1']);
    expect((await r.keysFor('s1')).audio).toBe('stt:audio:s1');
  });

  it('a session with no hash yet is tagged and re-probed next time', async () => {
    const { exists, resolver: r } = resolver([]);
    expect(await r.layoutFor('s1')).toBe('tagged');
    await r.layoutFor('s1');
    expect(exists.mock.calls.length).toBeGreaterThan(2);
  });

  it('concurrent first calls share one probe, so frames keep their order', async () => {
    const { exists, resolver: r } = resolver(['stt:{s1}:session']);
    const order: number[] = [];
    await Promise.all([1, 2, 3].map(async (n) => (await r.layoutFor('s1'), order.push(n))));
    expect(order).toEqual([1, 2, 3]);
    expect(exists).toHaveBeenCalledTimes(1);
  });

  it('forget() drops a session, and no probe means tagged', async () => {
    const r = new SttStreamKeyResolver(() => null);
    expect(await r.layoutFor('s1')).toBe('tagged');
    r.forget('s1');
  });
});
