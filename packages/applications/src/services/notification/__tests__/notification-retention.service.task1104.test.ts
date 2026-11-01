/**
 * TASK-1104 AC-13 / OD-4 — the daily inbox retention sweep.
 *
 * Per tenant, rows older than that tenant's `notifications.inbox.retentionDays` (default 90) are SOFT
 * deleted. One run at a time across replicas (`SET NX EX`).
 */
import { describe, expect, it, vi } from 'vitest';
import { NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY } from '../../settings-registry/descriptors/notifications.descriptors';
import { NOTIFICATION_RETENTION_LOCK_KEY, NotificationRetentionService } from '../retention/notification-retention.service';

const NOW = new Date('2026-11-01T03:30:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function build(options: { windows?: Record<string, unknown>; lock?: unknown; tenants?: string[]; rows?: Record<string, { id: string }[]> } = {}) {
  const tenants = options.tenants ?? ['tenant-a', 'tenant-b'];
  const rows: Record<string, { id: string }[]> = options.rows ?? { 'tenant-a': [{ id: 'a-1' }, { id: 'a-2' }], 'tenant-b': [{ id: 'b-1' }] };
  const deleted = new Set<string>();
  const notificationRepository = {
    findAll: vi.fn(async (props: { where: { tenantId: string } }) => (rows[props.where.tenantId] ?? []).filter((r) => !deleted.has(r.id))),
    softDelete: vi.fn(async (id: string) => {
      deleted.add(id);
      return { id };
    }),
  };
  const tenantRepository = {
    findAll: vi.fn(async (props: { page?: number }) => ((props.page ?? 1) === 1 ? tenants.map((id) => ({ id })) : [])),
  };
  const windows = options.windows ?? {};
  const settings = { resolve: vi.fn((_key: string, tenantId: string) => ({ value: windows[tenantId], source: 'tenant' })) };
  const redis = {
    eval: vi.fn(async () => (options.lock === undefined ? 'OK' : options.lock)),
    del: vi.fn(async () => undefined),
  };
  const service = new NotificationRetentionService(notificationRepository as never, tenantRepository as never, settings as never, redis as never);
  service.now = () => NOW;
  return { service, notificationRepository, tenantRepository, settings, redis, deleted };
}

describe('NotificationRetentionService.purgeExpired', () => {
  it('soft-deletes, per tenant, only rows older than that tenant’s window (default 90 days)', async () => {
    const { service, notificationRepository, settings, deleted } = build({ windows: { 'tenant-b': 7 } });

    await expect(service.purgeExpired()).resolves.toEqual({ tenants: 2, deleted: 3 });

    expect(settings.resolve).toHaveBeenCalledWith(NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY, 'tenant-a');
    const wheres = notificationRepository.findAll.mock.calls.map((c: unknown[]) => (c[0] as { where: Record<string, unknown> }).where);
    expect(wheres[0]).toEqual({ tenantId: 'tenant-a', createdAt: { lt: new Date(NOW.getTime() - 90 * DAY) }, resourceStatus: { not: 'DELETED' } });
    expect(wheres).toContainEqual({ tenantId: 'tenant-b', createdAt: { lt: new Date(NOW.getTime() - 7 * DAY) }, resourceStatus: { not: 'DELETED' } });
    expect([...deleted].sort()).toEqual(['a-1', 'a-2', 'b-1']);
    // Soft delete only — the base repository's `softDelete` sets resourceStatus = DELETED.
    expect(notificationRepository.softDelete).toHaveBeenCalledTimes(3);
  });

  it('an invalid tenant window serves the 90-day default', async () => {
    const { service, notificationRepository } = build({ windows: { 'tenant-a': 0 }, tenants: ['tenant-a'] });

    await service.purgeExpired();

    expect((notificationRepository.findAll.mock.calls[0][0] as { where: { createdAt: { lt: Date } } }).where.createdAt.lt).toEqual(
      new Date(NOW.getTime() - 90 * DAY),
    );
  });

  it('takes a SET NX EX lock and releases it; another replica holding it ⇒ nothing runs', async () => {
    const held = build({ lock: null });
    await expect(held.service.purgeExpired()).resolves.toEqual({ tenants: 0, deleted: 0 });
    expect(held.notificationRepository.findAll).not.toHaveBeenCalled();
    expect(held.redis.del).not.toHaveBeenCalled();

    const free = build();
    await free.service.purgeExpired();
    expect(free.redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("'NX', 'EX'"),
      1,
      NOTIFICATION_RETENTION_LOCK_KEY,
      'held',
      expect.any(Number),
    );
    expect(free.redis.del).toHaveBeenCalledWith(NOTIFICATION_RETENTION_LOCK_KEY);
  });

  it('one row that will not delete is skipped; the sweep goes on and ends', async () => {
    const { service, notificationRepository } = build({ tenants: ['tenant-a'] });
    notificationRepository.softDelete.mockImplementationOnce(async () => Promise.reject(new Error('gone')));

    const result = await service.purgeExpired();

    expect(result.deleted).toBe(1);
  });

  it('the cron entry point never throws', async () => {
    const { service, tenantRepository } = build();
    tenantRepository.findAll.mockRejectedValueOnce(new Error('db down'));

    await expect(service.retention()).resolves.toBeUndefined();
  });
});
