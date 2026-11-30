/**
 * TASK-1184 W5b (OD-6) — the lifecycle keys moved to Cluster hash tags. A consultation that is live
 * across the deploy must not look restarted to its clients (W5B-LEGACY-KEYS window):
 * - its seq continues from the pre-W5b counter, so a client resuming with `?since=` does not drop
 *   the next frames as "already seen";
 * - its replay buffer is still served until the first W5b frame lands.
 * Every legacy read is a single-key call, so none spans two Cluster slots.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLifecycleEventPublisher, lifecycleChannel, replayKey, seqKey } from '../lifecycle-event.publisher';

const subject = { id: 'c-9', tenantId: 'tenant-a', status: 'RECORDING', processing: 'IDLE', currentEncounterSeq: 1, version: 2 };
const LEGACY_SEQ = `${lifecycleChannel('c-9')}:seq`;
const LEGACY_REPLAY = `${lifecycleChannel('c-9')}:replay`;

function harness(store: Record<string, unknown>) {
  const cache = {
    incr: vi.fn(async (key: string) => {
      store[key] = Number(store[key] ?? 0) + 1;
      return store[key] as number;
    }),
    eval: vi.fn(async (script: string, numKeys: number, ...args: unknown[]) => {
      expect(numKeys).toBeLessThanOrEqual(2);
      const key = String(args[0]);
      if (script.includes("'INCRBY'")) {
        store[key] = Number(store[key] ?? 0) + Number(args[1]);
        return store[key];
      }
      if (script.includes("'LRANGE'")) return (store[key] as string[] | undefined) ?? [];
      if (script.includes("'GET'") && numKeys === 1) return store[key] ?? null;
      return 1;
    }),
  };
  const publisher = new ConsultationLifecycleEventPublisher({ emit: vi.fn() } as never, { get: vi.fn() } as never, cache as never, undefined);
  return { publisher, cache };
}

describe('lifecycle keys across the W5b deploy (W5B-LEGACY-KEYS)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('continues a live consultation from its pre-W5b seq', async () => {
    const store: Record<string, unknown> = { [LEGACY_SEQ]: '57' };
    const { publisher } = harness(store);

    expect((await publisher.publish(subject, 'started')).seq).toBe(58);
    expect((await publisher.publish(subject, 'stopped')).seq).toBe(59);
    expect(store[seqKey('c-9')]).toBe(59);
  });

  it('starts at 1 when there is no pre-W5b counter', async () => {
    const { publisher } = harness({});
    expect((await publisher.publish(subject, 'started')).seq).toBe(1);
  });

  it('replays the pre-W5b buffer until the W5b buffer has a frame', async () => {
    const old = [JSON.stringify({ type: 'started', consultationId: 'c-9', seq: 56 }), JSON.stringify({ type: 'stopped', consultationId: 'c-9', seq: 57 })];
    const store: Record<string, unknown> = { [LEGACY_REPLAY]: old };
    const { publisher } = harness(store);

    expect((await publisher.replay('c-9', 56)).map((f) => f.seq)).toEqual([57]);

    store[replayKey('c-9')] = [JSON.stringify({ type: 'started', consultationId: 'c-9', seq: 58 })];
    expect((await publisher.replay('c-9')).map((f) => f.seq)).toEqual([58]);
  });
});
