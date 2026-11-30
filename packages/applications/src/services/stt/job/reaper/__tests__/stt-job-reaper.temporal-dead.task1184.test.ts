/**
 * TASK-1184 W5 — a stale PROCESSING job dispatched on Temporal is moved to DEAD.
 *
 * On Temporal the workflow owns retries: a job that is still PROCESSING with no write past the
 * stale window has outlived its heartbeat timeout and its whole bounded retry policy, so there is
 * nothing left to run it. DEAD says so, and DEAD is terminal for the in-flight reconciliation, so
 * the tenant's fairness slot is freed. A Dramatiq job keeps the TASK-992 behaviour (FAILED).
 */
import { SysEventType, TranscriptionJobStatus, TranscriptionJobType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { SttJobReaperService, STT_JOB_REAPER_ERROR_CODE } from '../stt-job-reaper.service';

function makeJob(engine?: 'temporal') {
  let status: string = TranscriptionJobStatus.PROCESSING;
  const job = {
    id: 'job-1',
    tenantId: 'tenant-1',
    jobType: TranscriptionJobType.BATCH,
    createdBy: 'user-1',
    workerId: 'host-a-1-a2',
    dispatchEnvelope: { audioUri: 's3://a/b.wav', hadStorageDescriptor: false, ...(engine ? { engine } : {}) },
    errorCode: undefined as string | undefined,
    get status() {
      return status;
    },
    fail: vi.fn((_message: string, code?: string) => {
      status = TranscriptionJobStatus.FAILED;
      job.errorCode = code;
    }),
    markAsDead: vi.fn(() => {
      status = TranscriptionJobStatus.DEAD;
    }),
  };
  return job;
}

function build(job: ReturnType<typeof makeJob>) {
  const repository = { findStaleProcessingJobs: vi.fn().mockResolvedValue([job]), update: vi.fn(async (_id: string, e: unknown) => e) };
  const eventEmitter = { emit: vi.fn() };
  const cls = { run: vi.fn(async (cb: () => Promise<void>) => cb()), set: vi.fn(), get: vi.fn() };
  const appSettings = { getValueWithDefault: vi.fn((_k: string, fallback: unknown) => fallback) };
  const scheduler = { addCronJob: vi.fn(), getCronJob: vi.fn(), deleteCronJob: vi.fn() };
  const service = new SttJobReaperService(repository as never, eventEmitter as never, cls as never, appSettings as never, scheduler as never);
  return { service, repository, eventEmitter };
}

describe('TASK-1184 — the stale-PROCESSING reaper on the Temporal engine', () => {
  it('moves a Temporal-dispatched job to DEAD, keeping the reason and the code', async () => {
    const job = makeJob('temporal');
    const { service, repository, eventEmitter } = build(job);

    const result = await service.sweepOnce();

    expect(result).toEqual({ eligible: 1, reaped: 1, failed: 0 });
    expect(job.status).toBe(TranscriptionJobStatus.DEAD);
    expect(job.errorCode).toBe(STT_JOB_REAPER_ERROR_CODE);
    expect(repository.update).toHaveBeenCalledWith('job-1', job);
    const [type, event] = eventEmitter.emit.mock.calls[0];
    expect(type).toBe(SysEventType.ResourceUpdated);
    expect(event.data).toMatchObject({ status: TranscriptionJobStatus.DEAD, errorCode: STT_JOB_REAPER_ERROR_CODE });
  });

  it('leaves a Dramatiq job on the TASK-992 path: FAILED, never DEAD', async () => {
    const job = makeJob();
    const { service, eventEmitter } = build(job);

    await service.sweepOnce();

    expect(job.status).toBe(TranscriptionJobStatus.FAILED);
    expect(job.markAsDead).not.toHaveBeenCalled();
    expect(eventEmitter.emit.mock.calls[0][1].data.status).toBe(TranscriptionJobStatus.FAILED);
  });
});
