/**
 * TASK-1184 F-T2R-2 — the batch transcribe route no longer holds an upload in memory.
 *
 * Lab E-17 T2-R: five concurrent 100 MB uploads OOMKilled a 2 GiB api pod, because multer's memory
 * storage kept each whole recording in a Buffer that was then hashed, probed and uploaded. The
 * route now spools to disk and streams from there. What these tests pin:
 *
 *  (a) the handler works on a disk-spooled file with NO `buffer`;
 *  (b) the spooled temp file is removed on EVERY exit: success, each 400, an upload failure, an
 *      idempotent replay, and an unexpected throw;
 *  (c) object storage receives a STREAM of the same bytes with the right `contentLength`;
 *  (d) the Idempotency-Key fingerprint is still the sha256 of the audio bytes.
 */
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobIdempotencyService } from '@arcaai/applications';
import { TranscriptionJobController } from '../transcription-job.controller';
import { spooledUpload, wavFixture, wavHeader } from './wav-fixture';

const SPEC = {
  runtimeKey: 'agent-v-1',
  agent: { slug: 'platform-transcription', versionId: 'agent-v-1' },
  models: { asr: { slug: 'whisper' } },
  fallback: { kind: 'none', autoSwitch: true, switchAfterConsecutiveFailures: 2, spec: null },
};

function memoryCache() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => void store.set(key, value)),
    del: vi.fn(async (key: string) => void store.delete(key)),
    eval: vi.fn(async (_s: string, _n: number, key: string, value: string) => {
      if (store.has(String(key))) return store.get(String(key));
      store.set(String(key), String(value));
      return null;
    }),
  };
}

async function drain(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

function build(limits: Partial<Record<string, number>> = {}) {
  const mocks = {
    jobService: {
      createBatchJob: vi.fn().mockResolvedValue({ id: 'job-1', status: 'QUEUED' }),
      getStatusCountsForOwner: vi.fn().mockResolvedValue({ queued: 0, processing: 0 }),
      failJob: vi.fn().mockResolvedValue(undefined),
    },
    realtimeService: { dispatchDramatiqJob: vi.fn().mockResolvedValue(undefined) },
    cls: { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : { id: 'user-1', tenantId: 'tenant-1' })) },
    blobStorage: { putObject: vi.fn().mockResolvedValue(undefined), resolveDescriptor: vi.fn().mockResolvedValue(null) },
    tenantBucketService: { getBucketByPurpose: vi.fn().mockResolvedValue(null), getBucketBySlug: vi.fn().mockResolvedValue(null) },
    entitlements: { assertConcurrencyQuota: vi.fn().mockResolvedValue(undefined) },
    asrResolver: { resolve: vi.fn().mockResolvedValue({ spec: SPEC }) },
    batchLimits: {
      resolve: vi.fn().mockResolvedValue({ maxFilesPerBatch: 5, maxDurationMinutes: 60, maxFileSizeMb: 250, maxActiveJobsPerUser: 5, ...limits }),
    },
  };
  const controller = new TranscriptionJobController(
    mocks.jobService as never,
    mocks.realtimeService as never,
    {} as never,
    mocks.cls as never,
    mocks.blobStorage as never,
    mocks.tenantBucketService as never,
    {} as never,
    {} as never,
    mocks.entitlements as never,
    mocks.batchLimits as never,
    mocks.asrResolver as never,
  );
  return { controller, mocks };
}

const body = {} as never;

