/**
 * TASK-1104 W1 review (finding 3) — no Notification sys-event carries `metaData.data`.
 *
 * `metaData.data` is the structured payload; on a note notification it holds `patientId` (PB-1:
 * plaintext data only, never SSE — and never the audit log or a webhook either). `toObject()` and
 * `changes` copy `metaData` whole, so the admin-plane create / view / update / delete used to ship it.
 * Real entities here (not a mocked `toObject`), so the test sees exactly what the serializer emits.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, NotificationFactory, NotificationType, ResourceStatusType, SysEventType } from '@arcaai/domains';

import { NotificationService, stripNotificationBody } from '../notification.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';
const PATIENT = 'MRN-0042';

function noteRow() {
  return NotificationFactory.CreateNotification({
    tenantId: TENANT,
    targetUserId: DOCTOR,
    title: 'Case note ready',
    type: NotificationType.LINK,
    read: false,
    category: NotificationCategory.NOTE_READY,
    subjectType: 'Consultation',
    subjectId: 'consult-1',
    metaData: { data: { consultationId: 'consult-1', encounterSeq: 1, patientId: PATIENT }, supersededBy: 'n-0' },
  });
}

function build() {
  const cls: Record<string, unknown> = { tenantId: TENANT, user: { id: 'admin-1' } };
  const clsService = { get: vi.fn((key: string) => cls[key]), set: vi.fn() };
  const eventEmitter = { emit: vi.fn() };
  const repository = {
    findById: vi.fn(async () => noteRow()),
    create: vi.fn(async (entity: unknown) => entity),
    update: vi.fn(async (_id: string, entity: unknown) => entity),
    softDelete: vi.fn(async () => noteRow()),
    encryptFieldsIntoEntity: vi.fn(async () => undefined),
  };
  const member = { findFirst: vi.fn(async () => ({ id: 'm', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED })) };
  const users = { findFirst: vi.fn(async () => ({ id: DOCTOR, isServiceAccount: false })) };
  const service = new NotificationService(
    repository as never,
    member as never,
    member as never,
    users as never,
    { findById: vi.fn() } as never,
    eventEmitter as never,
    clsService as never,
    undefined,
    undefined,
  );
  const emitted = (type: SysEventType) => eventEmitter.emit.mock.calls.filter((c) => c[0] === type).map((c) => c[1] as Record<string, unknown>);
  return { service, repository, emitted };
}

function expectNoPatientData(payload: Record<string, unknown> | undefined): void {
  expect(payload).toBeDefined();
  expect(JSON.stringify(payload)).not.toContain(PATIENT);
  for (const key of ['data', 'previousData'] as const) {
    const part = payload![key] as Record<string, unknown> | undefined;
    const meta = part?.metaData as Record<string, unknown> | undefined;
    if (meta) expect(meta).not.toHaveProperty('data');
  }
}

describe('stripNotificationBody — metaData.data', () => {
  it('drops metaData.data and keeps the other metaData keys', () => {
    const stripped = stripNotificationBody({ id: 'n1', metaData: { data: { patientId: PATIENT }, supersededBy: 'n-0' } });
    expect(stripped.metaData).toEqual({ supersededBy: 'n-0' });
  });

  it('leaves a payload without metaData, or with a non-object metaData, alone', () => {
    expect(stripNotificationBody({ id: 'n1' })).toEqual({ id: 'n1' });
    expect(stripNotificationBody({ id: 'n1', metaData: null })).toEqual({ id: 'n1', metaData: null });
  });
});

describe('NotificationService — no sys-event carries metaData.data (PB-1)', () => {
  let ctx: ReturnType<typeof build>;
  beforeEach(() => {
    ctx = build();
  });

  it('create → ResourceCreated', async () => {
    await ctx.service.create({
      tenantId: TENANT,
      targetUserId: DOCTOR,
      title: 'T',
      type: NotificationType.LINK,
      data: { consultationId: 'consult-1', patientId: PATIENT },
    } as never);
    expectNoPatientData(ctx.emitted(SysEventType.ResourceCreated)[0]);
  });

  it('fetchById → ResourceViewed', async () => {
    await ctx.service.fetchById('n1');
    expectNoPatientData(ctx.emitted(SysEventType.ResourceViewed)[0]);
  });

  it('update → ResourceUpdated (data AND previousData), including a `data` change', async () => {
    await ctx.service.update('n1', { read: true, data: { consultationId: 'consult-1', patientId: `${PATIENT}-new` } } as never);
    const event = ctx.emitted(SysEventType.ResourceUpdated)[0];
    expectNoPatientData(event);
    expect(JSON.stringify(event)).not.toContain(`${PATIENT}-new`);
  });

  it('deleteById → ResourceDeleted', async () => {
    await ctx.service.deleteById('n1');
    expectNoPatientData(ctx.emitted(SysEventType.ResourceDeleted)[0]);
  });
});
