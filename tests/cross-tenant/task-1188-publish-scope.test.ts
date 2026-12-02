/**
 * TASK-1188 C-3 — cross-tenant contract for the PUBLISH scope (`limitedToTenants`).
 *
 * A built-in model published to tenants A and B (directly, or through the SYSTEM connection it is
 * declared on) is configuration on the SYSTEM row, never a copy. Tenant C:
 *   1. can not SEE it — the tenant catalogue omits it (and a model outside the plan stays greyed);
 *   2. can not RESOLVE it — the real gate, loaded for C, refuses it `NOT_PUBLISHED` at every tenant
 *      tier (selected with autoSwitch off → 409 `MODEL_NOT_PUBLISHED`; selected with autoSwitch on,
 *      agent fallback and the task-default tiers → skipped);
 *   3. reads only its own rows and SYSTEM's while the decision is made.
 * Tenant A sees and resolves the same model.
 *
 * Unit-level probe with fake repositories (it runs under `pnpm test:unit`), like the platform-default
 * cascade contract beside it: the point is the decision and its read shape.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiModelService, ModelAvailabilityReader, TenantModelGate, type GateModel } from '@arcaai/applications';
import { admitFallbackModel, admitSelectedModel, resolveTaskDefaultModels } from '../../packages/applications/src/services/agent/inference-chain';
import { createCrossTenantFixture } from './fixtures';

/** Literal mirror of `SYSTEM_TENANT_ID` (`@arcaai/domains`). */
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

const fx = createCrossTenantFixture();
const A = fx.tenantA.id;
const B = fx.tenantB.id;
const C = fx.tenantC.id;

const model = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name: id,
  description: null,
  tenantId: SYSTEM_TENANT_ID,
  provider: 'openai-compatible',
  taskType: 'TEXT_GENERATION',
  deploymentKind: 'SELF_HOSTED',
  availability: 'NOT_APPLICABLE',
  resourceStatus: 'ENABLED',
  tags: [],
  metaData: null,
  limitedToPlans: [],
  limitedToTenants: [],
  sourceConnectionId: 'sys-open',
  wireModelId: id,
  format: 'GGUF',
  libraryName: 'llama.cpp',
  ...over,
});

const MODELS = [model('open-model'), model('ab-model', { limitedToTenants: [A, B] }), model('ab-connection-model', { sourceConnectionId: 'sys-ab' })];
const CONNECTIONS = [
  {
    id: 'sys-open',
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'open',
    defaultForProvider: null,
    enabled: true,
    resourceStatus: 'ENABLED',
    limitedToTenants: [],
  },
  {
    id: 'sys-ab',
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'ab',
    defaultForProvider: null,
    enabled: true,
    resourceStatus: 'ENABLED',
    limitedToTenants: [A, B],
  },
];

/** Repositories that record every tenantId a read names. */
function repos() {
  const tenantIdsRead = new Set<string>();
  const note = (filters: Record<string, unknown> | undefined) => {
    const t = filters?.tenantId;
    if (typeof t === 'string') tenantIdsRead.add(t);
  };
  return {
    tenantIdsRead,
    tenants: { findById: vi.fn(async (id: string) => (tenantIdsRead.add(id), { id, plan: 'PRO' })) },
    optOuts: { findAll: vi.fn(async ({ filters }: any) => (note(filters), [])) },
    connections: {
      findAll: vi.fn(async ({ filters }: any) => {
        note(filters);
        if (filters?.resourceStatus) return [];
        if (filters?.limitedToTenants) return CONNECTIONS.filter((c) => c.limitedToTenants.length > 0);
        if (filters?.id?.in) return CONNECTIONS.filter((c) => filters.id.in.includes(c.id));
        return CONNECTIONS;
      }),
    },
    models: {
      findAll: vi.fn(
        async ({ filters }: any) => (note(filters), filters?.slug?.in ? MODELS.filter((m) => filters.slug.in.includes(m.slug)) : MODELS),
      ),
    },
  };
}

async function gateFor(tenantId: string) {
  const r = repos();
  const reader = new ModelAvailabilityReader({
    tenants: r.tenants,
    optOuts: r.optOuts as never,
    connections: r.connections as never,
    models: r.models as never,
  });
  return { gate: new TenantModelGate(await reader.load(tenantId), reader), r };
}

