/**
 * TASK-1103 (OD-5) — `TagService.upsertByKey`: one tag per (resource, key), and a sys-event on
 * every write — `ResourceCreated` the first time, `ResourceUpdated` (with the previous value) after.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SysEventType } from '@arcaai/domains';
import { TagService } from '../tag.service';

const KEY = { tenantId: 'tenant-1', resourceTypeName: 'ContextItemVersion', resourceId: 'v1', tagKey: 'external-sync:behive' };
const record = (o: Record<string, unknown> = {}) => ({
  id: 'tag-1',
  ...KEY,
  tagValue: 'COMMITTED',
  metaData: { syncedAt: '2026-10-26T09:12:00.000Z' },
  version: 1,
  createdAt: new Date('2026-10-26T09:12:00Z'),
  updatedAt: new Date('2026-10-26T09:12:00Z'),
  ...o,
});

describe('TagService.upsertByKey', () => {
  const emit = vi.fn();
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-1' : k === 'user' ? { id: 'user-1' } : undefined)), set: vi.fn() };
  let repo: { upsertByKey: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    repo = { upsertByKey: vi.fn() };
  });

  const service = () => new TagService(repo as never, { emit } as never, cls as never);

  it('first write: creates and broadcasts ResourceCreated', async () => {
    repo.upsertByKey.mockResolvedValue({ tag: { id: 'tag-1' }, record: record(), created: true, previous: null });
    const result = await service().upsertByKey(KEY, { tagValue: 'COMMITTED', metaData: { a: 1 } });

    expect(result.record.tagValue).toBe('COMMITTED');
    expect(repo.upsertByKey).toHaveBeenCalledWith(KEY, { tagValue: 'COMMITTED', metaData: { a: 1 }, actorUserId: 'user-1' });
    expect(emit).toHaveBeenCalledWith(SysEventType.ResourceCreated, expect.objectContaining({ resourceId: 'tag-1' }));
  });

  it('a later write: broadcasts ResourceUpdated carrying the previous value', async () => {
    repo.upsertByKey.mockResolvedValue({ tag: { id: 'tag-1' }, record: record({ tagValue: 'FAILED' }), created: false, previous: record() });
    await service().upsertByKey(KEY, { tagValue: 'FAILED', metaData: {} });

    const [type, payload] = emit.mock.calls.find(([t]) => t === SysEventType.ResourceUpdated)!;
    expect(type).toBe(SysEventType.ResourceUpdated);
    expect(payload).toMatchObject({ resourceId: 'tag-1', data: { tagValue: 'FAILED' }, previousData: { tagValue: 'COMMITTED' } });
  });

  it('a machine caller (no CLS user) writes with no actor user id', async () => {
    cls.get.mockImplementation((k: string) => (k === 'tenantId' ? 'tenant-1' : undefined));
    repo.upsertByKey.mockResolvedValue({ tag: { id: 'tag-1' }, record: record(), created: true, previous: null });
    await service().upsertByKey(KEY, { tagValue: 'COMMITTED' });
    expect(repo.upsertByKey.mock.calls[0][1]).toEqual({ tagValue: 'COMMITTED', actorUserId: null });
  });
});
