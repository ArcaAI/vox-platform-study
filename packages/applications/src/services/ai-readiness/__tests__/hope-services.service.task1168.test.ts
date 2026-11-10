/**
 * HopeServicesService — TASK-1168 lane B (AC-12, AC-13).
 *
 * Boundaries mocked: the stored readiness snapshot, the model repository and the
 * provider-connection service. The assertions are on the assembled wire body.
 */
import { describe, it, expect, vi } from 'vitest';
import { AiDeploymentKind, ModelTaskType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { HopeServicesService } from '../hope-services.service';

const CHECKED_AT = '2026-11-10T10:00:00.000Z';

function model(over: Record<string, unknown>) {
  return {
    id: 'm',
    slug: 's',
    name: 'N',
    provider: 'built-in',
    servedBy: 'nlp',
    taskType: ModelTaskType.TOKEN_CLASSIFICATION,
    sourceConnectionId: null,
    ...over,
  };
}

const MODELS = [
  model({
    id: 'asr-1',
    slug: 'whisper',
    name: 'Whisper',
    provider: 'vllm',
    servedBy: 'vllm',
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    sourceConnectionId: 'conn-vllm',
  }),
  model({ id: 'tts-1', slug: 'kokoro', name: 'Kokoro', provider: 'kokoro', servedBy: 'tts', taskType: ModelTaskType.TEXT_TO_SPEECH }),
  model({ id: 'nlp-1', slug: 'ner', name: 'NER' }),
  model({ id: 'gr-1', slug: 'pii', name: 'PII guard', servedBy: 'text', taskType: ModelTaskType.GUARDRAIL }),
];

function harness(
  opts: {
    snapshot?: unknown | null;
    services?: Array<{ key: string; healthy: boolean; lastSeenAt: string | null }>;
    models?: unknown[];
    connections?: unknown[];
  } = {},
) {
  const snapshot =
    opts.snapshot === null
      ? null
      : (opts.snapshot ?? {
          checkedAt: CHECKED_AT,
          engines: [],
          services: opts.services ?? [
            { key: 'stt', healthy: true, lastSeenAt: CHECKED_AT },
            { key: 'nlp', healthy: false, lastSeenAt: CHECKED_AT },
            { key: 'guardrail', healthy: true, lastSeenAt: CHECKED_AT },
            { key: 'tts', healthy: true, lastSeenAt: null },
          ],
          models: {},
        });
  const readiness = { getSnapshot: vi.fn(async () => snapshot), sweep: vi.fn() };
  const repo = { findAll: vi.fn(async () => opts.models ?? MODELS) };
  const connections = {
    list: vi.fn(async (service: string) =>
      service === 'stt' ? (opts.connections ?? [{ id: 'conn-vllm', slug: 'vllm', name: 'vLLM', provider: 'vllm' }]) : [],
    ),
  };
  const service = new HopeServicesService(readiness as never, repo as never, connections as never);
  return { service, repo, connections };
}

describe('HopeServicesService.get', () => {
  it('returns the five services in order with the frozen shape', async () => {
    const { service } = harness();
    const out = await service.get();
    expect(out.checkedAt).toBe(CHECKED_AT);
    expect(out.services.map((s) => s.id)).toEqual(['stt', 'stt-worker', 'nlp', 'guardrail', 'tts']);
  });

  it('maps heartbeat: healthy -> HEALTHY, unhealthy -> UNREACHABLE, never seen -> NOT_CHECKED', async () => {
    const out = await harness().service.get();
    const by = Object.fromEntries(out.services.map((s) => [s.id, s]));
    expect(by.stt.status).toBe('HEALTHY');
    expect(by.stt.checkedAt).toBe(CHECKED_AT);
    expect(by.nlp.status).toBe('UNREACHABLE');
    expect(by.nlp.detail).toBe('Not answering.');
    expect(by.tts.status).toBe('NOT_CHECKED');
    expect(by.tts.checkedAt).toBeNull();
  });

  it('reports DEGRADED when the service is up but a model it serves is not ready', async () => {
    const { service } = harness({
      snapshot: {
        checkedAt: CHECKED_AT,
        engines: [],
        services: [{ key: 'stt', healthy: true, lastSeenAt: CHECKED_AT }],
        models: {
          'asr-1': {
            id: 'asr-1',
            slug: 'whisper',
            taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
            provider: 'vllm',
            providerClass: 'engine-served',
            readiness: 'weights_missing',
            detail: null,
          },
        },
      },
    });
    const stt = (await service.get()).services.find((s) => s.id === 'stt')!;
    expect(stt.status).toBe('DEGRADED');
    expect(stt.detail).toMatch(/1 of 1/);
  });

  it('lists only self-hosted models and never names a cloud connection as "reached through" (live check 2026-11-10)', async () => {
    const cloudAsr = model({
      id: 'asr-cloud',
      slug: 'azure-speech-stt',
      provider: 'azure-speech',
      servedBy: 'stt',
      taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
      deploymentKind: AiDeploymentKind.CLOUD,
    });
    const inProcess = model({
      id: 'asr-local',
      slug: 'whisper-ct2',
      provider: 'built-in',
      servedBy: 'stt',
      taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
      deploymentKind: AiDeploymentKind.SELF_HOSTED,
    });
    const { service } = harness({
      models: [cloudAsr, inProcess],
      connections: [{ id: 'conn-azure', slug: 'azure-speech', name: 'Azure Speech', provider: 'azure-speech' }],
    });
    const stt = (await service.get()).services.find((s) => s.id === 'stt')!;
    expect(stt.models.map((m) => m.slug)).toEqual(['whisper-ct2']);
    expect(stt.reachedThrough).toBeNull();
  });

  it('is NOT_CHECKED everywhere, with null checkedAt, when there is no snapshot', async () => {
    const out = await harness({ snapshot: null }).service.get();
    expect(out.checkedAt).toBeNull();
    expect(out.services.every((s) => s.status === 'NOT_CHECKED' && s.checkedAt === null && s.version === null)).toBe(true);
  });

  it('always reports a null version (no heartbeat carries one)', async () => {
    const out = await harness().service.get();
    expect(out.services.every((s) => s.version === null)).toBe(true);
  });

  it('stt-worker is NOT_CHECKED (no heartbeat) with the unreported stt-batch queue; others have no queue', async () => {
    const out = await harness().service.get();
    const worker = out.services.find((s) => s.id === 'stt-worker')!;
    expect(worker.status).toBe('NOT_CHECKED');
    expect(worker.queue).toEqual({ name: 'stt-batch', depth: null, oldestAgeMs: null });
    expect(out.services.filter((s) => s.id !== 'stt-worker').every((s) => s.queue === null)).toBe(true);
  });

  it('partitions the SYSTEM catalogue per service with one repository read', async () => {
    const { service, repo } = harness();
    const by = Object.fromEntries((await service.get()).services.map((s) => [s.id, s.models.map((m) => m.slug)]));
    expect(by.stt).toEqual(['whisper']);
    expect(by['stt-worker']).toEqual(['whisper']);
    expect(by.tts).toEqual(['kokoro']);
    expect(by.nlp).toEqual(['ner']);
    expect(by.guardrail).toEqual(['pii']);
    expect(repo.findAll).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(repo.findAll.mock.calls[0])).toContain(SYSTEM_TENANT_ID);
  });

  it('reachedThrough is the SYSTEM connection serving the models (stt), else null', async () => {
    const out = await harness().service.get();
    const by = Object.fromEntries(out.services.map((s) => [s.id, s.reachedThrough]));
    expect(by.stt).toEqual({ connectionId: 'conn-vllm', slug: 'vllm', name: 'vLLM' });
    expect(by.tts).toBeNull();
    expect(by.nlp).toBeNull();
  });
});
