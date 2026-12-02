/**
 * TASK-1188 G3 / H6 — `InferenceQualityReadRepository` against live SQL.
 *
 * The unit suite mocks `$queryRaw` and pins the query SHAPE; this file executes it: the grouped
 * `percentile_cont` per (tenant, provider) with the failure filter, and the BYO activity read with its
 * `LEFT JOIN LATERAL` + `JSON_AGG` over `GuardrailEvaluation` and the row-value keyset.
 *
 * Writes and deletes only its own two tenant ids; never resets the database.
 * Prerequisites: the isolated test Postgres (port 5433) with the current schema. Run with
 * `pnpm test:integration`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, tenant context not yet established
import { CorePrismaClient, getPlatformAdminPrismaClient_Unscoped } from '@arcaai/database';

import { InferenceQualityReadRepository } from '../repositories/usage/InferenceQualityReadRepository';

const TENANT_A = '50000000-0000-0000-0000-000000011881';
const TENANT_B = '50000000-0000-0000-0000-000000011882';
const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-11-02T00:00:00.000Z');

let sequence = 0;
const attempt = (overrides: Record<string, unknown>) => {
  sequence += 1;
  return {
    tenantId: TENANT_A,
    idempotencyKey: `task1188-quality-${sequence}-${Math.random().toString(36).slice(2)}`,
    requestId: `req-${sequence}`,
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai',
    model: 'gpt-x',
    locality: 'cloud',
    fundingTier: 'platform',
    startedAt: new Date('2026-11-01T05:00:00.000Z'),
    totalMs: 100,
    status: 'ok',
    ...overrides,
  };
};

describe('InferenceQualityReadRepository (live SQL)', () => {
  let prisma: CorePrismaClient;
  let repository: InferenceQualityReadRepository;

  const clean = async () => {
    await prisma.$executeRaw`DELETE FROM core."AiInferenceAttempt" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
    await prisma.$executeRaw`DELETE FROM core."GuardrailEvaluation" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
  };

  beforeAll(async () => {
    prisma = getPlatformAdminPrismaClient_Unscoped();
    await prisma.$connect();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the stub UOW only needs `getDatabaseService()`
    repository = new InferenceQualityReadRepository({ getDatabaseService: () => prisma } as any);
  });

  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows carry only the columns each case needs
  const seed = (rows: Record<string, unknown>[]) => prisma.aiInferenceAttempt.createMany({ data: rows.map(attempt) as any });

  it('computes attempts, errors and p50/p95 per (tenant, provider) inside the window only', async () => {
    await seed([
      ...[100, 200, 300, 400, 1000].map((totalMs, index) => ({
        provider: 'openai',
        totalMs,
        ttftMs: 50 + index,
        status: index === 4 ? 'timeout' : 'ok',
      })),
      { provider: 'lm-studio', totalMs: 80, status: 'error' },
      { provider: 'openai', totalMs: 99999, startedAt: new Date('2026-11-03T00:00:00.000Z') }, // outside the window
      { tenantId: TENANT_B, provider: 'openai', totalMs: 5 },
    ]);

    const rows = await repository.latencyByProvider({ tenantId: TENANT_A, from: FROM, to: TO }, { limit: 10, offset: 0 });

    expect(rows.map((row) => [row.provider, row.attempts, row.errors])).toEqual([
      ['openai', 5, 1],
      ['lm-studio', 1, 1],
    ]);
    const openai = rows[0]!;
    expect(openai.p50TotalMs).toBe(300);
    expect(openai.p95TotalMs).toBeCloseTo(880, 5); // 400 + 0.8 × (1000 − 400)
    expect(openai.p50TtftMs).toBe(52);
    expect(rows[1]!.p50TtftMs).toBeNull(); // no attempt reported a first token
  });

  it('without a tenant groups every tenant, and pages with LIMIT + 1 / OFFSET', async () => {
    await seed([{ provider: 'openai' }, { provider: 'openai' }, { tenantId: TENANT_B, provider: 'openai' }]);
    const all = await repository.latencyByProvider({ from: FROM, to: TO }, { limit: 500, offset: 0 });
    const ours = all.filter((row) => row.tenantId === TENANT_A || row.tenantId === TENANT_B);
    expect(ours.map((row) => [row.tenantId, row.attempts])).toEqual([
      [TENANT_A, 2],
      [TENANT_B, 1],
    ]);
  });

  it('lists only the tenant’s tenant-funded attempts, newest first, with the request’s verdicts', async () => {
    await seed([
      {
        requestId: 'byo-1',
        fundingTier: 'tenant',
        provider: 'openai-compatible',
        startedAt: new Date('2026-11-01T06:00:00.000Z'),
        requestBytes: 4096n,
      },
      { requestId: 'byo-2', deployment: 'BYOK', provider: 'anthropic', startedAt: new Date('2026-11-01T07:00:00.000Z') },
      { requestId: 'platform-1', fundingTier: 'platform', startedAt: new Date('2026-11-01T08:00:00.000Z') },
      { tenantId: TENANT_B, requestId: 'byo-1', fundingTier: 'tenant', startedAt: new Date('2026-11-01T09:00:00.000Z') },
    ]);
    const evaluation = (id: string, tenantId: string, direction: 'INBOUND' | 'OUTBOUND', decision: string, at: string) => ({
      id,
      tenantId,
      requestId: 'byo-1',
      caller: 'text.generate',
      direction,
      decision,
      checks: [],
      policyVersion: 'v1',
      at: new Date(at),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- enum values as strings in a fixture
    await prisma.guardrailEvaluation.createMany({
      data: [
        evaluation('11880000-0000-0000-0000-000000000001', TENANT_A, 'INBOUND', 'ALLOW', '2026-11-01T05:59:59.000Z'),
        evaluation('11880000-0000-0000-0000-000000000002', TENANT_A, 'OUTBOUND', 'WARN', '2026-11-01T06:00:02.000Z'),
        evaluation('11880000-0000-0000-0000-000000000003', TENANT_B, 'INBOUND', 'BLOCK', '2026-11-01T08:59:59.000Z'),
      ] as any,
    });

    const first = await repository.listByoActivity({ tenantId: TENANT_A, from: FROM, to: TO }, { limit: 1, cursor: null });
    expect(first.map((row) => row.requestId)).toEqual(['byo-2', 'byo-1']); // limit + 1
    expect(first[0]!.verdicts).toEqual([]);

    const second = await repository.listByoActivity(
      { tenantId: TENANT_A, from: FROM, to: TO },
      { limit: 1, cursor: { startedAt: first[0]!.startedAt, id: first[0]!.id } },
    );
    expect(second.map((row) => row.requestId)).toEqual(['byo-1']);
    expect(second[0]!.requestBytes).toBe(4096);
    // Only this tenant's evaluations of this request — TENANT_B's same-id request is not joined.
    expect(second[0]!.verdicts.map((verdict) => [verdict.direction, verdict.decision])).toEqual([
      ['INBOUND', 'ALLOW'],
      ['OUTBOUND', 'WARN'],
    ]);
    expect(second[0]!.verdicts[0]!.at).toEqual(new Date('2026-11-01T05:59:59.000Z'));
  });
});
