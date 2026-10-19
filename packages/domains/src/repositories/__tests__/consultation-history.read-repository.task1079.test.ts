/**
 * TASK-1079 lane B1 — the history read side: the item header carries what a synthesized current
 * version needs, version authors resolve to display names in one batched read per table, and the
 * single-version read names the tenant like the version listing does.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryReadRepository } from '../consultation-history.read-repository';
import { ContextItemVersionRepository } from '../generated/core/ContextItemVersionRepository';

const USER_ID = '01900000-0000-7000-8000-000000000001';
const NAMELESS_USER_ID = '01900000-0000-7000-8000-000000000002';
const SVC_ID = '01900000-0000-7000-8000-0000000000aa';

function makeRepository() {
  const db = {
    contextItem: { findFirst: vi.fn(async () => null) },
    user: {
      findMany: vi.fn(async () => [
        { id: USER_ID, username: 'amenon', UserProfile: { firstName: 'Asha', lastName: 'Menon' } },
        { id: NAMELESS_USER_ID, username: 'jdoe', UserProfile: null },
      ]),
    },
    serviceAccount: { findMany: vi.fn(async () => [{ id: SVC_ID, displayName: 'ALaaS bridge' }]) },
  };
  const repository = new ConsultationHistoryReadRepository({ getDatabaseService: () => db } as never);
  return { repository, db };
}

describe('ConsultationHistoryReadRepository — TASK-1079', () => {
  it('findItem selects the columns a synthesized current version is built from (never the body)', async () => {
    const { repository, db } = makeRepository();
    await repository.findItem('t', 'i');
    const call = (db.contextItem.findFirst.mock.calls[0] as unknown as [{ where: Record<string, unknown>; select: Record<string, boolean> }])[0];
    expect(call.where).toMatchObject({ tenantId: 't', id: 'i' });
    expect(call.select).toMatchObject({ source: true, createdBy: true, createdAt: true, mediaId: true, currentVersionNumber: true });
    expect(call.select).not.toHaveProperty('encryptedContent');
  });

  it('resolveActorNames: user full name, then username; service account display name; uuid ids only, one read per table', async () => {
    const { repository, db } = makeRepository();
    const names = await repository.resolveActorNames([USER_ID, USER_ID, NAMELESS_USER_ID, SVC_ID, 'system', '']);
    expect(names.get(USER_ID)).toBe('Asha Menon');
    expect(names.get(NAMELESS_USER_ID)).toBe('jdoe');
    expect(names.get(SVC_ID)).toBe('ALaaS bridge (service account)');
    expect(names.has('system')).toBe(false);
    expect(db.user.findMany).toHaveBeenCalledTimes(1);
    expect(db.serviceAccount.findMany).toHaveBeenCalledTimes(1);
    const userWhere = (db.user.findMany.mock.calls[0] as unknown as [{ where: { id: { in: string[] } } }])[0].where;
    expect(userWhere.id.in).toEqual([USER_ID, NAMELESS_USER_ID, SVC_ID]);
  });

  it('resolveActorNames reads nothing for no resolvable ids', async () => {
    const { repository, db } = makeRepository();
    expect((await repository.resolveActorNames(['system'])).size).toBe(0);
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.serviceAccount.findMany).not.toHaveBeenCalled();
  });
});

describe('ContextItemVersionRepository.getVersion — TASK-1079 tenant scope', () => {
  function makeVersions() {
    const repository = Object.create(ContextItemVersionRepository.prototype) as ContextItemVersionRepository;
    const findFirst = vi.fn(async () => null);
    (repository as unknown as { findFirst: typeof findFirst }).findFirst = findFirst;
    return { repository, findFirst };
  }

  it('names the tenant in the filter when given', async () => {
    const { repository, findFirst } = makeVersions();
    await repository.getVersion('item-1', 2, 'tenant-a');
    expect(findFirst).toHaveBeenCalledWith({ filters: { contextItemId: 'item-1', versionNumber: 2, tenantId: 'tenant-a' } });
  });

  it('keeps its old filter without one', async () => {
    const { repository, findFirst } = makeVersions();
    await repository.getVersion('item-1', 2);
    expect(findFirst).toHaveBeenCalledWith({ filters: { contextItemId: 'item-1', versionNumber: 2 } });
  });
});
