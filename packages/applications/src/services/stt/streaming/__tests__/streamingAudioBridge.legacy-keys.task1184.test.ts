/**
 * TASK-1184 W5b (OD-6) — the bridge writes and reads a session in the session's OWN key layout:
 * `stt:{<sid>}:…` for a session apps/stt opened with W5b, the pre-W5b `stt:<kind>:<sid>` names for a
 * session that was live across the deploy (W5B-LEGACY-KEYS, decided by which session hash exists).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const present = new Set<string>();
const xadd = vi.fn(async () => '1-0');
const exists = vi.fn(async (key: string) => (present.has(key) ? 1 : 0));

function MockRedis() {
  return { xadd, exists, quit: vi.fn().mockResolvedValue('OK'), disconnect: vi.fn(), on: vi.fn() };
}
vi.mock('ioredis', () => ({ default: MockRedis }));

const configService = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })),
  }) as never;

describe('StreamingAudioBridgeService — session key layout (TASK-1184 W5b)', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    present.clear();
    xadd.mockClear();
    exists.mockClear();
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  it('a W5b session: audio and control go to `stt:{<sid>}:…`', async () => {
    present.add('stt:{s-new}:session');
    await service.writeAudioFrame('s-new', 1, Buffer.from([1]));
    await service.writeControlCommand('s-new', 'finalize');
    expect(xadd.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['stt:{s-new}:audio', 'stt:{s-new}:control']);
  });

  it('a session live across the deploy keeps its pre-W5b keys, probed once', async () => {
    present.add('stt:session:s-old');
    await service.writeAudioFrame('s-old', 1, Buffer.from([1]));
    await service.writeAudioFrame('s-old', 2, Buffer.from([2]));
    await service.writeControlCommand('s-old', 'finalize');
    expect(xadd.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['stt:audio:s-old', 'stt:audio:s-old', 'stt:control:s-old']);
    expect(exists.mock.calls.length).toBe(2);
  });
});
