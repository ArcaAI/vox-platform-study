/**
 * TASK-1104 — the clinician notification INBOX service (AC-1..AC-4, AC-8, AC-11, AC-5/6 writes).
 *
 * The repository (L1) already scopes every query to `(tenantId, targetUserId)`; what this layer owns is
 * WHICH owner (`resolveInboxOwner`), the 404-over-403 posture, the sys-event on every mutation (and none
 * on a no-op), the live push, the decrypt of the optional patient name, and that no plaintext body or
 * patient-derived value ever reaches a sys-event or a frame.
 */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, NotificationEntity, NotificationFactory, NotificationType, ResourceStatusType, SysEventType } from '@arcaai/domains';
import { decodeCursor, encodeCursor } from '../../../common/cursorPagination';
import type { ClinicalCaller } from '../../consultation/summary/clinician-attribution';
import { NotificationInboxService } from '../notification-inbox.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';
const jwt: ClinicalCaller = { credentialClass: 'jwt', principalId: DOCTOR };
const serviceAccount: ClinicalCaller = { credentialClass: 'service-account', principalId: 'sa-1' };

function row(
  overrides: Partial<{
    id: string;
    read: boolean;
    category: NotificationCategory;
    createdAt: Date;
    messageContent: unknown;
    encrypted: boolean;
    data: Record<string, unknown>;
  }> = {},
) {
  const entity = NotificationFactory.CreateNotification({
    tenantId: TENANT,
    targetUserId: DOCTOR,
    title: 'Case note ready',
    type: NotificationType.LINK,
    read: overrides.read ?? false,
    category: overrides.category ?? NotificationCategory.NOTE_READY,
    subjectType: 'Consultation',
    subjectId: 'consult-1',
    metaData: { data: overrides.data ?? { consultationId: 'consult-1', encounterSeq: 1, patientId: 'MRN-0042' } },
    createdAt: overrides.createdAt ?? new Date('2026-10-26T09:14:03.000Z'),
  });
  if (overrides.id) (entity as unknown as { _id: string })._id = overrides.id;
  if (overrides.encrypted) {
    entity.encryptedMessageContent = Buffer.from('vault:v1:ct');
    entity.encryptedMessageText = Buffer.from('vault:v1:ct');
  } else if (overrides.messageContent !== undefined) {
    entity.messageContent = overrides.messageContent as never;
  }
  return entity;
}

function build(options: { cls?: Record<string, unknown>; secrets?: boolean; member?: boolean } = {}) {
  const cls: Record<string, unknown> = { tenantId: TENANT, user: { id: DOCTOR }, ...(options.cls ?? {}) };
  const clsService = { get: vi.fn((key: string) => cls[key]), set: vi.fn(), run: vi.fn((fn: () => unknown) => fn()) };
  const eventEmitter = { emit: vi.fn() };
  const repository = {
    findInbox: vi.fn(async () => ({ items: [] as NotificationEntity[], nextCursor: null, hasMore: false })),
    countUnread: vi.fn(async () => 2),
    markRead: vi.fn(),
    markAllRead: vi.fn(async () => 0),
    createIfAbsent: vi.fn(async (entity: NotificationEntity) => ({ entity, created: true })),
    encryptFieldsIntoEntity: vi.fn(async () => undefined),
    decryptFieldsFromEntity: vi.fn(async () => ({
      messageText: 'The case note for this consultation is ready to review.',
      messageRichText: null,
      messageContent: { patient: { displayName: 'Jane Roe' } },
    })),
    updateWithVersion: vi.fn(async (_id: string, entity: NotificationEntity) => entity),
  };
  const member = options.member ?? true;
  const membership = {
    ura: { findFirst: vi.fn(async () => (member ? { id: 'ura', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } : null)) },
    ud: { findFirst: vi.fn(async () => (member ? { id: 'ud', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } : null)) },
    user: { findFirst: vi.fn(async () => ({ id: DOCTOR, isServiceAccount: false })) },
  };
  const fanout = {
    publishCreated: vi.fn(async () => undefined),
    publishRead: vi.fn(async () => undefined),
    publishReadAll: vi.fn(async () => undefined),
    subscribeUser: vi.fn(() => 'user-stream'),
    subscribeTenant: vi.fn(() => 'tenant-stream'),
  };
  const secrets = { encrypt: vi.fn(), decrypt: vi.fn(), getPhiTransitKeyName: () => 'hope-phi' };
  const service = new NotificationInboxService(
    repository as never,
    membership.ura as never,
    membership.ud as never,
    membership.user as never,
    fanout as never,
    eventEmitter as never,
    clsService as never,
    options.secrets === false ? undefined : (secrets as never),
  );
  const events = (type: SysEventType) => eventEmitter.emit.mock.calls.filter((c) => c[0] === type).map((c) => c[1] as Record<string, unknown>);
  return { service, repository, fanout, eventEmitter, events, membership };
}

