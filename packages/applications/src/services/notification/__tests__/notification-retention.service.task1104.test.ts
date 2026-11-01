/**
 * TASK-1104 AC-13 / OD-4 — the daily inbox retention sweep.
 *
 * Per tenant, rows older than that tenant's `notifications.inbox.retentionDays` (default 90) are SOFT
 * deleted. One run at a time across replicas (`SET NX EX`).
 */
import { describe, expect, it, vi } from 'vitest';
import { SysEventType } from '@arcaai/domains';
import { NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY } from '../../settings-registry/descriptors/notifications.descriptors';
import { NOTIFICATION_RETENTION_LOCK_KEY, NotificationRetentionService } from '../retention/notification-retention.service';

const NOW = new Date('2026-11-01T03:30:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

type Row = { id: string; targetUserId: string; category: string };

function build(options: { windows?: Record<string, unknown>; lock?: unknown; tenants?: string[]; rows?: Record<string, Row[]> } = {}) {
  const tenants = options.tenants ?? ['tenant-a', 'tenant-b'];
  const rows: Record<string, Row[]> = options.rows ?? {
    'tenant-a': [
      { id: 'a-1', targetUserId: 'doc-1', category: 'NOTE_READY' },
      { id: 'a-2', targetUserId: 'doc-1', category: 'NOTE_FAILED' },
      { id: 'a-3', targetUserId: 'doc-2', category: 'NOTE_READY' },
    ],
    'tenant-b': [{ id: 'b-1', targetUserId: 'doc-9', category: 'NOTE_READY' }],
  };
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
  // A CLS stand-in that really scopes: `run` opens a fresh store, so a sys-event's tenant is the one
  // pinned for THAT tenant's pass.
  let store: Map<string, unknown> | null = null;
  const clsService = {
    run: vi.fn(async (fn: () => Promise<unknown>) => {
      const outer = store;
      store = new Map();
      try {
        return await fn();
      } finally {
        store = outer;
      }
    }),
    set: vi.fn((key: string, value: unknown) => store?.set(key, value)),
    get: vi.fn((key: string) => store?.get(key)),
  };
  const eventEmitter = { emit: vi.fn() };
  const fanout = { publishExpired: vi.fn(async () => undefined) };
  const service = new NotificationRetentionService(
    notificationRepository as never,
    tenantRepository as never,
    eventEmitter as never,
    clsService as never,
    settings as never,
    redis as never,
    fanout as never,
  );
  service.now = () => NOW;
  const deletedEvents = () =>
    eventEmitter.emit.mock.calls
      .filter((c: unknown[]) => c[0] === SysEventType.ResourceDeleted)
      .map((c: unknown[]) => c[1] as Record<string, unknown>);
  return { service, notificationRepository, tenantRepository, settings, redis, deleted, eventEmitter, fanout, deletedEvents };
}

describe('NotificationRetentionService.purgeExpired', () => {
  it('soft-deletes, per tenant, only rows older than that tenant’s window (default 90 days)', async () => {
    const { service, notificationRepository, settings, deleted } = build({ windows: { 'tenant-b': 7 } });

    await expect(service.purgeExpired()).resolves.toEqual({ tenants: 2, deleted: 4 });

    expect(settings.resolve).toHaveBeenCalledWith(NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY, 'tenant-a');
    const wheres = notificationRepository.findAll.mock.calls.map((c: unknown[]) => (c[0] as { where: Record<string, unknown> }).where);
    expect(wheres[0]).toEqual({ tenantId: 'tenant-a', createdAt: { lt: new Date(NOW.getTime() - 90 * DAY) }, resourceStatus: { not: 'DELETED' } });
    expect(wheres).toContainEqual({ tenantId: 'tenant-b', createdAt: { lt: new Date(NOW.getTime() - 7 * DAY) }, resourceStatus: { not: 'DELETED' } });
    expect([...deleted].sort()).toEqual(['a-1', 'a-2', 'a-3', 'b-1']);
    // Soft delete only — the base repository's `softDelete` sets resourceStatus = DELETED.
    expect(notificationRepository.softDelete).toHaveBeenCalledTimes(4);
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

    expect(result.deleted).toBe(2);
  });

  it("emits one ids-only ResourceDeleted per swept row, stamped with THAT row's tenant (W1 review)", async () => {
    const { service, deletedEvents } = build();

    await service.purgeExpired();

    const events = deletedEvents();
    expect(events.map((e) => e.resourceId).sort()).toEqual(['a-1', 'a-2', 'a-3', 'b-1']);
    const byId = Object.fromEntries(events.map((e) => [e.resourceId, e]));
    expect(byId['a-1']).toEqual(
      expect.objectContaining({ resourceType: 'Notification', tenantId: 'tenant-a', data: { reason: 'retention', category: 'NOTE_READY' } }),
    );
    expect(byId['b-1']).toEqual(expect.objectContaining({ tenantId: 'tenant-b' }));
  });

  it('a row that failed to delete gets no ResourceDeleted', async () => {
    const { service, notificationRepository, deletedEvents } = build({ tenants: ['tenant-a'] });
    notificationRepository.softDelete.mockImplementationOnce(async () => Promise.reject(new Error('gone')));

    await service.purgeExpired();

    expect(
      deletedEvents()
        .map((e) => e.resourceId)
        .sort(),
    ).toEqual(['a-2', 'a-3']);
  });

  it('sends ONE unread-refresh frame per affected owner, per tenant — none for an owner with nothing swept', async () => {
    const { service, fanout } = build();

    await service.purgeExpired();

    expect(fanout.publishExpired.mock.calls.map((c: unknown[]) => `${c[0]}/${c[1]}`).sort()).toEqual([
      'tenant-a/doc-1',
      'tenant-a/doc-2',
      'tenant-b/doc-9',
    ]);
  });

  it('nothing swept ⇒ no sys-event and no frame', async () => {
    const { service, eventEmitter, fanout } = build({ rows: {} });

    await service.purgeExpired();

    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(fanout.publishExpired).not.toHaveBeenCalled();
  });

  it('the cron entry point never throws', async () => {
    const { service, tenantRepository } = build();
    tenantRepository.findAll.mockRejectedValueOnce(new Error('db down'));

    await expect(service.retention()).resolves.toBeUndefined();
  });
});
