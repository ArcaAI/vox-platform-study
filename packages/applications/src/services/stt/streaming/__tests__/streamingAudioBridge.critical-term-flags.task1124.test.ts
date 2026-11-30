/**
 * TASK-1124 AC-5, AC-6 — the bridge relays the flags and the script notice, and the transcript text
 * it relays is the text the worker published.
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

const TEXT = 'now abouts 366kg';
const FLAG = { kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16, text: '366kg' };
const frame = (extra: string[] = []) => ['text', TEXT, 'start_time', '0', 'end_time', '1', 'is_final', '1', ...extra];

describe('TASK-1124 — bridge relay', () => {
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

  const first = async (fields: string[]) => {
    mockXreadgroup.mockResolvedValueOnce([['stt:result:s', [['1-0', fields]]]]).mockResolvedValue(null);
    return (await firstValueFrom(service.subscribeToResults('s-1124').pipe(take(1)))) as Record<string, unknown>;
  };

  it('projects the flags beside text that is unchanged', async () => {
    const result = await first(frame(['critical_term_flags_json', JSON.stringify([FLAG])]));
    expect(result.text).toBe(TEXT);
    expect(result.criticalTermFlags).toEqual([FLAG]);
  });

  it('a frame with no flags gains no key', async () => {
    expect(await first(frame())).not.toHaveProperty('criticalTermFlags');
  });

  it('a malformed field costs the flags, never the caption', async () => {
    const result = await first(frame(['critical_term_flags_json', '{']));
    expect(result.text).toBe(TEXT);
    expect(result).not.toHaveProperty('criticalTermFlags');
  });

  it('relays the script notice as a degraded status with its reason', async () => {
    const result = await first(['type', 'status', 'status', 'degraded', 'reason', 'script_mismatch', 'utterance_index', '4']);
    expect(result).toMatchObject({ type: 'status', status: 'degraded', reason: 'script_mismatch', utterance_index: 4 });
  });
});
