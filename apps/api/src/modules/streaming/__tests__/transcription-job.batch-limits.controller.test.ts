/**
 * Batch upload ceilings + the limits read surface.
 *
 * The requirement is "up to 5 recordings, each at most 60 minutes". Before this
 * ticket the route enforced neither: its only bound was a hardcoded 100 MB,
 * which rejects a legitimate 60-minute WAV (~115 MB) and admits a 3-hour
 * 64 kbps MP3 (~86 MB). These tests pin the enforcement in the units the
 * requirement is written in, and pin the GET the SDK reads so it never
 * hardcodes the same numbers a second time.
 *
 * Every rejection must happen BEFORE storage I/O and BEFORE the worker dispatch
 * — an over-long upload that still writes 200 MB to MinIO is not a rejection.
 */

import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionJobController } from '../transcription-job.controller';
import { spooledUpload, wavFixture } from './wav-fixture';

/**
 * 16 kHz mono 16-bit WAV of `seconds`, declared in the header (payload elided), spooled to disk
 * the way the route's upload interceptor hands it over (TASK-1184 F-T2R-2).
 */
function wavFile(seconds: number, overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  return wavFixture(seconds, { originalname: 'consult.wav', ...overrides });
}

/** The resolved ASR agent's spec the batch route keys its job to. */
const SPEC = {
  runtimeKey: 'agent-v-1',
  agent: { slug: 'platform-transcription', versionId: 'agent-v-1' },
  models: { asr: { slug: 'whisper' } },
  fallback: { kind: 'none', autoSwitch: true, switchAfterConsecutiveFailures: 2, spec: null },
};

function build(overrides: { limits?: Partial<Record<string, number>>; counts?: Record<string, number> } = {}) {
  const mocks = {
    jobService: {
      createBatchJob: vi.fn().mockResolvedValue({ id: 'job-1', status: 'QUEUED' }),
      getStatusCountsForOwner: vi
        .fn()
        .mockResolvedValue({ queued: 0, processing: 0, completed: 9, failed: 2, cancelled: 0, dead: 0, ...overrides.counts }),
      failJob: vi.fn().mockResolvedValue(undefined),
    },
    realtimeService: { dispatchDramatiqJob: vi.fn().mockResolvedValue(undefined) },
    sessionService: {},
    cls: { get: vi.fn().mockReturnValue({ id: 'user-1', tenantId: 'tenant-1' }) },
    blobStorage: { putObject: vi.fn().mockResolvedValue(undefined), resolveDescriptor: vi.fn().mockResolvedValue(null) },
    tenantBucketService: { getBucketByPurpose: vi.fn().mockResolvedValue(null), getBucketBySlug: vi.fn().mockResolvedValue(null) },
    streamTicketService: {},
    binding: {},
    entitlements: { assertConcurrencyQuota: vi.fn().mockResolvedValue(undefined) },
    asrResolver: { resolve: vi.fn().mockResolvedValue({ spec: SPEC }) },
    batchLimits: {
      resolve: vi
        .fn()
        .mockResolvedValue({ maxFilesPerBatch: 5, maxDurationMinutes: 60, maxFileSizeMb: 250, maxActiveJobsPerUser: 5, ...overrides.limits }),
    },
  };

  const controller = new TranscriptionJobController(
    mocks.jobService as never,
    mocks.realtimeService as never,
    mocks.sessionService as never,
    mocks.cls as never,
    mocks.blobStorage as never,
    mocks.tenantBucketService as never,
    mocks.streamTicketService as never,
    mocks.binding as never,
    mocks.entitlements as never,
    mocks.batchLimits as never,
    mocks.asrResolver as never,
  );
  return { controller, mocks };
}

const body = {} as never;

describe('POST transcribe — duration ceiling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('accepts a recording under the ceiling', async () => {
    const { controller, mocks } = build();
    await expect(controller.transcribeFile(wavFile(59 * 60), body)).resolves.toMatchObject({ id: 'job-1' });
    expect(mocks.blobStorage.putObject).toHaveBeenCalledTimes(1);
  });

  it('rejects a 61-minute recording with 400 naming both durations', async () => {
    const { controller } = build();
    await expect(controller.transcribeFile(wavFile(61 * 60), body)).rejects.toThrow(BadRequestException);
    await expect(controller.transcribeFile(wavFile(61 * 60), body)).rejects.toThrow(/61(\.\d+)?\s*min.*60\s*min/i);
  });

  it('rejects BEFORE touching storage, the job table, or the worker queue', async () => {
    const { controller, mocks } = build();
    await expect(controller.transcribeFile(wavFile(90 * 60), body)).rejects.toThrow(BadRequestException);
    expect(mocks.blobStorage.putObject).not.toHaveBeenCalled();
    expect(mocks.jobService.createBatchJob).not.toHaveBeenCalled();
    expect(mocks.realtimeService.dispatchDramatiqJob).not.toHaveBeenCalled();
  });

  it('honours an operator-lowered ceiling', async () => {
    const { controller } = build({ limits: { maxDurationMinutes: 10 } });
    await expect(controller.transcribeFile(wavFile(11 * 60), body)).rejects.toThrow(BadRequestException);
    await expect(controller.transcribeFile(wavFile(9 * 60), body)).resolves.toBeDefined();
  });

  it('rejects a file whose duration cannot be established (fail-closed)', async () => {
    // Owner decision 2026-08-03: an unmeasurable recording is not evidence of a
    // recording within the limit.
    const opaque = spooledUpload(Buffer.from('nothing parseable here at all'), { originalname: 'x.wav' });
    await expect(build().controller.transcribeFile(opaque, body)).rejects.toThrow(/duration/i);
  });

  it('does not trust the declared MIME type over the actual bytes', async () => {
    // Labelled mp3, actually a 3-hour WAV — the parsed duration must still win.
    const mislabelled = wavFile(180 * 60, { mimetype: 'audio/mpeg', originalname: 'consult.mp3' });
    await expect(build().controller.transcribeFile(mislabelled, body)).rejects.toThrow(BadRequestException);
  });
});

