/**
 * TASK-1103 T6 — version reads are BOUND to their consultation (F-3), and carry `externalSync[]`.
 *
 * Before: `getVersionHistory(contextItemId)` / `getVersion` / `diffVersions` read ANY item of the
 * tenant, so a clinician with access to consultation A could read the note versions of B by
 * putting B's item id under A's URL. Now every read names the consultation and an item of another
 * consultation (or tenant) is a 404 — before any version row is read.
 *
 * Also `noteSyncForConsultations` (list `noteSync`): one read for the page's notes, one for their tags.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { ContextItemVersionEntity, ResourceStatusType, ResourceType } from '@arcaai/domains';
import { DataNotFoundException } from '@arcaai/exceptions';
import { ContextService } from '../context.service';

const TENANT = 'tenant-1';
const A = 'consultation-A';
const B = 'consultation-B';

const version = (n: number, id = `v-${n}`) =>
  new ContextItemVersionEntity({
    id,
    tenantId: TENANT,
    contextItemId: 'item-A',
    versionNumber: n,
    changeReason: 'user_edit',
    changedBy: 'doctor-1',
    changeSource: 'manual',
    createdAt: new Date('2026-10-26T09:00:00Z'),
    updatedAt: new Date('2026-10-26T09:00:00Z'),
    createdBy: 'doctor-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
  } as any);

const syncTag = (versionId: string, target: string, status: string) => ({
  id: `t-${versionId}-${target}`,
  tenantId: TENANT,
  resourceTypeName: ResourceType.ContextItemVersion,
  resourceId: versionId,
  tagKey: `external-sync:${target}`,
  tagValue: status,
  metaData: { syncedAt: '2026-10-26T09:12:00.000Z', externalRef: target === 'behive' ? 'CN-1' : null },
  version: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe('ContextService version reads bound to their consultation (TASK-1103 F-3)', () => {
  let contextItemRepository: any;
  let contextItemVersionRepository: any;
  let consultationRepository: any;
  let tagRepository: any;
  const emit = vi.fn();
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'doctor-1' } : null)), set: vi.fn() };

  const build = (withTags = true) =>
    new ContextService(
      contextItemRepository,
      contextItemVersionRepository,
      {} as any,
      {} as any,
      {} as any,
      consultationRepository,
      { emit } as any,
      cls as any,
      undefined, // secretsService
      undefined, // mediaRepository
      undefined, // blobStorage
      undefined, // usageLedgerService
      undefined, // unitOfWorkService
      undefined, // contextSchemaService
      undefined, // lifecycleGate
      undefined, // transcriptRecord
      withTags ? tagRepository : undefined,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    contextItemRepository = {
      // item-A belongs to consultation A; item-other-tenant to another tenant.
      findById: vi.fn(async (id: string) => {
        if (id === 'item-A') return { id, tenantId: TENANT, consultationId: A };
        if (id === 'item-other-tenant') return { id, tenantId: 'tenant-2', consultationId: A };
        throw new DataNotFoundException('contextItem', id);
      }),
    };
    contextItemVersionRepository = {
      getVersionHistory: vi.fn(async () => [version(2), version(1)]),
      getVersion: vi.fn(async (_item: string, n: number) => (n <= 2 ? version(n) : null)),
    };
    consultationRepository = { findLatestNoteVersionRefs: vi.fn() };
    tagRepository = {
      findByResourceIds: vi.fn(async ({ resourceIds }: any) =>
        resourceIds.includes('v-2') ? [syncTag('v-2', 'epic', 'FAILED'), syncTag('v-2', 'behive', 'COMMITTED')] : [],
      ),
    };
  });

  describe.each([
    ['getVersionHistory', (s: ContextService, item: string, c: string) => s.getVersionHistory(item, c)],
    ['getVersion', (s: ContextService, item: string, c: string) => s.getVersion(item, 2, c)],
    ['diffVersions', (s: ContextService, item: string, c: string) => s.diffVersions(item, 1, 2, c)],
  ])('%s', (_name, read) => {
    it('404 for an item of ANOTHER consultation in the same tenant — no version row read', async () => {
      await expect(read(build(), 'item-A', B)).rejects.toBeInstanceOf(NotFoundException);
      expect(contextItemVersionRepository.getVersionHistory).not.toHaveBeenCalled();
      expect(contextItemVersionRepository.getVersion).not.toHaveBeenCalled();
    });

    it('404 for an item of another tenant, and for an unknown item', async () => {
      await expect(read(build(), 'item-other-tenant', A)).rejects.toBeInstanceOf(NotFoundException);
      await expect(read(build(), 'item-missing', A)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('reads the item of THIS consultation', async () => {
      await expect(read(build(), 'item-A', A)).resolves.toBeTruthy();
    });
  });

  // W2 review fix — the summary-tag routes bind their item to `:id` through the same check.
  describe('assertContextItemOfConsultation', () => {
    it('resolves for an item of THIS consultation', async () => {
      await expect(build().assertContextItemOfConsultation('item-A', A)).resolves.toBeUndefined();
    });

    it('404 for an item of another consultation, another tenant, or an unknown item', async () => {
      await expect(build().assertContextItemOfConsultation('item-A', B)).rejects.toBeInstanceOf(NotFoundException);
      await expect(build().assertContextItemOfConsultation('item-other-tenant', A)).rejects.toBeInstanceOf(NotFoundException);
      await expect(build().assertContextItemOfConsultation('item-missing', A)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('versions carry externalSync[] (ordered by target; empty when never synced), from ONE tag read', async () => {
    const versions = await build().getVersionHistory('item-A', A);
    expect(versions.map((v) => v.versionNumber)).toEqual([2, 1]);
    expect(versions[0].externalSync).toEqual([
      { target: 'behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: 'CN-1' },
      { target: 'epic', status: 'FAILED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: null },
    ]);
    expect(versions[1].externalSync).toEqual([]);
    expect(tagRepository.findByResourceIds).toHaveBeenCalledTimes(1);
    expect(tagRepository.findByResourceIds).toHaveBeenCalledWith({
      tenantId: TENANT,
      resourceTypeName: ResourceType.ContextItemVersion,
      resourceIds: ['v-2', 'v-1'],
      tagKeyPrefix: 'external-sync:',
    });
  });

  it('getVersion and diffVersions carry externalSync too', async () => {
    expect((await build().getVersion('item-A', 2, A))?.externalSync).toHaveLength(2);
    const diff = await build().diffVersions('item-A', 1, 2, A);
    expect(diff.from.externalSync).toEqual([]);
    expect(diff.to.externalSync).toHaveLength(2);
  });

  it('getVersion of a missing version number still answers null (unchanged)', async () => {
    expect(await build().getVersion('item-A', 9, A)).toBeNull();
  });

  it('no tag repository wired: externalSync is [] rather than an error', async () => {
    const versions = await build(false).getVersionHistory('item-A', A);
    expect(versions[0].externalSync).toEqual([]);
  });

  describe('noteSyncForConsultations', () => {
    it('one note read + one tag read for the whole page; targets of the NEWEST version only', async () => {
      consultationRepository.findLatestNoteVersionRefs.mockResolvedValue(
        new Map([
          ['c-1', { contextItemId: 'note-1', versionId: 'v-2', versionNumber: 2 }],
          ['c-2', { contextItemId: 'note-2', versionId: 'v-9', versionNumber: 5 }],
        ]),
      );
      const bySync = await build().noteSyncForConsultations(['c-1', 'c-2', 'c-3']);

      expect(consultationRepository.findLatestNoteVersionRefs).toHaveBeenCalledWith(TENANT, ['c-1', 'c-2', 'c-3']);
      expect(tagRepository.findByResourceIds).toHaveBeenCalledTimes(1);
      expect(bySync.get('c-1')).toEqual({
        contextItemId: 'note-1',
        versionNumber: 2,
        targets: [
          { target: 'behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: 'CN-1' },
          { target: 'epic', status: 'FAILED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: null },
        ],
      });
      // A note whose newest version was never synced (e.g. edited after the last sync).
      expect(bySync.get('c-2')).toEqual({ contextItemId: 'note-2', versionNumber: 5, targets: [] });
      // No note at all: absent (the list then answers noteSync: null).
      expect(bySync.has('c-3')).toBe(false);
    });

    it('an empty page reads nothing', async () => {
      expect((await build().noteSyncForConsultations([])).size).toBe(0);
      expect(consultationRepository.findLatestNoteVersionRefs).not.toHaveBeenCalled();
    });
  });
});
