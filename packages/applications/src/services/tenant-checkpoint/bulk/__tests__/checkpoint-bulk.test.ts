import { describe, expect, it, vi } from 'vitest';

import { fakeSealing, TENANT_A, TENANT_B } from '../../archive/__tests__/helpers';
import { FakeCheckpointRepo, fakeCls, fakeEvents, fakeRedis, fakeSettings } from '../../export/__tests__/fakes';
import { CheckpointBulkService } from '../checkpoint-bulk.service';
import { CheckpointScheduler } from '../checkpoint-scheduler';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const GLOBAL = '50000000-0000-0000-0000-000000000000';
const ACTOR = '60000000-0000-0000-0000-000000000099';
const NOW = new Date('2026-11-08T01:10:00.000Z');
const DAY = 24 * 60 * 60_000;

class BulkRepo extends FakeCheckpointRepo {
  created: any[] = [];
  failCreateFor?: string;
  async create(entity: any) {
    if (entity.tenantId === this.failCreateFor) throw new Error('database down');
    const row = this.add({
      tenantId: entity.tenantId, id: entity.id, label: entity.label, kind: entity.kind, origin: entity.origin, status: entity.status,
      includesMedia: entity.includesMedia, keyEnvelope: entity.keyEnvelope, objectKey: entity.objectKey, bulkRunId: entity.bulkRunId,
      failureReason: entity.failureReason, failureDetail: entity.failureDetail, createdBy: entity.createdBy, createdAt: entity.createdAt ?? NOW,
    } as never);
    this.created.push(row);
    return this.findById(row.id);
  }
  async findRunningByTenant(tenantId: string) {
    return this.findAll({ where: { tenantId, status: { in: ['PENDING', 'UPLOADING', 'RUNNING'] } } });
  }
  async findActiveBulkRunId() {
    return [...this.rows.values()].find((r) => r.bulkRunId && ['PENDING', 'RUNNING'].includes(r.status))?.bulkRunId ?? null;
  }
  async findBulkRun(bulkRunId: string) {
    return this.findAll({ where: { bulkRunId } });
  }
  async latestScheduledAt() {
    const dates = [...this.rows.values()].filter((r) => r.kind === 'SCHEDULED').map((r) => r.createdAt as Date);
    return dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null;
  }
  async findPendingBulk() {
    return this.findAll({ where: { status: 'PENDING' } }).then((rows) => rows.filter((r) => r.bulkRunId));
  }
  async findPendingAdopted() {
    return this.findAll({ where: { status: 'PENDING' } }).then((rows) => rows.filter((r) => (r.metaData as { adopted?: boolean } | null)?.adopted === true));
  }
}

function setup(opts: { tenants?: string[]; busy?: string[]; settings?: Record<string, unknown>; byTenant?: Record<string, Record<string, unknown>> } = {}) {
  const repo = new BulkRepo();
  const events = fakeEvents();
  const queue = { add: vi.fn(async () => undefined) };
  const tenants = { findActiveTenants: vi.fn(async () => (opts.tenants ?? [SYSTEM, GLOBAL, TENANT_A, TENANT_B]).map((id) => ({ id, name: `name-${id.slice(0, 4)}`, isDeleted: false }))) };
  const restores = { findActiveByTenant: vi.fn(async (t: string) => (opts.busy?.includes(t) ? { id: 'r1' } : null)) };
  const store = { objectKey: (t: string, id: string) => `${t}/${id}.hcp` };
  const base = fakeSettings({
    'tenantCheckpoint.schedule.enabled': true,
    'tenantCheckpoint.schedule.intervalDays': 7,
    'tenantCheckpoint.schedule.hourUtc': 1,
    'tenantCheckpoint.schedule.includesMedia': true,
    'tenantCheckpoint.schedule.includeTenant': true,
    ...opts.settings,
  });
  const settings = {
    ...base,
    resolve: (key: string, tenantId: string | null) => (tenantId && opts.byTenant?.[tenantId]?.[key] !== undefined ? { value: opts.byTenant[tenantId][key] } : base.resolve(key, tenantId)),
  };
  const bulk = new CheckpointBulkService(repo as never, restores as never, tenants as never, fakeSealing() as never, store as never, settings as never, queue as never, events.emitter, fakeCls());
  bulk.now = () => NOW;
  const redis = fakeRedis(false);
  const scheduler = new CheckpointScheduler(repo as never, bulk, settings as never, queue as never, fakeCls(), redis.redis);
  scheduler.now = () => NOW;
  return { repo, queue, bulk, scheduler, events, restores };
}

