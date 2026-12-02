/**
 * TASK-1184 W5 — `stt.batch.engine` at the one place a batch job is dispatched.
 *
 * - `dramatiq` (the default): the message, the Redis commands and the recorded envelope are
 *   BYTE-IDENTICAL to a service built with no batch engine at all (the pre-TASK-1184 shape).
 * - `temporal`: no Dramatiq wire format is built. The envelope is written FIRST, because the
 *   worker pulls it, and the job is held for a fair release.
 * - The dispatch bundle the Temporal worker pulls carries what the Dramatiq message carried, by the
 *   actor's own kwarg names (closing the "no TS↔Python parity test" gap in the ticket's §7.2).
 */
import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionRealtimeService } from '../transcriptionRealtime.service';

vi.mock('uuidv7', () => ({ uuidv7: vi.fn(() => '0199-fixed-uuid') }));
vi.mock('../../../baseServices/observability/job-context', () => ({
  buildJobTrace: vi.fn(() => ({ traceparent: '00-trace-span-01', requestId: 'req-42' })),
}));

const RESOLVED_SPEC = {
  runtimeKey: 'agent-v-1',
  models: { embedding: { slug: 'ecapa' } },
  audioFrontEnd: { diarization: { enabled: true } },
};
const DESCRIPTOR = { provider: 'aws_s3' as const, bucket: 'recordings', secret_access_key: 'rotating-secret' };
const VOICE_PROFILES = [{ label: 'Dr A', embedding: [0.1, 0.2] }];

const DISPATCH = {
  jobId: 'job-001',
  tenantId: 'tenant-1',
  resolvedSpec: RESOLVED_SPEC as never,
  audioUri: 's3://recordings/jobs/job-001/raw/visit.wav',
  consultationId: 'consult-1',
  mediaId: 'media-1',
  language: 'en',
  userId: 'clinician-1',
  audioBucketName: 'recordings',
  storage: DESCRIPTOR as never,
  languageMode: 'ml-en',
  languageModeSource: 'consultation' as const,
  platformDefaultsOff: true as const,
};

function build(engine?: 'dramatiq' | 'temporal', overrides: { jobService?: Record<string, unknown> } = {}) {
  const calls: string[] = [];
  const cache = {
    hset: vi.fn(async () => void calls.push('hset')),
    rpush: vi.fn(async () => (calls.push('rpush'), 1)),
    publish: vi.fn(async () => void calls.push('publish')),
  };
  const jobService = {
    recordDispatchEnvelope: vi.fn(async () => void calls.push('envelope')),
    getDispatchContext: vi.fn(),
    ...(overrides.jobService ?? {}),
  };
  const voice = { listForRuntime: vi.fn(async () => (calls.push('voice'), VOICE_PROFILES)) };
  const blob = { resolveDescriptor: vi.fn(async () => DESCRIPTOR) };
  const admission =
    engine === undefined
      ? undefined
      : {
          engine: vi.fn(() => engine),
          hold: vi.fn(async () => void calls.push('hold')),
          releaseOnce: vi.fn(async () => (calls.push('release'), { started: ['job-001'], dropped: [] })),
        };
  const service = new TranscriptionRealtimeService(
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    jobService as never,
    cache as never,
    voice as never,
    blob as never,
    admission as never,
  );
  return { service, cache, jobService, voice, blob, admission, calls };
}

describe('stt.batch.engine = dramatiq — byte-identical to the pre-flag dispatch', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1_763_600_000_000);
  });

  it('the same message, the same Redis commands, the same envelope', async () => {
    const legacy = build(undefined);
    const flagged = build('dramatiq');

    await legacy.service.dispatchDramatiqJob(DISPATCH);
    await flagged.service.dispatchDramatiqJob(DISPATCH);

    expect(flagged.cache.hset.mock.calls).toEqual(legacy.cache.hset.mock.calls);
    expect(flagged.cache.rpush.mock.calls).toEqual(legacy.cache.rpush.mock.calls);
    expect(flagged.cache.publish.mock.calls).toEqual(legacy.cache.publish.mock.calls);
    expect(flagged.jobService.recordDispatchEnvelope.mock.calls).toEqual(legacy.jobService.recordDispatchEnvelope.mock.calls);
    expect(flagged.calls).toEqual(legacy.calls);
    expect(flagged.admission!.hold).not.toHaveBeenCalled();
  });
});

