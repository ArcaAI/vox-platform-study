/**
 * TASK-1188 G1 — the two inbox capabilities a PLATFORM producer (the Alertmanager webhook) needs:
 *
 * 1. `createSystem` may address a user of the SYSTEM tier. SYSTEM has no departments by design (the
 *    seed exempts platform users from the department half of membership), so there the membership
 *    proof is an ENABLED role assignment in SYSTEM; customer tenants keep the full role + department
 *    check unchanged.
 * 2. `updateSystemData` lets a producer amend ITS OWN row, found by the same
 *    `(tenantId, targetUserId, dedupeKey)` triple `createIfAbsent` dedupes on (a resolved alert).
 */
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  NotificationCategory,
  NotificationEntity,
  NotificationFactory,
  NotificationType,
  ResourceStatusType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import { NotificationInboxService } from '../notification-inbox.service';

const ADMIN = 'platform-admin-1';
const CUSTOMER = 'tenant-1';

function build(options: { tenant?: string; systemRole?: boolean; existing?: NotificationEntity | null } = {}) {
  const cls: Record<string, unknown> = { tenantId: options.tenant ?? SYSTEM_TENANT_ID };
  const clsService = { get: vi.fn((key: string) => cls[key]), set: vi.fn(), run: vi.fn((fn: () => unknown) => fn()) };
  const eventEmitter = { emit: vi.fn() };
  const repository = {
    createIfAbsent: vi.fn(async (entity: NotificationEntity) => ({ entity, created: true })),
    encryptFieldsIntoEntity: vi.fn(async () => undefined),
    findByDedupeKey: vi.fn(async () => options.existing ?? null),
    updateWithVersion: vi.fn(async (_id: string, entity: NotificationEntity) => entity),
  };
  const membership = {
    ura: {
      findFirst: vi.fn(async (args: { where: { tenantId: string } }) =>
        (options.systemRole ?? true) && args.where.tenantId === SYSTEM_TENANT_ID
          ? { id: 'ura', tenantId: SYSTEM_TENANT_ID, resourceStatus: ResourceStatusType.ENABLED }
          : null,
      ),
    },
    // No department anywhere: a platform admin of the SYSTEM tier has none.
    ud: { findFirst: vi.fn(async () => null) },
    user: { findFirst: vi.fn(async () => ({ id: ADMIN, isServiceAccount: false })) },
  };
  const fanout = { publishCreated: vi.fn(async () => undefined), publishRead: vi.fn(async () => undefined) };
  const service = new NotificationInboxService(
    repository as never,
    membership.ura as never,
    membership.ud as never,
    membership.user as never,
    fanout as never,
    eventEmitter as never,
    clsService as never,
    undefined,
  );
  const events = (type: SysEventType) => eventEmitter.emit.mock.calls.filter((c) => c[0] === type).map((c) => c[1] as Record<string, unknown>);
  return { service, repository, membership, events, fanout };
}

const alertInput = (tenantId = SYSTEM_TENANT_ID) => ({
  tenantId,
  targetUserId: ADMIN,
  category: NotificationCategory.PLATFORM_ALERT as const,
  dedupeKey: 'alertmanager:abc123:2026-11-23T10:00:00Z',
  subject: { type: 'AlertmanagerAlert', id: 'abc123' },
  data: { alertname: 'SttDown', severity: 'page', status: 'firing' },
});

function existingRow(data: Record<string, unknown>) {
  const entity = NotificationFactory.CreateNotification({
    tenantId: SYSTEM_TENANT_ID,
    targetUserId: ADMIN,
    title: 'Platform alert',
    type: NotificationType.ACTION,
    read: false,
    category: NotificationCategory.PLATFORM_ALERT,
    dedupeKey: 'alertmanager:abc123:2026-11-23T10:00:00Z',
    metaData: { data },
  });
  (entity as unknown as { _id: string })._id = 'n-1';
  return entity;
}

describe('createSystem — the SYSTEM tier (TASK-1188 G1)', () => {
  it('writes for a user holding an ENABLED role assignment in SYSTEM, with no department', async () => {
    const { service, repository } = build();

    await expect(service.createSystem(alertInput())).resolves.toEqual({ id: expect.any(String), created: true });

    const written = repository.createIfAbsent.mock.calls[0][0] as NotificationEntity;
    expect(written.tenantId).toBe(SYSTEM_TENANT_ID);
    expect(written.category).toBe(NotificationCategory.PLATFORM_ALERT);
    expect(written.title).toBe('Platform alert');
  });

  it('404s a user with no role assignment in SYSTEM', async () => {
    const { service, repository } = build({ systemRole: false });

    await expect(service.createSystem(alertInput())).rejects.toThrow(NotFoundException);
    expect(repository.createIfAbsent).not.toHaveBeenCalled();
  });

  it('a customer tenant still requires the department half (unchanged)', async () => {
    const { service, repository } = build({ tenant: CUSTOMER });

    await expect(service.createSystem(alertInput(CUSTOMER))).rejects.toThrow(NotFoundException);
    expect(repository.createIfAbsent).not.toHaveBeenCalled();
  });
});

describe('updateSystemData (TASK-1188 G1)', () => {
  const key = { tenantId: SYSTEM_TENANT_ID, targetUserId: ADMIN, dedupeKey: 'alertmanager:abc123:2026-11-23T10:00:00Z' };

  it('merges the patch into `metaData.data` under OCC and broadcasts one ResourceUpdated (ids only)', async () => {
    const { service, repository, events } = build({ existing: existingRow({ alertname: 'SttDown', status: 'firing' }) });

    await expect(service.updateSystemData({ ...key, data: { status: 'resolved', endsAt: '2026-11-23T11:00:00Z' } })).resolves.toEqual({
      id: 'n-1',
      updated: true,
    });

    expect(repository.findByDedupeKey).toHaveBeenCalledWith(SYSTEM_TENANT_ID, ADMIN, key.dedupeKey);
    const [id, entity, version] = repository.updateWithVersion.mock.calls[0] as [string, NotificationEntity, number];
    expect(id).toBe('n-1');
    expect(version).toBe(1);
    expect(entity.metaData).toEqual({ data: { alertname: 'SttDown', status: 'resolved', endsAt: '2026-11-23T11:00:00Z' } });
    const updated = events(SysEventType.ResourceUpdated);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ resourceId: 'n-1' });
    expect(JSON.stringify(updated[0])).not.toContain('SttDown');
  });

  it('a re-delivery that changes nothing writes nothing and emits nothing', async () => {
    const { service, repository, events } = build({ existing: existingRow({ alertname: 'SttDown', status: 'resolved' }) });

    await expect(service.updateSystemData({ ...key, data: { status: 'resolved' } })).resolves.toEqual({ id: 'n-1', updated: false });

    expect(repository.updateWithVersion).not.toHaveBeenCalled();
    expect(events(SysEventType.ResourceUpdated)).toHaveLength(0);
  });

  it('no row for the key → null, nothing written', async () => {
    const { service, repository } = build({ existing: null });

    await expect(service.updateSystemData({ ...key, data: { status: 'resolved' } })).resolves.toBeNull();
    expect(repository.updateWithVersion).not.toHaveBeenCalled();
  });

  it('refuses to run outside a CLS context for the notification tenant', async () => {
    const { service, repository } = build({ tenant: CUSTOMER, existing: existingRow({}) });

    await expect(service.updateSystemData({ ...key, data: { status: 'resolved' } })).rejects.toThrow(/CLS context/);
    expect(repository.findByDedupeKey).not.toHaveBeenCalled();
  });
});
