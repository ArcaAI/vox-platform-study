/**
 * TASK-1184 W2f (OD-W7-20, caveat #60) — the bridge, sole writer of a session's audio stream, is
 * also what puts a TTL on it: one single-key `PEXPIRE` on the session's own writer and in the
 * session's own key layout, so an audio stream nobody holds any more expires on its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';
import { COMMAND_TIMEOUT_MS } from '../../../baseServices/redis/connection/redis-client.factory';

const present = new Set<string>();
const xadd = vi.fn(async () => '1-0');
const pexpire = vi.fn(async () => 1);
const exists = vi.fn(async (key: string) => (present.has(key) ? 1 : 0));

function MockRedis() {
  return { xadd, pexpire, exists, quit: vi.fn().mockResolvedValue('OK'), disconnect: vi.fn(), on: vi.fn() };
}
vi.mock('ioredis', () => ({ default: MockRedis }));

const configService = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })),
  }) as never;

describe('StreamingAudioBridgeService — audio stream TTL (TASK-1184 W2f)', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    present.clear();
    xadd.mockClear();
    pexpire.mockClear();
    exists.mockClear();
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  it('PEXPIREs the W5b audio stream `stt:{<sid>}:audio` with the TTL it is given', async () => {
    present.add('stt:{s-new}:session');
    await service.refreshAudioStreamTtl('s-new', 170_000);
    expect(pexpire).toHaveBeenCalledTimes(1);
    expect(pexpire).toHaveBeenCalledWith('stt:{s-new}:audio', 170_000);
  });

  it('a session live across the deploy: the TTL goes on its pre-W5b audio key', async () => {
    present.add('stt:session:s-old');
    await service.refreshAudioStreamTtl('s-old', 170_000);
    expect(pexpire).toHaveBeenCalledWith('stt:audio:s-old', 170_000);
  });

  it('touches only the audio stream (one command), never result/control/session', async () => {
    present.add('stt:{s-1}:session');
    await service.writeAudioFrame('s-1', 1, Buffer.from([1]));
    await service.refreshAudioStreamTtl('s-1', 1000);
    expect(pexpire.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['stt:{s-1}:audio']);
  });

  it('is a no-op when the bridge is not connected (nothing to expire, nothing thrown)', async () => {
    await service.disconnect();
    await expect(service.refreshAudioStreamTtl('s-1', 1000)).resolves.toBeUndefined();
    expect(pexpire).not.toHaveBeenCalled();
  });
  // TASK-1184 W10a (lab E-6 F-E6-5) — the audio writer has no command deadline (its XADDs must queue
  // through a blip), so a PEXPIRE on a wedged writer used to wait forever: no error, no count, and
  // the stream of a HELD session (no audio, nothing else to notice) expired under its holder.
  it('a PEXPIRE that gets no answer within the command deadline rejects, so the caller counts and retries it', async () => {
    vi.useFakeTimers();
    try {
      present.add('stt:{s-1}:session');
      await service.refreshAudioStreamTtl('s-1', 1000); // resolves the key layout (cached)
      pexpire.mockImplementationOnce(() => new Promise<number>(() => {}));
      const refresh = service.refreshAudioStreamTtl('s-1', 1000);
      const outcome = refresh.then(
        () => 'resolved',
        (err: Error) => err.message,
      );
      await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS + 1);
      await expect(outcome).resolves.toMatch(/timed out/i);
    } finally {
      vi.useRealTimers();
    }
  });
});
