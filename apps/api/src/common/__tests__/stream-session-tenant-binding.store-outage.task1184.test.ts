/**
 * TASK-1184 W8 E6 — the owner-binding reads distinguish "read, and absent" (null) from "the store
 * could not answer" (`CacheStoreUnavailableError`). They read through the cache's STRICT get; the
 * fail-soft `get()` turned an outage into a null, which every caller then answered as a 404.
 */
import { describe, expect, it, vi } from 'vitest';
import { CacheStoreUnavailableError, isCacheStoreUnavailableError } from '@arcaai/applications';
import {
  STREAM_SESSION_FINALIZED_KEY_PREFIX,
  STREAM_SESSION_TENANT_KEY_PREFIX,
  StreamSessionTenantBindingService,
} from '../stream-session-tenant-binding.service';

function cacheWith(getStrict: ReturnType<typeof vi.fn>) {
  return {
    // The fail-soft read must NOT be what the owner lookups use.
    get: vi.fn(async () => null),
    getStrict,
    setex: vi.fn(),
    del: vi.fn(),
  };
}

describe('StreamSessionTenantBindingService — store outage (TASK-1184 W8 E6)', () => {
  it('lookupBinding reads strictly and returns the record', async () => {
    const getStrict = vi.fn(async () => JSON.stringify({ tenantId: 'T', userId: 'U' }));
    const cache = cacheWith(getStrict);
    const svc = new StreamSessionTenantBindingService(cache as never);
    await expect(svc.lookupBinding('s1')).resolves.toEqual({ tenantId: 'T', userId: 'U' });
    expect(getStrict).toHaveBeenCalledWith(`${STREAM_SESSION_TENANT_KEY_PREFIX}s1`);
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('lookupBinding returns null for a key read and absent', async () => {
    const svc = new StreamSessionTenantBindingService(cacheWith(vi.fn(async () => null)) as never);
    await expect(svc.lookupBinding('s1')).resolves.toBeNull();
  });

  it.each([
    ['disconnected', new CacheStoreUnavailableError('not_connected')],
    ['LOADING / failed command', new CacheStoreUnavailableError('command_failed')],
  ])('lookupBinding surfaces a %s store as CacheStoreUnavailableError, not null', async (_label, error) => {
    const svc = new StreamSessionTenantBindingService(cacheWith(vi.fn().mockRejectedValue(error)) as never);
    const thrown = await svc.lookupBinding('s1').catch((e: unknown) => e);
    expect(isCacheStoreUnavailableError(thrown)).toBe(true);
  });

  it('lookupFinalized reads strictly and surfaces an outage the same way', async () => {
    const getStrict = vi.fn().mockRejectedValue(new CacheStoreUnavailableError('not_connected'));
    const svc = new StreamSessionTenantBindingService(cacheWith(getStrict) as never);
    await expect(svc.lookupFinalized('s1')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
    expect(getStrict).toHaveBeenCalledWith(`${STREAM_SESSION_FINALIZED_KEY_PREFIX}s1`);
  });

  it('listGroupMembers surfaces an outage and does NOT prune members it could not read', async () => {
    const cache = {
      ...cacheWith(vi.fn().mockRejectedValue(new CacheStoreUnavailableError('command_failed'))),
      smembers: vi.fn(async () => ['s1', 's2']),
      srem: vi.fn(async () => 1),
    };
    const svc = new StreamSessionTenantBindingService(cache as never);
    await expect(svc.listGroupMembers('T', 'g')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
    expect(cache.srem).not.toHaveBeenCalled();
  });

  it('an empty sessionId is still a plain null, with no read at all', async () => {
    const getStrict = vi.fn();
    const svc = new StreamSessionTenantBindingService(cacheWith(getStrict) as never);
    await expect(svc.lookupBinding('  ')).resolves.toBeNull();
    await expect(svc.lookupFinalized('')).resolves.toBeNull();
    expect(getStrict).not.toHaveBeenCalled();
  });
});
