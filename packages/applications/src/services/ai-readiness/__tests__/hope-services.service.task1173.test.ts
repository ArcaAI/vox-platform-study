/**
 * TASK-1173 — HOPE services display polish (gateway side).
 * AC1-3 fallback version -> null, AC5/OD-2 "reached through" name, AC6-7 worker DEGRADED (OD-1).
 */
import { describe, it, expect, vi } from 'vitest';
import { ModelTaskType } from '@arcaai/domains';
import { HopeServicesService } from '../hope-services.service';

const CHECKED_AT = '2026-11-10T10:00:00.000Z';
const FALLBACK = '0.0.0-unknown.unknown';

const asr = (over: Record<string, unknown> = {}) => ({
  id: 'asr-1',
  slug: 'whisper',
  name: 'Whisper',
  provider: 'vllm',
  servedBy: 'vllm',
  taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
  sourceConnectionId: 'conn-vllm',
  ...over,
});

interface Opts {
  versions?: Record<string, string | null>;
  worker?: { healthy: boolean; instances: number; lastSeenAt: string | null; version: string | null } | null;
  readiness?: string;
  connection?: Record<string, unknown>;
}

async function run(o: Opts = {}) {
  const v = o.versions ?? {};
  const snapshot = {
    checkedAt: CHECKED_AT,
    engines: [],
    services: ['stt', 'nlp', 'guardrail', 'tts'].map((key) => ({ key, healthy: true, lastSeenAt: CHECKED_AT, version: v[key] ?? null })),
    models: o.readiness ? { 'asr-1': { id: 'asr-1', readiness: o.readiness } } : {},
    sttBatch: { worker: o.worker === undefined ? null : o.worker, queue: { name: 'stt_batch', depth: 0, oldestEnqueuedAt: null } },
  };
  const connection = o.connection ?? { id: 'conn-vllm', slug: 'vllm', name: null, provider: 'vllm' };
  const service = new HopeServicesService(
    { getSnapshot: vi.fn(async () => snapshot), sweep: vi.fn() } as never,
    { findAll: vi.fn(async () => [asr()]) } as never,
    { list: vi.fn(async (s: string) => (s === 'stt' ? [connection] : [])) } as never,
  );
  const out = await service.get();
  return Object.fromEntries(out.services.map((s) => [s.id, s]));
}

const worker = (version: string | null) => ({ healthy: true, instances: 1, lastSeenAt: CHECKED_AT, version });

describe('TASK-1173 versions', () => {
  it('AC1: the BuildInfoReader fallback reads as null', async () => {
    expect((await run({ versions: { stt: FALLBACK, nlp: FALLBACK } })).stt.version).toBeNull();
  });
  it('AC2: real versions are kept', async () => {
    const by = await run({ versions: { stt: '1.4.0', nlp: '0.0.0-dev-2-3.ab12cd34', tts: '0.0.0-feature.unknown' } });
    expect([by.stt.version, by.nlp.version, by.tts.version]).toEqual(['1.4.0', '0.0.0-dev-2-3.ab12cd34', '0.0.0-feature.unknown']);
  });
  it('AC3: the worker fallback version reads as null', async () => {
    expect((await run({ worker: worker(FALLBACK) }))['stt-worker'].version).toBeNull();
  });
});

describe('TASK-1173 reached through (OD-2)', () => {
  it('AC4: the connection name wins', async () => {
    const by = await run({ connection: { id: 'conn-vllm', slug: 'vllm', name: 'Campus pool', provider: 'vllm' } });
    expect(by.stt.reachedThrough?.name).toBe('Campus pool');
  });
  it('AC5: no name -> the provider-type label, not the slug', async () => {
    expect((await run()).stt.reachedThrough).toEqual({ connectionId: 'conn-vllm', slug: 'vllm', name: 'HOPE vLLM' });
  });
  it('AC5: no name and an unknown provider -> the slug', async () => {
    const by = await run({ connection: { id: 'conn-vllm', slug: 'weird', name: null, provider: 'vllm-x' } });
    // provider mismatch falls through to sourceConnectionId match
    expect(by.stt.reachedThrough?.name).toBe('weird');
  });
});

describe('TASK-1173 stt-worker status (OD-1)', () => {
  it('AC6: live heartbeat + a not-ready model -> DEGRADED', async () => {
    const w = (await run({ worker: worker('1.0.0'), readiness: 'weights_missing' }))['stt-worker'];
    expect(w).toMatchObject({ status: 'DEGRADED', detail: '1 of 1 models it serves are not ready.' });
  });
  it('AC7: live + ready -> HEALTHY; dead -> UNREACHABLE; unread -> NOT_CHECKED', async () => {
    expect((await run({ worker: worker('1.0.0'), readiness: 'ready' }))['stt-worker'].status).toBe('HEALTHY');
    expect((await run({ worker: { healthy: false, instances: 0, lastSeenAt: null, version: null }, readiness: 'engine_down' }))['stt-worker'].status).toBe('UNREACHABLE');
    expect((await run({ worker: null }))['stt-worker'].status).toBe('NOT_CHECKED');
  });
});
