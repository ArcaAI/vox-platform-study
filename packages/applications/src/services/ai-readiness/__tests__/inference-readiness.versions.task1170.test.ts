/**
 * TASK-1170 AC-3, AC-5 (+ the sweep half of AC-10..AC-15) — the readiness sweep carries each
 * service's heartbeat version and the STT batch observation in the SNAPSHOT, while
 * `GET admin/ai-services/readiness` keeps exactly `{ key, healthy, lastSeenAt }` per service.
 *
 * Boundaries mocked: heartbeat reader, TEXT probe, connection cascade, repository, Redis, settings,
 * and the STT batch reader.
 */
import { describe, it, expect, vi } from 'vitest';
import { InferenceReadinessService } from '../inference-readiness.service';
import { toInferenceReadinessResponse } from '../dto/inference-readiness.response';
import type { InferenceReadinessSnapshot } from '../inference-readiness.types';

const STT_BATCH = {
  worker: { healthy: true, instances: 1, lastSeenAt: '2026-11-10T09:00:00.000Z', version: '2.3.4' },
  queue: { name: 'stt_batch' as const, depth: 2, oldestEnqueuedAt: '2026-11-10T08:59:00.000Z' },
};

function harness(opts: { uptime: Record<string, unknown>; reader?: { read: ReturnType<typeof vi.fn> } | undefined }) {
  const fresh = new Date().toISOString();
  const store = new Map<string, string>();
  const service = new InferenceReadinessService(
    { getConfigValue: vi.fn(() => 'http://text.test:8862') } as never,
    { getValueWithDefault: vi.fn(<T>(_k: string, fallback: T) => fallback) } as never,
    {
      resolveTenantCloudOverrides: vi.fn(async () => ({ overrides: {} })),
      resolveConnection: vi.fn(async () => null),
    } as never,
    { findAll: vi.fn(async () => []) } as never,
    { axiosRef: { post: vi.fn(async () => ({ data: [] })) } } as never,
    { getUptime: vi.fn(async () => ({ refreshedAt: fresh, services: opts.uptime })) } as never,
    {
      isConnected: vi.fn(() => true),
      setex: vi.fn(async (k: string, _t: number, v: string) => void store.set(k, v)),
      get: vi.fn(async (k: string) => store.get(k) ?? null),
    } as never,
    undefined,
    undefined,
    opts.reader as never,
  );
  return { service, fresh };
}

const up = (lastCheck: string, heartbeats: Array<Record<string, unknown>>) => ({ status: 'healthy', lastCheck, heartbeats });

describe('InferenceReadinessService — versions (AC-3)', () => {
  it('each entry carries the version of its newest heartbeat that reports one; none → null', async () => {
    const now = new Date().toISOString();
    const { service } = harness({
      uptime: {
        stt: up(now, [{ timestamp: now, status: 'up', responseTime: 5, version: '2.3.4' }]),
        // The newest sample failed (no body) — the last REPORTED version still stands.
        nlp: up(now, [
          { timestamp: now, status: 'down', responseTime: 5 },
          { timestamp: now, status: 'up', responseTime: 5, version: '1.9.0' },
        ]),
        // Records written before TASK-1170 carry no field.
        tts: up(now, [{ timestamp: now, status: 'up', responseTime: 5 }]),
      },
    });

    const snapshot = await service.sweep();
    const by = Object.fromEntries(snapshot.services.map((s) => [s.key, s]));

    expect(by.stt.version).toBe('2.3.4');
    expect(by.nlp.version).toBe('1.9.0');
    expect(by.tts.version).toBeNull();
    expect(by.guardrail.version).toBeNull();
    expect(snapshot.services.every((s) => 'version' in s)).toBe(true);
  });
});

describe('InferenceReadinessService — STT batch observation', () => {
  it('stores the reader’s observation on the snapshot, one read per sweep', async () => {
    const reader = { read: vi.fn(async () => STT_BATCH) };
    const { service } = harness({ uptime: {}, reader });

    const snapshot = await service.sweep();

    expect(snapshot.sttBatch).toEqual(STT_BATCH);
    expect(reader.read).toHaveBeenCalledTimes(1);
  });

  it('a throwing reader never fails the sweep: worker null, queue figures null', async () => {
    const reader = { read: vi.fn(async () => Promise.reject(new Error('boom'))) };
    const { service } = harness({ uptime: {}, reader });

    const snapshot = await service.sweep();

    expect(snapshot.sttBatch).toEqual({ worker: null, queue: { name: 'stt_batch', depth: null, oldestEnqueuedAt: null } });
  });

  it('without a reader the snapshot carries no sttBatch (→ NOT_CHECKED downstream)', async () => {
    const snapshot = await harness({ uptime: {} }).service.sweep();
    expect(snapshot.sttBatch).toBeUndefined();
  });
});

describe('GET admin/ai-services/readiness projection (AC-5)', () => {
  it('each services[] entry has exactly key, healthy, lastSeenAt — no version, no sttBatch', () => {
    const snapshot: InferenceReadinessSnapshot = {
      checkedAt: '2026-11-10T09:00:00.000Z',
      engines: [],
      services: [{ key: 'stt', healthy: true, lastSeenAt: '2026-11-10T09:00:00.000Z', version: '2.3.4' }],
      models: {},
      sttBatch: STT_BATCH,
    };

    const response = toInferenceReadinessResponse(snapshot);

    expect(response.services).toEqual([{ key: 'stt', healthy: true, lastSeenAt: '2026-11-10T09:00:00.000Z' }]);
    expect(Object.keys(response.services[0]!).sort()).toEqual(['healthy', 'key', 'lastSeenAt']);
    expect(Object.keys(response).sort()).toEqual(['checkedAt', 'engines', 'models', 'services']);
  });
});