const ofTenant = (s: ReturnType<typeof setup>, t: string) => s.repo.created.find((r) => r.tenantId === t);

describe('CheckpointBulkService', () => {
  it('AC-2: queues one checkpoint per tenant, Global included and SYSTEM never', async () => {
    const s = setup();
    const run = await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });

    expect(s.repo.created.map((r) => r.tenantId).sort()).toEqual([GLOBAL, TENANT_A, TENANT_B].sort());
    expect(s.queue.add).toHaveBeenCalledTimes(3);
    expect(run).toMatchObject({ queued: 3, skipped: 0, failed: 0 });
    expect(s.repo.created.every((r) => r.bulkRunId === run.bulkRunId && r.kind === 'MANUAL' && r.status === 'PENDING')).toBe(true);
    expect(ofTenant(s, TENANT_A).keyEnvelope).toEqual({ platform: expect.any(String) });
  });

  it('AC-3: a busy tenant is recorded as skipped and the others continue', async () => {
    const s = setup({ busy: [TENANT_A] });
    const run = await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: false });

    expect(ofTenant(s, TENANT_A)).toMatchObject({ status: 'CANCELLED', failureReason: 'TENANT_BUSY' });
    expect(ofTenant(s, TENANT_B)).toMatchObject({ status: 'PENDING', includesMedia: false });
    expect(run).toMatchObject({ queued: 2, skipped: 1, failed: 0 });
    expect(s.queue.add).toHaveBeenCalledTimes(2);
  });

  it('AC-3: a tenant that fails does not stop the run', async () => {
    const s = setup();
    s.repo.failCreateFor = TENANT_A;
    const run = await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });

    expect(run).toMatchObject({ queued: 2, skipped: 0, failed: 1 });
    expect(ofTenant(s, TENANT_B)).toMatchObject({ status: 'PENDING' });
  });

  it('refuses a second run while one is active', async () => {
    const s = setup();
    await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });
    await expect(s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true })).rejects.toMatchObject({ status: 409 });
  });

  it('AC-17: a forced audit row names the actor and outcome', async () => {
    const s = setup();
    await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });
    const audit = s.events.emitted.find((e: any) => e.payload?.data?.action === 'TENANT_CHECKPOINT_BULK_STARTED');
    expect(audit?.payload).toMatchObject({ forceAuditLog: true, responsibleEntityId: ACTOR, data: { queued: 3, skipped: 0, failed: 0 } });
  });

  it('reports a run as running until every row has finished, then with its failures', async () => {
    const s = setup({ busy: [TENANT_A] });
    const { bulkRunId } = await s.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });
    expect((await s.bulk.getRun(bulkRunId)).status).toBe('RUNNING');

    for (const row of s.repo.rows.values()) if (row.status === 'PENDING') row.status = 'READY';
    const done = await s.bulk.getRun(bulkRunId);
    expect(done.status).toBe('COMPLETED_WITH_FAILURES');
    expect(done.items).toHaveLength(3);
    expect(done.items.find((i) => i.tenantId === TENANT_A)).toMatchObject({ status: 'CANCELLED', failureReason: 'TENANT_BUSY' });
  });

  it('answers 404 for an unknown run', async () => {
    await expect(setup().bulk.getRun('nope')).rejects.toMatchObject({ status: 404 });
  });
});

