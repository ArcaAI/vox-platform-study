/**
 * TASK-1100 — the binding stores a session's capture-group membership and can list a group's
 * active members, tenant-scoped. L4 (gateway) and L7a (lifecycle) call `listGroupMembers`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StreamSessionTenantBindingService } from '../stream-session-tenant-binding.service';

const GROUP = '0193a0b1-0000-7000-8000-00000000a0a0';

const cacheMock = () => {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    // TASK-1184 W8 E6 — the owner reads go through the strict get.
    getStrict: vi.fn(async (k: string) => store.get(k) ?? null),
    setex: vi.fn(async (k: string, _t: number, v: string) => void store.set(k, v)),
    del: vi.fn(async (k: string) => void store.delete(k)),
    sadd: vi.fn(async (k: string, m: string) => {
      const s = sets.get(k) ?? new Set();
      sets.set(k, s.add(m));
      return 1;
    }),
    srem: vi.fn(async (k: string, m: string) => (sets.get(k)?.delete(m) ? 1 : 0)),
    smembers: vi.fn(async (k: string) => [...(sets.get(k) ?? [])]),
    expire: vi.fn(async () => true),
  };
};

describe('StreamSessionTenantBindingService — capture groups (TASK-1100)', () => {
  let cache: ReturnType<typeof cacheMock>;
  let svc: StreamSessionTenantBindingService;

  beforeEach(() => {
    cache = cacheMock();
    svc = new StreamSessionTenantBindingService(cache as never);
  });

  it('stores captureGroupId/micId/speakerRole/consultationId with the binding and reads them back', async () => {
    await svc.bind('s1', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'usb-left', speakerRole: 'CLINICIAN', consultationId: 'c1' });

    await expect(svc.lookupBinding('s1')).resolves.toEqual({
      tenantId: 'T',
      userId: 'U',
      captureGroupId: GROUP,
      micId: 'usb-left',
      speakerRole: 'CLINICIAN',
      consultationId: 'c1',
    });
  });

  it('an ungrouped binding is byte-identical to today', async () => {
    await svc.bind('s1', 'T', 'U', 600);

    expect(cache.setex).toHaveBeenCalledWith('stream-session-tenant:s1', 600, JSON.stringify({ tenantId: 'T', userId: 'U' }));
    await expect(svc.lookupBinding('s1')).resolves.toEqual({ tenantId: 'T', userId: 'U' });
    expect(cache.sadd).not.toHaveBeenCalled();
  });

  it('lists the active members of a group, tenant-scoped', async () => {
    await svc.bind('s1', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'a', speakerRole: 'CLINICIAN', consultationId: 'c1' });
    await svc.bind('s2', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'b', consultationId: 'c1' });
    // Same group id presented by ANOTHER tenant is a different group entirely.
    await svc.bind('x1', 'OTHER', 'V', 600, { captureGroupId: GROUP, micId: 'a', consultationId: 'c9' });

    const mine = await svc.listGroupMembers('T', GROUP);
    expect(mine.map((m) => m.sessionId).sort()).toEqual(['s1', 's2']);
    expect(mine.find((m) => m.sessionId === 's1')).toMatchObject({ micId: 'a', speakerRole: 'CLINICIAN', userId: 'U', consultationId: 'c1' });
    expect((await svc.listGroupMembers('OTHER', GROUP)).map((m) => m.sessionId)).toEqual(['x1']);
  });

  it('drops a cleared session from the group, and prunes members whose binding expired', async () => {
    await svc.bind('s1', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'a', consultationId: 'c1' });
    await svc.bind('s2', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'b', consultationId: 'c1' });
    await svc.bind('s3', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'c', consultationId: 'c1' });

    await svc.clear('s1');
    await cache.del('stream-session-tenant:s3'); // TTL expiry

    expect((await svc.listGroupMembers('T', GROUP)).map((m) => m.sessionId)).toEqual(['s2']);
    expect(cache.srem).toHaveBeenCalledWith(expect.stringContaining(GROUP), 's3');
  });

  // Review A (finding 5) — the member index must not outlive its members by forever.
  it('gives the group index the binding TTL, refreshed by every member that joins', async () => {
    await svc.bind('s1', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'a', consultationId: 'c1' });
    await svc.bind('s2', 'T', 'U', 900, { captureGroupId: GROUP, micId: 'b', consultationId: 'c1' });

    expect(cache.expire.mock.calls).toEqual([
      [`stream-session-group:T:${GROUP}`, 600],
      [`stream-session-group:T:${GROUP}`, 900],
    ]);
  });

  it('an ungrouped bind sets no group TTL', async () => {
    await svc.bind('s1', 'T', 'U', 600);

    expect(cache.expire).not.toHaveBeenCalled();
  });

  it("reads every member's binding in ONE round trip, not one per member", async () => {
    await svc.bind('s1', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'a', consultationId: 'c1' });
    await svc.bind('s2', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'b', consultationId: 'c1' });
    await svc.bind('s3', 'T', 'U', 600, { captureGroupId: GROUP, micId: 'c', consultationId: 'c1' });
    const read = cache.getStrict.getMockImplementation()!;
    const pending: Array<() => void> = [];
    cache.getStrict.mockImplementation((k: string) => new Promise((resolve) => pending.push(() => resolve(read(k)))));

    const listing = svc.listGroupMembers('T', GROUP);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // All three reads are in flight before any of them has answered.
    expect(pending).toHaveLength(3);
    pending.forEach((answer) => answer());

    expect((await listing).map((m) => m.sessionId).sort()).toEqual(['s1', 's2', 's3']);
  });

  it('lists nothing for a blank group id', async () => {
    await expect(svc.listGroupMembers('T', '')).resolves.toEqual([]);
  });

  it('stores the declaration on the session meta record the gateway reads at handshake', async () => {
    await svc.bindSessionMeta('s1', { sampleRate: 16000, captureGroupId: GROUP, micId: 'a', speakerRole: 'PATIENT' });

    await expect(svc.lookupSessionMeta('s1')).resolves.toMatchObject({ captureGroupId: GROUP, micId: 'a', speakerRole: 'PATIENT' });
  });

  it('ignores a malformed speakerRole on the meta record rather than failing the handshake', async () => {
    await cache.setex('stream-session-meta:s1', 60, JSON.stringify({ sampleRate: 16000, speakerRole: 'WIZARD', micId: 7 }));

    const meta = await svc.lookupSessionMeta('s1');
    expect(meta).toEqual({ sampleRate: 16000 });
  });
});
