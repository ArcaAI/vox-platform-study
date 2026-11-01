/**
 * TASK-1104 e2e-fix — inbox ids are PLATFORM ids (8-4-4-4-12 hex), not RFC-version UUIDs.
 * Seeded/system ids such as `70000000-0000-0000-0000-000000000040` must validate.
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NotificationInboxQueryRequest } from '../notification-inbox-query.request';
import { MarkNotificationReadRequest } from '../mark-notification-read.request';
import { ReadAllNotificationsRequest } from '../read-all-notifications.request';

const SEEDED = '70000000-0000-0000-0000-000000000040';

const errorsOf = async <T extends object>(cls: new () => T, body: object) => (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe('inbox DTOs accept platform ids', () => {
  it('query: clinicianUserId + consultationId', async () => {
    expect(await errorsOf(NotificationInboxQueryRequest, { clinicianUserId: SEEDED, consultationId: SEEDED })).toEqual([]);
  });
  it('mark-read: clinicianUserId', async () => {
    expect(await errorsOf(MarkNotificationReadRequest, { read: true, clinicianUserId: SEEDED })).toEqual([]);
  });
  it('read-all: clinicianUserId + consultationId', async () => {
    expect(await errorsOf(ReadAllNotificationsRequest, { clinicianUserId: SEEDED, consultationId: SEEDED })).toEqual([]);
  });
  it('still rejects garbage', async () => {
    expect(await errorsOf(NotificationInboxQueryRequest, { clinicianUserId: 'nope' })).toEqual(['clinicianUserId']);
    expect(await errorsOf(ReadAllNotificationsRequest, { consultationId: '123' })).toEqual(['consultationId']);
  });
});