describe('NotificationInboxService.list (AC-1)', () => {
  it('reads ONLY the resolved owner in the working tenant, with the filters', async () => {
    const { service, repository } = build();

    await service.list(
      { caller: jwt },
      { read: false, category: NotificationCategory.NOTE_READY, consultationId: 'consult-1', since: '2026-10-26T00:00:00Z', limit: 20 },
    );

    expect(repository.findInbox).toHaveBeenCalledWith({
      tenantId: TENANT,
      targetUserId: DOCTOR,
      read: false,
      category: NotificationCategory.NOTE_READY,
      consultationId: 'consult-1',
      since: new Date('2026-10-26T00:00:00Z'),
      cursor: null,
      limit: 20,
    });
  });

  it('a service account reads the clinician it names', async () => {
    const { service, repository } = build({ cls: { user: undefined, serviceAccount: { id: 'sa-1' } } });

    await service.list({ caller: serviceAccount, clinicianUserId: 'doctor-2' }, {});

    expect(repository.findInbox).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, targetUserId: 'doctor-2' }));
  });

  it('a human naming a colleague is refused before any read', async () => {
    const { service, repository } = build();

    await expect(service.list({ caller: jwt, clinicianUserId: 'doctor-2' }, {})).rejects.toThrow(BadRequestException);
    expect(repository.findInbox).not.toHaveBeenCalled();
  });

  it('round-trips an opaque keyset cursor, and refuses a malformed one', async () => {
    const { service, repository } = build();
    const last = row({ id: '0199aaaa-0000-7000-8000-000000000001' });
    repository.findInbox.mockResolvedValueOnce({ items: [last], hasMore: true, nextCursor: { createdAt: last.createdAt, id: last.id } } as never);

    const page = await service.list({ caller: jwt }, {});

    expect(page.hasMore).toBe(true);
    expect(decodeCursor(page.nextCursor!)).toEqual({ k: '2026-10-26T09:14:03.000Z', id: last.id });

    await service.list({ caller: jwt }, { cursor: page.nextCursor! });
    expect(repository.findInbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: { createdAt: new Date('2026-10-26T09:14:03.000Z'), id: last.id } }),
    );

    await expect(service.list({ caller: jwt }, { cursor: 'not-a-cursor' })).rejects.toThrow(BadRequestException);
    await expect(service.list({ caller: jwt }, { cursor: encodeCursor({ k: 'not-a-date', id: 'x' }) })).rejects.toThrow(BadRequestException);
  });

  it('maps rows to ids-only items and decrypts the optional patient name', async () => {
    const { service, repository } = build();
    repository.findInbox.mockResolvedValueOnce({ items: [row({ encrypted: true })], hasMore: false, nextCursor: null } as never);

    const page = await service.list({ caller: jwt }, {});

    expect(page.nextCursor).toBeNull();
    expect(page.data[0]).toEqual({
      id: expect.any(String),
      category: NotificationCategory.NOTE_READY,
      type: NotificationType.LINK,
      title: 'Case note ready',
      message: 'The case note for this consultation is ready to review.',
      read: false,
      readAt: null,
      createdAt: '2026-10-26T09:14:03.000Z',
      data: { consultationId: 'consult-1', encounterSeq: 1, patientId: 'MRN-0042' },
      patient: { displayName: 'Jane Roe' },
    });
  });

  it('a row with no name, or whose body will not decrypt, is served without one — never an error', async () => {
    const { service, repository } = build();
    repository.decryptFieldsFromEntity.mockRejectedValueOnce(new Error('vault down'));
    repository.findInbox.mockResolvedValueOnce({
      items: [row({ encrypted: true }), row({ messageContent: null })],
      hasMore: false,
      nextCursor: null,
    } as never);

    const page = await service.list({ caller: jwt }, {});

    expect(page.data).toHaveLength(2);
    expect(page.data[0]).not.toHaveProperty('patient');
    expect(page.data[1]).not.toHaveProperty('patient');
  });

  it('uses the decrypt-on-read plaintext when it is already there (no second Vault call)', async () => {
    const { service, repository } = build();
    repository.findInbox.mockResolvedValueOnce({
      items: [row({ messageContent: { patient: { displayName: 'John Doe' } } })],
      hasMore: false,
      nextCursor: null,
    } as never);

    const page = await service.list({ caller: jwt }, {});

    expect(page.data[0].patient).toEqual({ displayName: 'John Doe' });
    expect(repository.decryptFieldsFromEntity).not.toHaveBeenCalled();
  });

  it('broadcasts ResourceViewed with ids only', async () => {
    const { service, repository, events } = build();
    const item = row({ messageContent: { patient: { displayName: 'Jane Roe' } } });
    repository.findInbox.mockResolvedValueOnce({ items: [item], hasMore: false, nextCursor: null } as never);

    await service.list({ caller: jwt }, {});

    const [viewed] = events(SysEventType.ResourceViewed);
    expect(viewed.data).toEqual({ items: [item.id] });
    expect(JSON.stringify(viewed)).not.toContain('Jane Roe');
  });

  it('a request with no working tenant fails closed (never an unscoped read)', async () => {
    const { service, repository } = build({ cls: { tenantId: undefined } });

    await expect(service.list({ caller: jwt }, {})).rejects.toThrow(NotFoundException);
    expect(repository.findInbox).not.toHaveBeenCalled();
  });
});