describe('stt.batch.engine = temporal', () => {
  it('builds no Dramatiq message and writes the envelope BEFORE holding the job', async () => {
    const { service, cache, jobService, admission, calls } = build('temporal');

    await service.dispatchDramatiqJob(DISPATCH);

    expect(cache.hset).not.toHaveBeenCalled();
    expect(cache.rpush).not.toHaveBeenCalled();
    expect(cache.publish).not.toHaveBeenCalled();
    expect(calls).toEqual(['envelope', 'hold', 'release']);
    expect(jobService.recordDispatchEnvelope).toHaveBeenCalledWith('job-001', {
      audioUri: DISPATCH.audioUri,
      consultationId: 'consult-1',
      mediaId: 'media-1',
      language: 'en',
      userId: 'clinician-1',
      audioBucketName: 'recordings',
      languageMode: 'ml-en',
      languageModeSource: 'consultation',
      platformDefaultsOff: true,
      hadStorageDescriptor: true,
      engine: 'temporal',
    });
    // Identifiers only: no spec, no descriptor, no voice profile reaches the hold (or Temporal).
    expect(admission!.hold).toHaveBeenCalledWith({ jobId: 'job-001', tenantId: 'tenant-1', requestId: 'req-42', traceparent: '00-trace-span-01' });
  });

  it('does not resolve voice profiles at dispatch (the worker pulls them live)', async () => {
    const { service, voice } = build('temporal');
    await service.dispatchDramatiqJob(DISPATCH);
    expect(voice.listForRuntime).not.toHaveBeenCalled();
  });

  it('an envelope write failure fails the dispatch, and nothing is held', async () => {
    const { service, admission } = build('temporal', { jobService: { recordDispatchEnvelope: vi.fn().mockRejectedValue(new Error('db down')) } });

    await expect(service.dispatchDramatiqJob(DISPATCH)).rejects.toThrow('db down');
    expect(admission!.hold).not.toHaveBeenCalled();
  });

  it('a failed release pass does not fail the dispatch (the job stays held)', async () => {
    const { service, admission } = build('temporal');
    admission!.releaseOnce.mockRejectedValueOnce(new Error('redis blip'));

    await expect(service.dispatchDramatiqJob(DISPATCH)).resolves.toBeUndefined();
    expect(admission!.hold).toHaveBeenCalledTimes(1);
  });
});

describe('getDispatchBundle — what the Temporal worker pulls', () => {
  const envelope = {
    audioUri: DISPATCH.audioUri,
    consultationId: 'consult-1',
    mediaId: 'media-1',
    language: 'en',
    userId: 'clinician-1',
    audioBucketName: 'recordings',
    languageMode: 'ml-en',
    languageModeSource: 'consultation',
    platformDefaultsOff: true,
    hadStorageDescriptor: true,
    engine: 'temporal',
  };

  it('carries exactly what the Dramatiq message carried, by the actor kwarg names', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_763_600_000_000);
    const dramatiq = build(undefined);
    await dramatiq.service.dispatchDramatiqJob(DISPATCH);
    const message = JSON.parse(dramatiq.cache.hset.mock.calls[0][2] as string);
    const ACTOR_POSITIONAL = [
      'job_id',
      'tenant_id',
      null,
      'audio_uri',
      'consultation_id',
      'media_id',
      'language',
      null,
      'audio_bucket_name',
      'user_id',
    ] as const;
    const fromMessage: Record<string, unknown> = { ...message.kwargs, platform_defaults_off: message.options.platform_defaults_off };
    ACTOR_POSITIONAL.forEach((name, i) => {
      if (name && name !== 'job_id' && name !== 'tenant_id') fromMessage[name] = message.args[i];
    });

    const temporal = build('temporal', {
      jobService: { getDispatchContext: vi.fn().mockResolvedValue({ envelope, resolvedSpec: RESOLVED_SPEC, tenantId: 'tenant-1' }) },
    });
    const bundle = await temporal.service.getDispatchBundle('job-001');

    expect(bundle).toEqual(fromMessage);
  });

  it('re-resolves the storage descriptor live and never reads it from the row', async () => {
    const { service, blob } = build('temporal', {
      jobService: { getDispatchContext: vi.fn().mockResolvedValue({ envelope, resolvedSpec: RESOLVED_SPEC, tenantId: 'tenant-1' }) },
    });
    const bundle = await service.getDispatchBundle('job-001');

    expect(blob.resolveDescriptor).toHaveBeenCalledWith('recordings');
    expect(bundle.storage).toEqual(DESCRIPTOR);
  });

  it('refuses a job with no envelope or no spec, by name', async () => {
    const none = build('temporal', { jobService: { getDispatchContext: vi.fn().mockResolvedValue({ envelope: null, resolvedSpec: RESOLVED_SPEC, tenantId: 't' }) } });
    await expect(none.service.getDispatchBundle('job-001')).rejects.toBeInstanceOf(ConflictException);

    const noSpec = build('temporal', { jobService: { getDispatchContext: vi.fn().mockResolvedValue({ envelope, resolvedSpec: null, tenantId: 't' }) } });
    await expect(noSpec.service.getDispatchBundle('job-001')).rejects.toBeInstanceOf(ConflictException);
  });
});
