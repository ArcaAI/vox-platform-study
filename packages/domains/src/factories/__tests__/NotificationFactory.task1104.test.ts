import { describe, expect, it } from 'vitest';
import { NotificationFactory } from '../generated/core/NotificationFactory';
import { NotificationCategory, NotificationType } from '../../enums';

const base = { title: 'Case note ready', type: NotificationType.LINK, read: false, targetUserId: 'u1', tenantId: 't1' };

describe('NotificationFactory — TASK-1104 inbox fields', () => {
  it('maps category, dedupeKey, subject pointer, readAt and metaData.data', () => {
    const e = NotificationFactory.CreateNotification({
      ...base,
      category: NotificationCategory.NOTE_READY,
      dedupeKey: 'note:c1:v14:NOTE_READY',
      subjectType: 'Consultation',
      subjectId: 'c1',
      metaData: { data: { consultationId: 'c1', encounterSeq: 1 } },
    });
    expect(e.category).toBe(NotificationCategory.NOTE_READY);
    expect(e.dedupeKey).toBe('note:c1:v14:NOTE_READY');
    expect(e.subjectType).toBe('Consultation');
    expect(e.subjectId).toBe('c1');
    expect(e.readAt).toBeNull();
    expect(e.metaData).toEqual({ data: { consultationId: 'c1', encounterSeq: 1 } });
  });

  it('defaults category to GENERAL and the optional pointers to null (legacy callers unchanged)', () => {
    const e = NotificationFactory.CreateNotification(base);
    expect(e.category).toBe(NotificationCategory.GENERAL);
    expect(e.dedupeKey).toBeNull();
    expect(e.subjectType).toBeNull();
    expect(e.subjectId).toBeNull();
  });

  it('does not let a caller set the OCC version', () => {
    const e = NotificationFactory.CreateNotification({ ...base, version: 9 } as never);
    expect(e.version).not.toBe(9);
  });
});