/** A candidate as the resolver holds it: a slug-addressed projection with no lists (the gate looks the row up). */
const projection = (slug: string): GateModel => {
  const row = MODELS.find((m) => m.slug === slug)!;
  return { slug, tenantId: SYSTEM_TENANT_ID, provider: row.provider, sourceConnectionId: row.sourceConnectionId };
};

const quiet = { warn: vi.fn() };

describe('TASK-1188 C-3 cross-tenant — a model published to A and B', () => {
  it('C can not SEE it: the catalogue omits the model and the model on the A/B connection; A lists both', async () => {
    const listed = async (tenantId: string) => {
      const r = repos();
      const cls = {
        get: vi.fn((k: string) => (k === 'tenantId' ? tenantId : k === 'user' ? { id: 'u', roles: ['TENANT_ADMIN'] } : null)),
        set: vi.fn(),
      };
      const connections = {
        list: vi.fn(async () => []),
        findDefaultRow: vi.fn(async () => null),
        resolveConnection: vi.fn(async () => null),
      };
      const service = new (AiModelService as unknown as new (...args: unknown[]) => AiModelService)(
        { findAll: vi.fn(async () => MODELS) },
        { baseClient: {} },
        { emit: vi.fn() },
        cls,
        connections,
        r.tenants,
        undefined,
        undefined,
        undefined,
        r.connections,
        r.optOuts,
      );
      return (await service.getCatalogue()).models.map((m) => m.id).sort();
    };
    expect(await listed(C)).toEqual(['open-model']);
    expect(await listed(A)).toEqual(['ab-connection-model', 'ab-model', 'open-model']);
  });

  it('C can not RESOLVE it at any tier; A can', async () => {
    const { gate: gateC } = await gateFor(C);
    const { gate: gateA } = await gateFor(A);
    for (const slug of ['ab-model', 'ab-connection-model']) {
      expect(await gateC.check(projection(slug), 'llm')).toEqual({ available: false, reason: 'NOT_PUBLISHED' });
      expect(await gateA.check(projection(slug), 'llm')).toEqual({ available: true });

      // Selected, autoSwitch off → 409 MODEL_NOT_PUBLISHED (fail closed, never another tier).
      const refused = await admitSelectedModel(gateC, projection(slug), 'llm', false, { tenantId: C, agentSlug: 'a' }, quiet).catch((e: any) => e);
      expect(refused.getStatus()).toBe(409);
      expect(refused.getResponse()).toMatchObject({ code: 'MODEL_NOT_PUBLISHED', reason: 'NOT_PUBLISHED' });
      // Selected with autoSwitch on, and an agent fallback: skipped.
      expect(await admitSelectedModel(gateC, projection(slug), 'llm', true, { tenantId: C, agentSlug: 'a' }, quiet)).toBe(false);
      expect(await admitFallbackModel(gateC, projection(slug), 'llm', { tenantId: C, agentSlug: 'a', kind: 'model' }, quiet)).toBe(false);
      expect(await admitSelectedModel(gateA, projection(slug), 'llm', false, { tenantId: A, agentSlug: 'a' }, quiet)).toBe(true);
    }
  });

  it('C never gets the A/B model from the tenant or platform task-default tiers; A does', async () => {
    const routing = {
      resolveDefault: vi.fn(),
      resolveOrderedDefaults: vi.fn(async (_t: string, _k: string, { tier }: { tier: string }) => ({
        source: tier === 'tenant' ? 'tenant' : 'system',
        models: [MODELS[1], MODELS[2], MODELS[0]],
      })),
    };
    const slugs = async (tenantId: string) => {
      const { gate } = await gateFor(tenantId);
      const defaults = await resolveTaskDefaultModels(routing as never, tenantId, 'text.generation' as never, quiet, {
        gate: gate as never,
        service: 'llm',
      });
      return [...new Set(defaults.map((d: any) => d.model?.slug ?? d.slug))].sort();
    };
    expect(await slugs(C)).toEqual(['open-model']);
    expect(await slugs(A)).toEqual(['ab-connection-model', 'ab-model', 'open-model']);
  });

  it("C's decision reads only C's rows and SYSTEM's", async () => {
    const { gate, r } = await gateFor(C);
    await gate.check(projection('ab-model'), 'llm');
    expect([...r.tenantIdsRead].sort()).toEqual([SYSTEM_TENANT_ID, C].sort());
  });
});
