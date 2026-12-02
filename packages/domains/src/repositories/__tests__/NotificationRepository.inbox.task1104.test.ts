/**
 * TASK-1104 L1 — the owner-scoped inbox reads/writes on NotificationRepository.
 * The Prisma delegate is mocked; the assertions are on the WHERE/ORDER/DATA that reach it.
 */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { NotificationRepository } from '../generated/core/NotificationRepository';
import '../generated/core/NotificationRepository.inbox';
import { NotificationCategory, NotificationType, ResourceStatusType } from '../../enums';
import { NotificationFactory } from '../../factories/generated/core/NotificationFactory';

const T = 'tenant-1';
const U = 'user-1';
const row = (o: Record<string, unknown> = {}) => ({
  id: 'n1',
  tenantId: T,
  targetUserId: U,
  title: 'Case note ready',
  type: 'LINK',
  read: false,
  readAt: null,
  category: 'NOTE_READY',
  dedupeKey: 'k',
  subjectType: 'Consultation',
  subjectId: 'c1',
  resourceStatus: 'ENABLED',
  tags: [],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...o,
});

function make(delegate: Record<string, unknown>) {
  const uow = { getDatabaseService: () => ({ notification: delegate }) };
  return new NotificationRepository(uow as never);
}

describe('findInbox', () => {
  it('scopes to owner + tenant, excludes DELETED, orders createdAt desc, id desc', async () => {
    const findMany = vi.fn().mockResolvedValue([row()]);
    const page = await make({ findMany }).findInbox({ tenantId: T, targetUserId: U });
    const arg = findMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ tenantId: T, targetUserId: U, resourceStatus: { not: ResourceStatusType.DELETED } });
    expect(arg.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it('applies read / category / since / consultationId filters', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const since = new Date('2026-01-01T00:00:00Z');
    await make({ findMany }).findInbox({ tenantId: T, targetUserId: U, read: false, category: NotificationCategory.NOTE_READY, since, consultationId: 'c1' });
    const where = findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ read: false, category: 'NOTE_READY', subjectType: 'Consultation', subjectId: 'c1' });
    expect(JSON.stringify(where)).toContain('2026-01-01');
  });

  it('keyset cursor: strictly older by (createdAt, id)', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const createdAt = new Date('2026-01-05T00:00:00Z');
    await make({ findMany }).findInbox({ tenantId: T, targetUserId: U, cursor: { createdAt, id: 'n9' } });
    const where = findMany.mock.calls[0][0].where;
    const flat = JSON.stringify(where);
    expect(flat).toContain('"lt"');
    expect(flat).toContain('n9');
    expect(flat).toContain(createdAt.toISOString());
  });

  it('fetches limit+1 to detect hasMore, returns limit rows and a cursor at the last row', async () => {
    const rows = [row({ id: 'c', createdAt: new Date('2026-01-03T00:00:00Z') }), row({ id: 'b', createdAt: new Date('2026-01-02T00:00:00Z') }), row({ id: 'a' })];
    const findMany = vi.fn().mockResolvedValue(rows);
    const page = await make({ findMany }).findInbox({ tenantId: T, targetUserId: U, limit: 2 });
    expect(findMany.mock.calls[0][0].take).toBe(3);
    expect(page.items.map((i) => i.id)).toEqual(['c', 'b']);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual({ createdAt: new Date('2026-01-02T00:00:00Z'), id: 'b' });
  });

  it('clamps limit to 1..100 and defaults to 20', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repo = make({ findMany });
    await repo.findInbox({ tenantId: T, targetUserId: U, limit: 5000 });
    await repo.findInbox({ tenantId: T, targetUserId: U, limit: 0 });
    await repo.findInbox({ tenantId: T, targetUserId: U });
    expect(findMany.mock.calls.map((c) => c[0].take)).toEqual([101, 2, 21]);
  });

  it('refuses a missing owner or tenant', async () => {
    const repo = make({ findMany: vi.fn() });
    await expect(repo.findInbox({ tenantId: '', targetUserId: U })).rejects.toThrow();
    await expect(repo.findInbox({ tenantId: T, targetUserId: '' })).rejects.toThrow();
  });
});

describe('countUnread', () => {
  it('counts unread, non-deleted rows for owner + tenant', async () => {
    const count = vi.fn().mockResolvedValue(3);
    expect(await make({ count }).countUnread(T, U)).toBe(3);
    expect(count.mock.calls[0][0].where).toMatchObject({ tenantId: T, targetUserId: U, read: false, resourceStatus: { not: 'DELETED' } });
  });
});

