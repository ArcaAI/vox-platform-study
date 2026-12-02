/**
 * TASK-1188 C-3 / C-5 / J1 — `NOT_PUBLISHED`: a built-in (SYSTEM) model, or a SYSTEM connection, with a
 * non-empty `limitedToTenants` that does not name the tenant is refused at every tenant tier (the
 * gate), while a `platform-task` gate still checks only the engine. Empty = every tenant; a tenant's
 * own model is never publish-limited; the SYSTEM tenant is bound by nothing.
 *
 * Boundaries mocked: the repositories (I/O). The decision is pure.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  MODEL_UNAVAILABLE_REASONS,
  ModelAvailabilityReader,
  ModelUnavailableException,
  TenantModelGate,
  availabilityIn,
  emptyTenantAvailability,
  isModelAvailableToTenant,
  type AvailabilityModel,
  type GateModel,
  type TenantAvailabilityContext,
} from '../model-availability';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const T1 = 'tenant-1';
const T2 = 'tenant-2';
const T3 = 'tenant-3';

const NONE = { modelIds: new Set<string>(), connectionIds: new Set<string>(), providerKeys: new Set<string>() };
const NO_SUSPENDED = { suspendedConnectionIds: new Set<string>() };

const builtIn = (over: Partial<AvailabilityModel> = {}): AvailabilityModel => ({
  id: 'm-pub',
  tenantId: SYSTEM,
  provider: 'openai-compatible',
  service: 'llm',
  sourceConnectionId: null,
  limitedToPlans: [],
  limitedToTenants: [],
  ...over,
});

const ctx = (tenantId: string, over: Partial<TenantAvailabilityContext['publish']> = {}): TenantAvailabilityContext => {
  const base = emptyTenantAvailability(tenantId);
  return { ...base, tenantPlan: 'PRO', publish: { ...base.publish, ...over } };
};

describe('TASK-1188 C-3 isModelAvailableToTenant — NOT_PUBLISHED', () => {
  it('is a declared reason', () => {
    expect(MODEL_UNAVAILABLE_REASONS).toContain('NOT_PUBLISHED');
  });

  it('a built-in model published to T1 and T2 is available to them and NOT_PUBLISHED for T3', () => {
    const model = builtIn({ limitedToTenants: [T1, T2] });
    expect(availabilityIn(ctx(T1), model)).toEqual({ available: true });
    expect(availabilityIn(ctx(T2), model)).toEqual({ available: true });
    expect(availabilityIn(ctx(T3), model)).toEqual({ available: false, reason: 'NOT_PUBLISHED' });
  });

  it('an empty list is every tenant', () => {
    expect(availabilityIn(ctx(T3), builtIn({ limitedToTenants: [] }))).toEqual({ available: true });
    expect(availabilityIn(ctx(T3), builtIn({ limitedToTenants: null }))).toEqual({ available: true });
  });

  it("a tenant's own model is never publish-limited", () => {
    expect(availabilityIn(ctx(T3), builtIn({ tenantId: T3, limitedToTenants: [T1] }))).toEqual({ available: true });
  });

  it('the SYSTEM tenant is bound by nothing', () => {
    expect(availabilityIn(emptyTenantAvailability(), builtIn({ limitedToTenants: [T1] }))).toEqual({ available: true });
  });

  it('a model served on a SYSTEM connection not published to the tenant is NOT_PUBLISHED', () => {
    const model = builtIn({ sourceConnectionId: 'c-t1-only' });
    expect(availabilityIn(ctx(T3, { unpublishedConnectionIds: new Set(['c-t1-only']) }), model)).toEqual({
      available: false,
      reason: 'NOT_PUBLISHED',
    });
    expect(availabilityIn(ctx(T1), model)).toEqual({ available: true });
  });

  it('a legacy (connection-less) built-in model on an unpublished SYSTEM default row is NOT_PUBLISHED', () => {
    const model = builtIn({ provider: 'lm-studio', sourceConnectionId: null });
    expect(availabilityIn(ctx(T3, { unpublishedProviderKeys: new Set(['llm|lm-studio']) }), model)).toEqual({
      available: false,
      reason: 'NOT_PUBLISHED',
    });
  });

  it('hidden wins: a model both unpublished and outside the plan reports NOT_PUBLISHED', () => {
    const model = builtIn({ limitedToTenants: [T1], limitedToPlans: ['ENTERPRISE'] as never });
    expect(availabilityIn(ctx(T3), model)).toEqual({ available: false, reason: 'NOT_PUBLISHED' });
  });

  it('the 4-argument form (no publish scope) refuses nothing on publish grounds', () => {
    expect(isModelAvailableToTenant(builtIn({ limitedToTenants: [T1] }), 'PRO', NONE, NO_SUSPENDED)).toEqual({ available: true });
  });

  it('the refusal surfaces the stable code MODEL_NOT_PUBLISHED', () => {
    const body = new ModelUnavailableException('NOT_PUBLISHED', 'm', T3).getResponse() as { code: string; reason: string };
    expect(body).toMatchObject({ code: 'MODEL_NOT_PUBLISHED', reason: 'NOT_PUBLISHED' });
  });
});

describe('TASK-1188 C-3 ModelAvailabilityReader.load — the publish scope, in ONE extra query', () => {
  function deps() {
    const systemRows = [
      { id: 'c-all', tenantId: SYSTEM, service: 'llm', provider: 'openai-compatible', defaultForProvider: null, limitedToTenants: [] },
      { id: 'c-t1', tenantId: SYSTEM, service: 'llm', provider: 'openai-compatible', defaultForProvider: null, limitedToTenants: [T1, T2] },
      { id: 'c-lms', tenantId: SYSTEM, service: 'llm', provider: 'lm-studio', defaultForProvider: 'lm-studio', limitedToTenants: [T1] },
    ];
    return {
      tenants: { findById: vi.fn(async (id: string) => ({ id, plan: 'PRO' })) },
      optOuts: { findAll: vi.fn(async () => []) },
      connections: {
        findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
          if (filters.resourceStatus) return [];
          if ('limitedToTenants' in filters) return systemRows.filter((row) => row.limitedToTenants.length > 0);
          return [];
        }),
      },
      models: { findAll: vi.fn(async () => []) },
    };
  }

  it('T3 gets every SYSTEM connection whose non-empty list omits it, by id and (default rows) by provider key', async () => {
    const d = deps();
    const loaded = await new ModelAvailabilityReader(d as never).load(T3);
    expect([...loaded.publish.unpublishedConnectionIds].sort()).toEqual(['c-lms', 'c-t1']);
    expect([...loaded.publish.unpublishedProviderKeys]).toEqual(['llm|lm-studio']);
    expect(loaded.publish.tenantId).toBe(T3);
    const publishQuery = d.connections.findAll.mock.calls.map((c) => c[0].filters).find((f) => 'limitedToTenants' in f);
    expect(publishQuery).toMatchObject({ tenantId: SYSTEM });
  });

  it('T1 (named on both lists) gets nothing unpublished', async () => {
    const loaded = await new ModelAvailabilityReader(deps() as never).load(T1);
    expect(loaded.publish.unpublishedConnectionIds.size).toBe(0);
    expect(loaded.publish.unpublishedProviderKeys.size).toBe(0);
  });

  it('the SYSTEM tenant reads nothing', async () => {
    const d = deps();
    const loaded = await new ModelAvailabilityReader(d as never).load(SYSTEM);
    expect(loaded.publish.unpublishedConnectionIds.size).toBe(0);
    expect(d.connections.findAll).not.toHaveBeenCalled();
  });
});

describe('TASK-1188 C-5 TenantModelGate — NOT_PUBLISHED at every tenant tier, never in platform-task mode', () => {
  const projection = (over: Partial<GateModel> = {}): GateModel => ({ slug: 'pub-model', tenantId: SYSTEM, provider: 'openai-compatible', ...over });

  it('a resolved projection (no id, no lists) is looked up by slug and refused for T3', async () => {
    const reader = {
      builtInsBySlug: vi.fn(
        async () => new Map([['pub-model', { id: 'm-pub', slug: 'pub-model', tenantId: SYSTEM, limitedToPlans: [], limitedToTenants: [T1, T2] }]]),
      ),
    };
    expect(await new TenantModelGate(ctx(T3), reader).check(projection(), 'llm')).toEqual({ available: false, reason: 'NOT_PUBLISHED' });
    expect(await new TenantModelGate(ctx(T1), reader).check(projection(), 'llm')).toEqual({ available: true });
  });

  it('a projection carrying limitedToPlans but not limitedToTenants is still looked up', async () => {
    const reader = {
      builtInsBySlug: vi.fn(
        async () => new Map([['pub-model', { id: 'm-pub', slug: 'pub-model', tenantId: SYSTEM, limitedToPlans: [], limitedToTenants: [T1] }]]),
      ),
    };
    const gate = new TenantModelGate(ctx(T3), reader);
    expect(await gate.check(projection({ id: 'm-pub', limitedToPlans: [] }), 'llm')).toEqual({ available: false, reason: 'NOT_PUBLISHED' });
    expect(reader.builtInsBySlug).toHaveBeenCalledTimes(1);
  });

  it('a candidate on an unpublished SYSTEM connection is refused', async () => {
    const gate = new TenantModelGate(ctx(T3, { unpublishedConnectionIds: new Set(['c-t1']) }), { builtInsBySlug: vi.fn(async () => new Map()) });
    expect(await gate.check(projection({ id: 'm', limitedToPlans: [], limitedToTenants: [], sourceConnectionId: 'c-t1' }), 'llm')).toEqual({
      available: false,
      reason: 'NOT_PUBLISHED',
    });
  });

  it('platform-task mode checks only the engine: an unpublished model is not refused', async () => {
    const gate = TenantModelGate.forPlatformTask(null);
    expect(await gate.check(projection({ id: 'm', limitedToTenants: [T1] }), 'llm')).toEqual({ available: true });
  });
});
