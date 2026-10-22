/**
 * TASK-1079 round 10 lane K (#7) — whether an encounter's fact-ledger job is still being worked.
 *
 * e2e r10 encounter 1: the ledger job's input safety judge failed twice (the guard model unloaded,
 * then a 60 s timeout); BullMQ retried it (3 attempts, exponential backoff from 10 s) and the third
 * attempt built the ledger at 12:54:30 — fourteen seconds after the note composer's fixed 120 s wait
 * gave up (12:54:16), so the note was "not checked". The composer now asks whether the job is still
 * live (waiting, running, or delayed for a retry) before it gives up.
 */
import { describe, expect, it, vi } from 'vitest';

import { FactLedgerQueue, factLedgerJobId } from '../fact-ledger.processor';

const JOB = { consultationId: 'c1', encounterSeq: 1, inputDigest: 'sha256:abc' };

function queueWith(job: { getState: () => Promise<string> } | null | Error) {
  const getJob = vi.fn(async () => {
    if (job instanceof Error) throw job;
    return job;
  });
  return { queue: new FactLedgerQueue({ getJob } as never), getJob };
}

describe('FactLedgerQueue.isLive', () => {
  it.each(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children'])('a %s job is live', async (state) => {
    const { queue, getJob } = queueWith({ getState: async () => state });

    await expect(queue.isLive(JOB)).resolves.toBe(true);
    expect(getJob).toHaveBeenCalledWith(factLedgerJobId(JOB));
  });

  it.each(['completed', 'failed', 'unknown'])('a %s job is not', async (state) => {
    const { queue } = queueWith({ getState: async () => state });

    await expect(queue.isLive(JOB)).resolves.toBe(false);
  });

  it('no such job is not live', async () => {
    await expect(queueWith(null).queue.isLive(JOB)).resolves.toBe(false);
  });

  it('an unreadable queue is not live (never throws)', async () => {
    await expect(queueWith(new Error('redis down')).queue.isLive(JOB)).resolves.toBe(false);
  });
});

describe('TASK-1092 D4 — FactLedgerQueue.retryIfFailed', () => {
  const REF = { tenantId: 't1', ...JOB };

  function failedJob(data: Record<string, unknown> = { ...REF }, state = 'failed') {
    return { data, getState: vi.fn(async () => state), remove: vi.fn(async () => undefined) };
  }
  function queueOf(job: ReturnType<typeof failedJob> | null | Error) {
    const getJob = vi.fn(async () => {
      if (job instanceof Error) throw job;
      return job;
    });
    const add = vi.fn(async () => undefined);
    return { queue: new FactLedgerQueue({ getJob, add } as never), add, getJob };
  }

  it('a failed job is removed and enqueued afresh under the same job id, flagged as the one re-run', async () => {
    const job = failedJob();
    const { queue, add } = queueOf(job);

    await expect(queue.retryIfFailed(REF)).resolves.toBe(true);

    expect(job.remove).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
    const [, data, opts] = add.mock.calls[0] as unknown as [string, Record<string, unknown>, { jobId: string }];
    expect(data).toMatchObject({ ...REF, retried: true });
    expect(opts.jobId).toBe(factLedgerJobId(JOB));
  });

  it('a job already re-run once is not re-run again (idempotent per encounter and input)', async () => {
    const job = failedJob({ ...REF, retried: true });
    const { queue, add } = queueOf(job);

    await expect(queue.retryIfFailed(REF)).resolves.toBe(false);

    expect(job.remove).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'active', 'delayed', 'completed'])('a %s job is left alone', async (state) => {
    const job = failedJob({ ...REF }, state);
    const { queue, add } = queueOf(job);

    await expect(queue.retryIfFailed(REF)).resolves.toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it('no such job, or an unreadable queue: false, never throws', async () => {
    await expect(queueOf(null).queue.retryIfFailed(REF)).resolves.toBe(false);
    await expect(queueOf(new Error('redis down')).queue.retryIfFailed(REF)).resolves.toBe(false);
  });
});