describe('markRead', () => {
  it('flips unread -> read in one owner+tenant scoped updateMany and reports changed', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findFirst = vi.fn().mockResolvedValue(row({ read: true, readAt: new Date() }));
    const res = await make({ updateMany, findFirst }).markRead('n1', T, U, true);
    const arg = updateMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ id: 'n1', tenantId: T, targetUserId: U, read: false, resourceStatus: { not: 'DELETED' } });
    expect(arg.data.read).toBe(true);
    expect(arg.data.readAt).toBeInstanceOf(Date);
    expect(res).toMatchObject({ changed: true });
    expect(res!.entity.read).toBe(true);
  });

  it('mark unread clears readAt', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findFirst = vi.fn().mockResolvedValue(row());
    await make({ updateMany, findFirst }).markRead('n1', T, U, false);
    expect(updateMany.mock.calls[0][0].where.read).toBe(true);
    expect(updateMany.mock.calls[0][0].data).toMatchObject({ read: false, readAt: null });
  });

  it('already in the requested state: changed=false, entity still returned', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const findFirst = vi.fn().mockResolvedValue(row({ read: true }));
    const res = await make({ updateMany, findFirst }).markRead('n1', T, U, true);
    expect(res).toMatchObject({ changed: false });
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ id: 'n1', tenantId: T, targetUserId: U });
  });

  it('foreign / missing id: null (the caller answers 404)', async () => {
    const res = await make({ updateMany: vi.fn().mockResolvedValue({ count: 0 }), findFirst: vi.fn().mockResolvedValue(null) }).markRead('x', T, U, true);
    expect(res).toBeNull();
  });
});

describe('markAllRead', () => {
  it('is ONE updateMany scoped to owner + tenant + unread', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 4 });
    const before = new Date('2026-01-01T00:00:00Z');
    const n = await make({ updateMany }).markAllRead({ tenantId: T, targetUserId: U, before, category: NotificationCategory.NOTE_FAILED, consultationId: 'c1' });
    expect(n).toBe(4);
    expect(updateMany).toHaveBeenCalledTimes(1);
    const arg = updateMany.mock.calls[0][0];
    expect(arg.where).toMatchObject({ tenantId: T, targetUserId: U, read: false, category: 'NOTE_FAILED', subjectType: 'Consultation', subjectId: 'c1', resourceStatus: { not: 'DELETED' } });
    expect(JSON.stringify(arg.where)).toContain('2026-01-01');
    expect(arg.data).toMatchObject({ read: true });
    expect(arg.data.readAt).toBeInstanceOf(Date);
  });

  it('refuses a missing owner', async () => {
    await expect(make({ updateMany: vi.fn() }).markAllRead({ tenantId: T, targetUserId: '' })).rejects.toThrow();
  });
});

describe('createIfAbsent', () => {
  const entity = (dedupeKey: string | null = 'k') =>
    NotificationFactory.CreateNotification({ title: 't', type: NotificationType.LINK, read: false, targetUserId: U, tenantId: T, category: NotificationCategory.NOTE_READY, dedupeKey });

  it('inserts with ON CONFLICT DO NOTHING (skipDuplicates) and reports created', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const res = await make({ createMany }).createIfAbsent(entity());
    expect(createMany.mock.calls[0][0].skipDuplicates).toBe(true);
    expect(createMany.mock.calls[0][0].data).toHaveLength(1);
    expect('version' in createMany.mock.calls[0][0].data[0]).toBe(false);
    expect(res.created).toBe(true);
  });

  it('a duplicate dedupeKey is a no-op: created=false and the existing row comes back', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 0 });
    const findFirst = vi.fn().mockResolvedValue(row({ id: 'existing' }));
    const res = await make({ createMany, findFirst }).createIfAbsent(entity());
    expect(res.created).toBe(false);
    expect(res.entity.id).toBe('existing');
    expect(findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: T, targetUserId: U, dedupeKey: 'k' });
  });

  it('requires a dedupeKey (a NULL key never conflicts, so it would not be idempotent)', async () => {
    await expect(make({ createMany: vi.fn() }).createIfAbsent(entity(null))).rejects.toThrow(/dedupeKey/);
  });

  it('routes through the caller transaction when given', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 1 });
    const tx = { notification: { createMany } };
    await make({ createMany: vi.fn() }).createIfAbsent(entity(), tx);
    expect(createMany).toHaveBeenCalled();
  });
});

// TASK-1188 G1 — a producer that later UPDATES its own row (an alert that resolves) finds it by the
// same `(tenantId, targetUserId, dedupeKey)` triple `createIfAbsent` dedupes on.
describe('findByDedupeKey', () => {
  it('scopes to tenant + owner + key and excludes DELETED rows', async () => {
    const findFirst = vi.fn().mockResolvedValue(row({ id: 'n9', dedupeKey: 'alert:k' }));
    const found = await make({ findFirst }).findByDedupeKey(T, U, 'alert:k');
    expect(findFirst.mock.calls[0][0].where).toEqual({
      tenantId: T,
      targetUserId: U,
      dedupeKey: 'alert:k',
      resourceStatus: { not: ResourceStatusType.DELETED },
    });
    expect(found?.id).toBe('n9');
  });

  it('returns null when no row carries the key', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    expect(await make({ findFirst }).findByDedupeKey(T, U, 'alert:none')).toBeNull();
  });

  it('refuses an empty key or scope', async () => {
    await expect(make({ findFirst: vi.fn() }).findByDedupeKey(T, U, '')).rejects.toThrow(/dedupeKey/);
    await expect(make({ findFirst: vi.fn() }).findByDedupeKey('', U, 'k')).rejects.toThrow(/tenantId/);
  });
});
