/**
 * TASK-1103 T7 (AC-6, OD-5 a) — recording a note version's EMR-sync status.
 *
 *  - one status per (version, target): an idempotent upsert on the Tag unique key
 *  - the version must be of an item that belongs to THIS consultation and tenant, else 404
 *  - the write goes through TagService (which broadcasts the sys-event)
 *  - the credential that wrote it is recorded as the actor
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ContextItemType, ResourceType } from '@arcaai/domains';
import { ExternalSyncService } from '../external-sync.service';
import type { SetExternalSyncRequest } from '../dto';

const TENANT = 'tenant-1';
const CONSULTATION = 'c-1';
const ITEM = 'item-1';

const body = (o: Partial<SetExternalSyncRequest> = {}): SetExternalSyncRequest => ({
  target: 'behive',
  status: 'COMMITTED',
  syncedAt: '2026-10-26T09:12:00Z',
  externalRef: 'CN-778812',
  ...o,
});

describe('ExternalSyncService.setExternalSync', () => {
  let contextItemRepository: any;
  let contextItemVersionRepository: any;
  let tagService: any;
  let stored: Map<string, { tagValue: string; metaData: Record<string, unknown> }>;
  const emit = vi.fn();
  let clsUser: { id: string } | undefined;
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? clsUser : undefined)), set: vi.fn() };

  const service = () => new ExternalSyncService(contextItemRepository, contextItemVersionRepository, tagService, { emit } as any, cls as any);

  beforeEach(() => {
    vi.clearAllMocks();
    clsUser = { id: 'doctor-1' };
    stored = new Map();
    contextItemRepository = {
      findByIdOrNull: vi.fn(async (id: string) =>
        id === ITEM ? { id: ITEM, tenantId: TENANT, consultationId: CONSULTATION, type: ContextItemType.MODIFIED_SUMMARY } : null,
      ),
    };
    contextItemVersionRepository = {
      getVersion: vi.fn(async (itemId: string, n: number, tenantId: string) =>
        itemId === ITEM && n === 3 && tenantId === TENANT ? { id: 'v-3', contextItemId: ITEM, versionNumber: 3 } : null,
      ),
    };
    // A TagService double with the real upsert semantics: one row per key.
    tagService = {
      upsertByKey: vi.fn(async (key: any, values: any) => {
        const id = `${key.resourceTypeName}/${key.resourceId}/${key.tagKey}`;
        const created = !stored.has(id);
        stored.set(id, { tagValue: values.tagValue, metaData: values.metaData });
        return { tag: { id }, record: { id, ...key, ...values, version: 1, createdAt: new Date(), updatedAt: new Date() }, created };
      }),
    };
  });

  it('records the status on the version as a Tag (ContextItemVersion / version id / external-sync:<target>) and answers it', async () => {
    const answer = await service().setExternalSync(CONSULTATION, ITEM, 3, body());

    expect(answer).toEqual({
      target: 'behive',
      status: 'COMMITTED',
      syncedAt: '2026-10-26T09:12:00.000Z',
      externalRef: 'CN-778812',
      versionNumber: 3,
    });
    const [key, values] = tagService.upsertByKey.mock.calls[0];
    expect(key).toEqual({ tenantId: TENANT, resourceTypeName: ResourceType.ContextItemVersion, resourceId: 'v-3', tagKey: 'external-sync:behive' });
    expect(values.tagValue).toBe('COMMITTED');
    expect(values.metaData).toMatchObject({
      syncedAt: '2026-10-26T09:12:00.000Z',
      externalRef: 'CN-778812',
      consultationId: CONSULTATION,
      contextItemId: ITEM,
      versionNumber: 3,
    });
  });

  it('is idempotent per (version, target): a second write replaces the status, never adds a row', async () => {
    await service().setExternalSync(CONSULTATION, ITEM, 3, body({ status: 'FAILED' }));
    await service().setExternalSync(CONSULTATION, ITEM, 3, body({ status: 'COMMITTED' }));
    await service().setExternalSync(CONSULTATION, ITEM, 3, body({ status: 'COMMITTED' }));
    expect(stored.size).toBe(1);
    expect([...stored.values()][0].tagValue).toBe('COMMITTED');

    await service().setExternalSync(CONSULTATION, ITEM, 3, body({ target: 'epic-prod', status: 'ISOLATED' }));
    expect(stored.size).toBe(2);
  });

  it('writes go through TagService (the sys-event broadcaster), never a repository', async () => {
    await service().setExternalSync(CONSULTATION, ITEM, 3, body());
    expect(tagService.upsertByKey).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'an item of ANOTHER consultation',
      () =>
        (contextItemRepository.findByIdOrNull = vi.fn(async () => ({
          id: ITEM,
          tenantId: TENANT,
          consultationId: 'c-OTHER',
          type: ContextItemType.MODIFIED_SUMMARY,
        }))),
    ],
    [
      'an item of another tenant',
      () =>
        (contextItemRepository.findByIdOrNull = vi.fn(async () => ({
          id: ITEM,
          tenantId: 'tenant-2',
          consultationId: CONSULTATION,
          type: ContextItemType.MODIFIED_SUMMARY,
        }))),
    ],
    ['an unknown item', () => (contextItemRepository.findByIdOrNull = vi.fn(async () => null))],
    [
      'an item that is not a note (a transcript)',
      () =>
        (contextItemRepository.findByIdOrNull = vi.fn(async () => ({
          id: ITEM,
          tenantId: TENANT,
          consultationId: CONSULTATION,
          type: ContextItemType.TRANSCRIPT,
        }))),
    ],
  ])('404 for %s — and nothing is written', async (_name, arrange) => {
    arrange();
    await expect(service().setExternalSync(CONSULTATION, ITEM, 3, body())).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.upsertByKey).not.toHaveBeenCalled();
  });

  it('404 for a version number the item does not have', async () => {
    await expect(service().setExternalSync(CONSULTATION, ITEM, 9, body())).rejects.toBeInstanceOf(NotFoundException);
    expect(tagService.upsertByKey).not.toHaveBeenCalled();
  });

  it('400 for a version number that is not a positive integer', async () => {
    await expect(service().setExternalSync(CONSULTATION, ITEM, Number('abc'), body())).rejects.toBeInstanceOf(BadRequestException);
    await expect(service().setExternalSync(CONSULTATION, ITEM, 0, body())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records the MACHINE credential as the actor (never as a clinician)', async () => {
    clsUser = undefined;
    await service().setExternalSync(CONSULTATION, ITEM, 3, body(), { caller: { credentialClass: 'service-account', principalId: 'sa-1' } });
    expect(tagService.upsertByKey.mock.calls[0][1].metaData.actor).toEqual({ credentialClass: 'service-account', principalId: 'sa-1' });
  });

  it('an API key is recorded with the human it is bound to', async () => {
    await service().setExternalSync(CONSULTATION, ITEM, 3, body(), {
      caller: { credentialClass: 'api-key', principalId: 'key-1', boundUserId: 'doctor-1' },
    });
    expect(tagService.upsertByKey.mock.calls[0][1].metaData.actor).toEqual({
      credentialClass: 'api-key',
      principalId: 'key-1',
      boundUserId: 'doctor-1',
    });
  });

  it('no caller: the authenticated human is the actor', async () => {
    await service().setExternalSync(CONSULTATION, ITEM, 3, body({ externalRef: undefined }));
    const meta = tagService.upsertByKey.mock.calls[0][1].metaData;
    expect(meta.actor).toEqual({ credentialClass: 'jwt', principalId: 'doctor-1' });
    expect(meta.externalRef).toBeNull();
  });
});
