/**
 * TASK-1170 AC-1 / AC-2 — the heartbeat cron keeps the `version` a service reports in its
 * `/health` body, and stores the record exactly as before when there is none.
 *
 * Boundaries mocked: ioredis (the record is read back from the LPUSH payload) and `fetch`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockRedisInstance = {
  connect: vi.fn().mockResolvedValue(undefined),
  quit: vi.fn().mockResolvedValue(undefined),
  lpush: vi.fn().mockResolvedValue(1),
  ltrim: vi.fn().mockResolvedValue('OK'),
  expire: vi.fn().mockResolvedValue(1),
  lrange: vi.fn().mockResolvedValue([]),
};

vi.mock('ioredis', () => ({
  default: function MockRedis() {
    return mockRedisInstance;
  },
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { ServiceHealthMonitoringService } from '../serviceHealthMonitoring.service';
import { standaloneRedisSpec } from '../../redis/connection/redis-connection-spec';

const config = { getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: undefined })) };

/** The stored record for one service key, parsed from its LPUSH payload. */
function storedFor(key: string): Record<string, unknown> {
  const call = mockRedisInstance.lpush.mock.calls.find(([k]) => k === `monitoring:heartbeat:${key}`);
  expect(call, `no heartbeat stored for ${key}`).toBeTruthy();
  return JSON.parse(call![1] as string) as Record<string, unknown>;
}

describe('ServiceHealthMonitoringService — version from /health (TASK-1170)', () => {
  let service: ServiceHealthMonitoringService;

  beforeEach(async () => {
    mockFetch.mockReset().mockResolvedValue({ ok: true });
    service = new ServiceHealthMonitoringService(config as never);
    await service.onModuleInit();
    mockRedisInstance.lpush.mockClear();
    mockFetch.mockReset();
  });

  it('AC-1: a 200 JSON body carrying `version` puts that version on the stored record', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ status: 'healthy', version: '2.3.4' }) });

    await service.performHealthChecks();

    const record = storedFor('stt');
    expect(record.version).toBe('2.3.4');
    expect(record.status).toBe('up');
    expect(typeof record.responseTime).toBe('number');
  });

  it('AC-2: a body with no version stores the record exactly as today (no version key)', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ status: 'healthy' }) });

    await service.performHealthChecks();

    expect(Object.keys(storedFor('nlp')).sort()).toEqual(['responseTime', 'status', 'timestamp']);
  });

  it('AC-2: a non-JSON body never throws and stores an `up` record without version', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });

    await expect(service.performHealthChecks()).resolves.toBeUndefined();

    const record = storedFor('tts');
    expect(record.status).toBe('up');
    expect(record).not.toHaveProperty('version');
  });

  it('AC-2: a non-string or empty version is not recorded', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ version: 42 }) });
    await service.performHealthChecks();
    expect(storedFor('guardrail')).not.toHaveProperty('version');

    mockRedisInstance.lpush.mockClear();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ version: '' }) });
    await service.performHealthChecks();
    expect(storedFor('guardrail')).not.toHaveProperty('version');
  });

  it('AC-2: a failed request or a non-2xx answer stores a `down` record without version and never throws', async () => {
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue({ ok: false, json: async () => ({ version: '9.9.9' }) });

    await expect(service.performHealthChecks()).resolves.toBeUndefined();

    for (const key of ['text', 'nlp', 'stt', 'tts', 'guardrail', 'harness']) {
      const record = storedFor(key);
      expect(record.status).toBe('down');
      expect(record).not.toHaveProperty('version');
    }
  });
});
