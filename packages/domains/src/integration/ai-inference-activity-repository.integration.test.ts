/**
 * AiInferenceAttemptRepository activity reads (TASK-1166, OD-8) — live SQL integration test.
 *
 * The unit suite mocks `$queryRaw` and pins only the query SHAPE. This file is where the grouping SQL
 * executes: `ARRAY_AGG(... ORDER BY ...) FILTER (...)`, the row-value keyset, `date_bin`,
 * `GROUPING SETS`, `percentile_cont`, and the join to `AiProviderConnection`. Its cases mirror
 * `summarizeRequestAttempts` (the TS twin the per-request detail uses), so the two stay in agreement.
 *
 * Prerequisites: `pnpm infra:test:up` + `pnpm test:db:push` (isolated test Postgres, port 5433 — see
 * `tests/README.md`). Run with `pnpm test:integration`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, tenant context not yet established
import { getPlatformAdminPrismaClient_Unscoped, CorePrismaClient } from '@arcaai/database';
import { AiInferenceAttemptRepository } from '../repositories/generated/core/AiInferenceAttemptRepository';

const TENANT_A = '50000000-0000-0000-0000-000000001166';
const TENANT_B = '50000000-0000-0000-0000-000000001167';
const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-11-02T00:00:00.000Z');

const at = (iso: string): Date => new Date(iso);

let sequence = 0;
function attempt(overrides: Record<string, unknown>) {
  sequence += 1;
  return {
    tenantId: TENANT_A,
    idempotencyKey: `task1166-integration-${sequence}-${Math.random().toString(36).slice(2)}`,
    requestId: 'req-1',
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai',
    connectionId: null,
    model: 'gpt-x',
    locality: 'cloud',
    fundingTier: 'tenant',
    startedAt: at('2026-11-01T05:00:00.000Z'),
    totalMs: 100,
    status: 'ok',
    ...overrides,
  };
}

/** Minimal UnitOfWork stub; the repository only calls `getDatabaseService()`. */
function createUnitOfWorkStub(client: CorePrismaClient) {
  return { getDatabaseService: () => client };
}

