/**
 * TASK-1184 W5b: STT session keys are `stt:{<sid>}:audio|result|control` (Cluster hash tag);
 * the key literals below were updated from the pre-W5b `stt:<kind>:<sid>` names.
 *
 * TASK-1184 W3 (OD-12, AC-1) — the result reader cooperates with a gateway hand-over.
 *
 * 1. `beforeAck`: a result is XACKed only once the gateway's write of it to the shared resume ring
 *    resolved. A gateway that crashes in between leaves the entry pending, and the pod that
 *    continues the session reads it again — a final is never acknowledged and lost. A `false`
 *    (this pod was fenced out) leaves it pending too.
 * 2. `pelRecheckMs`: two pods read under the SAME stable consumer name during a takeover, so an
 *    entry the old pod read and could not acknowledge sits in that consumer's pending list. The new
 *    pod re-reads the list on this cadence instead of only once at start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom, take, toArray } from 'rxjs';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const xreadgroup = vi.fn();
const xack = vi.fn().mockResolvedValue(1);

function MockRedis() {
  return {
    xadd: vi.fn().mockResolvedValue('1-0'),
    xreadgroup: vi.fn((...args: unknown[]) => xreadgroup(...args)),
    xack: vi.fn((...args: unknown[]) => xack(...args)),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    quit: vi.fn().mockResolvedValue('OK'),
    disconnect: vi.fn(),
    on: vi.fn(),
  };
}

vi.mock('ioredis', () => ({ default: MockRedis }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const configService = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })),
  }) as any;

const entry = (id: string, text: string): [string, string[]] => [
  id,
  ['type', 'transcript', 'text', text, 'is_final', '1', 'start_time', '0', 'end_time', '1', 'utterance_index', '0'],
];
const batch = (...entries: Array<[string, string[]]>) => [['stt:{s}:result', entries]];

describe('TASK-1184 — result reader hand-over', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    xreadgroup.mockReset();
    xack.mockClear();
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  it('XACKs only after beforeAck resolves', async () => {
    let releaseWrite: (ok: boolean) => void = () => {};
    const write = new Promise<boolean>((resolve) => (releaseWrite = resolve));
    xreadgroup.mockResolvedValueOnce(batch(entry('5-0', 'one'))).mockResolvedValue(null);

    const got = firstValueFrom(service.subscribeToResults('s', { consumerGroup: 'captions', consumerName: 'captions-s', beforeAck: () => write }));
    await got;
    await new Promise((r) => setTimeout(r, 5));
    expect(xack).not.toHaveBeenCalled();

    releaseWrite(true);
    await new Promise((r) => setTimeout(r, 5));
    expect(xack).toHaveBeenCalledWith('stt:{s}:result', 'captions', '5-0');
    service.unsubscribeFromResults('s');
  });

  it('leaves the entry pending when beforeAck says this pod was fenced out', async () => {
    xreadgroup.mockResolvedValueOnce(batch(entry('6-0', 'two'))).mockResolvedValue(null);
    await firstValueFrom(service.subscribeToResults('s', { consumerGroup: 'captions', consumerName: 'captions-s', beforeAck: async () => false }));
    await new Promise((r) => setTimeout(r, 5));
    expect(xack).not.toHaveBeenCalled();
    service.unsubscribeFromResults('s');
  });

  it('re-reads its own pending list on the recheck cadence, so an entry the old pod left behind is delivered', async () => {
    vi.useFakeTimers();
    try {
      // Start: PEL empty ('0' → null), then live ('>' → null) …
      xreadgroup.mockImplementation(async (...args: unknown[]) => {
        const id = args[args.length - 1];
        if (id === '0' && xreadgroup.mock.calls.filter((c) => c[c.length - 1] === '0').length > 1) return batch(entry('7-0', 'left behind'));
        return null;
      });
      const got = firstValueFrom(
        service.subscribeToResults('s', { consumerGroup: 'captions', consumerName: 'captions-s', pelRecheckMs: 1_000 }).pipe(take(1), toArray()),
      );
      await vi.advanceTimersByTimeAsync(1_500);
      const [msg] = await got;
      expect(msg).toMatchObject({ type: 'transcript', text: 'left behind' });
    } finally {
      service.unsubscribeFromResults('s');
      vi.useRealTimers();
    }
  });
});
