import { describe, expect, it } from 'vitest';
import { NotificationEntityMapper } from '../generated/core/NotificationEntityMapper';
import { NotificationFactory } from '../../factories/generated/core/NotificationFactory';
import { NotificationCategory, NotificationType } from '../../enums';

const make = () =>
  NotificationFactory.CreateNotification({
    title: 'Case note ready',
    type: NotificationType.LINK,
    read: false,
    targetUserId: 'u1',
    tenantId: 't1',
    category: NotificationCategory.NOTE_READY,
    dedupeKey: 'k',
    subjectType: 'Consultation',
    subjectId: 'c1',
  });

describe('NotificationEntityMapper — TASK-1104', () => {
  const mapper = new NotificationEntityMapper();

  it('persists the inbox columns', () => {
    const m = mapper.toPersistence(make());
    expect(m).toMatchObject({ category: 'NOTE_READY', dedupeKey: 'k', subjectType: 'Consultation', subjectId: 'c1' });
  });

  it('never writes _version (owned by updateWithVersion)', () => {
    const e = make();
    expect('version' in mapper.toPersistence(e)).toBe(false);
    e.title = 'changed';
    const changes = mapper.toPersistenceChanges(e);
    expect(changes).toMatchObject({ title: 'changed' });
    expect('version' in changes).toBe(false);
  });

  it('round-trips the inbox columns to the domain', () => {
    const e = mapper.toDomainEntity({ ...mapper.toPersistence(make()), id: 'n1', readAt: new Date('2026-01-01T00:00:00Z') } as never);
    expect(e.category).toBe(NotificationCategory.NOTE_READY);
    expect(e.readAt).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(e.dedupeKey).toBe('k');
  });
});
