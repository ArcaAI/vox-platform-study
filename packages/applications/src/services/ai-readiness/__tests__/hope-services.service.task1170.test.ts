/**
 * TASK-1170 AC-4, AC-10, AC-11, AC-12 (mapping), AC-15 — `GET admin/ai-services/hope-services`
 * fills version, the STT batch worker status and the `stt_batch` queue from the stored snapshot.
 *
 * Boundaries mocked: the readiness snapshot, the model repository, the connection service.
 */
import { describe, it, expect, vi } from 'vitest';
import { HopeServicesService } from '../hope-services.service';
import type { InferenceReadinessSnapshot } from '../inference-readiness.types';

const CHECKED_AT = '2026-11-10T10:00:00.000Z';

type SttBatch = NonNullable<InferenceReadinessSnapshot['sttBatch']>;

function snapshotWith(sttBatch?: SttBatch, services?: InferenceReadinessSnapshot['services']): InferenceReadinessSnapshot {
  return {
    checkedAt: CHECKED_AT,
    engines: [],
    services: services ?? [
      { key: 'stt', healthy: true, lastSeenAt: CHECKED_AT, version: '2.3.4' },
      { key: 'nlp', healthy: true, lastSeenAt: CHECKED_AT, version: '1.9.0' },
      { key: 'guardrail', healthy: false, lastSeenAt: CHECKED_AT, version: '3.0.1' },
      { key: 'tts', healthy: true, lastSeenAt: CHECKED_AT, version: null },
    ],
    models: {},
    ...(sttBatch ? { sttBatch } : {}),
  };
}

async function run(snapshot: InferenceReadinessSnapshot | null) {
  const service = new HopeServicesService(
    { getSnapshot: vi.fn(async () => snapshot), sweep: vi.fn() } as never,
    { findAll: vi.fn(async () => []) } as never,
    { list: vi.fn(async () => []) } as never,
  );
  const out = await service.get();
  return Object.fromEntries(out.services.map((s) => [s.id, s]));
}

const LIVE_WORKER: SttBatch['worker'] = { healthy: true, instances: 2, lastSeenAt: '2026-11-10T09:59:55.000Z', version: '2.3.5' };
const QUEUE = (depth: number | null, oldestEnqueuedAt: string | null): SttBatch['queue'] => ({ name: 'stt_batch', depth, oldestEnqueuedAt });

describe('HopeServicesService — versions (AC-4)', () => {
  it('stt, nlp, guardrail and tts return the version their heartbeat carries; none → null', async () => {
    const by = await run(snapshotWith());
    expect(by.stt.version).toBe('2.3.4');
    expect(by.nlp.version).toBe('1.9.0');
    expect(by.guardrail.version).toBe('3.0.1');
    expect(by.tts.version).toBeNull();
  });

  it('a snapshot written before TASK-1170 (entries without `version`) reads as null', async () => {
    const old = snapshotWith(undefined, [{ key: 'stt', healthy: true, lastSeenAt: CHECKED_AT } as never]);
    expect((await run(old)).stt.version).toBeNull();
  });
});

describe('HopeServicesService — stt-worker (AC-10, AC-11)', () => {
  it('AC-10: live worker keys → HEALTHY, newest version, checkedAt = snapshot time', async () => {
    const by = await run(snapshotWith({ worker: LIVE_WORKER, queue: QUEUE(0, null) }));
    expect(by['stt-worker']).toMatchObject({ status: 'HEALTHY', detail: null, version: '2.3.5', checkedAt: CHECKED_AT });
  });

  it('AC-11: Redis readable and no worker key → UNREACHABLE with the 45 s detail', async () => {
    const by = await run(snapshotWith({ worker: { healthy: false, instances: 0, lastSeenAt: null, version: null }, queue: QUEUE(0, null) }));
    expect(by['stt-worker']).toMatchObject({
      status: 'UNREACHABLE',
      detail: 'No batch worker has reported in the last 45 s.',
      version: null,
      checkedAt: CHECKED_AT,
    });
  });

  it('AC-11: the reader failed (worker null) → NOT_CHECKED, checkedAt null', async () => {
    const by = await run(snapshotWith({ worker: null, queue: QUEUE(null, null) }));
    expect(by['stt-worker']).toMatchObject({ status: 'NOT_CHECKED', version: null, checkedAt: null });
  });

  it('AC-11: no snapshot, or one written before TASK-1170 (no sttBatch) → NOT_CHECKED with the unreported stt_batch queue', async () => {
    for (const snapshot of [null, snapshotWith()]) {
      const worker = (await run(snapshot))['stt-worker'];
      expect(worker).toMatchObject({ status: 'NOT_CHECKED', version: null, checkedAt: null });
      expect(worker.queue).toEqual({ name: 'stt_batch', depth: null, oldestAgeMs: null });
    }
  });
});

describe('HopeServicesService — stt_batch queue (AC-12, AC-13, AC-15)', () => {
  it('AC-12: depth and oldestAgeMs = checkedAt − oldestEnqueuedAt', async () => {
    const by = await run(snapshotWith({ worker: LIVE_WORKER, queue: QUEUE(3, '2026-11-10T09:58:00.000Z') }));
    expect(by['stt-worker'].queue).toEqual({ name: 'stt_batch', depth: 3, oldestAgeMs: 120_000 });
  });

  it('AC-13: empty queue → depth 0 (not null), oldestAgeMs null', async () => {
    const by = await run(snapshotWith({ worker: LIVE_WORKER, queue: QUEUE(0, null) }));
    expect(by['stt-worker'].queue).toEqual({ name: 'stt_batch', depth: 0, oldestAgeMs: null });
  });

  it('a clock-skewed enqueue time after checkedAt never yields a negative age', async () => {
    const by = await run(snapshotWith({ worker: LIVE_WORKER, queue: QUEUE(1, '2026-11-10T10:00:02.000Z') }));
    expect(by['stt-worker'].queue).toEqual({ name: 'stt_batch', depth: 1, oldestAgeMs: 0 });
  });

  it('AC-15: messages waiting and no worker alive → UNREACHABLE and the queue figures still reported', async () => {
    const by = await run(
      snapshotWith({ worker: { healthy: false, instances: 0, lastSeenAt: null, version: null }, queue: QUEUE(5, '2026-11-10T09:59:00.000Z') }),
    );
    expect(by['stt-worker'].status).toBe('UNREACHABLE');
    expect(by['stt-worker'].queue).toEqual({ name: 'stt_batch', depth: 5, oldestAgeMs: 60_000 });
  });

  it('only stt-worker has a queue', async () => {
    const by = await run(snapshotWith({ worker: LIVE_WORKER, queue: QUEUE(1, null) }));
    for (const id of ['stt', 'nlp', 'guardrail', 'tts']) expect(by[id].queue).toBeNull();
  });
});