describe('POST transcribe — size and concurrency ceilings', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects a file over the resolved size ceiling', async () => {
    const { controller } = build({ limits: { maxFileSizeMb: 10 } });
    const big = wavFile(30, { size: 11 * 1024 * 1024 });
    await expect(controller.transcribeFile(big, body)).rejects.toThrow(/10\s*MB/i);
  });

  it('admits a 60-minute WAV that the old hardcoded 100 MB limit rejected', async () => {
    // The regression this ticket exists to fix: ~115 MB of legitimate audio.
    const sixtyMinutes = wavFile(60 * 60, { size: 115 * 1024 * 1024 });
    await expect(build().controller.transcribeFile(sixtyMinutes, body)).resolves.toBeDefined();
  });

  it('rejects with 429 when the caller already holds the maximum in-flight jobs', async () => {
    const { controller } = build({ counts: { queued: 3, processing: 2 } });
    await expect(controller.transcribeFile(wavFile(60), body)).rejects.toMatchObject({ status: 429 });
  });

  it('counts only queued + processing as in-flight', async () => {
    // 20 finished jobs must not block the 1st new one.
    const { controller } = build({ counts: { queued: 0, processing: 0, completed: 20, failed: 8, cancelled: 4, dead: 1 } });
    await expect(controller.transcribeFile(wavFile(60), body)).resolves.toBeDefined();
  });

  // TASK-1184 W11b (F-E14-3a) — lab E-14: every batch submit got 429 "89 in progress (maximum 5)"
  // because the count included the owner's live and stranded STREAMING rows. The cap is on BATCH
  // work; a realtime session is bounded by its own concurrency quota.
  it('counts only BATCH rows: live or stranded STREAMING rows never consume a batch slot', async () => {
    const { controller, mocks } = build();
    mocks.jobService.getStatusCountsForOwner.mockImplementation(async (_owner: string, jobType?: string) =>
      jobType === 'BATCH' ? { queued: 1, processing: 1 } : { queued: 1, processing: 83 },
    );

    await expect(controller.transcribeFile(wavFile(60), body)).resolves.toMatchObject({ id: 'job-1' });
    expect(mocks.jobService.getStatusCountsForOwner).toHaveBeenCalledWith('user-1', 'BATCH');
  });
});

describe('GET limits', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports the resolved ceilings plus the accepted MIME types', async () => {
    const { controller } = build({ limits: { maxFilesPerBatch: 3, maxDurationMinutes: 45 } });
    const limits = await controller.getBatchLimits();

    expect(limits.maxFilesPerBatch).toBe(3);
    expect(limits.maxDurationMinutes).toBe(45);
    expect(limits.maxFileSizeBytes).toBe(250 * 1024 * 1024);
    expect(limits.maxActiveJobsPerUser).toBe(5);
    expect(limits.allowedMimeTypes).toContain('audio/wav');
    expect(limits.allowedMimeTypes).toContain('audio/webm');
  });
});

describe('GET fallback — removed (TASK-1006)', () => {
  it('is not a route any more: its one consumer, the SDK provider toggle, is retired', () => {
    // It reported the fallback engine under the retired `pipelineId` / `pipelineName` names for
    // `useSttProviderToggle`, which the SDK 4.0.0 removes; nothing else read it.
    expect(Object.getOwnPropertyNames(TranscriptionJobController.prototype)).not.toContain('getFallbackProvider');
  });
});

describe('route ordering', () => {
  it('declares the literal GETs before the catch-all :id route', () => {
    // `@Get(':id')` would otherwise swallow `/limits` and try to load it as a
    // job id. Nest registers routes in method-declaration order, which is the
    // order `getOwnPropertyNames` reports.
    const methods = Object.getOwnPropertyNames(TranscriptionJobController.prototype);
    expect(methods).toContain('getBatchLimits');
    expect(methods.indexOf('getBatchLimits')).toBeLessThan(methods.indexOf('getById'));
  });
});
