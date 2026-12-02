/**
 * TASK-1166 — the credential resolver after W2:
 *  - W1 gap: the tenant self-hosted switch governs the tenant's OWN endpoints only; a built-in
 *    (SYSTEM) `openai-compatible` connection named by id keeps serving;
 *  - a slug-addressed SYSTEM sibling is never a by-name fallback;
 *  - OD-13: a SUSPENDED connection named by id is skipped (`null`, the chain walks on), never 404;
 *    a SUSPENDED tenant DEFAULT cloud row blocks the provider like a veto;
 *  - `availabilityFor(tenant)` opens the per-tenant model gate in a fixed number of queries.
 */
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderCredentialResolver } from '../provider-credential-resolver';
import { ProviderVetoedException } from '../provider-vetoed.exception';

const TENANT = 'tenant-1';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'conn-1',
  tenantId: TENANT,
  provider: 'openai-compatible',
  enabled: true,
  encryptedApiKey: 'x',
  isDefault: true,
  ...over,
});

interface Rows {
  tenantRows: unknown[];
  systemRows: unknown[];
}

function make(
  opts: { selfHosted?: boolean; rows?: Rows; suspended?: unknown[]; optOuts?: unknown[]; plan?: string; models?: unknown[]; cappedConnectionIds?: string[] } = {},
) {
  const connections = {
    assertResolvable: vi.fn(),
    cascadeRows: vi.fn(async () => ({ ...(opts.rows ?? { tenantRows: [], systemRows: [] }), vetoed: new Set<string>(), platformDefault: null })),
    toOverrideEntry: vi.fn(async (r: { tenantId: string }) => ({ api_key: 'k', funding: r.tenantId === SYSTEM_TENANT_ID ? 'platform' : 'tenant' })),
    isSelfHostedInferenceEnabled: vi.fn(() => opts.selfHosted ?? true),
  };
  const connectionRepository = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
      filters.resourceStatus === 'SUSPENDED' ? (opts.suspended ?? []).filter((r) => matches(r as Record<string, unknown>, filters)) : [],
    ),
  };
  const tenantRepository = { findById: vi.fn(async () => ({ id: TENANT, plan: opts.plan ?? 'ENTERPRISE' })) };
  const optOutRepository = { findAll: vi.fn(async () => opts.optOuts ?? []) };
  const modelRepository = { findAll: vi.fn(async () => opts.models ?? []) };
  // TASK-1188 — the engine half of the gate is part of a wired gate; no engine rows here.
  const engineRepository = { findByConnectionIds: vi.fn(async () => []) };
  // TASK-1188 C-4 — the spend-cap half of the gate is part of a wired gate too.
  const spendMeter = { reachedFor: vi.fn(async () => ({ cappedConnectionIds: new Set(opts.cappedConnectionIds ?? []), cappedProviderKeys: new Set<string>() })) };
  const resolver = new ProviderCredentialResolver(
    connections as never,
    connectionRepository as never,
    tenantRepository as never,
    optOutRepository as never,
    modelRepository as never,
    engineRepository as never,
    undefined,
    spendMeter as never,
  );
  (resolver as unknown as { logger: unknown }).logger = { warn: vi.fn() };
  return { resolver, connections, connectionRepository, modelRepository, optOutRepository, spendMeter };
}

function matches(r: Record<string, unknown>, filters: Record<string, unknown>): boolean {
  return Object.entries(filters).every(([k, v]) => k === 'resourceStatus' || r[k] === v);
}

describe('TASK-1166 ProviderCredentialResolver — W1 gap', () => {
  it('self-hosted switch OFF: a SYSTEM openai-compatible connection named by id still serves (platform funded)', async () => {
    const sys = row({ id: 'sys-pool', tenantId: SYSTEM_TENANT_ID, isDefault: false });
    const { resolver } = make({ selfHosted: false, rows: { tenantRows: [], systemRows: [sys] } });
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT, { connectionId: 'sys-pool' })).resolves.toMatchObject({
      connectionId: 'sys-pool',
      fundingTier: 'platform',
    });
  });

  it("self-hosted switch OFF: the tenant's OWN endpoint by id still answers null", async () => {
    const { resolver } = make({ selfHosted: false, rows: { tenantRows: [row()], systemRows: [] } });
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT, { connectionId: 'conn-1' })).resolves.toBeNull();
  });

  it('a keyed slug-addressed SYSTEM sibling is never a by-name fallback', async () => {
    const sys = row({ id: 'sys-pool', tenantId: SYSTEM_TENANT_ID, isDefault: false });
    const { resolver, connections } = make({ rows: { tenantRows: [], systemRows: [sys] } });
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT)).resolves.toBeNull();
    expect(connections.toOverrideEntry).not.toHaveBeenCalled();
  });
});

