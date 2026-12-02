/**
 * TASK-1188 C-3 — the publish scope against a real PostgreSQL database.
 *
 * The same agent chain (primary + two fallbacks), resolved for T1 and for T3, yields a DIFFERENT chain:
 * T1 is on the publish list of the primary model and of the SYSTEM connection a fallback is declared on;
 * T3 is on neither. T3 never gets either model; with the agent's autoSwitch off, T3's resolution fails
 * closed with 409 `MODEL_NOT_PUBLISHED`.
 *
 * Why integration: the publish scope is read with Prisma SCALAR-LIST filters (`limitedToTenants:
 * { isEmpty: false }`) and the domain mapper must round-trip the `text[]` column. A unit fake models
 * both; only the database proves them.
 *
 * Real: the `AiModel`, `AiProviderConnection` and `TenantAiOptOut` repositories (rows written by this
 * suite), the availability reader and the gate, the chain admission helpers. Faked: the tenant's PLAN
 * read (a `Tenant` row is not needed to prove the publish scope; the plan rule is unit-tested).
 *
 * OPT-IN, like `connection-default-lifecycle.integration.test.ts`: `HOPE_INTEG_DB=1` and a migrated
 * database that includes `20261123200000_task_1188_publish_scope_spend_caps`. The suite owns its rows
 * (fixed ids under a `1188b…` prefix) and deletes them around every run; it touches no seeded data.
 *
 * The rows are written in `beforeEach`, never `beforeAll`: the shared `tests/setup/integration.setup.ts`
 * TRUNCATEs every `core` / `public` table before EACH test, so a row written once per file is gone by
 * the first test (the 2026-11-23 failure: `DATA_NOT_FOUND`, then an empty chain).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, no tenant context is established outside Nest
import { CorePrismaClient, getPlatformAdminPrismaClient_Unscoped } from '@arcaai/database';
import {
  AiDeploymentKind,
  AiModelFormat,
  AiModelRepository,
  AiModelSource,
  AiProviderConnectionRepository,
  ModelCategory,
  ModelTaskType,
  ModelType,
  SYSTEM_TENANT_ID,
  TenantAiOptOutRepository,
} from '@arcaai/domains';
import { ModelAvailabilityReader, TenantModelGate, type GateModel } from '../../model-availability';
import { admitFallbackModel, admitSelectedModel } from '../../../agent/inference-chain';

const T1 = '1188b000-0000-4000-8000-000000000001';
const T3 = '1188b000-0000-4000-8000-000000000003';
const CONN_ID = '1188b000-0000-4000-8000-0000000000c1';
const M_PRIMARY = '1188b000-0000-4000-8000-0000000000a1';
const M_ON_CONN = '1188b000-0000-4000-8000-0000000000a2';
const M_OPEN = '1188b000-0000-4000-8000-0000000000a3';
const SLUGS = { [M_PRIMARY]: 'task1188b-t1-only', [M_ON_CONN]: 'task1188b-on-t1-connection', [M_OPEN]: 'task1188b-open' } as const;

const enabled = process.env.HOPE_INTEG_DB === '1' && !!process.env.DATABASE_URL;

describe.skipIf(!enabled)('TASK-1188 C-3 — the same chain resolves differently in T1 and T3 (integration)', () => {
  let base: CorePrismaClient;
  let reader: (tenantId: string) => Promise<TenantModelGate>;
  let models: AiModelRepository;

  const cleanup = async () => {
    await base.$executeRaw`DELETE FROM core."AiModel" WHERE id IN (${M_PRIMARY}, ${M_ON_CONN}, ${M_OPEN})`;
    await base.$executeRaw`DELETE FROM core."AiProviderConnection" WHERE id = ${CONN_ID}`;
  };

  beforeAll(async () => {
    base = getPlatformAdminPrismaClient_Unscoped();
    await base.$connect();
    const db = { getDatabaseService: () => base, startTransaction: async () => {}, endTransaction: () => {} } as never;
    models = new AiModelRepository(db);
    const connections = new AiProviderConnectionRepository(db);
    const optOuts = new TenantAiOptOutRepository(db);

    const tenants = { findById: vi.fn(async (id: string) => ({ id, plan: 'ENTERPRISE' })) };
    reader = async (tenantId: string) => {
      const r = new ModelAvailabilityReader({ tenants, optOuts: optOuts as never, connections: connections as never, models: models as never });
      return new TenantModelGate(await r.load(tenantId), r);
    };
  });

  // After the shared setup's per-test TRUNCATE (setup hooks run first), so every test sees its rows.
  beforeEach(async () => {
    await cleanup();
    await (base as any).aiProviderConnection.create({
      data: {
        id: CONN_ID,
        tenantId: SYSTEM_TENANT_ID,
        service: 'llm',
        provider: 'openai-compatible',
        slug: 'task1188b-pool',
        defaultForProvider: null,
        enabled: true,
        limitedToTenants: [T1],
      },
    });
    const model = (id: string, extra: Record<string, unknown>) =>
      (base as any).aiModel.create({
        data: {
          id,
          tenantId: SYSTEM_TENANT_ID,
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
          provider: 'openai-compatible',
          ...extra,
        },
      });
    await model(M_PRIMARY, { limitedToTenants: [T1] });
    await model(M_ON_CONN, { sourceConnectionId: CONN_ID });
    await model(M_OPEN, {});
  });

  afterAll(async () => {
    if (!base) return;
    await cleanup();
    await base.$disconnect();
  });

  /** The agent's chain as a resolver holds it: slug-addressed projections, primary first. */
  const chain = async (): Promise<GateModel[]> => {
    const rows = await models.findAll({ filters: { id: { in: [M_PRIMARY, M_ON_CONN, M_OPEN] } } as never });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return [M_PRIMARY, M_ON_CONN, M_OPEN].map((id) => {
      const row = byId.get(id)!;
      return { slug: row.slug, tenantId: row.tenantId, provider: row.provider ?? null, sourceConnectionId: row.sourceConnectionId ?? null };
    });
  };

  const walk = async (tenantId: string): Promise<string[]> => {
    const gate = await reader(tenantId);
    const [primary, ...fallbacks] = await chain();
    const quiet = { warn: () => undefined };
    const served: string[] = [];
    if (await admitSelectedModel(gate, primary, 'llm', true, { tenantId, agentSlug: 'scribe' }, quiet)) served.push(primary.slug);
    for (const fallback of fallbacks) {
      if (await admitFallbackModel(gate, fallback, 'llm', { tenantId, agentSlug: 'scribe', kind: 'model' }, quiet)) served.push(fallback.slug);
    }
    return served;
  };

  it('the stored lists round-trip through the domain mapper', async () => {
    expect((await models.findById(M_PRIMARY)).limitedToTenants).toEqual([T1]);
    expect((await models.findById(M_OPEN)).limitedToTenants).toEqual([]);
  });

  it('T1 walks the whole chain; T3 gets only the model published to everyone', async () => {
    expect(await walk(T1)).toEqual([SLUGS[M_PRIMARY], SLUGS[M_ON_CONN], SLUGS[M_OPEN]]);
    expect(await walk(T3)).toEqual([SLUGS[M_OPEN]]);
  });

  it('with autoSwitch off, T3 fails closed with 409 MODEL_NOT_PUBLISHED and never reaches another model', async () => {
    const gate = await reader(T3);
    const [primary] = await chain();
    const error: any = await admitSelectedModel(gate, primary, 'llm', false, { tenantId: T3, agentSlug: 'scribe' }, { warn: () => undefined }).catch(
      (e) => e,
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'MODEL_NOT_PUBLISHED', reason: 'NOT_PUBLISHED' });
  });
});