describe('POST transcribe — disk-spooled upload (TASK-1184 F-T2R-2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('(a) transcribes a spooled file that carries no in-memory buffer', async () => {
    const { controller, mocks } = build();
    const file = wavFixture(60);
    expect(file.buffer).toBeUndefined();

    await expect(controller.transcribeFile(file, body)).resolves.toMatchObject({ id: 'job-1' });
    expect(mocks.blobStorage.putObject).toHaveBeenCalledTimes(1);
  });

  it('(c) streams the spooled bytes to object storage with contentLength = file.size', async () => {
    const { controller, mocks } = build();
    const bytes = Buffer.concat([wavHeader(2), Buffer.alloc(64_000, 7)]);
    let uploaded: Buffer | undefined;
    mocks.blobStorage.putObject.mockImplementation(async (params: { body: unknown }) => {
      uploaded = await drain(params.body as Readable);
    });
    const file = spooledUpload(bytes);

    await controller.transcribeFile(file, body);

    const params = mocks.blobStorage.putObject.mock.calls[0][0];
    expect(params.body).toBeInstanceOf(Readable);
    expect(params.contentLength).toBe(bytes.length);
    expect(uploaded?.equals(bytes)).toBe(true);
    expect(params).toMatchObject({ bucket: expect.any(String), key: expect.stringMatching(/jobs\/job-1\/raw\/visit\.wav$/), contentType: 'audio/wav' });
  });

  describe('(b) the temp file is removed on every exit', () => {
    it('after success', async () => {
      const file = wavFixture(60);
      await build().controller.transcribeFile(file, body);
      expect(existsSync(file.path)).toBe(false);
    });

    it('after a 400 for an unsupported type', async () => {
      const file = wavFixture(60, { mimetype: 'application/pdf' });
      await expect(build().controller.transcribeFile(file, body)).rejects.toThrow(/Unsupported audio type/);
      expect(existsSync(file.path)).toBe(false);
    });

    it('after a 400 for an oversize file', async () => {
      const file = wavFixture(30, { size: 11 * 1024 * 1024 });
      await expect(build({ maxFileSizeMb: 10 }).controller.transcribeFile(file, body)).rejects.toThrow(/10\s*MB/);
      expect(existsSync(file.path)).toBe(false);
    });

    it('after a 400 for an undecidable duration', async () => {
      const file = spooledUpload(Buffer.from('nothing parseable here at all'));
      await expect(build().controller.transcribeFile(file, body)).rejects.toThrow(BadRequestException);
      expect(existsSync(file.path)).toBe(false);
    });

    it('after a 400 for an over-long recording', async () => {
      const file = wavFixture(61 * 60);
      await expect(build().controller.transcribeFile(file, body)).rejects.toThrow(/exceeds the maximum of 60 min/);
      expect(existsSync(file.path)).toBe(false);
    });

    it('after the object-storage upload fails', async () => {
      const { controller, mocks } = build();
      mocks.blobStorage.putObject.mockRejectedValue(new Error('SlowDown'));
      const file = wavFixture(60);

      await expect(controller.transcribeFile(file, body)).rejects.toThrow(InternalServerErrorException);
      expect(mocks.jobService.failJob).toHaveBeenCalledWith('job-1', 'SlowDown', 'SETUP_ERROR');
      expect(existsSync(file.path)).toBe(false);
    });

    it('after an unexpected throw before the upload', async () => {
      const { controller, mocks } = build();
      mocks.jobService.createBatchJob.mockRejectedValue(new Error('db down'));
      const file = wavFixture(60);

      await expect(controller.transcribeFile(file, body)).rejects.toThrow('db down');
      expect(existsSync(file.path)).toBe(false);
    });

    it('after an idempotent replay (and after the first call)', async () => {
      const { controller, mocks } = build();
      Object.assign(controller, { jobIdempotency: new JobIdempotencyService(memoryCache() as never) });
      const first = wavFixture(60);
      const replay = wavFixture(60);

      const a = await controller.transcribeFile(first, body, undefined, 'k-1');
      const b = await controller.transcribeFile(replay, body, undefined, 'k-1');

      expect(b.id).toBe(a.id);
      expect(mocks.blobStorage.putObject).toHaveBeenCalledTimes(1);
      expect(existsSync(first.path)).toBe(false);
      expect(existsSync(replay.path)).toBe(false);
    });

    it('does not fail the request when the temp file is already gone', async () => {
      const file = wavFixture(60);
      const { controller, mocks } = build();
      mocks.blobStorage.putObject.mockImplementation(async (params: { body: Readable }) => {
        await drain(params.body);
        const { rmSync } = await import('node:fs');
        rmSync(file.path);
      });
      await expect(controller.transcribeFile(file, body)).resolves.toMatchObject({ id: 'job-1' });
    });
  });

  it('(d) fingerprints an Idempotency-Key request by the sha256 of the audio bytes', async () => {
    const { controller } = build();
    const idempotency = new JobIdempotencyService(memoryCache() as never);
    const run = vi.spyOn(idempotency, 'run');
    Object.assign(controller, { jobIdempotency: idempotency });
    const bytes = Buffer.concat([wavHeader(5), Buffer.alloc(1000, 3)]);

    await controller.transcribeFile(spooledUpload(bytes), { language: 'en' } as never, undefined, 'k-9');

    expect(run.mock.calls[0][1]).toEqual({
      audioSha256: createHash('sha256').update(bytes).digest('hex'),
      mimetype: 'audio/wav',
      filename: 'visit.wav',
      body: { language: 'en' },
    });
  });

  it('still answers 400 "Audio file is required" when no file was uploaded', async () => {
    await expect(build().controller.transcribeFile(undefined as never, body)).rejects.toThrow('Audio file is required');
  });
});
