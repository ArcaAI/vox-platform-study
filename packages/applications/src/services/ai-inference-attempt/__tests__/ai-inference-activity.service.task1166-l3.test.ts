/**
 * TASK-1166 lanes L3/L4 — the agent on the activity read plane (column, filter, detail), the flat
 * attempts list behind the Attempts tab, and persisted connection health on the providers read.
 * The SQL is mocked; its shape and execution are pinned in the domains suites.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AiInferenceActivityService } from '../ai-inference-activity.service';
import { ListInferenceAttemptsActivityQuery, ListInferenceRequestsQuery } from '../dto/inference-activity.dto';
import { summarizeRequestAttempts } from '../inference-request-grouping';
import { encodeCursor } from '../../../common/cursorPagination';

const FROM = '2026-11-01T00:00:00.000Z';
const TO = '2026-11-02T00:00:00.000Z';
const SYSTEM = '00000000-0000-0000-0000-000000000000';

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
    queueMs: null,
    ttftMs: 100,
    totalMs: 500,
    status: 'ok',
    errorClass: null,
    httpStatus: 200,
    cpuSeconds: null,
    cpuSource: 'unavailable',
    gpuSeconds: null,
    gpuSource: 'unavailable',
    memoryMb: null,
    memorySource: 'unavailable',
    traceId: null,
    agentSlug: null,
    ...overrides,
  };
}

const errorsOf = (cls: new () => object, plain: Record<string, unknown>): string[] =>
  validateSync(plainToInstance(cls, plain) as object).map((error) => error.property);

describe('AiInferenceActivityService — agent, attempts, health (TASK-1166 L3/L4)', () => {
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
      listAttempts: vi.fn().mockResolvedValue([]),
    };
    tenants = {
      findByIdOrNull: vi.fn().mockResolvedValue({ id: 'tenant-a', name: 'Alpha' }),
      findAll: vi.fn().mockResolvedValue([
        { id: 'tenant-a', name: 'Alpha' },
        { id: 'tenant-b', name: 'Beta' },
      ]),
    };
    service = new AiInferenceActivityService(attempts as never, tenants as never);
  });

  describe('the agent filter', () => {
    it('passes a slug through, and `-` as "no agent" (null)', async () => {
      await service.listRequests(undefined, { from: FROM, to: TO, agentSlug: 'clinic-summarizer' });
      await service.summary(undefined, { from: FROM, to: TO, agentSlug: '-' });

      expect(attempts.groupRequests.mock.calls[0][0]).toMatchObject({ agentSlug: 'clinic-summarizer' });
      expect(attempts.summarizeRequests.mock.calls[0][0]).toEqual({ from: new Date(FROM), to: new Date(TO), agentSlug: null });
    });

    it('leaves the agent unfiltered when none is named', async () => {
      await service.listRequests(undefined, { from: FROM, to: TO });

      expect(attempts.groupRequests.mock.calls[0][0]).not.toHaveProperty('agentSlug');
    });

    it.each([
      ['clinic-summarizer', []],
      ['-', []],
      ['two words', ['agentSlug']],
      ['-x', ['agentSlug']],
      ['a'.repeat(129), ['agentSlug']],
    ])('the query DTO accepts a slug token or `-` only (%s)', (agentSlug, invalid) => {
      expect(errorsOf(ListInferenceRequestsQuery, { from: FROM, to: TO, agentSlug })).toEqual(invalid);
      expect(errorsOf(ListInferenceAttemptsActivityQuery, { from: FROM, to: TO, agentSlug })).toEqual(invalid);
    });
  });

  describe('the agent column', () => {
    it('returns the request agent on each list row', async () => {
      attempts.groupRequests.mockResolvedValueOnce([
        {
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
          agentSlug: 'clinic-summarizer',
        },
      ]);

      const page = await service.listRequests(undefined, { from: FROM, to: TO });

      expect(page.data[0].agentSlug).toBe('clinic-summarizer');
    });

    it('derives the detail agent like the SQL does: the first slug in chain order, and shows it per attempt', async () => {
      attempts.findRequestAttempts.mockResolvedValueOnce([
        attemptRow({ id: 'a0', status: 'error' }),
        attemptRow({ id: 'a1', attempt: 1, agentSlug: 'clinic-summarizer', startedAt: new Date('2026-11-01T05:00:01.000Z') }),
      ]);

      const detail = await service.getRequest('tenant-a', 'req-1');

      expect(detail.agentSlug).toBe('clinic-summarizer');
      expect(detail.tiers[0].attempts.map((attempt) => attempt.agentSlug)).toEqual([null, 'clinic-summarizer']);
    });

    it('summarizeRequestAttempts: no slug on any attempt is no agent', () => {
      expect(summarizeRequestAttempts([attemptRow()] as never).agentSlug).toBeNull();
    });
  });

  describe('listAttempts (the Attempts tab)', () => {
    it('requires the window and checks the tenant exists', async () => {
      await expect(service.listAttempts(undefined, { from: FROM } as never)).rejects.toBeInstanceOf(BadRequestException);
      tenants.findByIdOrNull.mockResolvedValueOnce(null);
      await expect(service.listAttempts('ghost', { from: FROM, to: TO })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('maps the query to attempt-level filters', async () => {
      await service.listAttempts('tenant-a', {
        from: FROM,
        to: TO,
        provider: 'openai',
        connectionId: 'conn-1',
        model: 'gpt-x',
        service: 'text',
        operation: 'generate',
        agentSlug: '-',
        tier: 'fallback-model',
        status: 'error',
        limit: 2,
      });

      expect(attempts.listAttempts).toHaveBeenCalledWith(
        {
          from: new Date(FROM),
          to: new Date(TO),
          tenantId: 'tenant-a',
          provider: 'openai',
          connectionId: 'conn-1',
          model: 'gpt-x',
          service: 'text',
          operation: 'generate',
          agentSlug: null,
          candidateKind: 'fallback-model',
          status: 'error',
        },
        { limit: 2, cursor: null },
      );
    });

    it('returns a page with tenant names and a keyset cursor, and reads the cursor back', async () => {
      attempts.listAttempts.mockResolvedValueOnce([
        attemptRow({ id: 'a2', tenantId: 'tenant-b', status: 'timeout', errorClass: 'ReadTimeout', agentSlug: 'a1', locality: 'local' }),
        attemptRow({ id: 'a1' }),
        attemptRow({ id: 'a0' }),
      ]);

      const page = await service.listAttempts(undefined, { from: FROM, to: TO, limit: 2 });

      expect(page.hasMore).toBe(true);
      expect(page.limit).toBe(2);
      expect(page.data).toHaveLength(2);
      expect(page.data[0]).toMatchObject({
        id: 'a2',
        tenantId: 'tenant-b',
        tenantName: 'Beta',
        requestId: 'req-1',
        status: 'timeout',
        errorClass: 'ReadTimeout',
        agentSlug: 'a1',
        pseudonymized: false,
        startedAt: '2026-11-01T05:00:00.000Z',
      });
      expect(page.nextCursor).toBe(encodeCursor({ k: '2026-11-01T05:00:00.000Z', id: 'a1' }));

      await service.listAttempts(undefined, { from: FROM, to: TO, cursor: page.nextCursor! });
      expect(attempts.listAttempts.mock.calls[1][1]).toEqual({ limit: expect.any(Number), cursor: { startedAt: new Date('2026-11-01T05:00:00.000Z'), id: 'a1' } });
    });

    it('refuses a malformed cursor', async () => {
      await expect(service.listAttempts(undefined, { from: FROM, to: TO, cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('providers — persisted health (L4)', () => {
    const aggregate = (overrides: Record<string, unknown>) => ({
      connectionId: 'conn-1',
      provider: 'openai-compatible',
      service: 'llm',
      slug: 'gpu',
      name: 'GPU',
      ownerTenantId: 'tenant-a',
      soleTenantId: null,
      tenantFunded: false,
      attempts: 0,
      errors: 0,
      p95LatencyMs: null,
      healthStatus: 'UNREACHABLE',
      healthCheckedAt: new Date('2026-11-01T08:00:00.000Z'),
      enabled: true,
      resourceStatus: 'ENABLED',
      ...overrides,
    });

    it('asks for idle inference connections too (never vector or model-registry)', async () => {
      await service.providers(undefined, { from: FROM, to: TO });

      const idle = attempts.aggregateByConnection.mock.calls[0][2] as string[];
      expect(idle).toEqual(expect.arrayContaining(['llm', 'stt', 'tts', 'embeddings']));
      expect(idle).not.toContain('vector');
      expect(idle).not.toContain('model-registry');
    });

    it('returns health, when it was checked, enabled and suspended per connection, a tenant endpoint included', async () => {
      attempts.aggregateByConnection.mockResolvedValueOnce([
        aggregate({}),
        aggregate({ connectionId: 'conn-2', ownerTenantId: SYSTEM, healthStatus: 'HEALTHY', resourceStatus: 'SUSPENDED', enabled: false }),
        aggregate({ connectionId: null, provider: 'vllm', ownerTenantId: null, healthStatus: null, healthCheckedAt: null, enabled: null, resourceStatus: null, attempts: 4 }),
      ]);

      const result = await service.providers(undefined, { from: FROM, to: TO });

      expect(result.data[0]).toMatchObject({ kind: 'tenant', tenantName: 'Alpha', healthStatus: 'UNREACHABLE', healthCheckedAt: '2026-11-01T08:00:00.000Z', enabled: true, suspended: false, errorRatePct: 0 });
      expect(result.data[1]).toMatchObject({ kind: 'built-in', healthStatus: 'HEALTHY', enabled: false, suspended: true });
      expect(result.data[2]).toMatchObject({ connectionId: null, healthStatus: null, healthCheckedAt: null, enabled: null, suspended: false });
    });
  });
});
