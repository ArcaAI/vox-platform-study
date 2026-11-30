/**
 * BUG-089 — the writer's own latency, seen from the writer.
 *
 * #89 says audio queues on the shared Redis connection. Redis `commandstats` cannot answer that:
 * it times a command once the server runs it, so a backlog in the client queue or on the socket
 * never shows there. Submit-to-ack, timed at the bridge, includes all of it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { sttGatewayAudioXaddSeconds } from '../stt-gateway.metrics';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const mockXadd = vi.fn();

function MockRedis() {
  return {
    xadd: vi.fn((...args: unknown[]) => mockXadd(...args)),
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

const histogramField = async (suffix: string): Promise<number> => {
  const data = await sttGatewayAudioXaddSeconds.get();
  return data.values.filter((v) => v.metricName?.endsWith(suffix)).reduce((sum, v) => sum + v.value, 0);
};

describe('BUG-089 — audio XADD ack latency', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    mockXadd.mockReset();
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await service.disconnect();
  });

  it('observes the time from submitting a frame to its ack', async () => {
    const clock = vi.spyOn(performance, 'now');
    clock.mockReturnValue(1_000);
    let ack: (id: string) => void = () => {};
    mockXadd.mockReturnValue(new Promise((resolve) => (ack = resolve)));
    const count = await histogramField('_count');
    const sum = await histogramField('_sum');

    const write = service.writeAudioFrame('s-ack', 1, Buffer.from([1, 2]));
    expect(await histogramField('_count')).toBe(count);

    clock.mockReturnValue(1_250);
    ack('1-0');
    await write;

    expect(await histogramField('_count')).toBe(count + 1);
    expect((await histogramField('_sum')) - sum).toBeCloseTo(0.25, 6);
  });

  it('leaves a rejected write to the drop counter and still rejects', async () => {
    mockXadd.mockRejectedValue(new Error('OOM command not allowed'));
    const count = await histogramField('_count');

    await expect(service.writeAudioFrame('s-ack', 1, Buffer.from([1]))).rejects.toThrow('OOM');

    expect(await histogramField('_count')).toBe(count);
  });
});
