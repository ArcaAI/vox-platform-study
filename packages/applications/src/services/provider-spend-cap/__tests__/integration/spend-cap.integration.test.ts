/**
 * TASK-1188 H2 / C3 — a provider spend cap against a real PostgreSQL database.
 *
 * T1 has a monthly cap on a PLATFORM (SYSTEM) connection. Today's ledger holds exactly the cap's worth
 * of platform-funded usage on it, plus far more of T1's OWN (BYO) spend and BYO platform overhead.
 * The meter must count only the platform-funded rows (100 %, reached), the gate must refuse the
 * platform model with `SPEND_CAP_REACHED`, and the chain must fall through to the tenant's BYO model.
 * With autoSwitch off the selected model answers 409. Raising the cap re-admits it.
 *
 * Why integration: the month-to-date spend is one raw SQL read (`ProviderSpendReadRepository`, a
 * UNION over the daily rollups and the ledger with enum casts and a tuple IN), and the notice claim is
 * a guarded `updateMany`. A unit fake models both; only the database proves them.
 *
 * Real: the cap, connection, model and opt-out repositories, the spend read, the meter, the availability
 * reader and the gate, the chain admission helpers. Faked: the tenant PLAN read and the SELL price book
 * (1 micro per unit; price resolution is unit-tested in the price-book suite).
 *
 * OPT-IN, like `publish-scope.integration.test.ts`: `HOPE_INTEG_DB=1` and a migrated database that
 * includes `20261123200000_task_1188_publish_scope_spend_caps`. The suite owns its rows (fixed ids under
 * a `1188c…` prefix) and deletes them around every run; it touches no seeded data.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, no tenant context is established outside Nest
import { CorePrismaClient, getPlatformAdminPrismaClient_Unscoped } from '@arcaai/database';
import {
  AiCapability,
  AiCostBasis,
  AiDeploymentKind,
  AiModelFormat,
  AiModelRepository,
  AiModelSource,
  AiProviderConnectionRepository,
  AiUsageUnit,
  ModelCategory,
  ModelTaskType,
  ModelType,
  ProviderSpendCapRepository,
  ProviderSpendReadRepository,
  SYSTEM_TENANT_ID,
  TenantAiOptOutRepository,
} from '@arcaai/domains';
import { ModelAvailabilityReader, TenantModelGate, type GateModel } from '../../../ai-model/model-availability';
import { admitFallbackModel, admitSelectedModel } from '../../../agent/inference-chain';
import { ProviderSpendMeter } from '../../provider-spend-meter';

const T1 = '1188c000-0000-4000-8000-000000000001';
const CONN_PLATFORM = '1188c000-0000-4000-8000-0000000000c1';
const CONN_BYO = '1188c000-0000-4000-8000-0000000000c2';
const M_PLATFORM = '1188c000-0000-4000-8000-0000000000a1';
const M_BYO = '1188c000-0000-4000-8000-0000000000a2';
const CAP_ID = '1188c000-0000-4000-8000-0000000000f1';
const EVENT_IDS = ['1188c000-0000-4000-8000-0000000000e1', '1188c000-0000-4000-8000-0000000000e2', '1188c000-0000-4000-8000-0000000000e3'];
const SLUGS = { [M_PLATFORM]: 'task1188c-platform', [M_BYO]: 'task1188c-own' } as const;
const PROVIDER = 'openai-compatible';

const enabled = process.env.HOPE_INTEG_DB === '1' && !!process.env.DATABASE_URL;

describe.skipIf(!enabled)('TASK-1188 H2/C3 — 100 % → SPEND_CAP_REACHED → the chain falls through; BYO spend never counts (integration)', () => {
  let base: CorePrismaClient;
  let caps: ProviderSpendCapRepository;
  let models: AiModelRepository;
  let meter: ProviderSpendMeter;
  let gateFor: (tenantId: string) => Promise<TenantModelGate>;

  const cleanup = async () => {
    await base.$executeRaw`DELETE FROM core."AiUsageEvent" WHERE id IN (${EVENT_IDS[0]}, ${EVENT_IDS[1]}, ${EVENT_IDS[2]})`;
    await base.$executeRaw`DELETE FROM core."ProviderSpendCap" WHERE id = ${CAP_ID}`;
    await base.$executeRaw`DELETE FROM core."AiModel" WHERE id IN (${M_PLATFORM}, ${M_BYO})`;
    await base.$executeRaw`DELETE FROM core."AiProviderConnection" WHERE id IN (${CONN_PLATFORM}, ${CONN_BYO})`;
  };

  beforeAll(async () => {
    base = getPlatformAdminPrismaClient_Unscoped();
    await base.$connect();
  });

  // The shared integration setup TRUNCATEs every table before EACH test (`tests/setup/integration.setup.ts`),
  // so the rows — and the meter, whose per-tenant cache would outlive them — are rebuilt per test.
  beforeEach(async () => {
    await cleanup();
    const db = { getDatabaseService: () => base, startTransaction: async () => {}, endTransaction: () => {} } as never;
    caps = new ProviderSpendCapRepository(db);
    models = new AiModelRepository(db);
    const connections = new AiProviderConnectionRepository(db);
    const optOuts = new TenantAiOptOutRepository(db);

    const connection = (id: string, tenantId: string, slug: string) =>
      (base as any).aiProviderConnection.create({
        data: { id, tenantId, service: 'llm', provider: PROVIDER, slug, defaultForProvider: null, enabled: true, encryptedApiKey: new Uint8Array([1]) },
      });
    await connection(CONN_PLATFORM, SYSTEM_TENANT_ID, 'task1188c-platform-pool');
    await connection(CONN_BYO, T1, 'task1188c-own-endpoint');

    const model = (id: string, tenantId: string, sourceConnectionId: string) =>
      (base as any).aiModel.create({
        data: {
          id,
          tenantId,
          name: SLUGS[id as keyof typeof SLUGS],
          slug: SLUGS[id as keyof typeof SLUGS],
          category: ModelCategory.NLP,
          taskType: ModelTaskType.TEXT_GENERATION,
          modelType: ModelType.BASE_MODEL,
          source: AiModelSource.HUGGINGFACE,
          sourceUri: `org/${id}`,
          format: AiModelFormat.GGUF,
          libraryName: 'llama.cpp',
          servedBy: 'lmstudio',
          deploymentKind: AiDeploymentKind.SELF_HOSTED,
          provider: PROVIDER,
          sourceConnectionId,
        },
      });
    await model(M_PLATFORM, SYSTEM_TENANT_ID, CONN_PLATFORM);
    await model(M_BYO, T1, CONN_BYO);

    await (base as any).providerSpendCap.create({
      data: { id: CAP_ID, tenantId: T1, service: 'llm', provider: PROVIDER, connectionId: CONN_PLATFORM, monthlyCapMicros: 1000n, notifyAtPct: [80, 100] },
    });

    const now = new Date();
    const event = (id: string, over: Record<string, unknown>) =>
      (base as any).aiUsageEvent.create({
        data: {
          id,
          tenantId: T1,
          idempotencyKey: `task1188c:${id}`,
          occurredAt: now,
          capability: AiCapability.LLM,
          operation: 'text.generate',
          provider: PROVIDER,
          unit: AiUsageUnit.INPUT_TOKEN,
          ...over,
        },
      });
    // Platform-funded: exactly the cap (1000 units × 1 micro).
    await event(EVENT_IDS[0], { connectionId: CONN_PLATFORM, deployment: AiDeploymentKind.SELF_HOSTED, quantity: '1000', costBasis: AiCostBasis.INTERNAL });
    // The tenant's OWN spend: never counts.
    await event(EVENT_IDS[1], { connectionId: CONN_BYO, deployment: AiDeploymentKind.BYOK, quantity: '900000', costBasis: AiCostBasis.BYOK_NOTIONAL });
    // BYO platform overhead (INTERNAL CPU on a BYOK call): the OVERHEAD line, never a cap.
    await event(EVENT_IDS[2], {
      connectionId: CONN_PLATFORM,
      deployment: AiDeploymentKind.BYOK,
      unit: AiUsageUnit.CPU_SECOND,
      quantity: '900000',
      costBasis: AiCostBasis.INTERNAL,
    });

    const tenants = { findById: vi.fn(async (id: string) => ({ id, plan: 'ENTERPRISE' })) };
    const priceBook = { resolveSellPrice: vi.fn(async () => ({ priceBookId: 'p', unitPriceMicros: 1n, bookVersion: 'test', currency: 'USD' })) };
    meter = new ProviderSpendMeter(caps, new ProviderSpendReadRepository(db), connections, tenants as never, priceBook as never);
    gateFor = async (tenantId: string) => {
      const r = new ModelAvailabilityReader({
        tenants,
        optOuts: optOuts as never,
        connections: connections as never,
        models: models as never,
        spendCaps: meter,
      });
      return new TenantModelGate(await r.load(tenantId), r);
    };
  });

  afterAll(async () => {
    if (!base) return;
    await cleanup();
    await base.$disconnect();
  });

  const candidates = async (): Promise<[GateModel, GateModel]> => {
    const [platform, own] = await Promise.all([models.findById(M_PLATFORM), models.findById(M_BYO)]);
    const project = (row: any): GateModel => ({
      id: row.id,
      slug: row.slug,
      tenantId: row.tenantId,
      provider: row.provider ?? null,
      sourceConnectionId: row.sourceConnectionId ?? null,
      limitedToPlans: row.limitedToPlans ?? [],
      limitedToTenants: row.limitedToTenants ?? [],
    });
    return [project(platform), project(own)];
  };

  it('counts only the platform-funded rows: exactly 100 %, reached', async () => {
    meter.invalidate(T1);
    const snapshot = await meter.snapshot(T1);
    expect(snapshot.caps).toHaveLength(1);
    expect(snapshot.caps[0]).toMatchObject({ spentMicros: 1000n, pct: 100, reached: true });
    expect([...snapshot.state.cappedConnectionIds]).toEqual([CONN_PLATFORM]);
  });

  it('autoSwitch on: the platform model is skipped and the chain falls through to the BYO model', async () => {
    meter.invalidate(T1);
    const gate = await gateFor(T1);
    const [platform, own] = await candidates();
    const quiet = { warn: () => undefined };
    expect(await gate.check(platform, 'llm')).toEqual({ available: false, reason: 'SPEND_CAP_REACHED' });
    expect(await admitSelectedModel(gate, platform, 'llm', true, { tenantId: T1, agentSlug: 'scribe' }, quiet)).toBe(false);
    expect(await admitFallbackModel(gate, own, 'llm', { tenantId: T1, agentSlug: 'scribe', kind: 'model' }, quiet)).toBe(true);
  });

  it('autoSwitch off: the selected platform model answers 409 SPEND_CAP_REACHED', async () => {
    meter.invalidate(T1);
    const gate = await gateFor(T1);
    const [platform] = await candidates();
    const error: any = await admitSelectedModel(gate, platform, 'llm', false, { tenantId: T1, agentSlug: 'scribe' }, { warn: () => undefined }).catch(
      (e) => e,
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'SPEND_CAP_REACHED', reason: 'SPEND_CAP_REACHED' });
  });

  it('the notice claim is won exactly once per threshold per month, even when two drains race', async () => {
    const period = new Date().toISOString().slice(0, 7);
    const results = await Promise.all([caps.claimNotice(CAP_ID, period, 100), caps.claimNotice(CAP_ID, period, 100)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await caps.claimNotice(CAP_ID, period, 80)).toBe(false);
    const row = await caps.findById(CAP_ID);
    expect(row).toMatchObject({ lastNotifiedPct: 100, lastNotifiedPeriod: period });
  });

  it('raising the cap re-admits the platform model', async () => {
    await (base as any).providerSpendCap.update({ where: { id: CAP_ID }, data: { monthlyCapMicros: 10_000n } });
    meter.invalidate(T1);
    const gate = await gateFor(T1);
    const [platform] = await candidates();
    expect(await gate.check(platform, 'llm')).toEqual({ available: true });
  });
});
