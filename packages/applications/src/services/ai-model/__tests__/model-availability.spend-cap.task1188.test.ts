/**
 * TASK-1188 C-4 / C-5 / H2 / C3 — `SPEND_CAP_REACHED`: a candidate served on PLATFORM funds whose
 * provider (or SYSTEM connection) cap is reached for the tenant this month is refused at every tenant
 * tier (greyed, not hidden), so the chain falls through. A tenant BYO candidate is never capped, and a
 * `platform-task` gate checks only the engine.
 *
 * The cap state arrives precomputed (`SpendCapState`, built by `ProviderSpendMeter`); the decision is pure.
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
  type SpendCapState,
  type TenantAvailabilityContext,
} from '../model-availability';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const T1 = 'tenant-1';

const NONE = { modelIds: new Set<string>(), connectionIds: new Set<string>(), providerKeys: new Set<string>() };
const NO_SUSPENDED = { suspendedConnectionIds: new Set<string>() };

const capped = (over: Partial<SpendCapState> = {}): SpendCapState => ({
  cappedConnectionIds: new Set<string>(),
  cappedProviderKeys: new Set<string>(),
  ...over,
});

const ctx = (spendCaps: SpendCapState, over: Partial<TenantAvailabilityContext> = {}): TenantAvailabilityContext => ({
  ...emptyTenantAvailability(T1),
  tenantPlan: 'PRO',
  spendCaps,
  ...over,
});

const builtIn = (over: Partial<AvailabilityModel> = {}): AvailabilityModel => ({
  id: 'm-azure',
  tenantId: SYSTEM,
  provider: 'azure',
  service: 'llm',
  sourceConnectionId: 'sys-azure',
  limitedToPlans: [],
  limitedToTenants: [],
  ...over,
});

describe('TASK-1188 C-4 isModelAvailableToTenant — SPEND_CAP_REACHED', () => {
  it('is a declared reason', () => {
    expect(MODEL_UNAVAILABLE_REASONS).toContain('SPEND_CAP_REACHED');
  });

  it('a candidate on a capped SYSTEM connection is refused', () => {
    expect(availabilityIn(ctx(capped({ cappedConnectionIds: new Set(['sys-azure']) })), builtIn())).toEqual({
      available: false,
      reason: 'SPEND_CAP_REACHED',
    });
  });

  it('a legacy (connection-less) candidate is refused when its platform provider is capped', () => {
    const legacy = builtIn({ sourceConnectionId: null });
    expect(availabilityIn(ctx(capped({ cappedProviderKeys: new Set(['llm|azure']) })), legacy)).toEqual({
      available: false,
      reason: 'SPEND_CAP_REACHED',
    });
    // Another service of the same provider is a different cap.
    expect(availabilityIn(ctx(capped({ cappedProviderKeys: new Set(['stt|azure']) })), legacy)).toEqual({ available: true });
  });

  it("a tenant BYO candidate (the tenant's own connection) is never capped", () => {
    const byo = builtIn({ id: 'm-own', tenantId: T1, sourceConnectionId: 'tenant-azure' });
    const state = capped({ cappedConnectionIds: new Set(['sys-azure']), cappedProviderKeys: new Set(['llm|azure']) });
    expect(availabilityIn(ctx(state), byo)).toEqual({ available: true });
  });

  it('nothing capped: available', () => {
    expect(availabilityIn(ctx(capped()), builtIn())).toEqual({ available: true });
  });

  it('an entitlement refusal is named first (the cap is the last tenant rule)', () => {
    const outsidePlan = builtIn({ limitedToPlans: ['ENTERPRISE'] as never });
    expect(availabilityIn(ctx(capped({ cappedConnectionIds: new Set(['sys-azure']) })), outsidePlan)).toEqual({
      available: false,
      reason: 'NOT_IN_PLAN',
    });
  });

  it('the 4-argument form (no cap state) refuses nothing on cap grounds', () => {
    expect(isModelAvailableToTenant(builtIn(), 'PRO', NONE, NO_SUSPENDED)).toEqual({ available: true });
  });

  it('the refusal surfaces the stable code SPEND_CAP_REACHED as a 409', () => {
    const error = new ModelUnavailableException('SPEND_CAP_REACHED', 'gpt-4o', T1);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'SPEND_CAP_REACHED', reason: 'SPEND_CAP_REACHED' });
  });
});

describe('TASK-1188 C-4 ModelAvailabilityReader.load — the cap state, in the same parallel batch', () => {
  function deps(spendCaps?: { reachedFor: ReturnType<typeof vi.fn> }) {
    return {
      tenants: { findById: vi.fn(async (id: string) => ({ id, plan: 'PRO' })) },
      optOuts: { findAll: vi.fn(async () => []) },
      connections: { findAll: vi.fn(async () => []) },
      models: { findAll: vi.fn(async () => []) },
      ...(spendCaps ? { spendCaps } : {}),
    };
  }

  it("asks the spend port for the tenant's state once", async () => {
    const state = capped({ cappedConnectionIds: new Set(['sys-azure']) });
    const spendCaps = { reachedFor: vi.fn(async () => state) };
    const loaded = await new ModelAvailabilityReader(deps(spendCaps) as never).load(T1);
    expect(spendCaps.reachedFor).toHaveBeenCalledTimes(1);
    expect(spendCaps.reachedFor).toHaveBeenCalledWith(T1);
    expect(loaded.spendCaps).toBe(state);
  });

  it('without a spend port (a reader built for an entitlement check) nothing is capped', async () => {
    const loaded = await new ModelAvailabilityReader(deps() as never).load(T1);
    expect(loaded.spendCaps.cappedConnectionIds.size).toBe(0);
    expect(loaded.spendCaps.cappedProviderKeys.size).toBe(0);
  });

  it('the SYSTEM tenant (the platform itself) is never capped and reads nothing', async () => {
    const spendCaps = { reachedFor: vi.fn() };
    const loaded = await new ModelAvailabilityReader(deps(spendCaps) as never).load(SYSTEM);
    expect(spendCaps.reachedFor).not.toHaveBeenCalled();
    expect(loaded.spendCaps.cappedConnectionIds.size).toBe(0);
  });
});

describe('TASK-1188 C-5 TenantModelGate — SPEND_CAP_REACHED at every tenant tier, never in platform-task mode', () => {
  const candidate = (over: Partial<GateModel> = {}): GateModel => ({
    id: 'm-azure',
    slug: 'gpt-4o',
    tenantId: SYSTEM,
    provider: 'azure',
    sourceConnectionId: 'sys-azure',
    limitedToPlans: [],
    limitedToTenants: [],
    ...over,
  });

  it('the tenant gate refuses a capped platform candidate and admits an uncapped one', async () => {
    const gate = new TenantModelGate(ctx(capped({ cappedConnectionIds: new Set(['sys-azure']) })), { builtInsBySlug: vi.fn(async () => new Map()) });
    expect(await gate.check(candidate(), 'llm')).toEqual({ available: false, reason: 'SPEND_CAP_REACHED' });
    expect(await gate.check(candidate({ id: 'm-other', slug: 'other', sourceConnectionId: 'sys-openai' }), 'llm')).toEqual({ available: true });
  });

  it('platform-task mode checks only the engine: a capped candidate is not refused', async () => {
    const gate = new TenantModelGate(ctx(capped({ cappedConnectionIds: new Set(['sys-azure']) })), { builtInsBySlug: vi.fn() }, null, 'platform-task');
    expect(await gate.check(candidate(), 'llm')).toEqual({ available: true });
    expect(await TenantModelGate.forPlatformTask(null).check(candidate(), 'llm')).toEqual({ available: true });
  });
});