describe('AiInferenceAttemptRepository activity reads (live SQL)', () => {
  let basePrisma: CorePrismaClient;
  let repository: AiInferenceAttemptRepository;

  beforeAll(async () => {
    basePrisma = getPlatformAdminPrismaClient_Unscoped();
    await basePrisma.$connect();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the stub UOW only needs to satisfy `getDatabaseService()`
    repository = new AiInferenceAttemptRepository(createUnitOfWorkStub(basePrisma) as any);
  });

  afterAll(async () => {
    await basePrisma.$executeRaw`DELETE FROM core."AiInferenceAttempt" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
    await basePrisma.$executeRaw`DELETE FROM core."AiProviderConnection" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
    await basePrisma.$disconnect();
  });

  beforeEach(async () => {
    await basePrisma.$executeRaw`DELETE FROM core."AiInferenceAttempt" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
    await basePrisma.$executeRaw`DELETE FROM core."AiProviderConnection" WHERE "tenantId" IN (${TENANT_A}, ${TENANT_B})`;
  });

  async function seed(rows: Record<string, unknown>[]): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixture rows carry only the columns each case needs
    await basePrisma.aiInferenceAttempt.createMany({ data: rows.map(attempt) as any });
  }

  it('groups per (tenant, request), serves from the last successful attempt, and measures first start to last end', async () => {
    await seed([
      {
        requestId: 'req-1',
        tier: 1,
        attempt: 0,
        status: 'timeout',
        errorClass: 'ReadTimeout',
        startedAt: at('2026-11-01T05:00:00.000Z'),
        totalMs: 1000,
      },
      { requestId: 'req-1', tier: 1, attempt: 1, status: 'error', startedAt: at('2026-11-01T05:00:01.200Z'), totalMs: 300 },
      {
        requestId: 'req-1',
        tier: 3,
        attempt: 0,
        candidateKind: 'fallback-model',
        provider: 'vllm',
        model: 'qwen',
        locality: 'local',
        status: 'ok',
        startedAt: at('2026-11-01T05:00:02.000Z'),
        totalMs: 700,
      },
      // The same request id in another tenant is another request.
      { tenantId: TENANT_B, requestId: 'req-1', status: 'error', startedAt: at('2026-11-01T04:00:00.000Z') },
    ]);

    const rows = await repository.groupRequests({ from: FROM, to: TO }, { limit: 10 });
    const own = rows.filter((row) => [TENANT_A, TENANT_B].includes(row.tenantId));

    expect(own).toHaveLength(2);
    expect(own[0]).toMatchObject({
      tenantId: TENANT_A,
      requestId: 'req-1',
      status: 'ok',
      servingTier: 'fallback-model',
      servingTierIndex: 3,
      provider: 'vllm',
      model: 'qwen',
      attemptCount: 3,
      totalLatencyMs: 2700,
    });
    expect(own[1]).toMatchObject({ tenantId: TENANT_B, status: 'error', servingTier: null, provider: null });
  });

  // F-10 — NLP guard calls that reused a text request's id are not attempts of that request.
  it("reads a request as its own service's chain: NLP guard calls sharing its id are neither attempts nor 'served by'", async () => {
    const guard = (iso: string, model: string) => ({
      requestId: 'req-mixed',
      service: 'nlp',
      operation: 'guardrail.pii',
      provider: 'built-in',
      model,
      locality: 'local',
      fundingTier: 'platform',
      startedAt: at(iso),
      totalMs: 50,
    });
    await seed([
      guard('2026-11-01T05:00:00.000Z', 'fastino/GLiNER2-Guardrails-PII-Multi'),
      { requestId: 'req-mixed', provider: 'lm-studio', model: 'gemma', startedAt: at('2026-11-01T05:00:01.000Z'), totalMs: 2000 },
      guard('2026-11-01T05:00:04.000Z', 'fastino/GLiNER2-Guardrails-PII-Multi'),
      guard('2026-11-01T05:00:05.000Z', 'blaze999/Medical-NER'),
      // A direct NLP request is still a request of its own.
      { ...guard('2026-11-01T06:00:00.000Z', 'blaze999/Medical-NER'), requestId: 'req-nlp', operation: 'ner' },
    ]);
    const scope = { from: FROM, to: TO, tenantId: TENANT_A };

    const rows = await repository.groupRequests(scope, { limit: 10 });
    expect(rows.map((row) => [row.requestId, row.service, row.provider, row.model, row.attemptCount])).toEqual([
      ['req-nlp', 'nlp', 'built-in', 'blaze999/Medical-NER', 1],
      ['req-mixed', 'text', 'lm-studio', 'gemma', 1],
    ]);
    expect(rows[1].totalLatencyMs).toBe(2000);
    expect((await repository.groupRequests({ ...scope, provider: 'built-in' }, { limit: 10 })).map((row) => row.requestId)).toEqual(['req-nlp']);

    const { totals } = await repository.summarizeRequests(scope, 3600);
    expect(totals).toMatchObject({ requests: 2, attempts: 2 });
  });

  // N-4 — guardrail scans a text window by window under one X-Request-Id; rows from before F-10 share it.
  it('reads an NLP window scan as one attempt with the longest call as its latency; retries and chain services are untouched', async () => {
    const call = (requestId: string, second: number, overrides: Record<string, unknown> = {}) => ({
      requestId,
      service: 'nlp',
      operation: 'guard.pii',
      provider: 'built-in',
      model: 'fastino/GLiNER2-Guardrails-PII-Multi',
      locality: 'local',
      fundingTier: 'platform',
      startedAt: at(`2026-11-01T05:00:${String(second).padStart(2, '0')}.000Z`),
      totalMs: 50,
      ...overrides,
    });
    await seed([
      ...Array.from({ length: 10 }, (_, index) => call('req-scan', index * 2, index === 3 ? { totalMs: 80 } : {})),
      call('req-retried', 30, { status: 'error' }),
      call('req-retried', 31, { attempt: 1 }),
      // An STT fallback can share tier 1, attempt 0 with the leg it replaced: still two attempts.
      { requestId: 'req-stt', service: 'stt', operation: 'transcribe.batch', status: 'error', startedAt: at('2026-11-01T05:00:40.000Z'), totalMs: 1000 },
      {
        requestId: 'req-stt',
        service: 'stt',
        operation: 'transcribe.batch',
        candidateKind: 'fallback-model',
        startedAt: at('2026-11-01T05:00:42.000Z'),
        totalMs: 1000,
      },
    ]);
    const scope = { from: FROM, to: TO, tenantId: TENANT_A };

    const rows = await repository.groupRequests(scope, { limit: 10 });
    expect(rows.map((row) => [row.requestId, row.attemptCount, row.totalLatencyMs])).toEqual([
      ['req-stt', 2, 3000],
      ['req-retried', 2, 1050],
      ['req-scan', 1, 80],
    ]);

    const { totals } = await repository.summarizeRequests(scope, 3600);
    expect(totals).toMatchObject({ requests: 3, attempts: 5 });
    expect(totals.p95LatencyMs).toBeLessThan(3000);
  });

  it('keeps a request by its FIRST attempt, grouped whole across the window edge', async () => {
    await seed([
      // Starts just before the window: excluded, even though its retry falls inside.
      { requestId: 'req-before', startedAt: at('2026-10-31T23:59:59.000Z'), status: 'error' },
      { requestId: 'req-before', attempt: 1, startedAt: at('2026-11-01T00:00:01.000Z') },
      // Starts inside the window, retries past its end: included, with both attempts.
      { requestId: 'req-edge', startedAt: at('2026-11-01T23:59:59.000Z'), status: 'error' },
      { requestId: 'req-edge', attempt: 1, startedAt: at('2026-11-02T00:00:02.000Z'), status: 'ok' },
    ]);

    const rows = (await repository.groupRequests({ from: FROM, to: TO, tenantId: TENANT_A }, { limit: 10 })).map((row) => [
      row.requestId,
      row.attemptCount,
      row.status,
    ]);

    expect(rows).toEqual([['req-edge', 2, 'ok']]);
  });

  it('pages by keyset without gaps or repeats', async () => {
    await seed(Array.from({ length: 5 }, (_, index) => ({ requestId: `req-${index}`, startedAt: new Date(Date.UTC(2026, 10, 1, 6, 0, index)) })));

    const first = await repository.groupRequests({ from: FROM, to: TO, tenantId: TENANT_A }, { limit: 2 });
    expect(first.map((row) => row.requestId)).toEqual(['req-4', 'req-3', 'req-2']);
    const last = first[1];
    const second = await repository.groupRequests(
      { from: FROM, to: TO, tenantId: TENANT_A },
      { limit: 2, cursor: { startedAt: last.startedAt, requestId: last.requestId, tenantId: last.tenantId } },
    );
    expect(second.map((row) => row.requestId)).toEqual(['req-2', 'req-1', 'req-0']);
  });

  it('filters provider on any attempt, and serving tier and status on the request', async () => {
    await seed([
      { requestId: 'req-fallback', provider: 'openai', status: 'error' },
      {
        requestId: 'req-fallback',
        tier: 2,
        candidateKind: 'fallback-agent',
        provider: 'azure',
        status: 'ok',
        startedAt: at('2026-11-01T05:00:01.000Z'),
      },
      { requestId: 'req-primary', provider: 'azure', startedAt: at('2026-11-01T06:00:00.000Z') },
    ]);

    const scope = { from: FROM, to: TO, tenantId: TENANT_A };
    const ids = async (filter: Record<string, string>) =>
      (await repository.groupRequests({ ...scope, ...filter }, { limit: 10 })).map((row) => row.requestId);

    expect(await ids({ provider: 'openai' })).toEqual(['req-fallback']);
    expect(await ids({ servingTier: 'fallback-agent' })).toEqual(['req-fallback']);
    expect(await ids({ status: 'ok', servingTier: 'primary' })).toEqual(['req-primary']);
  });

  it('summarises totals over every request and per bucket aligned on `from`', async () => {
    await seed([
      { requestId: 'r1', startedAt: at('2026-11-01T01:10:00.000Z'), totalMs: 100 },
      { requestId: 'r2', startedAt: at('2026-11-01T01:20:00.000Z'), status: 'error', totalMs: 300 },
      { requestId: 'r2', tier: 2, candidateKind: 'platform-default', startedAt: at('2026-11-01T01:20:01.000Z'), totalMs: 200 },
      { requestId: 'r3', startedAt: at('2026-11-01T03:00:00.000Z'), status: 'timeout', totalMs: 900 },
    ]);

    const { totals, buckets } = await repository.summarizeRequests({ from: FROM, to: TO, tenantId: TENANT_A }, 3600);

    expect(totals).toMatchObject({ requests: 3, attempts: 4, failedRequests: 1, servedRequests: 2, fallbackServed: 1 });
    expect(totals.p95LatencyMs).toBeGreaterThan(0);
    expect(buckets.map((bucket) => [bucket.bucketStart.toISOString(), bucket.requests])).toEqual([
      ['2026-11-01T01:00:00.000Z', 2],
      ['2026-11-01T03:00:00.000Z', 1],
    ]);
  });

  it('returns a zero totals row for an empty window', async () => {
    const { totals, buckets } = await repository.summarizeRequests({ from: FROM, to: TO, tenantId: TENANT_A }, 3600);

    expect(totals).toEqual({ requests: 0, attempts: 0, failedRequests: 0, servedRequests: 0, fallbackServed: 0, p95LatencyMs: null });
    expect(buckets).toEqual([]);
  });

  it('aggregates attempts per connection, a deleted connection included', async () => {
    await seed([
      { connectionId: 'conn-gone', provider: 'openai-compatible', status: 'ok', totalMs: 100 },
      { connectionId: 'conn-gone', provider: 'openai-compatible', requestId: 'req-2', status: 'error', totalMs: 300 },
      { connectionId: null, provider: 'vllm', fundingTier: 'platform', requestId: 'req-3' },
    ]);

    const rows = await repository.aggregateByConnection({ from: FROM, to: TO, tenantId: TENANT_A }, 500);

    expect(rows).toEqual([
      expect.objectContaining({
        connectionId: 'conn-gone',
        provider: 'openai-compatible',
        attempts: 2,
        errors: 1,
        ownerTenantId: null,
        soleTenantId: TENANT_A,
        tenantFunded: true,
      }),
      expect.objectContaining({ connectionId: null, provider: 'vllm', attempts: 1, errors: 0, tenantFunded: false }),
    ]);
  });

  it('reads one request in chain order', async () => {
    await seed([
      { tier: 2, candidateKind: 'fallback-agent', startedAt: at('2026-11-01T05:00:02.000Z') },
      { tier: 1, attempt: 1, status: 'error', startedAt: at('2026-11-01T05:00:01.000Z') },
      { tier: 1, attempt: 0, status: 'error' },
    ]);

    const rows = await repository.findRequestAttempts('req-1', TENANT_A, 200);

    expect(rows.map((row) => [row.tier, row.attempt])).toEqual([
      [1, 0],
      [1, 1],
      [2, 0],
    ]);
  });

  // TASK-1166 L3 — the agent column and filter, and the flat attempts list.
  it('derives the request agent from its attempts and filters on it, "no agent" included', async () => {
    await seed([
      { requestId: 'req-agent', agentSlug: 'clinic-summarizer', status: 'error' },
      { requestId: 'req-agent', tier: 2, candidateKind: 'fallback-model', agentSlug: 'clinic-summarizer', startedAt: at('2026-11-01T05:00:01.000Z') },
      { requestId: 'req-none', startedAt: at('2026-11-01T06:00:00.000Z') },
    ]);

    const all = await repository.groupRequests({ from: FROM, to: TO, tenantId: TENANT_A }, { limit: 10 });
    expect(all.map((row) => [row.requestId, row.agentSlug])).toEqual([
      ['req-none', null],
      ['req-agent', 'clinic-summarizer'],
    ]);

    const byAgent = await repository.groupRequests({ from: FROM, to: TO, tenantId: TENANT_A, agentSlug: 'clinic-summarizer' }, { limit: 10 });
    expect(byAgent.map((row) => row.requestId)).toEqual(['req-agent']);

    const noAgent = await repository.groupRequests({ from: FROM, to: TO, tenantId: TENANT_A, agentSlug: null }, { limit: 10 });
    expect(noAgent.map((row) => row.requestId)).toEqual(['req-none']);

    const summary = await repository.summarizeRequests({ from: FROM, to: TO, tenantId: TENANT_A, agentSlug: 'clinic-summarizer' }, 3600);
    expect(summary.totals).toMatchObject({ requests: 1, attempts: 2 });
  });

  it('lists attempts newest first, filtered on the attempt, paged by (startedAt, id) without gaps or repeats', async () => {
    await seed([
      { requestId: 'r1', agentSlug: 'a1', status: 'error', startedAt: at('2026-11-01T05:00:00.000Z') },
      { requestId: 'r1', agentSlug: 'a1', attempt: 1, startedAt: at('2026-11-01T05:00:01.000Z') },
      { requestId: 'r2', startedAt: at('2026-11-01T05:00:01.000Z') },
      { tenantId: TENANT_B, requestId: 'r3', startedAt: at('2026-11-01T07:00:00.000Z') },
    ]);

    const first = await repository.listAttempts({ from: FROM, to: TO, tenantId: TENANT_A }, { limit: 2 });
    expect(first).toHaveLength(3); // limit + 1
    const page1 = first.slice(0, 2);
    const last = page1[1];
    const second = await repository.listAttempts(
      { from: FROM, to: TO, tenantId: TENANT_A },
      { limit: 2, cursor: { startedAt: last.startedAt, id: last.id } },
    );
    const ids = [...page1, ...second].map((row) => row.id);
    expect(new Set(ids).size).toBe(3);
    expect([...page1, ...second].map((row) => row.startedAt.toISOString())).toEqual([
      '2026-11-01T05:00:01.000Z',
      '2026-11-01T05:00:01.000Z',
      '2026-11-01T05:00:00.000Z',
    ]);

    const failed = await repository.listAttempts({ from: FROM, to: TO, tenantId: TENANT_A, agentSlug: 'a1', status: 'error' }, { limit: 10 });
    expect(failed.map((row) => [row.requestId, row.attempt, row.agentSlug])).toEqual([['r1', 0, 'a1']]);

    const noAgent = await repository.listAttempts({ from: FROM, to: TO, agentSlug: null }, { limit: 10 });
    expect(
      noAgent
        .filter((row) => [TENANT_A, TENANT_B].includes(row.tenantId))
        .map((row) => row.requestId)
        .sort(),
    ).toEqual(['r2', 'r3']);
  });

  // TASK-1166 L4 — persisted connection health, idle connections included.
  it('carries connection health, and lists an idle connection in scope but never a deleted one', async () => {
    const checkedAt = at('2026-11-01T08:00:00.000Z');
    const busy = await basePrisma.aiProviderConnection.create({
      data: {
        tenantId: TENANT_A,
        service: 'llm',
        provider: 'openai-compatible',
        slug: 'gpu-busy',
        healthStatus: 'DEGRADED',
        healthCheckedAt: checkedAt,
        enabled: true,
      },
    });
    const idle = await basePrisma.aiProviderConnection.create({
      data: {
        tenantId: TENANT_A,
        service: 'llm',
        provider: 'openai-compatible',
        slug: 'gpu-idle',
        healthStatus: 'UNREACHABLE',
        healthCheckedAt: checkedAt,
      },
    });
    await basePrisma.aiProviderConnection.create({
      data: { tenantId: TENANT_A, service: 'llm', provider: 'openai-compatible', slug: 'gpu-gone', resourceStatus: 'DELETED' },
    });
    await basePrisma.aiProviderConnection.create({
      data: { tenantId: TENANT_B, service: 'llm', provider: 'openai-compatible', slug: 'other-tenant' },
    });
    await basePrisma.aiProviderConnection.create({ data: { tenantId: TENANT_A, service: 'vector', provider: 'qdrant', slug: 'vectors' } });
    await seed([{ connectionId: busy.id, provider: 'openai-compatible', status: 'error' }]);

    const attemptsOnly = await repository.aggregateByConnection({ from: FROM, to: TO, tenantId: TENANT_A }, 500);
    expect(attemptsOnly).toEqual([
      expect.objectContaining({
        connectionId: busy.id,
        healthStatus: 'DEGRADED',
        healthCheckedAt: checkedAt,
        enabled: true,
        resourceStatus: 'ENABLED',
      }),
    ]);

    const rows = await repository.aggregateByConnection({ from: FROM, to: TO, tenantId: TENANT_A }, 500, ['llm', 'stt']);
    expect(rows).toEqual([
      expect.objectContaining({ connectionId: busy.id, attempts: 1, errors: 1, healthStatus: 'DEGRADED' }),
      expect.objectContaining({
        connectionId: idle.id,
        attempts: 0,
        errors: 0,
        ownerTenantId: TENANT_A,
        slug: 'gpu-idle',
        healthStatus: 'UNREACHABLE',
        p95LatencyMs: null,
      }),
    ]);
  });
});
