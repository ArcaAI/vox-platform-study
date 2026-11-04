/** TASK-1143 — the live monitor's reads: tenant-named, bounded, one query each. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLiveReadRepository } from '../consultation-live.read-repository';

const db = {
  consultation: { findMany: vi.fn(), count: vi.fn() },
  contextItem: { groupBy: vi.fn() },
  consultationEncounter: { groupBy: vi.fn() },
  auditLog: { findMany: vi.fn() },
};

const repository = new ConsultationLiveReadRepository({ getDatabaseService: () => db } as never);
const STATUSES = ['OPEN', 'RECORDING', 'PAUSED', 'STOPPED'] as const;

beforeEach(() => vi.clearAllMocks());

describe('listActive', () => {
  it('names the tenant and statuses, skips disabled rows, takes the cap, newest activity first', async () => {
    db.consultation.findMany.mockResolvedValue([]);
    await repository.listActive('tenant-a', STATUSES, 500);
    const args = db.consultation.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ tenantId: 'tenant-a', status: { in: STATUSES }, resourceStatus: 'ENABLED' });
    expect(args.take).toBe(500);
    expect(args.orderBy).toEqual([{ lastActivityAt: 'desc' }, { id: 'desc' }]);
  });

  it('selects the metadata the governing run is derived from, and from the profile only names', async () => {
    db.consultation.findMany.mockResolvedValue([]);
    await repository.listActive('tenant-a', STATUSES, 500);
    const { select } = db.consultation.findMany.mock.calls[0][0];
    // The row is mapped field by field, so this never reaches a response: the service test pins that.
    expect(select.metadata).toBe(true);
    expect(select.metaData).toBeUndefined();
    expect(select.Doctor.select.UserProfile.select).toEqual({ firstName: true, lastName: true });
  });
});

describe('listActive, TASK-1149', () => {
  it('selects the last activity time the auto-close deadline counts from', async () => {
    db.consultation.findMany.mockResolvedValue([]);
    await repository.listActive('tenant-a', STATUSES, 500);
    expect(db.consultation.findMany.mock.calls[0][0].select.lastActivityAt).toBe(true);
  });
});

describe('countActive', () => {
  it('counts what listActive lists', async () => {
    db.consultation.count.mockResolvedValue(3);
    await expect(repository.countActive('tenant-a', STATUSES)).resolves.toBe(3);
    expect(db.consultation.count).toHaveBeenCalledWith({ where: { tenantId: 'tenant-a', status: { in: STATUSES }, resourceStatus: 'ENABLED' } });
  });
});

describe('lastSegmentTimes', () => {
  it('reads the newest stored segment per consultation in one grouped query', async () => {
    const at = new Date('2026-11-04T10:00:00.000Z');
    db.contextItem.groupBy.mockResolvedValue([{ consultationId: 'c-1', _max: { createdAt: at } }]);
    const result = await repository.lastSegmentTimes('tenant-a', ['c-1', 'c-2']);
    expect(result.get('c-1')).toEqual(at);
    expect(result.has('c-2')).toBe(false);
    expect(db.contextItem.groupBy).toHaveBeenCalledTimes(1);
    expect(db.contextItem.groupBy).toHaveBeenCalledWith({
      by: ['consultationId'],
      where: { tenantId: 'tenant-a', consultationId: { in: ['c-1', 'c-2'] }, type: 'TRANSCRIPT_SEGMENT', resourceStatus: 'ENABLED' },
      _max: { createdAt: true },
    });
  });
});

describe('encounterCounts', () => {
  it('counts in one grouped query', async () => {
    db.consultationEncounter.groupBy.mockResolvedValue([{ consultationId: 'c-1', _count: { _all: 2 } }]);
    const result = await repository.encounterCounts('tenant-a', ['c-1']);
    expect(result.get('c-1')).toBe(2);
    expect(db.consultationEncounter.groupBy).toHaveBeenCalledWith({
      by: ['consultationId'],
      where: { tenantId: 'tenant-a', consultationId: { in: ['c-1'] } },
      _count: { _all: true },
    });
  });
});

describe('statusMoves', () => {
  it('reads the lifecycle audit rows of the batch once, newest first and bounded, leaving out moves that do not change status', async () => {
    const at = new Date('2026-11-04T10:00:00.000Z');
    db.auditLog.findMany.mockResolvedValue([
      { resourceId: 'c-1', createdAt: at, data: { status: 'RECORDING' } },
      { resourceId: 'c-1', createdAt: at, data: {} },
    ]);
    const result = await repository.statusMoves('tenant-a', ['c-1', 'c-2'], 40);
    expect(result).toEqual([{ consultationId: 'c-1', status: 'RECORDING', at }]);
    const args = db.auditLog.findMany.mock.calls[0][0];
    expect(db.auditLog.findMany).toHaveBeenCalledTimes(1);
    expect(args.where).toMatchObject({ tenantId: 'tenant-a', resourceType: 'Consultation', resourceId: { in: ['c-1', 'c-2'] } });
    expect(args.where.AND).toEqual([
      { data: { path: ['action'], equals: 'lifecycle' } },
      { NOT: { data: { path: ['event'], equals: 'processing_changed' } } },
      { NOT: { data: { path: ['event'], equals: 'transcript_final' } } },
    ]);
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(args.take).toBe(80);
    expect(args.select).toEqual({ resourceId: true, createdAt: true, data: true });
  });
});
