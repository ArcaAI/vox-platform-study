/**
 * TASK-1100 review B (fix 1) — the bridge feed carries what the gateway relays.
 *
 *  - `level_dbfs` on an `stt:result` FINAL is projected as `levelDbfs` (the live note's cross-mic
 *    dedup keeps the louder copy by it; before this it never left the bridge).
 *  - A grouped session's echo (`captureGroupId`, `micId`, `wallClock`) stamps the capture identity and
 *    the wall-clock window on every transcript, so the bridge feed equals the gateway's relay.
 *  - An UNGROUPED caption subscription (an echo without a group) gains no capture identity or wall
 *    window, but its FINALS carry the level too (follow-up "bridge live level_dbfs for ungrouped
 *    captions"); its partials, and finals from a worker that reports no level, stay byte-identical.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom, take } from 'rxjs';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const mockXreadgroup = vi.fn().mockResolvedValue(null);
const mockXautoclaim = vi.fn().mockResolvedValue(['0-0', [], []]);

function MockRedis() {
  return {
    xadd: vi.fn().mockResolvedValue('1-0'),
    xreadgroup: vi.fn((...args: unknown[]) => mockXreadgroup(...args)),
    xack: vi.fn().mockResolvedValue(1),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xautoclaim: vi.fn((...args: unknown[]) => mockXautoclaim(...args)),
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

const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const FINAL = ['text', 'good morning', 'start_time', '0.5', 'end_time', '1.25', 'is_final', '1', 'level_dbfs', '-18.5'];
const PARTIAL = ['text', 'good', 'start_time', '0.5', 'end_time', '0.9', 'is_final', '0', 'level_dbfs', '-18.5'];
const T0 = 1_793_012_000_000;
const wallClock = (startTime: number, endTime: number) => ({ wallStartMs: T0 + startTime * 1000, wallEndMs: T0 + endTime * 1000 });

describe('TASK-1100 review B — bridge capture fields and level', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockXreadgroup.mockReset().mockResolvedValue(null);
    mockXautoclaim.mockReset().mockResolvedValue(['0-0', [], []]);
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  const first = async (options: Parameters<StreamingAudioBridgeService['subscribeToResults']>[1], fields = FINAL) => {
    mockXreadgroup.mockResolvedValueOnce([['stt:result:s', [['1-0', fields]]]]).mockResolvedValue(null);
    return (await firstValueFrom(service.subscribeToResults('s-1100', options).pipe(take(1)))) as Record<string, unknown>;
  };

  it('a grouped final carries captureGroupId, micId, the wall window and levelDbfs', async () => {
    const result = await first({ sessionEcho: { captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN', wallClock } });
    expect(result).toMatchObject({
      captureGroupId: GROUP,
      micId: 'usb-left',
      speakerRole: 'CLINICIAN',
      wallStartMs: T0 + 500,
      wallEndMs: T0 + 1_250,
      levelDbfs: -18.5,
    });
  });

  it('a grouped partial carries the identity and wall window but no level (finals only)', async () => {
    const result = await first({ sessionEcho: { captureGroupId: GROUP, micId: 'usb-left', wallClock } }, PARTIAL);
    expect(result).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left', wallStartMs: T0 + 500, wallEndMs: T0 + 900 });
    expect(result).not.toHaveProperty('levelDbfs');
  });

  it('before the first clock mark: identity, no wall fields', async () => {
    const result = await first({ sessionEcho: { captureGroupId: GROUP, micId: 'usb-left', wallClock: () => undefined } });
    expect(result).toMatchObject({ captureGroupId: GROUP, micId: 'usb-left', levelDbfs: -18.5 });
    expect(result).not.toHaveProperty('wallStartMs');
    expect(result).not.toHaveProperty('wallEndMs');
  });

  it('a subscriber without an echo (the live note) still receives the level of a final', async () => {
    const result = await first(undefined);
    expect(result.levelDbfs).toBe(-18.5);
    for (const key of ['captureGroupId', 'micId', 'wallStartMs', 'wallEndMs']) expect(result).not.toHaveProperty(key);
  });

  it('an ungrouped caption final carries the level and no capture identity (follow-up: live level on ungrouped captions)', async () => {
    const result = await first({ sessionEcho: { metadataSpans: () => [] } });
    expect(result).toEqual({ type: 'transcript', text: 'good morning', startTime: 0.5, endTime: 1.25, isFinal: true, levelDbfs: -18.5 });
  });

  it('an ungrouped caption partial is byte-identical: no level, no capture fields', async () => {
    const result = await first({ sessionEcho: { metadataSpans: () => [] } }, PARTIAL);
    expect(result).toEqual({ type: 'transcript', text: 'good', startTime: 0.5, endTime: 0.9, isFinal: false });
  });

  it('an ungrouped final from a worker that reports no level is byte-identical', async () => {
    const result = await first({ sessionEcho: { metadataSpans: () => [] } }, FINAL.slice(0, -2));
    expect(result).toEqual({ type: 'transcript', text: 'good morning', startTime: 0.5, endTime: 1.25, isFinal: true });
  });

  it('a malformed level is dropped on its own', async () => {
    for (const level of ['', 'loud', 'NaN', 'Infinity']) {
      const fields = [...FINAL.slice(0, -1), level];
      const result = await first(undefined, fields);
      expect(result).not.toHaveProperty('levelDbfs');
      expect(result.text).toBe('good morning');
    }
  });
});
