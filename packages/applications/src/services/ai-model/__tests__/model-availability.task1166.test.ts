/**
 * TASK-1166 AC-C1 to AC-C4, OD-13 — the ONE availability decision for a model and a tenant, and the
 * batched loader that feeds it.
 *
 * Boundaries mocked: the four repositories (I/O). The decision itself is pure.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ModelAvailabilityReader,
  ModelUnavailableException,
  emptyTenantAvailability,
  isModelAvailableToTenant,
  type AvailabilityModel,
  type TenantAvailabilityContext,
} from '../model-availability';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

const builtIn = (over: Partial<AvailabilityModel> = {}): AvailabilityModel => ({
  id: 'm-1',
  tenantId: SYSTEM,
  provider: 'lm-studio',
  service: 'llm',
  sourceConnectionId: null,
  limitedToPlans: [],
  ...over,
});

const NONE = { modelIds: new Set<string>(), connectionIds: new Set<string>(), providerKeys: new Set<string>() };
const NO_SUSPENDED = { suspendedConnectionIds: new Set<string>() };

describe('TASK-1166 isModelAvailableToTenant', () => {
  it('AC-C1: a built-in model with no plan limit is available to every plan', () => {
    for (const plan of ['STARTER', 'PRO', 'ENTERPRISE']) {
      expect(isModelAvailableToTenant(builtIn(), plan, NONE, NO_SUSPENDED)).toEqual({ available: true });
    }
  });

  it('AC-C2: a model limited to {PRO, ENTERPRISE} is NOT_IN_PLAN for a STARTER tenant, available for PRO', () => {
    const limited = builtIn({ limitedToPlans: ['PRO', 'ENTERPRISE'] });
    expect(isModelAvailableToTenant(limited, 'STARTER', NONE, NO_SUSPENDED)).toEqual({ available: false, reason: 'NOT_IN_PLAN' });
    expect(isModelAvailableToTenant(limited, 'PRO', NONE, NO_SUSPENDED)).toEqual({ available: true });
  });

  it('the platform caller (no plan bound) is never plan-limited', () => {
    expect(isModelAvailableToTenant(builtIn({ limitedToPlans: ['ENTERPRISE'] }), null, NONE, NO_SUSPENDED)).toEqual({ available: true });
  });

  it("a tenant's OWN model is never plan-limited (plans bound the built-in catalogue only)", () => {
    const own = builtIn({ tenantId: TENANT_A, limitedToPlans: ['ENTERPRISE'] });
    expect(isModelAvailableToTenant(own, 'STARTER', NONE, NO_SUSPENDED)).toEqual({ available: true });
  });

  it('AC-C3: a model the tenant switched off is MODEL_OPTED_OUT', () => {
    const optOuts = { ...NONE, modelIds: new Set(['m-1']) };
    expect(isModelAvailableToTenant(builtIn(), 'ENTERPRISE', optOuts, NO_SUSPENDED)).toEqual({ available: false, reason: 'MODEL_OPTED_OUT' });
  });

  it('AC-C4: a model declared on a switched-off SYSTEM provider is PROVIDER_OPTED_OUT', () => {
    const optOuts = { ...NONE, connectionIds: new Set(['sys-conn-ollama']) };
    const model = builtIn({ provider: 'openai-compatible', sourceConnectionId: 'sys-conn-ollama' });
    expect(isModelAvailableToTenant(model, 'ENTERPRISE', optOuts, NO_SUSPENDED)).toEqual({ available: false, reason: 'PROVIDER_OPTED_OUT' });
  });

  it("AC-C4: a legacy engine model (no source connection) is PROVIDER_OPTED_OUT when its provider's SYSTEM row is switched off", () => {
    const optOuts = { ...NONE, providerKeys: new Set(['llm|lm-studio']) };
    expect(isModelAvailableToTenant(builtIn(), 'ENTERPRISE', optOuts, NO_SUSPENDED)).toEqual({ available: false, reason: 'PROVIDER_OPTED_OUT' });
    // Same provider name, another service: untouched.
    expect(isModelAvailableToTenant(builtIn({ service: 'stt' }), 'ENTERPRISE', optOuts, NO_SUSPENDED)).toEqual({ available: true });
  });

  it('OD-13: a model on a SUSPENDED connection is CONNECTION_SUSPENDED', () => {
    const own = builtIn({ tenantId: TENANT_A, provider: 'openai-compatible', sourceConnectionId: 'conn-own' });
    expect(isModelAvailableToTenant(own, 'STARTER', NONE, { suspendedConnectionIds: new Set(['conn-own']) })).toEqual({
      available: false,
      reason: 'CONNECTION_SUSPENDED',
    });
  });

  it('the plan is checked before the veto (the platform decision names itself first)', () => {
    const optOuts = { ...NONE, modelIds: new Set(['m-1']) };
    expect(isModelAvailableToTenant(builtIn({ limitedToPlans: ['ENTERPRISE'] }), 'STARTER', optOuts, NO_SUSPENDED)).toEqual({
      available: false,
      reason: 'NOT_IN_PLAN',
    });
  });
});

describe('TASK-1166 ModelUnavailableException', () => {
  it('maps NOT_IN_PLAN to MODEL_NOT_IN_PLAN and both vetoes to MODEL_VETOED (409)', () => {
    const plan = new ModelUnavailableException('NOT_IN_PLAN', 'm-slug', TENANT_A);
    expect(plan.getStatus()).toBe(409);
    expect((plan.getResponse() as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
    expect((new ModelUnavailableException('MODEL_OPTED_OUT', 'm', TENANT_A).getResponse() as { code: string }).code).toBe('MODEL_VETOED');
    expect((new ModelUnavailableException('PROVIDER_OPTED_OUT', 'm', TENANT_A).getResponse() as { code: string }).code).toBe('MODEL_VETOED');
    expect((new ModelUnavailableException('CONNECTION_SUSPENDED', 'm', TENANT_A).getResponse() as { code: string }).code).toBe('CONNECTION_SUSPENDED');
  });
});

describe('TASK-1166 ModelAvailabilityReader.load (batched, tenant-keyed)', () => {
  function deps() {
    return {
      tenants: { findById: vi.fn(async (id: string) => ({ id, plan: id === TENANT_A ? 'STARTER' : 'ENTERPRISE' })) },
      optOuts: {
        findAll: vi.fn(async ({ filters }: { filters: { tenantId: string } }) =>
          filters.tenantId === TENANT_A
            ? [
                { tenantId: TENANT_A, modelId: 'm-1', connectionId: null, optedOut: true },
                { tenantId: TENANT_A, modelId: null, connectionId: 'sys-lm', optedOut: true },
                { tenantId: TENANT_A, modelId: 'm-2', connectionId: null, optedOut: false },
              ]
            : [],
        ),
      },
      connections: {
        findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
          if (filters.resourceStatus === 'SUSPENDED') return filters.tenantId === TENANT_A ? [{ id: 'conn-susp', tenantId: TENANT_A }] : [];
          return [{ id: 'sys-lm', tenantId: SYSTEM, service: 'llm', provider: 'lm-studio', defaultForProvider: 'lm-studio' }];
        }),
      },
      models: { findAll: vi.fn(async () => []) },
    };
  }

  it('loads plan, live opt-outs, provider keys and suspended rows for ONE tenant in a fixed number of queries', async () => {
    const d = deps();
    const ctx: TenantAvailabilityContext = await new ModelAvailabilityReader(d as never).load(TENANT_A);
    expect(ctx.tenantPlan).toBe('STARTER');
    expect([...ctx.optOuts.modelIds]).toEqual(['m-1']); // `optedOut: false` is switched back on
    expect([...ctx.optOuts.connectionIds]).toEqual(['sys-lm']);
    expect([...ctx.optOuts.providerKeys]).toEqual(['llm|lm-studio']);
    expect([...ctx.connectionState.suspendedConnectionIds]).toEqual(['conn-susp']);
    expect(d.tenants.findById).toHaveBeenCalledTimes(1);
    expect(d.optOuts.findAll).toHaveBeenCalledTimes(1);
    // suspended rows, the SYSTEM rows of the opted-out connections, and (TASK-1188 C-3) the publish-limited SYSTEM rows.
    expect(d.connections.findAll).toHaveBeenCalledTimes(3);
    // Every read is pinned to the tenant asked for.
    expect(d.optOuts.findAll.mock.calls[0][0].filters.tenantId).toBe(TENANT_A);
  });

  it("cross-tenant isolation: tenant A's opt-outs never appear in tenant B's context", async () => {
    const d = deps();
    const ctx = await new ModelAvailabilityReader(d as never).load(TENANT_B);
    expect(ctx.optOuts.modelIds.size).toBe(0);
    expect(ctx.optOuts.connectionIds.size).toBe(0);
    expect(ctx.connectionState.suspendedConnectionIds.size).toBe(0);
    expect(isModelAvailableToTenant(builtIn(), ctx.tenantPlan, ctx.optOuts, ctx.connectionState)).toEqual({ available: true });
  });

  it('the SYSTEM tenant reads nothing and is bound by nothing', async () => {
    const d = deps();
    const ctx = await new ModelAvailabilityReader(d as never).load(SYSTEM);
    expect(ctx).toEqual(emptyTenantAvailability());
    expect(d.tenants.findById).not.toHaveBeenCalled();
  });

  it('a plan that cannot be read fails CLOSED (the error propagates)', async () => {
    const d = deps();
    d.tenants.findById.mockRejectedValueOnce(new Error('db down'));
    await expect(new ModelAvailabilityReader(d as never).load(TENANT_A)).rejects.toThrow('db down');
  });
});
