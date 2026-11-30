/**
 * TASK-1184 W2 (OD-9, AC-6) — the gateway-wide bound on queued audio writes.
 *
 * W1 built the audio writer's saturation PROBE; W2 makes the bridge expose it so the WS gateway
 * can shed a session (close 1013, the client replays) instead of growing ioredis's queue without
 * bound while Redis stalls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';
import { DEFAULT_AUDIO_WRITER_MAX_QUEUED } from '../../../baseServices/redis/connection/redis-client.factory';

let backlog = { commandQueue: 0, offlineQueue: 0 };

function MockRedis() {
  return {
    xadd: vi.fn().mockResolvedValue('1-0'),
    quit: vi.fn().mockResolvedValue('OK'),
    disconnect: vi.fn(),
    on: vi.fn(),
    get commandQueue() {
      return { length: backlog.commandQueue };
    },
    get offlineQueue() {
      return { length: backlog.offlineQueue };
    },
  };
}

vi.mock('ioredis', () => ({ default: MockRedis }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const configService = (configured = true) =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(configured),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })),
  }) as any;

describe('TASK-1184 — StreamingAudioBridgeService.isAudioBacklogSaturated', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    backlog = { commandQueue: 0, offlineQueue: 0 };
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  it('is false while the writer queue is under its bound', () => {
    backlog = { commandQueue: 10, offlineQueue: 10 };
    expect(service.isAudioBacklogSaturated()).toBe(false);
  });

  it('is true once queued plus offline commands reach the bound (a Redis stall)', () => {
    backlog = { commandQueue: 0, offlineQueue: DEFAULT_AUDIO_WRITER_MAX_QUEUED };
    expect(service.isAudioBacklogSaturated()).toBe(true);
  });

  it('is false when the bridge has no writer (Redis not configured)', async () => {
    const off = new StreamingAudioBridgeService(configService(false));
    await off.connect();
    expect(off.isAudioBacklogSaturated()).toBe(false);
  });
});
