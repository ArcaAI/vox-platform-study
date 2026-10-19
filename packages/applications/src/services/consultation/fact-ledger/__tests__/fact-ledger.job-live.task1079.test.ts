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
