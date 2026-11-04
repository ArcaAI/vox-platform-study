/**
 * Attempt rows follow the audit retention setting (TASK-1150 Q-2): the window, the cron and the
 * enable flag are read from `AuditRetentionService`, with no figure of this service's own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiInferenceAttemptRetentionService } from '../ai-inference-attempt-retention.service';

vi.mock('cron', () => ({
  CronJob: class {
    start = vi.fn();
    stop = vi.fn();
    constructor(
      public cron: string,
      public callback: () => void,
    ) {}
  },
}));

const CONFIG = { enabled: true, cron: '0 3 * * *', retentionDays: 30, batchSize: 2, maxBatchesPerRun: 10 };
const MS_PER_DAY = 86_400_000;

function setup(config: Partial<typeof CONFIG> = {}) {
  const audit = { getConfig: vi.fn(() => ({ ...CONFIG, ...config })) };
  const jobs = new Map<string, unknown>();
  const scheduler = {
    addCronJob: vi.fn((name: string, job: unknown) => jobs.set(name, job)),
    deleteCronJob: vi.fn((name: string) => jobs.delete(name)),
    getCronJob: vi.fn((name: string) => {
      if (!jobs.has(name)) throw new Error('no job');
      return jobs.get(name);
    }),
  };
  const findMany = vi.fn().mockResolvedValue([]);
  const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
  const database = { baseClient: { aiInferenceAttempt: { findMany, deleteMany } } };
  const service = new AiInferenceAttemptRetentionService(audit as never, scheduler as never, database as never);
  return { audit, scheduler, findMany, deleteMany, service };
}

describe('AiInferenceAttemptRetentionService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('prunes in bounded batches, by startedAt, on the audit window', async () => {
    const { service, findMany, deleteMany } = setup();
    findMany.mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }]).mockResolvedValueOnce([{ id: 'c' }]);
    deleteMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 1 });
    const before = Date.now();

    const result = await service.purgeExpired();

    expect(result.totalDeleted).toBe(3);
    expect(result.batches).toBe(2);
    const { where, take, orderBy } = findMany.mock.calls[0][0];
    expect(take).toBe(2);
    expect(orderBy).toEqual({ startedAt: 'asc' });
    expect(Math.abs(where.startedAt.lt.getTime() - (before - 30 * MS_PER_DAY))).toBeLessThan(5000);
    expect(deleteMany.mock.calls[0][0]).toEqual({ where: { id: { in: ['a', 'b'] } } });
  });

  it('stops at the run cap', async () => {
    const { service, findMany, deleteMany } = setup({ maxBatchesPerRun: 1 });
    findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    deleteMany.mockResolvedValue({ count: 2 });

    expect((await service.purgeExpired()).batches).toBe(1);
  });

  it('refuses a non-positive window rather than emptying the table', async () => {
    const { service, findMany } = setup({ retentionDays: 0 });

    expect((await service.purgeExpired()).totalDeleted).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('schedules on the audit cron only while audit retention is enabled', () => {
    const on = setup();
    on.service.onModuleInit();
    expect(on.scheduler.addCronJob).toHaveBeenCalledWith('ai-inference-attempt-retention', expect.anything());

    const off = setup({ enabled: false });
    off.service.onModuleInit();
    expect(off.scheduler.addCronJob).not.toHaveBeenCalled();
  });

  it('follows a settings refresh that turns retention off', () => {
    const { service, audit, scheduler } = setup();
    service.onModuleInit();

    audit.getConfig.mockReturnValue({ ...CONFIG, enabled: false });
    service.onSettingsRefreshed();

    expect(scheduler.deleteCronJob).toHaveBeenCalledWith('ai-inference-attempt-retention');
  });

  it('a failed run is logged, not thrown into the scheduler', async () => {
    const { service, findMany } = setup();
    findMany.mockRejectedValue(new Error('db down'));

    await expect(service.handleScheduledPurge()).resolves.toBeUndefined();
  });
});
