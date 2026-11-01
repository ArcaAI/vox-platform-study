/**
 * TASK-1100 follow-up — the gateway marks a session that forwarded audio, so a stop can tell a member
 * that finalized with NO audio (it will never send a final transcript) from one whose final is on its
 * way. The marker outlives the binding: `clear` at teardown must not drop it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STREAM_SESSION_AUDIO_KEY_PREFIX } from '@arcaai/applications';

import { STREAM_SESSION_TENANT_DEFAULT_TTL_SECONDS, StreamSessionTenantBindingService } from '../stream-session-tenant-binding.service';

const cacheMock = () => {
  const store = new Map<string, string>();
  return {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    setex: vi.fn(async (k: string, _t: number, v: string) => void store.set(k, v)),
    del: vi.fn(async (k: string) => void store.delete(k)),
    srem: vi.fn(async () => 0),
  };
};

describe('StreamSessionTenantBindingService.markAudioForwarded', () => {
  let cache: ReturnType<typeof cacheMock>;
  let svc: StreamSessionTenantBindingService;

  beforeEach(() => {
    cache = cacheMock();
    svc = new StreamSessionTenantBindingService(cache as never);
  });

  it('writes the audio marker with the session TTL', async () => {
    await svc.markAudioForwarded('s1');
    expect(cache.setex).toHaveBeenCalledWith(`${STREAM_SESSION_AUDIO_KEY_PREFIX}s1`, STREAM_SESSION_TENANT_DEFAULT_TTL_SECONDS, '1');
  });

  it('ignores an empty session id', async () => {
    await svc.markAudioForwarded('  ');
    expect(cache.setex).not.toHaveBeenCalled();
  });

  it('survives the teardown clear', async () => {
    await svc.bind('s1', 'T', 'U', 600);
    await svc.markAudioForwarded('s1');
    await svc.clear('s1');
    expect(cache.store.get(`${STREAM_SESSION_AUDIO_KEY_PREFIX}s1`)).toBe('1');
  });
});