describe('NotificationInboxService.unreadCount (AC-2)', () => {
  it('is the owner’s unread count', async () => {
    const { service, repository } = build();

    await expect(service.unreadCount({ caller: jwt })).resolves.toEqual({ unread: 2 });
    expect(repository.countUnread).toHaveBeenCalledWith(TENANT, DOCTOR);
  });
});

describe('NotificationInboxService.markRead (AC-3)', () => {
  it('a foreign-user or foreign-tenant id → 404 (never 403)', async () => {
    const { service, repository, eventEmitter } = build();
    repository.markRead.mockResolvedValueOnce(null);

    await expect(service.markRead({ caller: jwt }, 'someone-elses', true)).rejects.toThrow(NotFoundException);
    expect(repository.markRead).toHaveBeenCalledWith('someone-elses', TENANT, DOCTOR, true);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('a real flip: the row, one ResourceUpdated (no body), one `read` frame', async () => {
    const { service, repository, events, fanout } = build();
    const flipped = row({ read: true, messageContent: { patient: { displayName: 'Jane Roe' } } });
    flipped.readAt = new Date('2026-10-26T10:00:00.000Z');
    repository.markRead.mockResolvedValueOnce({ entity: flipped, changed: true });

    const item = await service.markRead({ caller: jwt }, flipped.id, true);

    expect(item.read).toBe(true);
    expect(item.readAt).toBe('2026-10-26T10:00:00.000Z');
    const updated = events(SysEventType.ResourceUpdated);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toEqual(expect.objectContaining({ resourceId: flipped.id, data: { read: true, readAt: flipped.readAt } }));
    expect(JSON.stringify(updated[0])).not.toContain('Jane Roe');
    expect(fanout.publishRead).toHaveBeenCalledWith(flipped);
  });

  it('idempotent: re-marking a read row is a 200 with no sys-event and no frame', async () => {
    const { service, repository, eventEmitter, fanout } = build();
    repository.markRead.mockResolvedValueOnce({ entity: row({ read: true }), changed: false });

    await expect(service.markRead({ caller: jwt }, 'n-1', true)).resolves.toEqual(expect.objectContaining({ read: true }));
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(fanout.publishRead).not.toHaveBeenCalled();
  });
});

describe('NotificationInboxService.markAllRead (AC-4)', () => {
  it('one scoped update; a ResourceUpdated and a `read_all` frame only when something flipped', async () => {
    const { service, repository, events, fanout } = build();
    repository.markAllRead.mockResolvedValueOnce(3).mockResolvedValueOnce(0);

    await expect(
      service.markAllRead(
        { caller: jwt },
        { before: '2026-10-27T00:00:00Z', category: NotificationCategory.NOTE_FAILED, consultationId: 'consult-1' },
      ),
    ).resolves.toEqual({ updated: 3 });
    expect(repository.markAllRead).toHaveBeenCalledWith({
      tenantId: TENANT,
      targetUserId: DOCTOR,
      before: new Date('2026-10-27T00:00:00Z'),
      category: NotificationCategory.NOTE_FAILED,
      consultationId: 'consult-1',
    });
    expect(events(SysEventType.ResourceUpdated)).toEqual([
      expect.objectContaining({ data: { action: 'read_all', targetUserId: DOCTOR, updated: 3 } }),
    ]);
    expect(fanout.publishReadAll).toHaveBeenCalledWith(TENANT, DOCTOR);

    await expect(service.markAllRead({ caller: jwt }, {})).resolves.toEqual({ updated: 0 });
    expect(events(SysEventType.ResourceUpdated)).toHaveLength(1);
    expect(fanout.publishReadAll).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationInboxService streams (AC-8, OD-3)', () => {
  it('per-user: `me` resolves to the bearer; anyone else is a 404', () => {
    const { service, fanout } = build();

    expect(service.streamForUser(jwt, 'me')).toBe('user-stream');
    expect(fanout.subscribeUser).toHaveBeenCalledWith(TENANT, DOCTOR);
    expect(() => service.streamForUser(jwt, 'doctor-2')).toThrow(NotFoundException);
  });

  it('tenant-wide: a service account only, scoped to its working tenant', () => {
    const { service, fanout } = build({ cls: { user: undefined, serviceAccount: { id: 'sa-1' } } });

    expect(service.streamForTenant(serviceAccount)).toBe('tenant-stream');
    expect(fanout.subscribeTenant).toHaveBeenCalledWith(TENANT);
    expect(() => service.streamForTenant(jwt)).toThrow(NotFoundException);
  });
});

describe('NotificationInboxService.createSystem (producer writes)', () => {
  const input = {
    tenantId: TENANT,
    targetUserId: DOCTOR,
    category: NotificationCategory.NOTE_READY as const,
    dedupeKey: 'note:consult-1:v14:NOTE_READY',
    subject: { type: 'Consultation', id: 'consult-1' },
    data: { consultationId: 'consult-1', encounterSeq: 1, patientId: 'MRN-0042', lifecycleVersion: 14, processingReason: 'NOTE_READY' },
  };

  it('writes the catalogue title and body, the ids-only data, and the dedupe key — encrypted before insert', async () => {
    const { service, repository } = build();

    await expect(service.createSystem({ ...input, patientDisplayName: 'Jane Roe' })).resolves.toEqual({ id: expect.any(String), created: true });

    const written = repository.createIfAbsent.mock.calls[0][0] as NotificationEntity;
    expect(written.title).toBe('Case note ready');
    expect(written.messageText).toBe('The case note for this consultation is ready to review.');
    expect(written.messageContent).toEqual({ patient: { displayName: 'Jane Roe' } });
    expect(written.type).toBe(NotificationType.LINK);
    expect(written.category).toBe(NotificationCategory.NOTE_READY);
    expect(written.dedupeKey).toBe(input.dedupeKey);
    expect(written.subjectType).toBe('Consultation');
    expect(written.subjectId).toBe('consult-1');
    expect(written.metaData).toEqual({ data: input.data });
    expect(written.resourceSubscriptionId).toBeNull();
    expect(written.read).toBe(false);
    expect(repository.encryptFieldsIntoEntity.mock.invocationCallOrder[0]).toBeLessThan(repository.createIfAbsent.mock.invocationCallOrder[0]);
  });

  it('the patient name is in the encrypted body ONLY — never the title, the data, or the sys-event (AC-11)', async () => {
    const { service, repository, eventEmitter } = build();

    await service.createSystem({ ...input, patientDisplayName: 'Jane Roe' });

    const written = repository.createIfAbsent.mock.calls[0][0] as NotificationEntity;
    expect(written.title).not.toContain('Jane Roe');
    expect(JSON.stringify(written.metaData)).not.toContain('Jane Roe');
    const payloads = JSON.stringify(eventEmitter.emit.mock.calls.map((c) => c[1]));
    expect(payloads).not.toContain('Jane Roe');
    expect(payloads).not.toContain('MRN-0042');
    expect(payloads).not.toContain('ready to review');
  });

  it('no name ⇒ no messageContent at all', async () => {
    const { service, repository } = build();

    await service.createSystem(input);

    expect((repository.createIfAbsent.mock.calls[0][0] as NotificationEntity).messageContent ?? null).toBeNull();
  });

  it('one ResourceCreated and one `created` frame on a fresh write', async () => {
    const { service, events, fanout } = build();

    const { id } = await service.createSystem(input);

    const created = events(SysEventType.ResourceCreated);
    expect(created).toHaveLength(1);
    expect(created[0]).toEqual(
      expect.objectContaining({
        resourceId: id,
        data: { category: 'NOTE_READY', type: 'LINK', targetUserId: DOCTOR, subjectType: 'Consultation', subjectId: 'consult-1' },
      }),
    );
    expect(fanout.publishCreated).toHaveBeenCalledTimes(1);
  });

  it('a duplicate dedupe key writes nothing new: no sys-event, no frame', async () => {
    const { service, repository, eventEmitter, fanout } = build();
    const existing = row({ id: 'existing-1' });
    repository.createIfAbsent.mockResolvedValueOnce({ entity: existing, created: false });

    await expect(service.createSystem(input)).resolves.toEqual({ id: 'existing-1', created: false });
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(fanout.publishCreated).not.toHaveBeenCalled();
  });

  it('a target outside the tenant → 404 and nothing written', async () => {
    const { service, repository } = build({ member: false });

    await expect(service.createSystem(input)).rejects.toThrow(NotFoundException);
    expect(repository.createIfAbsent).not.toHaveBeenCalled();
  });

  it('refuses to run outside a CLS context for the same tenant (the sys-event would be mis-stamped)', async () => {
    const { service, repository } = build({ cls: { tenantId: 'tenant-2' } });

    await expect(service.createSystem(input)).rejects.toThrow();
    expect(repository.createIfAbsent).not.toHaveBeenCalled();
  });
});

describe('NotificationInboxService.supersedeNoteFailures (AC-6)', () => {
  it('marks the unread NOTE_FAILED rows of THAT encounter read with metaData.supersededBy', async () => {
    const { service, repository, events, fanout } = build();
    const sameEncounter = row({ id: 'failed-1', category: NotificationCategory.NOTE_FAILED, data: { consultationId: 'consult-1', encounterSeq: 2 } });
    const otherEncounter = row({
      id: 'failed-2',
      category: NotificationCategory.NOTE_FAILED,
      data: { consultationId: 'consult-1', encounterSeq: 1 },
    });
    repository.findInbox.mockResolvedValueOnce({ items: [sameEncounter, otherEncounter], hasMore: false, nextCursor: null } as never);

    await expect(
      service.supersedeNoteFailures({
        tenantId: TENANT,
        targetUserId: DOCTOR,
        consultationId: 'consult-1',
        encounterSeq: 2,
        supersededBy: 'ready-1',
      }),
    ).resolves.toBe(1);

    expect(repository.findInbox).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        targetUserId: DOCTOR,
        read: false,
        category: NotificationCategory.NOTE_FAILED,
        consultationId: 'consult-1',
      }),
    );
    expect(repository.updateWithVersion).toHaveBeenCalledTimes(1);
    const [id, entity] = repository.updateWithVersion.mock.calls[0] as [string, NotificationEntity];
    expect(id).toBe('failed-1');
    expect(entity.read).toBe(true);
    expect(entity.readAt).toBeInstanceOf(Date);
    expect(entity.metaData).toEqual({ data: { consultationId: 'consult-1', encounterSeq: 2 }, supersededBy: 'ready-1' });
    expect(events(SysEventType.ResourceUpdated)).toEqual([
      expect.objectContaining({ resourceId: 'failed-1', data: { read: true, supersededBy: 'ready-1' } }),
    ]);
    expect(fanout.publishRead).toHaveBeenCalledTimes(1);
  });

  it('a row changed meanwhile (version conflict) is skipped, not fatal', async () => {
    const { service, repository } = build();
    repository.findInbox.mockResolvedValueOnce({
      items: [row({ id: 'failed-1', category: NotificationCategory.NOTE_FAILED, data: { encounterSeq: 2 } })],
      hasMore: false,
      nextCursor: null,
    } as never);
    repository.updateWithVersion.mockRejectedValueOnce(new Error('version drifted'));

    await expect(
      service.supersedeNoteFailures({
        tenantId: TENANT,
        targetUserId: DOCTOR,
        consultationId: 'consult-1',
        encounterSeq: 2,
        supersededBy: 'ready-1',
      }),
    ).resolves.toBe(0);
  });
});

describe('NotificationInboxService — no inbox sys-event carries metaData.data / patientId (W1 review, PB-1)', () => {
  it('markRead, markAllRead and the NOTE_FAILED supersede emit ids only', async () => {
    const { service, repository, eventEmitter } = build();
    const flipped = row({ read: true });
    repository.markRead.mockResolvedValueOnce({ entity: flipped, changed: true });
    repository.markAllRead.mockResolvedValueOnce(2);
    repository.findInbox.mockResolvedValueOnce({
      items: [
        row({
          id: 'failed-1',
          category: NotificationCategory.NOTE_FAILED,
          data: { consultationId: 'consult-1', encounterSeq: 2, patientId: 'MRN-0042' },
        }),
      ],
      hasMore: false,
      nextCursor: null,
    } as never);

    await service.markRead({ caller: jwt }, flipped.id, true);
    await service.markAllRead({ caller: jwt }, {});
    await service.supersedeNoteFailures({
      tenantId: TENANT,
      targetUserId: DOCTOR,
      consultationId: 'consult-1',
      encounterSeq: 2,
      supersededBy: 'r-1',
    });

    const payloads = eventEmitter.emit.mock.calls.map((c) => c[1]);
    expect(payloads).toHaveLength(3);
    for (const payload of payloads) {
      expect(JSON.stringify(payload)).not.toContain('MRN-0042');
      expect(JSON.stringify(payload)).not.toContain('metaData');
    }
  });
});
