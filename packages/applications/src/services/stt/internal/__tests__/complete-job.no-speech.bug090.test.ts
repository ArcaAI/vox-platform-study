/**
 * BUG-090 — a batch file with no speech COMPLETES with an empty transcript and is flagged
 * `noSpeech`. Previously the completion callback refused `resultText: ""` with 400 ("resultText
 * should not be empty") and the job ended FAILED with an opaque "API Gateway request failed: 400".
 */
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import { TranscriptionJobStatus } from '@arcaai/domains';
import { SttInternalService } from '../sttInternal.service';
import { InternalCompleteJobRequest } from '../dto/internal.request';
import { TranscriptionJobDtoMapper } from '../../job/transcriptionJob.dto.mapper';

/* eslint-disable @typescript-eslint/no-explicit-any */
function makeJob(overrides: Record<string, any> = {}) {
  const job: Record<string, any> = {
    id: 'job-1',
    tenantId: 'tenant-1',
    status: 'PROCESSING',
    version: 3,
    resolvedSpec: null,
    dispatchEnvelope: null,
    createdBy: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  job.complete = vi.fn((text: string) => {
    job.resultText = text;
    job.status = TranscriptionJobStatus.COMPLETED;
  });
  return job;
}

function build(job: Record<string, any>) {
  const jobRepository = {
    findById: vi.fn().mockResolvedValue(job),
    update: vi.fn(async (_id: string, e: unknown) => e),
    updateWithVersion: vi.fn(async (_id: string, e: unknown) => e),
    encryptFieldsIntoEntity: vi.fn(),
  };
  const service = new SttInternalService(
    jobRepository as never,
    {} as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(() => null) } as never,
    undefined,
  );
  return { service };
}

const opts = { whitelist: true, forbidNonWhitelisted: true };

describe('BUG-090 — InternalCompleteJobRequest', () => {
  it('accepts an empty resultText (the engine heard no speech)', async () => {
    expect(await validate(plainToInstance(InternalCompleteJobRequest, { resultText: '' }), opts)).toEqual([]);
  });

  it('still requires resultText to be present and a string', async () => {
    expect(await validate(plainToInstance(InternalCompleteJobRequest, {}), opts)).not.toEqual([]);
    expect(await validate(plainToInstance(InternalCompleteJobRequest, { resultText: 7 }), opts)).not.toEqual([]);
  });
});

describe('BUG-090 — completeJob with no speech', () => {
  it('completes the job, measures 0 words and answers noSpeech: true', async () => {
    const job = makeJob();
    const { service } = build(job);

    const response = await service.completeJob('job-1', { resultText: '' } as any);

    expect(response.status).toBe(TranscriptionJobStatus.COMPLETED);
    expect(response.resultWordCount).toBe(0);
    expect(response.noSpeech).toBe(true);
  });

  it('a transcript with words answers noSpeech: false', async () => {
    const job = makeJob();
    const { service } = build(job);
    const response = await service.completeJob('job-1', { resultText: 'patient reports pain' } as any);
    expect(response.noSpeech).toBe(false);
  });
});

describe('BUG-090 — TranscriptionJobDtoMapper.noSpeech', () => {
  const read = (o: Record<string, any>) => TranscriptionJobDtoMapper.toResponse(makeJob(o) as never).noSpeech;

  it('is true only for a COMPLETED job measured at 0 words', () => {
    expect(read({ status: TranscriptionJobStatus.COMPLETED, resultWordCount: 0 })).toBe(true);
    expect(read({ status: TranscriptionJobStatus.COMPLETED, resultWordCount: 3 })).toBe(false);
  });

  it('is false when the job never completed or was never measured — never guessed', () => {
    expect(read({ status: TranscriptionJobStatus.COMPLETED, resultWordCount: null })).toBe(false);
    expect(read({ status: TranscriptionJobStatus.FAILED, resultWordCount: 0 })).toBe(false);
    expect(read({ status: TranscriptionJobStatus.PROCESSING })).toBe(false);
  });
});
