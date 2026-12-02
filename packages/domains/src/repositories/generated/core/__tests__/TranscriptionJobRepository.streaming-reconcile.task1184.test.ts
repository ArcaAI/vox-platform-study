/**
 * TASK-1184 W11b (F-E14-3) — the two queries behind the batch cap and the stranded-stream close.
 *
 *  - `countByStatus(tenant, owner, jobType)` narrows to one job type, still inside the tenant, so the
 *    batch cap stops counting the owner's STREAMING rows (lab E-14: 429 "89 in progress").
 *  - `findStaleStreamingJobs(cutoff, limit, after)` pages by a `(createdAt, id)` keyset, so a full
 *    first page of live long consultations cannot hide a stranded row forever.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TranscriptionJobStatus, TranscriptionJobType } from '../../../../enums';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

const makeUow = (delegates: Record<string, unknown>) => ({ getDatabaseService: () => delegates });

describe('TranscriptionJobRepository — batch cap count and stranded-stream paging (TASK-1184 W11b)', () => {
  let delegate: Record<string, ReturnType<typeof vi.fn>>;
  let repo: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test handle on the concrete repository

  beforeEach(async () => {
    delegate = {
      groupBy: vi.fn().mockResolvedValue([{ status: TranscriptionJobStatus.PROCESSING, _count: { status: 2 } }]),
      findMany: vi.fn().mockResolvedValue([]),
    };
    const { TranscriptionJobRepository } = await import('../TranscriptionJobRepository');
    repo = new TranscriptionJobRepository(makeUow({ transcriptionJob: delegate }) as never);
  });

  it('countByStatus narrows to one job type inside the tenant and owner', async () => {
    const counts = await repo.countByStatus('tenant-1', 'owner-1', TranscriptionJobType.BATCH);

    expect(delegate.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 'tenant-1', createdBy: 'owner-1', jobType: TranscriptionJobType.BATCH } }),
    );
    expect(counts[TranscriptionJobStatus.PROCESSING]).toBe(2);
  });

  it('countByStatus without a job type keeps every type (the stats surface)', async () => {
    await repo.countByStatus('tenant-1', 'owner-1');

    expect(delegate.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant-1', createdBy: 'owner-1' } }));
  });

  it('findStaleStreamingJobs orders by (createdAt, id) so the page boundary is stable', async () => {
    const cutoff = new Date('2026-11-26T13:00:00Z');
    await repo.findStaleStreamingJobs(cutoff, 50);

    const args = delegate.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      jobType: TranscriptionJobType.STREAMING,
      status: { in: [TranscriptionJobStatus.QUEUED, TranscriptionJobStatus.PROCESSING] },
      completedAt: null,
      createdAt: { lt: cutoff },
    });
    expect(args.orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
    expect(args.take).toBe(50);
  });

  it('findStaleStreamingJobs continues strictly after the cursor row', async () => {
    const cutoff = new Date('2026-11-26T13:00:00Z');
    const after = { createdAt: new Date('2026-11-26T10:01:39Z'), id: 'job-099' };

    await repo.findStaleStreamingJobs(cutoff, 100, after);

    const { where } = delegate.findMany.mock.calls[0][0];
    expect(where.createdAt).toEqual({ lt: cutoff });
    expect(where.OR).toEqual([{ createdAt: { gt: after.createdAt } }, { createdAt: after.createdAt, id: { gt: after.id } }]);
  });
});
