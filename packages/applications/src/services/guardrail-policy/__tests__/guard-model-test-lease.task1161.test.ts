/**
 * TASK-1161 — the test lease over model residency (AC-5, AC-6, AC-7, AC-8), on a fake clock.
 *
 * Redis, residency and routing are doubles. What is pinned: a load is only ever the un-forced one, a load that does
 * not fit is refused and evicts nothing, a test-loaded model is unloaded after 60 idle seconds even by a process that
 * did not load it, it yields to a real load, and a model the test does not own is never unloaded.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ConflictException } from '@nestjs/common';
import { SysEventType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_MODEL_TEST_IDLE_SECONDS_KEY } from '../../settings-registry/descriptors/guardrail-judge.descriptors';
import {
  GUARD_TEST_LEASE_INDEX_KEY,
  GUARD_TEST_LEASE_PREFIX,
  GuardModelTestLeaseService,
  type GuardTestTarget,
} from '../guard-model-test-lease.service';

const T0 = Date.parse('2026-11-06T10:00:00Z');
/** OD-4's minute, the setting's default. */
const IDLE_MS = 60_000;
const DRAFT: GuardTestTarget = { aiModelId: 'model-draft', slug: 'draft', service: 'nlp', modelRef: 'hub/draft' };
const OTHER: GuardTestTarget = { aiModelId: 'model-other', slug: 'other', service: 'nlp', modelRef: 'hub/other' };

function fakeRedis() {
  const data = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    data,
    get: vi.fn(async (key: string) => data.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => void data.set(key, value)),
    del: vi.fn(async (key: string) => void data.delete(key)),
    exists: vi.fn(async (key: string) => data.has(key)),
    scan: vi.fn(async (pattern: string) => [...data.keys()].filter((key) => key.startsWith(pattern.replace('*', '')))),
    sets,
    sadd: vi.fn(async (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>();
      const added = set.has(member) ? 0 : 1;
      sets.set(key, set.add(member));
      return added;
    }),
    srem: vi.fn(async (key: string, member: string) => Number(sets.get(key)?.delete(member) ?? false)),
    smembers: vi.fn(async (key: string) => [...(sets.get(key) ?? [])]),
  };
}

function harness(opts: { redis?: ReturnType<typeof fakeRedis>; elected?: string[]; catalogue?: any[]; idleSeconds?: unknown } = {}) {
  const redis = opts.redis ?? fakeRedis();
  const store = new Map<string, unknown>([['user', { id: 'admin-1', roles: ['SUPER_ADMIN'] }]]);
  const cls = {
    get: vi.fn((key: string) => store.get(key)),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    run: vi.fn(async (work: () => Promise<unknown>) => {
      const saved = new Map(store);
      store.clear();
      try {
        return await work();
      } finally {
        store.clear();
        for (const [key, value] of saved) store.set(key, value);
      }
    }),
  };
  const unloadedAs: unknown[] = [];
  const residency = {
    load: vi.fn(async () => ({ status: 202, body: { outcome: 'accepted', operationId: 'op-1' } })),
    getOperation: vi.fn(async () => ({ status: 'succeeded', error: null })),
    unload: vi.fn(async () => {
      unloadedAs.push(store.get('user'));
      return { outcome: 'unloaded' };
    }),
    getCatalogue: vi.fn(async () => ({
      services: [
        {
          models: opts.catalogue ?? [
            { aiModelId: DRAFT.aiModelId, status: 'loaded', keepPolicy: { kind: 'on_demand' }, residency: { adminPinned: false } },
          ],
        },
      ],
    })),
  };
  const elected = opts.elected ?? [];
  const routing = {
    resolveDefault: vi.fn(async (_tenant: string, taskKey: string) => ({
      policy: taskKey === 'guardrail.injection' && elected.length > 0 ? { modelId: elected[0] } : null,
    })),
  };
  const events = { emit: vi.fn() };
  const settings = { resolvePlatform: vi.fn(() => ({ value: 'idleSeconds' in opts ? opts.idleSeconds : 60 })) };
  const service = new GuardModelTestLeaseService(redis as any, residency as any, routing as any, settings as any, events as any, cls as any);
  let clock = T0;
  service.now = () => clock;
  service.sleep = async () => undefined;
  return { service, redis, residency, routing, settings, events, cls, unloadedAs, advance: (ms: number) => (clock += ms) };
}

