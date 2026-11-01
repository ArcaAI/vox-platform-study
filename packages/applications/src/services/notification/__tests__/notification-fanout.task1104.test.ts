/**
 * TASK-1104 AC-8 / AC-11 — the live inbox push.
 *
 * One frame per new or changed row, on the OWNER's channel and on the tenant channel the service
 * account streams (OD-3). A frame carries ids, the category and the unread count — never a title,
 * a body, a patient name or a patient id (PB-1).
 */
import { describe, expect, it, vi } from 'vitest';
import { Subject, firstValueFrom, take, toArray } from 'rxjs';
import { NotificationCategory, NotificationFactory, NotificationType } from '@arcaai/domains';

import { NotificationFanoutPublisher, notificationTenantChannel, notificationUserChannel } from '../notification-fanout';

const TENANT = 'tenant-1';
const USER = 'doctor-1';

function noteReady() {
  const entity = NotificationFactory.CreateNotification({
    tenantId: TENANT,
    targetUserId: USER,
    title: 'Case note ready',
    messageText: 'The case note is ready.',
    messageContent: { patient: { displayName: 'Jane Roe' } },
    type: NotificationType.LINK,
    read: false,
    category: NotificationCategory.NOTE_READY,
    subjectType: 'Consultation',
    subjectId: 'consult-1',
    metaData: { data: { consultationId: 'consult-1', encounterSeq: 1, patientId: 'MRN-0042' } },
  });
  return entity;
}

function build(overrides: { publish?: ReturnType<typeof vi.fn>; countUnread?: ReturnType<typeof vi.fn> } = {}) {
  const cache = { publish: overrides.publish ?? vi.fn(async () => undefined) };
  const repository = { countUnread: overrides.countUnread ?? vi.fn(async () => 3) };
  const channel$ = new Subject<string>();
  const subscriber = { subscribeToChannel: vi.fn(async () => channel$.asObservable()) };
  const publisher = new NotificationFanoutPublisher(repository as never, cache as never, subscriber as never);
  return { publisher, cache, repository, subscriber, channel$ };
}

describe('NotificationFanoutPublisher', () => {
  it('names the two channels per tenant and owner', () => {
    expect(notificationUserChannel(TENANT, USER)).toBe('notifications:user:tenant-1:doctor-1');
    expect(notificationTenantChannel(TENANT)).toBe('notifications:tenant:tenant-1');
  });

  it('publishes a `created` frame to the owner channel AND the tenant channel, with the unread count', async () => {
    const { publisher, cache, repository } = build();
    const entity = noteReady();

    await publisher.publishCreated(entity);

    expect(repository.countUnread).toHaveBeenCalledWith(TENANT, USER);
    expect(cache.publish).toHaveBeenCalledTimes(2);
    const channels = cache.publish.mock.calls.map((c: unknown[]) => c[0]);
    expect(channels).toEqual([notificationUserChannel(TENANT, USER), notificationTenantChannel(TENANT)]);
    const frame = JSON.parse(cache.publish.mock.calls[0][1] as string);
    expect(frame).toEqual({ type: 'created', userId: USER, id: entity.id, category: 'NOTE_READY', consultationId: 'consult-1', unread: 3 });
  });

  it('a frame never carries the title, the body, the patient name or the patient id (AC-11, PB-1)', async () => {
    const { publisher, cache } = build();

    await publisher.publishCreated(noteReady());

    for (const [, raw] of cache.publish.mock.calls as [string, string][]) {
      expect(raw).not.toContain('Jane Roe');
      expect(raw).not.toContain('MRN-0042');
      expect(raw).not.toContain('Case note ready');
      expect(raw).not.toContain('The case note is ready.');
    }
  });

  it('publishes `read` and `read_all` frames', async () => {
    const { publisher, cache } = build({ countUnread: vi.fn(async () => 0) });
    const entity = noteReady();

    await publisher.publishRead(entity);
    await publisher.publishReadAll(TENANT, USER);

    const frames = (cache.publish.mock.calls as [string, string][]).map(([, raw]) => JSON.parse(raw));
    expect(frames[0]).toEqual({
      type: 'read',
      userId: USER,
      id: entity.id,
      category: 'NOTE_READY',
      consultationId: 'consult-1',
      read: false,
      unread: 0,
    });
    expect(frames[2]).toEqual({ type: 'read_all', userId: USER, unread: 0 });
  });

  it("a `read` frame carries the row's new read flag, so a mark-UNREAD is not shown as read", async () => {
    const { publisher, cache } = build();
    const entity = noteReady();

    entity.read = true;
    await publisher.publishRead(entity);
    entity.read = false;
    await publisher.publishRead(entity);

    const frames = (cache.publish.mock.calls as [string, string][]).filter((_, i) => i % 2 === 0).map(([, raw]) => JSON.parse(raw));
    expect(frames.map((f) => f.read)).toEqual([true, false]);
  });

  it("publishes an ids-only `expired` frame (retention swept some of the owner's rows)", async () => {
    const { publisher, cache, repository } = build({ countUnread: vi.fn(async () => 1) });

    await publisher.publishExpired(TENANT, USER);

    expect(repository.countUnread).toHaveBeenCalledWith(TENANT, USER);
    const frames = (cache.publish.mock.calls as [string, string][]).map(([, raw]) => JSON.parse(raw));
    expect(frames).toEqual([
      { type: 'expired', userId: USER, unread: 1 },
      { type: 'expired', userId: USER, unread: 1 },
    ]);
  });

  it('is best-effort: a Redis or count failure never throws', async () => {
    const failing = build({
      publish: vi.fn(async () => Promise.reject(new Error('redis down'))),
      countUnread: vi.fn(async () => Promise.reject(new Error('db'))),
    });
    await expect(failing.publisher.publishCreated(noteReady())).resolves.toBeUndefined();

    const unwired = new NotificationFanoutPublisher({ countUnread: vi.fn(async () => 1) } as never, undefined, undefined);
    await expect(unwired.publishReadAll(TENANT, USER)).resolves.toBeUndefined();
  });

  it('relays the owner channel and the tenant channel as SSE', async () => {
    const { publisher, subscriber, channel$ } = build();
    const pushSoon = () => setTimeout(() => channel$.next('{"type":"created"}'), 5);

    pushSoon();
    const userFrames = await firstValueFrom(publisher.subscribeUser(TENANT, USER).pipe(take(1), toArray()));
    pushSoon();
    await firstValueFrom(publisher.subscribeTenant(TENANT).pipe(take(1), toArray()));

    expect(subscriber.subscribeToChannel.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      notificationUserChannel(TENANT, USER),
      notificationTenantChannel(TENANT),
    ]);
    expect(userFrames[0]).toEqual({ data: '{"type":"created"}' });
  });

  it('refuses to open a stream with no Redis subscriber wired', () => {
    const unwired = new NotificationFanoutPublisher({ countUnread: vi.fn() } as never, undefined, undefined);
    expect(() => unwired.subscribeTenant(TENANT)).toThrow(/unavailable/);
  });
});
