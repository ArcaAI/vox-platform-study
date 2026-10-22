/**
 * TASK-1092 X7 — the job-row side of the double-DELETE race. `failStreamSessionJob` must never flip a
 * job that is already COMPLETED (even in the instant `completedAt` is not yet visible), and a real
 * teardown summary must complete a row that an earlier STT-gone verdict failed: the summary is
 * measured evidence the session did end cleanly, the verdict was a guess.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_SESSION_GONE_ERROR_CODE, TranscriptionJobService } from '../transcriptionJob.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
function row(overrides: Record<string, any> = {}): any {
  const r: any = {
    id: 'job-1',
    tenantId: 'tenant-1',
    jobType: 'STREAMING',
    streamSessionId: 'sess-1',
    status: 'PROCESSING',
    completedAt: null,
    errorCode: null,
    errorMessage: null,
    resolvedSpec: null,
    ...overrides,
  };
  r.fail = vi.fn((message: string, code?: string) => {
    r.status = 'FAILED';
    r.completedAt = new Date();
    r.errorMessage = message;
    r.errorCode = code;
  });
  return r;
}

describe('TASK-1092 X7 — stream job close paths', () => {
  let jobRepository: any;
  let service: TranscriptionJobService;

  beforeEach(() => {
    jobRepository = { findAll: vi.fn().mockResolvedValue([]), update: vi.fn() };
    service = new TranscriptionJobService(jobRepository, { emit: vi.fn() } as any, { get: vi.fn() } as any);
  });

  it('never fails a job whose status is already COMPLETED, even before completedAt is visible', async () => {
    const job = row({ status: 'COMPLETED', completedAt: null });
    jobRepository.findAll.mockResolvedValue([job]);

    const result = await service.failStreamSessionJob('sess-1', 'gone');

    expect(job.fail).not.toHaveBeenCalled();
    expect(jobRepository.update).not.toHaveBeenCalled();
    expect(result).toEqual({ jobId: 'job-1', alreadyCompleted: true });
  });

  it('a teardown summary completes a row an earlier STT_SESSION_GONE verdict failed', async () => {
    const job = row({ status: 'FAILED', completedAt: new Date(), errorCode: STT_SESSION_GONE_ERROR_CODE, errorMessage: 'gone' });
    jobRepository.findAll.mockResolvedValue([job]);

    const result = await service.completeStreamSessionJob('sess-1', { engine: 'whisper_cpp' });

    expect(job.status).toBe('COMPLETED');
    expect(job.errorCode).toBeNull();
    expect(job.errorMessage).toBeNull();
    expect(jobRepository.update).toHaveBeenCalledWith('job-1', job);
    expect(result?.alreadyCompleted).toBe(false);
  });

  it('a row failed for any OTHER reason is not reopened by a summary', async () => {
    const job = row({ status: 'FAILED', completedAt: new Date(), errorCode: 'SOMETHING_ELSE' });
    jobRepository.findAll.mockResolvedValue([job]);

    const result = await service.completeStreamSessionJob('sess-1', { engine: 'whisper_cpp' });

    expect(job.status).toBe('FAILED');
    expect(jobRepository.update).not.toHaveBeenCalled();
    expect(result?.alreadyCompleted).toBe(true);
  });
});