describe('TASK-1161 test lease', () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  describe('loading (AC-5, AC-6)', () => {
    it('writes the lease BEFORE the load and asks only for the un-forced load', async () => {
      h.residency.load.mockImplementationOnce(async () => {
        expect([...h.redis.data.keys()]).toEqual([`${GUARD_TEST_LEASE_PREFIX}${DRAFT.aiModelId}`]);
        return { status: 202, body: { outcome: 'accepted', operationId: 'op-1' } } as any;
      });
      await h.service.load(DRAFT);
      expect(h.residency.load).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.residency.getOperation).toHaveBeenCalledWith('op-1');
    });

    it('waits for the running load to settle', async () => {
      h.residency.getOperation.mockResolvedValueOnce({ status: 'running', error: null } as any);
      await h.service.load(DRAFT);
      expect(h.residency.getOperation).toHaveBeenCalledTimes(2);
    });

    it('never loads without a durable lease: an unwritable Redis refuses before the load', async () => {
      h.redis.set.mockImplementationOnce(async () => undefined);
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ status: 503 });
      expect(h.residency.load).not.toHaveBeenCalled();
    });

    it('AC-6: a refused load keeps its reason, drops the lease and unloads nothing', async () => {
      h.residency.load.mockRejectedValueOnce(new ConflictException({ code: 'OVER_BUDGET', message: 'gpu0 cannot hold it' }));
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ response: { code: 'OVER_BUDGET' } });
      expect(h.redis.data.size).toBe(0);
      expect(h.residency.unload).not.toHaveBeenCalled();
    });

    it('AC-6: a load the agent refused after admission is a 409 INSUFFICIENT_MEMORY', async () => {
      h.residency.getOperation.mockResolvedValueOnce({ status: 'failed', error: { code: 'INSUFFICIENT_MEMORY', message: 'no room' } } as any);
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ status: 409, response: { code: 'INSUFFICIENT_MEMORY', message: 'no room' } });
      expect(h.redis.data.size).toBe(0);
    });

    it('a real load of the same model already running is not leased, so the sweeper can never unload it', async () => {
      h.residency.load.mockRejectedValueOnce(new ConflictException({ code: 'LOAD_IN_PROGRESS', message: 'running' }));
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ response: { code: 'LOAD_IN_PROGRESS' } });
      expect(h.redis.data.size).toBe(0);
    });

    it('a second test of a leased model that is refused leaves the first lease in place', async () => {
      await h.service.load(DRAFT);
      h.residency.load.mockRejectedValueOnce(new ConflictException({ code: 'LOAD_IN_PROGRESS', message: 'running' }));
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ status: 409 });
      expect(h.redis.data.size).toBe(1);
    });

    it('a load that outlasts the wait keeps its lease, so the model is still ended by the sweeper', async () => {
      h.residency.getOperation.mockResolvedValue({ status: 'running', error: null } as any);
      h.service.sleep = async () => void h.advance(90_000);
      await expect(h.service.load(DRAFT)).rejects.toMatchObject({ response: { code: 'LOAD_IN_PROGRESS' } });
      expect(h.redis.data.size).toBe(1);
    });

    it('AC-8: a model residency reports already loaded is not leased', async () => {
      h.residency.load.mockResolvedValueOnce({ status: 200, body: { outcome: 'already_loaded' } } as any);
      await h.service.load(DRAFT);
      expect(h.redis.data.size).toBe(0);
    });
  });

  describe('the idle timer (AC-7)', () => {
    it('keeps the model through 59 s and unloads it at 60 s', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS - 1000);
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      h.advance(1000);
      await h.service.sweep();
      expect(h.residency.unload).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.redis.data.size).toBe(0);
    });

    it('test activity restarts the 60 s', async () => {
      await h.service.load(DRAFT);
      h.advance(50_000);
      await h.service.touch([DRAFT.aiModelId, 'not-leased']);
      h.advance(50_000);
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      expect(h.redis.data.size).toBe(1);
    });

    it('the idle time is the platform setting, not a constant', async () => {
      const slow = harness({ idleSeconds: 120 });
      await slow.service.load(DRAFT);
      slow.advance(119_000);
      await slow.service.sweep();
      expect(slow.residency.unload).not.toHaveBeenCalled();
      slow.advance(1_000);
      await slow.service.sweep();
      expect(slow.residency.unload).toHaveBeenCalledTimes(1);
      expect(slow.settings.resolvePlatform).toHaveBeenCalledWith(GUARDRAIL_MODEL_TEST_IDLE_SECONDS_KEY);
    });

    it.each([[0], [-5], [1.5], ['60'], [null]])('an unusable setting (%j) falls back to the 60 s default', async (idleSeconds) => {
      const fallback = harness({ idleSeconds });
      await fallback.service.load(DRAFT);
      fallback.advance(IDLE_MS - 1000);
      await fallback.service.sweep();
      expect(fallback.residency.unload).not.toHaveBeenCalled();
      fallback.advance(1000);
      await fallback.service.sweep();
      expect(fallback.residency.unload).toHaveBeenCalledTimes(1);
    });

    it('an unreadable setting falls back too: the timer never stops', async () => {
      h.settings.resolvePlatform.mockImplementation(() => {
        throw new Error('cache cold');
      });
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.residency.unload).toHaveBeenCalledTimes(1);
    });

    it('survives a restart: a new process with the same Redis unloads it, and sweeps on boot', async () => {
      await h.service.load(DRAFT);
      const restarted = harness({ redis: h.redis });
      restarted.advance(IDLE_MS);
      restarted.service.onModuleInit();
      await vi.waitFor(() => expect(restarted.residency.unload).toHaveBeenCalledTimes(1));
      await restarted.service.onModuleDestroy();
    });

    it('sets no Redis expiry on the lease, so the timer cannot vanish with the key', async () => {
      await h.service.load(DRAFT);
      expect(h.redis.set.mock.calls[0]).toHaveLength(2);
    });

    it('runs the unload as the admin who opened the lease, tenant-less, because residency gates every caller', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.unloadedAs).toEqual([{ id: 'admin-1', roles: ['SUPER_ADMIN'] }]);
    });

    it('audits the expiry', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.events.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({ data: expect.objectContaining({ surface: 'guardrail.model-test', modelSlug: 'draft', outcome: 'unloaded' }) }),
      );
    });

    it('a real load on the same service makes a test model yield at once', async () => {
      await h.service.load(DRAFT);
      await h.service.onResidencyEvent({ data: { action: 'model-residency.load', service: 'nlp', modelRef: 'hub/real' } });
      expect(h.residency.unload).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
    });

    it('a real load that failed for room makes it yield too', async () => {
      await h.service.load(DRAFT);
      await h.service.onResidencyEvent({ data: { action: 'model-residency.load.failed', service: 'nlp', modelRef: 'hub/real' } });
      expect(h.residency.unload).toHaveBeenCalledTimes(1);
    });

    it('a real load refused at admission makes a test model yield', async () => {
      await h.service.load(DRAFT);
      await h.service.onResidencyEvent({
        data: { action: 'model-residency.load.refused', service: 'nlp', modelRef: 'hub/real', code: 'OVER_BUDGET' },
      });
      expect(h.residency.unload).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.redis.data.size).toBe(0);
    });

    it.each([
      ['elected', { elected: [DRAFT.aiModelId] }],
      [
        'pinned',
        { catalogue: [{ aiModelId: DRAFT.aiModelId, status: 'loaded', keepPolicy: { kind: 'on_demand' }, residency: { adminPinned: true } }] },
      ],
      [
        'kept always',
        { catalogue: [{ aiModelId: DRAFT.aiModelId, status: 'loaded', keepPolicy: { kind: 'always' }, residency: { adminPinned: false } }] },
      ],
    ])('AC-8: an admission refusal never unloads a %s model', async (_name, opts) => {
      const held = harness(opts);
      await held.service.load(DRAFT);
      await held.service.onResidencyEvent({
        data: { action: 'model-residency.load.refused', service: 'nlp', modelRef: 'hub/real', code: 'OVER_BUDGET' },
      });
      expect(held.residency.unload).not.toHaveBeenCalled();
    });

    it('AC-8: an admission refusal never unloads a live-path model: residency`s own refusal stands', async () => {
      await h.service.load(DRAFT);
      h.residency.unload.mockRejectedValueOnce(new ConflictException({ code: 'LIVE_PATH_REASON_REQUIRED' }));
      await h.service.onResidencyEvent({
        data: { action: 'model-residency.load.refused', service: 'nlp', modelRef: 'hub/real', code: 'OVER_BUDGET' },
      });
      expect(h.residency.unload).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.redis.data.size).toBe(0);
    });

    it('AC-8: with no lease there is nothing to yield: an already resident model is never touched', async () => {
      await h.service.onResidencyEvent({
        data: { action: 'model-residency.load.refused', service: 'nlp', modelRef: 'hub/real', code: 'OVER_BUDGET' },
      });
      expect(h.residency.unload).not.toHaveBeenCalled();
    });

    it('a test load refused at admission is the test`s own: another test model stays', async () => {
      await h.service.load(DRAFT);
      await h.service.load(OTHER);
      await h.service.onResidencyEvent({
        data: { action: 'model-residency.load.refused', service: 'nlp', modelRef: OTHER.modelRef, code: 'OVER_BUDGET' },
      });
      expect(h.residency.unload).not.toHaveBeenCalled();
    });

    it('a load on another service, a test load, or an unrelated event changes nothing', async () => {
      await h.service.load(DRAFT);
      await h.service.load(OTHER);
      await h.service.onResidencyEvent({ data: { action: 'model-residency.load', service: 'lm-studio', modelRef: 'hub/real' } });
      await h.service.onResidencyEvent({ data: { action: 'model-residency.load', service: 'nlp', modelRef: OTHER.modelRef } });
      await h.service.onResidencyEvent({ data: { action: 'model-residency.unload', service: 'nlp', modelRef: 'hub/real' } });
      await h.service.onResidencyEvent({ data: { surface: 'guardrail.policy' } });
      expect(h.residency.unload).not.toHaveBeenCalled();
    });
  });

  describe('never unloads what it does not own (AC-8)', () => {
    it('a model elected since the test keeps running: the lease is dropped, nothing is unloaded', async () => {
      h = harness({ elected: [DRAFT.aiModelId] });
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      expect(h.redis.data.size).toBe(0);
    });

    it.each([
      ['kept always by policy', { keepPolicy: { kind: 'always' }, residency: { adminPinned: false } }],
      ['pinned by an operator', { keepPolicy: { kind: 'on_demand' }, residency: { adminPinned: true } }],
    ])('a model %s is left loaded', async (_name, fields) => {
      h = harness({ catalogue: [{ aiModelId: DRAFT.aiModelId, status: 'loaded', ...fields }] });
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      expect(h.redis.data.size).toBe(0);
    });

    it('a model already gone needs no unload', async () => {
      h = harness({ catalogue: [{ aiModelId: DRAFT.aiModelId, status: 'not_loaded', keepPolicy: { kind: 'on_demand' }, residency: null }] });
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      expect(h.redis.data.size).toBe(0);
    });

    it('never gives residency a reason or force, so its live-path refusal stands, and that refusal ends the lease', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      h.residency.unload.mockRejectedValueOnce(new ConflictException({ code: 'LIVE_PATH_REASON_REQUIRED', message: 'live' }));
      await h.service.sweep();
      expect(h.residency.unload).toHaveBeenCalledWith({ service: 'nlp', modelRef: 'hub/draft' });
      expect(h.redis.data.size).toBe(0);
    });

    it('a model still serving a request keeps its lease and is retried on the next sweep', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      h.residency.unload.mockRejectedValueOnce(new ConflictException({ code: 'IN_FLIGHT', message: 'busy' }));
      await h.service.sweep();
      expect(h.redis.data.size).toBe(1);
      await h.service.sweep();
      expect(h.residency.unload).toHaveBeenCalledTimes(2);
      expect(h.redis.data.size).toBe(0);
    });

    it('an unreadable election keeps the lease rather than risk unloading a live model', async () => {
      await h.service.load(DRAFT);
      h.advance(IDLE_MS);
      h.routing.resolveDefault.mockRejectedValueOnce(new Error('db down'));
      await h.service.sweep();
      expect(h.residency.unload).not.toHaveBeenCalled();
      expect(h.redis.data.size).toBe(1);
    });
  });
  describe('TASK-1184 (lab F-A7-2) — the sweep reads an index, not the keyspace', () => {
    // Every gateway pod swept every 5 s by SCAN MATCH guardrail:model-test-lease:* — a full walk of the
    // keyspace (DBSIZE/200 calls, ~23 SCAN/s at 21.7k keys in the lab) that almost always found nothing.
    it('a periodic sweep never SCANs: it reads the lease index', async () => {
      const h = harness();
      await h.service.load(DRAFT);
      h.redis.scan.mockClear();
      h.advance(IDLE_MS);
      await h.service.sweep();
      expect(h.redis.scan).not.toHaveBeenCalled();
      expect(h.residency.unload).toHaveBeenCalledTimes(1);
      expect(h.redis.data.size).toBe(0);
      expect(await h.redis.smembers(GUARD_TEST_LEASE_INDEX_KEY)).toEqual([]);
    });

    it('a lease written before the index existed is adopted by the boot sweep and still ends', async () => {
      const redis = fakeRedis();
      const lease = { ...DRAFT, actor: { id: 'admin-1', roles: ['SUPER_ADMIN'] }, expiresAt: T0 };
      await redis.set(`${GUARD_TEST_LEASE_PREFIX}${DRAFT.aiModelId}`, JSON.stringify(lease));
      const h = harness({ redis });
      h.service.onModuleInit();
      await vi.waitFor(() => expect(h.residency.unload).toHaveBeenCalledTimes(1));
      await h.service.onModuleDestroy();
      expect(redis.data.size).toBe(0);
    });

    it('the index key is outside the lease prefix, so a lease SCAN never returns it', () => {
      expect(GUARD_TEST_LEASE_INDEX_KEY.startsWith(GUARD_TEST_LEASE_PREFIX)).toBe(false);
    });
  });
});