describe('TASK-1166 ProviderCredentialResolver — OD-13 suspension', () => {
  it('a SUSPENDED own connection named by id is skipped (null), not a 404', async () => {
    const { resolver } = make({ suspended: [row({ id: 'conn-susp' })] });
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT, { connectionId: 'conn-susp' })).resolves.toBeNull();
  });

  it('an id that is neither readable nor suspended for this tenant stays a 404', async () => {
    const { resolver } = make({ suspended: [] });
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT, { connectionId: 'foreign' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a SUSPENDED tenant DEFAULT cloud row blocks the provider like a veto (the platform credential never takes over)', async () => {
    const sysAzure = row({ id: 'sys-azure', tenantId: SYSTEM_TENANT_ID, provider: 'azure' });
    const { resolver, connections } = make({
      rows: { tenantRows: [], systemRows: [sysAzure] },
      suspended: [row({ id: 'conn-azure', provider: 'azure', service: 'llm', defaultForProvider: 'azure', tenantId: TENANT })],
    });
    await expect(resolver.resolve('llm', 'azure', TENANT)).rejects.toBeInstanceOf(ProviderVetoedException);
    expect(connections.toOverrideEntry).not.toHaveBeenCalled();
  });

  it('no suspended default: the platform credential serves the cloud provider as before', async () => {
    const sysAzure = row({ id: 'sys-azure', tenantId: SYSTEM_TENANT_ID, provider: 'azure' });
    const { resolver } = make({ rows: { tenantRows: [], systemRows: [sysAzure] } });
    await expect(resolver.resolve('llm', 'azure', TENANT)).resolves.toMatchObject({ connectionId: 'sys-azure' });
  });
});

describe('TASK-1166 ProviderCredentialResolver.availabilityFor', () => {
  it('checks resolved agent models by slug with ONE batched model read', async () => {
    const { resolver, modelRepository } = make({
      plan: 'STARTER',
      models: [
        { id: 'm-pro', slug: 'pro-only', tenantId: SYSTEM_TENANT_ID, limitedToPlans: ['PRO'] },
        { id: 'm-all', slug: 'everyone', tenantId: SYSTEM_TENANT_ID, limitedToPlans: [] },
      ],
      optOuts: [{ modelId: 'm-all', connectionId: null, optedOut: true }],
    });
    const gate = await resolver.availabilityFor(TENANT);
    expect(gate).not.toBeNull();
    const base = { provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID };
    await gate!.prefetch([
      { ...base, slug: 'pro-only' },
      { ...base, slug: 'everyone' },
    ]);
    expect(await gate!.check({ ...base, slug: 'pro-only' }, 'llm')).toEqual({ available: false, reason: 'NOT_IN_PLAN' });
    expect(await gate!.check({ ...base, slug: 'everyone' }, 'llm')).toEqual({ available: false, reason: 'MODEL_OPTED_OUT' });
    expect(modelRepository.findAll).toHaveBeenCalledTimes(1);
  });

  it('TASK-1188 C-4: refuses a candidate on a SYSTEM connection whose platform spend cap is reached, reading the cap state once', async () => {
    const { resolver, spendMeter } = make({ cappedConnectionIds: ['sys-azure'] });
    const gate = await resolver.availabilityFor(TENANT);
    const base = { tenantId: SYSTEM_TENANT_ID, provider: 'azure', limitedToPlans: [], limitedToTenants: [] };
    expect(await gate.check({ ...base, id: 'm-1', slug: 'gpt-4o', sourceConnectionId: 'sys-azure' }, 'llm')).toEqual({
      available: false,
      reason: 'SPEND_CAP_REACHED',
    });
    expect(await gate.check({ ...base, id: 'm-2', slug: 'own', tenantId: TENANT, sourceConnectionId: 'conn-1' }, 'llm')).toEqual({ available: true });
    expect(spendMeter.reachedFor).toHaveBeenCalledTimes(1);
    expect(spendMeter.reachedFor).toHaveBeenCalledWith(TENANT);
  });

  // TASK-1188 Phase 2 follow-up — an unwired gate used to answer `null`, which every resolver read as
  // "admit everything". It now fails closed: no model is admitted that could not be checked.
  it.each([
    ['no repositories', () => new ProviderCredentialResolver({} as never)],
    [
      'no engine repository (the C-5 engine half)',
      () => new ProviderCredentialResolver({} as never, { findAll: vi.fn() } as never, { findById: vi.fn() } as never, { findAll: vi.fn() } as never, { findAll: vi.fn() } as never),
    ],
    [
      'no spend meter (the C-4 spend-cap half)',
      () =>
        new ProviderCredentialResolver(
          {} as never,
          { findAll: vi.fn() } as never,
          { findById: vi.fn() } as never,
          { findAll: vi.fn() } as never,
          { findAll: vi.fn() } as never,
          { findByConnectionIds: vi.fn() } as never,
        ),
    ],
  ])('unwired (%s): 503 ELIGIBILITY_GATE_UNAVAILABLE, never a permissive gate', async (_label, build) => {
    const error = await build()
      .availabilityFor(TENANT)
      .catch((e: unknown) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(503);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'ELIGIBILITY_GATE_UNAVAILABLE' });
  });
});