describe('CheckpointScheduler', () => {
  it('AC-6: a default install starts a SCHEDULED run with media when nothing has run yet', async () => {
    const s = setup();
    await s.scheduler.tick();

    expect(s.repo.created).toHaveLength(3);
    expect(s.repo.created.every((r) => r.kind === 'SCHEDULED' && r.includesMedia === true)).toBe(true);
  });

  it('AC-6: runs again once the weekly interval has passed', async () => {
    const s = setup();
    s.repo.add({ tenantId: TENANT_A, kind: 'SCHEDULED' as never, status: 'READY' as never, createdAt: new Date(NOW.getTime() - 7 * DAY) });
    await s.scheduler.tick();
    expect(s.repo.created).toHaveLength(3);
  });

  it('AC-7: does nothing inside the interval', async () => {
    const s = setup();
    s.repo.add({ tenantId: TENANT_A, kind: 'SCHEDULED' as never, status: 'READY' as never, createdAt: new Date(NOW.getTime() - 6 * DAY) });
    await s.scheduler.tick();
    expect(s.repo.created).toHaveLength(0);
  });

  it('AC-7: waits for the configured hour', async () => {
    const s = setup();
    s.scheduler.now = () => new Date('2026-11-08T14:10:00.000Z');
    await s.scheduler.tick();
    expect(s.repo.created).toHaveLength(0);
  });

  it('AC-7: does nothing while a run is active', async () => {
    const s = setup();
    s.repo.add({ tenantId: TENANT_A, status: 'PENDING' as never, bulkRunId: 'other', createdAt: new Date(NOW.getTime() - 8 * DAY) } as never);
    await s.scheduler.tick();
    expect(s.repo.created).toHaveLength(0);
  });

  it('AC-6: the platform switch turns scheduling off', async () => {
    const s = setup({ settings: { 'tenantCheckpoint.schedule.enabled': false } });
    await s.scheduler.tick();
    expect(s.repo.created).toHaveLength(0);
  });

  it('AC-6: a tenant that opted out is left out of a scheduled run, but not of a manual one', async () => {
    const s = setup({ byTenant: { [TENANT_A]: { 'tenantCheckpoint.schedule.includeTenant': false } } });
    await s.scheduler.tick();
    expect(ofTenant(s, TENANT_A)).toBeUndefined();
    expect(ofTenant(s, TENANT_B)).toBeDefined();

    const m = setup({ byTenant: { [TENANT_A]: { 'tenantCheckpoint.schedule.includeTenant': false } } });
    await m.bulk.start({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: true });
    expect(ofTenant(m, TENANT_A)).toBeDefined();
  });

  it('AC-4: re-adds a PENDING run row after a restart, under the same job id so nothing is duplicated', async () => {
    const s = setup();
    const row = s.repo.add({ tenantId: TENANT_A, status: 'PENDING' as never, bulkRunId: 'run-1', createdAt: new Date(NOW.getTime() - 60_000) } as never);
    await s.scheduler.requeuePending();

    expect(s.queue.add).toHaveBeenCalledTimes(1);
    expect(s.queue.add).toHaveBeenCalledWith(expect.anything(), { kind: 'create', checkpointId: row.id, tenantId: TENANT_A }, expect.objectContaining({ jobId: row.id }));
    expect(s.repo.created).toHaveLength(0);
  });

  it('re-queues an adoption left PENDING for ten minutes, under a fresh job id', async () => {
    const s = setup();
    const stale = s.repo.add({ tenantId: TENANT_A, status: 'PENDING' as never, metaData: { adopted: true }, updatedAt: new Date(NOW.getTime() - 11 * 60_000), createdAt: NOW } as never);
    s.repo.add({ tenantId: TENANT_B, status: 'PENDING' as never, metaData: { adopted: true }, updatedAt: new Date(NOW.getTime() - 60_000) } as never);
    await s.scheduler.requeuePending();

    expect(s.queue.add).toHaveBeenCalledTimes(1);
    expect(s.queue.add).toHaveBeenCalledWith(expect.anything(), { kind: 'verify-upload', checkpointId: stale.id, tenantId: TENANT_A }, expect.objectContaining({ jobId: expect.stringContaining('adopt-') }));
  });

  it('fails a PENDING run row stuck for two days, so one lost job cannot block every later run', async () => {
    const s = setup();
    const row = s.repo.add({ tenantId: TENANT_A, status: 'PENDING' as never, bulkRunId: 'run-1', createdAt: new Date(NOW.getTime() - 3 * DAY) } as never);
    await s.scheduler.requeuePending();

    expect(s.repo.get(row.id)).toMatchObject({ status: 'FAILED', failureReason: 'WORKER_LOST' });
    expect(s.queue.add).not.toHaveBeenCalled();
  });
});
