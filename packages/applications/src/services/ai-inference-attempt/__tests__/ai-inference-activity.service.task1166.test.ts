/**
 * TASK-1166 AC-D1…D6 — the inference activity read plane: requests grouped from attempts at query time
 * (OD-8), the activity summary and the per-connection aggregate. The SQL is mocked here (its shape is
 * pinned in the repository suite, its execution in the domains integration suite); this suite owns the
 * window bound, the unknown-tenant 404, the keyset cursor, tenant names, bucket filling, the rates, and
 * the per-request detail built tier by tier.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';

import { AiInferenceActivityService } from '../ai-inference-activity.service';
import { requestGroupId, requestTaskAttempts, summarizeRequestAttempts } from '../inference-request-grouping';
import { encodeCursor } from '../../../common/cursorPagination';

const FROM = '2026-11-01T00:00:00.000Z';
const TO = '2026-11-02T00:00:00.000Z';
const SYSTEM = '00000000-0000-0000-0000-000000000000';

function groupedRow(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: 'tenant-a',
    requestId: 'req-1',
    startedAt: new Date('2026-11-01T05:00:00.000Z'),
    service: 'text',
    operation: 'generate',
    status: 'ok',
    servingTier: 'primary',
    servingTierIndex: 1,
    attemptCount: 1,
    totalLatencyMs: 800,
    provider: 'openai',
    connectionId: 'conn-1',
    model: 'gpt-x',
    ...overrides,
  };
}

function attemptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att-1',
    tenantId: 'tenant-a',
    requestId: 'req-1',
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai',
    connectionId: 'conn-1',
    endpointHost: null,
    model: 'gpt-x',
    deployment: 'CLOUD',
    locality: 'cloud',
    fundingTier: 'tenant',
    startedAt: new Date('2026-11-01T05:00:00.000Z'),
    queueMs: 1,
    ttftMs: 100,
    totalMs: 500,
    status: 'ok',
    errorClass: null,
    httpStatus: 200,
    cpuSeconds: null,
    cpuSource: 'unavailable',
    gpuSeconds: 0.5,
    gpuSource: 'apportioned',
    memoryMb: null,
    memorySource: 'unavailable',
    traceId: null,
    ...overrides,
  };
}

describe('AiInferenceActivityService', () => {
  let attempts: Record<string, ReturnType<typeof vi.fn>>;
  let tenants: Record<string, ReturnType<typeof vi.fn>>;
  let service: AiInferenceActivityService;

  beforeEach(() => {
    attempts = {
      groupRequests: vi.fn().mockResolvedValue([]),
      summarizeRequests: vi.fn().mockResolvedValue({
        totals: { requests: 0, attempts: 0, failedRequests: 0, servedRequests: 0, fallbackServed: 0, p95LatencyMs: null },
        buckets: [],
      }),
      aggregateByConnection: vi.fn().mockResolvedValue([]),
      findRequestAttempts: vi.fn().mockResolvedValue([]),
    };
    tenants = {
      findByIdOrNull: vi.fn().mockResolvedValue({ id: 'tenant-a', name: 'Alpha' }),
      findAll: vi.fn().mockResolvedValue([
        { id: 'tenant-a', name: 'Alpha' },
        { id: 'tenant-b', name: 'Beta' },
        { id: SYSTEM, name: 'System' },
      ]),
    };
    service = new AiInferenceActivityService(attempts as never, tenants as never);
  });

  describe('the window (OD-8)', () => {
    it.each([
      ['no window', {}],
      ['no end', { from: FROM }],
      ['no start', { to: TO }],
    ])('refuses %s', async (_label, window) => {
      await expect(service.listRequests(undefined, window as never)).rejects.toThrow(BadRequestException);
      expect(attempts.groupRequests).not.toHaveBeenCalled();
    });

    it('refuses a window that ends before it starts', async () => {
      await expect(service.listRequests(undefined, { from: TO, to: FROM })).rejects.toThrow(BadRequestException);
    });

    it('refuses a window longer than seven days', async () => {
      await expect(service.listRequests(undefined, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:01.000Z' })).rejects.toThrow(/7 days/);
    });

    it('accepts exactly seven days', async () => {
      await service.listRequests(undefined, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z' });
      expect(attempts.groupRequests).toHaveBeenCalled();
    });

    it('applies the same bound to the summary and the providers aggregate', async () => {
      const tooLong = { from: '2026-10-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' };
      await expect(service.summary(undefined, tooLong)).rejects.toThrow(BadRequestException);
      await expect(service.providers(undefined, tooLong)).rejects.toThrow(BadRequestException);
    });
  });

  describe('scope', () => {
    it('reads across all tenants when the scope names none, and checks no tenant', async () => {
      await service.listRequests(undefined, { from: FROM, to: TO });

      expect(attempts.groupRequests.mock.calls[0][0]).toEqual({ from: new Date(FROM), to: new Date(TO) });
      expect(tenants.findByIdOrNull).not.toHaveBeenCalled();
    });

    it('pins the read to the scoped tenant', async () => {
      await service.listRequests('tenant-a', { from: FROM, to: TO });

      expect(attempts.groupRequests.mock.calls[0][0]).toMatchObject({ tenantId: 'tenant-a' });
    });

    it.each(['listRequests', 'summary', 'providers', 'getRequest'] as const)(
      'answers an unknown tenant with a 404 on %s, not an empty result',
      async (method) => {
        tenants.findByIdOrNull.mockResolvedValueOnce(null);

        const call =
          method === 'getRequest'
            ? service.getRequest('tenant-x', 'req-1')
            : (service[method] as (t: string, q: unknown) => Promise<unknown>)('tenant-x', { from: FROM, to: TO });

        await expect(call).rejects.toThrow(NotFoundException);
        for (const read of Object.values(attempts)) expect(read).not.toHaveBeenCalled();
      },
    );
  });

  describe('listRequests', () => {
    it('passes every filter through, the serving tier as `tier`', async () => {
      await service.listRequests(undefined, {
        from: FROM,
        to: TO,
        provider: 'openai',
        connectionId: 'conn-1',
        model: 'gpt-x',
        service: 'text',
        operation: 'generate',
        tier: 'fallback-model',
        status: 'error',
      });

      expect(attempts.groupRequests.mock.calls[0][0]).toEqual({
        from: new Date(FROM),
        to: new Date(TO),
        provider: 'openai',
        connectionId: 'conn-1',
        model: 'gpt-x',
        service: 'text',
        operation: 'generate',
        servingTier: 'fallback-model',
        status: 'error',
      });
    });

    it('returns one row per (tenant, request) with the tenant name, newest first, and a cursor when there is more', async () => {
      attempts.groupRequests.mockResolvedValueOnce([
        groupedRow({ requestId: 'req-2', startedAt: new Date('2026-11-01T06:00:00.000Z') }),
        groupedRow({ tenantId: 'tenant-b', requestId: 'req-1', servingTier: 'fallback-model', servingTierIndex: 3, attemptCount: 4 }),
        groupedRow({ requestId: 'req-0', startedAt: new Date('2026-11-01T04:00:00.000Z') }),
      ]);

      const page = await service.listRequests(undefined, { from: FROM, to: TO, limit: 2 });

      expect(attempts.groupRequests.mock.calls[0][1]).toEqual({ limit: 2, cursor: null });
      expect(page.hasMore).toBe(true);
      expect(page.limit).toBe(2);
      expect(page.data.map((row) => [row.tenantId, row.tenantName, row.requestId])).toEqual([
        ['tenant-a', 'Alpha', 'req-2'],
        ['tenant-b', 'Beta', 'req-1'],
      ]);
      expect(page.data[1]).toMatchObject({
        servingTier: 'fallback-model',
        servingTierIndex: 3,
        attemptCount: 4,
        startedAt: '2026-11-01T05:00:00.000Z',
      });
      expect(tenants.findAll).toHaveBeenCalledTimes(1);
      expect(tenants.findAll.mock.calls[0][0].where).toEqual({ id: { in: ['tenant-a', 'tenant-b'] } });

      // The cursor round-trips into the next call's keyset.
      await service.listRequests(undefined, { from: FROM, to: TO, limit: 2, cursor: page.nextCursor! });
      expect(attempts.groupRequests.mock.calls[1][1]).toEqual({
        limit: 2,
        cursor: { startedAt: new Date('2026-11-01T05:00:00.000Z'), tenantId: 'tenant-b', requestId: 'req-1' },
      });
    });

    it('keeps a request id that itself contains a colon intact through the cursor', async () => {
      const cursor = encodeCursor({ k: '2026-11-01T05:00:00.000Z', id: 'tenant-b:req:with:colons' });

      await service.listRequests(undefined, { from: FROM, to: TO, cursor });

      expect(attempts.groupRequests.mock.calls[0][1].cursor).toMatchObject({ tenantId: 'tenant-b', requestId: 'req:with:colons' });
    });

    it.each([
      ['garbage', 'not-a-cursor'],
      ['a bad timestamp', encodeCursor({ k: 'yesterday', id: 'tenant-a:req-1' })],
      ['no tenant part', encodeCursor({ k: FROM, id: 'req-1' })],
    ])('refuses %s as a cursor', async (_label, cursor) => {
      await expect(service.listRequests(undefined, { from: FROM, to: TO, cursor })).rejects.toThrow(BadRequestException);
    });

    it('reads no tenant names for an empty page', async () => {
      const page = await service.listRequests(undefined, { from: FROM, to: TO });

      expect(page).toEqual({ data: [], nextCursor: null, hasMore: false, limit: 10 });
      expect(tenants.findAll).not.toHaveBeenCalled();
    });
  });

  describe('summary', () => {
    it('derives the rates and fills every bucket of the window, hourly for a day', async () => {
      attempts.summarizeRequests.mockResolvedValueOnce({
        totals: { requests: 8, attempts: 13, failedRequests: 2, servedRequests: 6, fallbackServed: 3, p95LatencyMs: 1500.4 },
        buckets: [
          {
            bucketStart: new Date('2026-11-01T02:00:00.000Z'),
            requests: 8,
            attempts: 13,
            failedRequests: 2,
            servedRequests: 6,
            fallbackServed: 3,
            p95LatencyMs: 1500.4,
          },
        ],
      });

      const result = await service.summary('tenant-a', { from: FROM, to: TO, service: 'text' });

      expect(attempts.summarizeRequests).toHaveBeenCalledWith(
        { from: new Date(FROM), to: new Date(TO), tenantId: 'tenant-a', service: 'text' },
        3600,
      );
      expect(result).toMatchObject({
        from: FROM,
        to: TO,
        bucketSeconds: 3600,
        requests: 8,
        attempts: 13,
        failedRequests: 2,
        failurePct: 25,
        fallbackServedPct: 50,
        p95LatencyMs: 1500,
      });
      expect(result.buckets).toHaveLength(24);
      expect(result.buckets[0]).toEqual({ bucketStart: FROM, requests: 0, attempts: 0, failedRequests: 0, fallbackServed: 0, p95LatencyMs: null });
      expect(result.buckets[2]).toEqual({
        bucketStart: '2026-11-01T02:00:00.000Z',
        requests: 8,
        attempts: 13,
        failedRequests: 2,
        fallbackServed: 3,
        p95LatencyMs: 1500,
      });
    });

    it.each([
      [6 * 60 * 60 * 1000, 300, 72],
      [7 * 24 * 60 * 60 * 1000, 21600, 28],
    ])('sizes buckets to the window (%d ms → %d s, %d buckets)', async (spanMs, bucketSeconds, count) => {
      const to = new Date(new Date(FROM).getTime() + spanMs).toISOString();

      const result = await service.summary(undefined, { from: FROM, to });

      expect(attempts.summarizeRequests.mock.calls[0][1]).toBe(bucketSeconds);
      expect(result.buckets).toHaveLength(count);
    });

    it('answers null rates, not NaN, when there is nothing to divide', async () => {
      const result = await service.summary(undefined, { from: FROM, to: TO });

      expect(result).toMatchObject({ requests: 0, failurePct: null, fallbackServedPct: null, p95LatencyMs: null });
    });
  });

  describe('providers', () => {
    it('answers per connection with the owning tenant name, the kind and the error rate', async () => {
      attempts.aggregateByConnection.mockResolvedValueOnce([
        {
          connectionId: 'conn-sys',
          provider: 'openai-compatible',
          service: 'llm',
          slug: 'gpu-2',
          name: 'GPU 2',
          ownerTenantId: SYSTEM,
          soleTenantId: null,
          tenantFunded: false,
          attempts: 40,
          errors: 4,
          p95LatencyMs: 300.6,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          resourceStatus: null,
        },
        {
          connectionId: 'conn-b',
          provider: 'openai',
          service: 'llm',
          slug: 'default',
          name: null,
          ownerTenantId: 'tenant-b',
          soleTenantId: 'tenant-b',
          tenantFunded: true,
          attempts: 10,
          errors: 0,
          p95LatencyMs: 900,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          resourceStatus: null,
        },
        // The connection row is gone; the attempts still say whose endpoint it was.
        {
          connectionId: 'conn-gone',
          provider: 'openai-compatible',
          service: null,
          slug: null,
          name: null,
          ownerTenantId: null,
          soleTenantId: 'tenant-a',
          tenantFunded: true,
          attempts: 2,
          errors: 2,
          p95LatencyMs: null,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          resourceStatus: null,
        },
        // An engine attempt with no connection id at all.
        {
          connectionId: null,
          provider: 'vllm',
          service: null,
          slug: null,
          name: null,
          ownerTenantId: null,
          soleTenantId: null,
          tenantFunded: false,
          attempts: 5,
          errors: 1,
          p95LatencyMs: 120,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          resourceStatus: null,
        },
      ]);

      const result = await service.providers(undefined, { from: FROM, to: TO });

      expect(attempts.aggregateByConnection).toHaveBeenCalledWith({ from: new Date(FROM), to: new Date(TO) }, 500, expect.any(Array));
      expect(tenants.findAll).toHaveBeenCalledTimes(1);
      expect(result.truncated).toBe(false);
      expect(result.data).toEqual([
        {
          connectionId: 'conn-sys',
          provider: 'openai-compatible',
          service: 'llm',
          slug: 'gpu-2',
          name: 'GPU 2',
          kind: 'built-in',
          tenantId: SYSTEM,
          tenantName: 'System',
          attempts: 40,
          errors: 4,
          errorRatePct: 10,
          p95LatencyMs: 301,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          suspended: false,
        },
        {
          connectionId: 'conn-b',
          provider: 'openai',
          service: 'llm',
          slug: 'default',
          name: null,
          kind: 'tenant',
          tenantId: 'tenant-b',
          tenantName: 'Beta',
          attempts: 10,
          errors: 0,
          errorRatePct: 0,
          p95LatencyMs: 900,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          suspended: false,
        },
        {
          connectionId: 'conn-gone',
          provider: 'openai-compatible',
          service: null,
          slug: null,
          name: null,
          kind: 'tenant',
          tenantId: 'tenant-a',
          tenantName: 'Alpha',
          attempts: 2,
          errors: 2,
          errorRatePct: 100,
          p95LatencyMs: null,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          suspended: false,
        },
        {
          connectionId: null,
          provider: 'vllm',
          service: null,
          slug: null,
          name: null,
          kind: 'built-in',
          tenantId: null,
          tenantName: null,
          attempts: 5,
          errors: 1,
          errorRatePct: 20,
          p95LatencyMs: 120,
          healthStatus: null,
          healthCheckedAt: null,
          enabled: null,
          suspended: false,
        },
      ]);
    });

    describe('the in-process models (N-4)', () => {
      const aggregate = (overrides: Record<string, unknown>) => ({
        connectionId: null,
        provider: 'built-in',
        service: null,
        slug: null,
        name: null,
        ownerTenantId: null,
        soleTenantId: null,
        tenantFunded: false,
        attempts: 0,
        errors: 0,
        p95LatencyMs: null,
        healthStatus: null,
        healthCheckedAt: null,
        enabled: null,
        resourceStatus: null,
        ...overrides,
      });
      const seeded = (overrides: Record<string, unknown> = {}) =>
        aggregate({
          connectionId: '87000000-0000-0000-0000-000000000005',
          service: 'llm',
          slug: 'built-in',
          ownerTenantId: SYSTEM,
          healthStatus: 'NOT_TESTED',
          enabled: true,
          resourceStatus: 'ACTIVE',
          ...overrides,
        });

      it("are one row: the platform's idle connection folds into the row holding the attempts, and keeps its health", async () => {
        attempts.aggregateByConnection.mockResolvedValueOnce([aggregate({ attempts: 480, errors: 2, p95LatencyMs: 61 }), seeded()]);

        const result = await service.providers(undefined, { from: FROM, to: TO });

        expect(result.data).toHaveLength(1);
        expect(result.data[0]).toMatchObject({
          connectionId: null,
          provider: 'built-in',
          service: null,
          kind: 'built-in',
          attempts: 480,
          errors: 2,
          p95LatencyMs: 61,
          healthStatus: 'NOT_TESTED',
          enabled: true,
          suspended: false,
        });
      });

      it('with no attempts in the window, the connection is still the one row', async () => {
        attempts.aggregateByConnection.mockResolvedValueOnce([seeded()]);

        const result = await service.providers(undefined, { from: FROM, to: TO });

        expect(result.data.map((row) => [row.connectionId, row.attempts])).toEqual([['87000000-0000-0000-0000-000000000005', 0]]);
      });

      it('never folds a connection that served attempts of its own, a tenant connection, or another engine', async () => {
        attempts.aggregateByConnection.mockResolvedValueOnce([
          aggregate({ attempts: 480 }),
          seeded({ attempts: 3 }),
          seeded({ connectionId: 'conn-tenant', ownerTenantId: 'tenant-a' }),
          aggregate({ provider: 'vllm', attempts: 5 }),
          seeded({ connectionId: 'conn-vllm', provider: 'vllm' }),
        ]);

        const result = await service.providers(undefined, { from: FROM, to: TO });

        expect(result.data.map((row) => row.connectionId ?? row.provider)).toEqual([
          'built-in',
          '87000000-0000-0000-0000-000000000005',
          'conn-tenant',
          'vllm',
          'conn-vllm',
        ]);
      });
    });

    it('says when the bounded read was cut short', async () => {
      attempts.aggregateByConnection.mockResolvedValueOnce(
        Array.from({ length: 501 }, (_, index) => ({
          connectionId: `c-${index}`,
          provider: 'p',
          service: null,
          slug: null,
          name: null,
          ownerTenantId: null,
          soleTenantId: null,
          tenantFunded: false,
          attempts: 1,
          errors: 0,
          p95LatencyMs: 1,
        })),
      );

      const result = await service.providers(undefined, { from: FROM, to: TO });

      expect(attempts.aggregateByConnection.mock.calls[0][1]).toBe(500);
      expect(result.truncated).toBe(true);
      expect(result.data).toHaveLength(500);
    });
  });

  describe('getRequest', () => {
    it('returns the attempts tier by tier, with retries, error class, latency, locality, pseudonymized and labelled compute', async () => {
      attempts.findRequestAttempts.mockResolvedValueOnce([
        attemptRow({
          id: 'a1',
          attempt: 0,
          status: 'timeout',
          errorClass: 'ReadTimeout',
          httpStatus: null,
          totalMs: 1000,
          gpuSeconds: null,
          gpuSource: 'unavailable',
        }),
        attemptRow({
          id: 'a2',
          attempt: 1,
          status: 'error',
          errorClass: 'HTTPStatusError',
          httpStatus: 503,
          startedAt: new Date('2026-11-01T05:00:01.200Z'),
          totalMs: 300,
        }),
        attemptRow({
          id: 'a3',
          tier: 3,
          candidateKind: 'fallback-model',
          attempt: 0,
          provider: 'vllm',
          connectionId: null,
          model: 'qwen',
          locality: 'local',
          fundingTier: 'platform',
          deployment: 'SELF_HOSTED',
          startedAt: new Date('2026-11-01T05:00:02.000Z'),
          totalMs: 700,
        }),
      ]);

      const detail = await service.getRequest('tenant-a', 'req-1');

      expect(attempts.findRequestAttempts).toHaveBeenCalledWith('req-1', 'tenant-a', 200);
      expect(detail).toMatchObject({
        tenantId: 'tenant-a',
        tenantName: 'Alpha',
        requestId: 'req-1',
        service: 'text',
        operation: 'generate',
        status: 'ok',
        servingTier: 'fallback-model',
        servingTierIndex: 3,
        provider: 'vllm',
        model: 'qwen',
        attemptCount: 3,
        totalLatencyMs: 2700,
        startedAt: '2026-11-01T05:00:00.000Z',
      });
      expect(detail.tiers.map((tier) => [tier.tier, tier.candidateKind, tier.retries, tier.attempts.length])).toEqual([
        [1, 'primary', 1, 2],
        [3, 'fallback-model', 0, 1],
      ]);
      expect(detail.tiers[0].attempts[0]).toMatchObject({
        attempt: 0,
        status: 'timeout',
        errorClass: 'ReadTimeout',
        totalMs: 1000,
        locality: 'cloud',
        pseudonymized: true,
      });
      expect(detail.tiers[0].attempts[1]).toMatchObject({ status: 'error', errorClass: 'HTTPStatusError', httpStatus: 503 });
      expect(detail.tiers[1].attempts[0]).toMatchObject({ locality: 'local', pseudonymized: false, fundingTier: 'platform' });
      expect(detail.tiers[1].attempts[0].compute).toEqual({
        cpuSeconds: null,
        cpuSource: 'unavailable',
        gpuSeconds: 0.5,
        gpuSource: 'apportioned',
        memoryMb: null,
        memorySource: 'unavailable',
      });
    });

    it('leaves pseudonymized unknown when the attempt names no locality', async () => {
      attempts.findRequestAttempts.mockResolvedValueOnce([attemptRow({ locality: null })]);

      const detail = await service.getRequest(undefined, 'req-1');

      expect(detail.tiers[0].attempts[0].pseudonymized).toBeNull();
    });

    it('answers an unknown request with a 404', async () => {
      await expect(service.getRequest('tenant-a', 'req-missing')).rejects.toThrow(NotFoundException);
    });

    // F-10 — an NLP guard call that carried the caller's request id is not an attempt of that request.
    it('a text request that shares its id with NLP guard calls: served by, attempts and the trace are the text chain only', async () => {
      const guard = (id: string, seconds: number, model: string) =>
        attemptRow({
          id,
          service: 'nlp',
          operation: 'guardrail.pii',
          provider: 'built-in',
          connectionId: null,
          model,
          locality: 'local',
          startedAt: new Date(`2026-11-01T05:00:0${seconds}.000Z`),
          totalMs: 50,
        });
      attempts.findRequestAttempts.mockResolvedValueOnce([
        guard('g0', 0, 'fastino/GLiNER2-Guardrails-PII-Multi'),
        attemptRow({ id: 't1', model: 'gemma', startedAt: new Date('2026-11-01T05:00:01.000Z'), totalMs: 2000 }),
        guard('g1', 4, 'fastino/GLiNER2-Guardrails-PII-Multi'),
        guard('g2', 5, 'blaze999/Medical-NER'),
      ]);

      const detail = await service.getRequest('tenant-a', 'req-1');

      expect(detail).toMatchObject({ service: 'text', operation: 'generate', status: 'ok', model: 'gemma', provider: 'openai', attemptCount: 1 });
      expect(detail.totalLatencyMs).toBe(2000);
      expect(detail.tiers.flatMap((tier) => tier.attempts.map((attempt) => attempt.id))).toEqual(['t1']);
    });

    it('a window scan that shares one id: one attempt, no retries, the longest call as latency, and every call still listed (N-4)', async () => {
      const windowCall = (id: string, seconds: number, totalMs: number) =>
        attemptRow({
          id,
          service: 'nlp',
          operation: 'guard.pii',
          provider: 'built-in',
          connectionId: null,
          model: 'fastino/GLiNER2-Guardrails-PII-Multi',
          locality: 'local',
          startedAt: new Date(`2026-11-01T05:00:0${seconds}.000Z`),
          totalMs,
        });
      attempts.findRequestAttempts.mockResolvedValueOnce([windowCall('w0', 0, 50), windowCall('w1', 4, 70), windowCall('w2', 9, 40)]);

      const detail = await service.getRequest('tenant-a', 'req-1');

      expect(detail).toMatchObject({ service: 'nlp', attemptCount: 1, totalLatencyMs: 70 });
      expect(detail.tiers).toHaveLength(1);
      expect(detail.tiers[0].retries).toBe(0);
      expect(detail.tiers[0].attempts.map((attempt) => attempt.id)).toEqual(['w0', 'w1', 'w2']);
    });

    // Owner decision: since F-10 each window has its own request id, so an auxiliary-only request is the trace.
    describe('an auxiliary-only request grouped by trace', () => {
      const windowCall = (id: string, requestId: string, seconds: number, totalMs: number) =>
        attemptRow({
          id,
          requestId,
          traceId: 'trace-1',
          service: 'nlp',
          operation: 'guard.pii',
          provider: 'built-in',
          connectionId: null,
          model: 'fastino/GLiNER2-Guardrails-PII-Multi',
          locality: 'local',
          startedAt: new Date(`2026-11-01T05:00:0${seconds}.000Z`),
          totalMs,
        });

      it("answers by the earliest row's request id whichever id was asked for, with every call of the group", async () => {
        attempts.findRequestAttempts.mockResolvedValueOnce([windowCall('w0', 'req-a', 0, 50), windowCall('w1', 'req-b', 4, 70), windowCall('w2', 'req-c', 9, 40)]);

        const detail = await service.getRequest('tenant-a', 'req-c');

        expect(attempts.findRequestAttempts).toHaveBeenCalledWith('req-c', 'tenant-a', 200);
        expect(detail).toMatchObject({ requestId: 'req-a', service: 'nlp', attemptCount: 1, totalLatencyMs: 70 });
        expect(detail.tiers[0].retries).toBe(0);
        expect(detail.tiers[0].attempts.map((attempt) => attempt.id)).toEqual(['w0', 'w1', 'w2']);
      });

      it('lists a row of the group under the id the repository grouped it by', async () => {
        attempts.groupRequests.mockResolvedValueOnce([
          groupedRow({ requestId: 'req-a', service: 'nlp', operation: 'guard.pii', attemptCount: 1, totalLatencyMs: 70 }),
          groupedRow({ requestId: 'req-z' }),
        ]);

        const page = await service.listRequests('tenant-a', { from: FROM, to: TO, limit: 1 });

        expect(page.data.map((row) => [row.requestId, row.attemptCount])).toEqual([['req-a', 1]]);
        expect(page.nextCursor).toBe(encodeCursor({ k: '2026-11-01T05:00:00.000Z', id: 'tenant-a:req-a' }));
      });
    });

    it('still reports real retries of an NLP call and of a chain service', async () => {
      attempts.findRequestAttempts.mockResolvedValueOnce([attemptRow({ id: 'a0', attempt: 0, status: 'error' }), attemptRow({ id: 'a1', attempt: 1 })]);
      expect((await service.getRequest('tenant-a', 'req-1')).tiers[0].retries).toBe(1);

      attempts.findRequestAttempts.mockResolvedValueOnce([
        attemptRow({ id: 'n0', service: 'nlp', attempt: 0, status: 'error' }),
        attemptRow({ id: 'n1', service: 'nlp', attempt: 1 }),
      ]);
      expect((await service.getRequest('tenant-a', 'req-2')).tiers[0].retries).toBe(1);
    });

    it('asks a cross-tenant reader to name the tenant when one request id spans several', async () => {
      attempts.findRequestAttempts.mockResolvedValueOnce([attemptRow(), attemptRow({ id: 'b1', tenantId: 'tenant-b' })]);

      await expect(service.getRequest(undefined, 'req-1')).rejects.toThrow(/tenantId/);
    });
  });
});

describe('summarizeRequestAttempts', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 10, 1, 5, 0, seconds));

  it('serves from the LAST successful attempt in chain order and reports its candidate kind as the serving tier', () => {
    const summary = summarizeRequestAttempts([
      {
        tier: 2,
        attempt: 0,
        candidateKind: 'fallback-agent',
        status: 'ok',
        startedAt: at(5),
        totalMs: 100,
        provider: 'b',
        connectionId: 'c-b',
        model: 'm-b',
        service: 'text',
        operation: 'generate',
      },
      {
        tier: 1,
        attempt: 0,
        candidateKind: 'primary',
        status: 'error',
        startedAt: at(0),
        totalMs: 4000,
        provider: 'a',
        connectionId: 'c-a',
        model: 'm-a',
        service: 'text',
        operation: 'generate',
      },
    ]);

    expect(summary).toMatchObject({
      status: 'ok',
      servingTier: 'fallback-agent',
      servingTierIndex: 2,
      provider: 'b',
      connectionId: 'c-b',
      model: 'm-b',
      attemptCount: 2,
    });
  });

  it('measures total latency from the first start to the last end, so backoff between attempts counts', () => {
    const summary = summarizeRequestAttempts([
      {
        tier: 1,
        attempt: 0,
        candidateKind: 'primary',
        status: 'error',
        startedAt: at(0),
        totalMs: 1000,
        provider: 'a',
        connectionId: null,
        model: null,
        service: 'text',
        operation: 'generate',
      },
      {
        tier: 1,
        attempt: 1,
        candidateKind: 'primary',
        status: 'ok',
        startedAt: at(3),
        totalMs: 500,
        provider: 'a',
        connectionId: null,
        model: null,
        service: 'text',
        operation: 'generate',
      },
    ]);

    expect(summary.totalLatencyMs).toBe(3500);
  });

  it('reports the last attempt status and no serving tier when nothing succeeded', () => {
    const summary = summarizeRequestAttempts([
      {
        tier: 1,
        attempt: 0,
        candidateKind: 'primary',
        status: 'error',
        startedAt: at(0),
        totalMs: 10,
        provider: 'a',
        connectionId: null,
        model: 'm',
        service: 'text',
        operation: 'generate',
      },
      {
        tier: 1,
        attempt: 1,
        candidateKind: 'primary',
        status: 'timeout',
        startedAt: at(1),
        totalMs: null,
        provider: 'a',
        connectionId: null,
        model: 'm',
        service: 'text',
        operation: 'generate',
      },
    ]);

    expect(summary).toMatchObject({ status: 'timeout', servingTier: null, servingTierIndex: null, provider: null, connectionId: null, model: null });
    expect(summary.totalLatencyMs).toBe(1000);
  });

  // F-10 — a request is one service's chain; auxiliary NLP/guardrail calls that reused its id are not part of it.
  const base = { tier: 1, attempt: 0, candidateKind: 'primary', totalMs: 10, connectionId: null, operation: 'generate' };
  it("serves, counts and times only the request's own service: an NLP guard call after it is not 'served by'", () => {
    const summary = summarizeRequestAttempts([
      { ...base, status: 'ok', startedAt: at(0), totalMs: 1000, provider: 'lm-studio', model: 'gemma', service: 'text' },
      { ...base, status: 'ok', startedAt: at(2), provider: 'built-in', model: 'blaze999/Medical-NER', service: 'nlp', operation: 'ner' },
    ]);
    expect(summary).toMatchObject({ service: 'text', provider: 'lm-studio', model: 'gemma', attemptCount: 1, totalLatencyMs: 1000 });
  });

  it('an NLP guard call BEFORE the generation does not make the request an NLP request', () => {
    const summary = summarizeRequestAttempts([
      { ...base, status: 'ok', startedAt: at(0), provider: 'built-in', model: 'guard', service: 'nlp', operation: 'guardrail.pii' },
      { ...base, status: 'error', startedAt: at(1), provider: 'lm-studio', model: 'gemma', service: 'text' },
    ]);
    expect(summary).toMatchObject({ service: 'text', operation: 'generate', status: 'error', provider: null, attemptCount: 1 });
  });

  it('a request made only of NLP calls is still an NLP request', () => {
    const summary = summarizeRequestAttempts([
      { ...base, status: 'ok', startedAt: at(0), provider: 'built-in', model: 'blaze999/Medical-NER', service: 'nlp', operation: 'ner' },
    ]);
    expect(summary).toMatchObject({ service: 'nlp', provider: 'built-in', attemptCount: 1 });
  });

  // N-4 — guardrail scans a text window by window under one X-Request-Id. Each window is one call; rows
  // written before F-10 still share that id, and repeating a chain position is not a retry.
  const windowCall = (seconds: number, totalMs: number) => ({
    ...base,
    status: 'ok',
    startedAt: at(seconds),
    totalMs,
    provider: 'built-in',
    model: 'fastino/GLiNER2-Guardrails-PII-Multi',
    service: 'nlp',
    operation: 'guard.pii',
  });

  it("a window scan's NLP calls are one attempt, and its latency is the longest call, not the span of the scan", () => {
    const summary = summarizeRequestAttempts(Array.from({ length: 66 }, (_, index) => windowCall(index % 10, index === 7 ? 80 : 50)));
    expect(summary).toMatchObject({ service: 'nlp', operation: 'guard.pii', status: 'ok', attemptCount: 1, totalLatencyMs: 80 });
  });

  it('an NLP call that really was retried still counts its retry', () => {
    const summary = summarizeRequestAttempts([
      { ...windowCall(0, 50), status: 'error' },
      { ...windowCall(1, 50), attempt: 1 },
    ]);
    expect(summary).toMatchObject({ status: 'ok', attemptCount: 2 });
  });

  // The twin of `requestsCte`'s trace group: the SQL reads the same cases in the domains integration suite.
  it('an auxiliary-only group with a trace keeps every auxiliary row: nothing of the trace disappears with the second service', () => {
    const rows = [
      { ...windowCall(0, 50), traceId: 'trace-1' },
      { ...windowCall(1, 90), service: 'guardrail', traceId: 'trace-1' },
    ];
    expect(requestTaskAttempts(rows)).toHaveLength(2);
    expect(summarizeRequestAttempts(rows)).toMatchObject({ service: 'nlp', attemptCount: 1, totalLatencyMs: 90 });
  });

  it('with no trace, auxiliary rows that share one id still read as their first service', () => {
    expect(requestTaskAttempts([windowCall(0, 50), { ...windowCall(1, 90), service: 'guardrail' }]).map((row) => row.service)).toEqual(['nlp']);
  });

  it("a chain request sharing a trace with a guard call is still its own service's chain", () => {
    const summary = summarizeRequestAttempts([
      { ...windowCall(0, 50), traceId: 'trace-1' },
      { ...base, status: 'ok', startedAt: at(1), totalMs: 1000, provider: 'lm-studio', model: 'gemma', service: 'text', traceId: 'trace-1' },
    ]);
    expect(summary).toMatchObject({ service: 'text', provider: 'lm-studio', attemptCount: 1, totalLatencyMs: 1000 });
  });

  it("names a group by its earliest row's request id; a tie on position goes to the lowest id", () => {
    expect(
      requestGroupId([
        { ...windowCall(4, 50), requestId: 'req-a' },
        { ...windowCall(0, 50), requestId: 'req-b' },
      ]),
    ).toBe('req-b');
    expect(
      requestGroupId([
        { ...windowCall(0, 50), requestId: 'req-b' },
        { ...windowCall(0, 50), requestId: 'req-a' },
      ]),
    ).toBe('req-a');
  });

  it('a chain service keeps every row as an attempt, even at the same position: an STT fallback can share tier 1, attempt 0', () => {
    const summary = summarizeRequestAttempts([
      { ...base, status: 'error', startedAt: at(0), totalMs: 1000, provider: 'vllm', model: 'whisper', service: 'stt', operation: 'transcribe.batch' },
      { ...base, candidateKind: 'fallback-model', status: 'ok', startedAt: at(2), totalMs: 1000, provider: 'azure', model: 'whisper-1', service: 'stt', operation: 'transcribe.batch' },
    ]);
    expect(summary).toMatchObject({ service: 'stt', status: 'ok', attemptCount: 2, servingTier: 'fallback-model' });
    expect(summary.totalLatencyMs).toBe(at(2).getTime() + 1000 - at(0).getTime());
  });
});
