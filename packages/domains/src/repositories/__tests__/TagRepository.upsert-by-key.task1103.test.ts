/**
 * TASK-1103 (OD-5) — keyed Tag reads/writes: the EMR-sync status lives in ONE Tag row per
 * (tenant, resourceTypeName, resourceId, tagKey), the `Tag_tenantId_resource_key_unique` key.
 * The Prisma delegate is mocked; the assertions are on what reaches it.
 */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { TagRepository } from '../generated/core/TagRepository';
import { ResourceStatusType } from '../../enums';

const T = 'tenant-1';
const row = (o: Record<string, unknown> = {}) => ({
  id: 'tag-1',
  tenantId: T,
  resourceTypeName: 'ContextItemVersion',
  resourceId: 'v1',
  tagKey: 'external-sync:behive',
  tagValue: 'COMMITTED',
  metaData: { syncedAt: '2026-10-26T09:12:00.000Z' },
  version: 1,
  resourceStatus: 'ENABLED',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...o,
});

function make(delegate: Record<string, unknown>) {
  const uow = { getDatabaseService: () => ({ tag: delegate }) };
  return new TagRepository(uow as never);
}

const key = { tenantId: T, resourceTypeName: 'ContextItemVersion', resourceId: 'v1', tagKey: 'external-sync:behive' };

describe('TagRepository.upsertByKey', () => {
  it('upserts on the unique key, creating when absent', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const upsert = vi.fn().mockResolvedValue(row());
    const result = await make({ findFirst, upsert }).upsertByKey(key, { tagValue: 'COMMITTED', metaData: { a: 1 }, actorUserId: 'u1' });

    expect(result.created).toBe(true);
    expect(result.tag.tagValue).toBe('COMMITTED');
    // metaData is NOT on TagEntity; the record carries it.
    expect(result.record.metaData).toEqual({ syncedAt: '2026-10-26T09:12:00.000Z' });
    const arg = upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ Tag_tenantId_resource_key_unique: key });
    expect(arg.create).toMatchObject({ ...key, tagValue: 'COMMITTED', metaData: { a: 1 }, createdBy: 'u1' });
    expect(arg.update).toMatchObject({ tagValue: 'COMMITTED', metaData: { a: 1 }, updatedBy: 'u1', resourceStatus: ResourceStatusType.ENABLED });
    expect(arg.update.version).toEqual({ increment: 1 });
  });

  it('reports an update when the key already existed (even soft-deleted, which it re-enables)', async () => {
    const findFirst = vi.fn().mockResolvedValue(row({ resourceStatus: 'DELETED' }));
    const upsert = vi.fn().mockResolvedValue(row({ tagValue: 'FAILED' }));
    const result = await make({ findFirst, upsert }).upsertByKey(key, { tagValue: 'FAILED', metaData: {} });

    expect(result.created).toBe(false);
    expect(result.previous?.tagValue).toBe('COMMITTED');
    // The pre-read is by the key ALONE (no resourceStatus filter), so a soft-deleted row is seen.
    expect(findFirst.mock.calls[0][0].where).toEqual(key);
  });
});

describe('TagRepository.findByResourceIds', () => {
  it('reads every enabled tag of the given resources under a key prefix, in one query', async () => {
    const findMany = vi.fn().mockResolvedValue([row(), row({ id: 'tag-2', resourceId: 'v2' })]);
    const tags = await make({ findMany }).findByResourceIds({
      tenantId: T,
      resourceTypeName: 'ContextItemVersion',
      resourceIds: ['v1', 'v2'],
      tagKeyPrefix: 'external-sync:',
    });

    expect(tags).toHaveLength(2);
    expect(tags[1]).toMatchObject({
      id: 'tag-2',
      resourceId: 'v2',
      tagKey: 'external-sync:behive',
      metaData: { syncedAt: '2026-10-26T09:12:00.000Z' },
    });
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toEqual({
      tenantId: T,
      resourceTypeName: 'ContextItemVersion',
      resourceId: { in: ['v1', 'v2'] },
      tagKey: { startsWith: 'external-sync:' },
      resourceStatus: ResourceStatusType.ENABLED,
    });
  });

  it('no ids: no query', async () => {
    const findMany = vi.fn();
    expect(await make({ findMany }).findByResourceIds({ tenantId: T, resourceTypeName: 'X', resourceIds: [] })).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
