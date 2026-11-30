/**
 * TASK-1188 G3 / H6 — per-tenant latency and errors, and the BYO activity read, on the usage surface.
 *
 * G3 (P3-OD-6): p50/p95 and error rate per provider come from `AiInferenceAttempt` over a BOUNDED
 * window (default the last 7 days, at most 31), in one grouped read: the tenant usage view reads its
 * own tenant; the platform admin's per-tenant table reads every tenant and is offset-paginated.
 * H6: a tenant's BYO calls (its own key or its own endpoint) with the guardrail verdicts of each
 * request, keyset-paginated, newest first.
 */
import { ForbiddenException } from '@nestjs/common';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { describe, expect, it, vi } from 'vitest';

import { encodeCursor } from '../../../common/cursorPagination';
import { UsageAnalyticsService } from '../usage-analytics.service';

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001';
const NOW = new Date('2026-11-23T12:00:00.000Z');

function build(user: unknown = { id: 'admin', roles: ['SUPER_ADMIN'] }) {
  const quality = { latencyByProvider: vi.fn(async () => [] as unknown[]), listByoActivity: vi.fn(async () => [] as unknown[]) };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? user : TENANT)) };
  const service = new UsageAnalyticsService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    cls as never,
    {} as never,
    quality as never,
  );
  return { service, quality };
}

const latencyRow = (overrides: Record<string, unknown> = {}) => ({
  tenantId: TENANT,
  provider: 'openai',
  attempts: 40,
  errors: 3,
  p50TotalMs: 812.4,
  p95TotalMs: 2310.9,
  p50TtftMs: 201,
  p95TtftMs: null,
  ...overrides,
});

describe('getProviderLatency — the tenant usage view (G3)', () => {
  it('answers p50/p95 and error rate per provider for the tenant, over the last 7 days by default', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { service, quality } = build();
    quality.latencyByProvider.mockResolvedValue([latencyRow()]);

    const response = await service.getProviderLatency(TENANT, {});

    expect(quality.latencyByProvider).toHaveBeenCalledWith(
      { tenantId: TENANT, from: new Date('2026-11-16T12:00:00.000Z'), to: NOW },
      { limit: 50, offset: 0 },
    );
    expect(response).toMatchObject({ from: '2026-11-16T12:00:00.000Z', to: NOW.toISOString(), hasMore: false });
    expect(response.rows).toEqual([
      {
        tenantId: TENANT,
        provider: 'openai',
        attempts: 40,
        errors: 3,
        errorRatePct: 7.5,
        p50LatencyMs: 812,
        p95LatencyMs: 2311,
        p50TtftMs: 201,
        p95TtftMs: null,
      },
    ]);
    vi.useRealTimers();
  });

  it('refuses an unbounded or inverted window (400), never a silently truncated one', async () => {
    const { service } = build();
    await expect(service.getProviderLatency(TENANT, { from: '2026-09-01T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' })).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
    await expect(service.getProviderLatency(TENANT, { from: '2026-11-02T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' })).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
  });
});

describe('getProviderLatency — the platform admin per-tenant table (G3)', () => {
  it('reads every tenant, paginated, and reports a next page from the extra row', async () => {
    const { service, quality } = build();
    quality.latencyByProvider.mockResolvedValue([latencyRow(), latencyRow({ tenantId: 'b' }), latencyRow({ tenantId: 'c' })]);

    const response = await service.getProviderLatency(undefined, {
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-08T00:00:00.000Z',
      limit: 2,
      offset: 4,
    });

    expect(quality.latencyByProvider).toHaveBeenCalledWith(
      { from: new Date('2026-11-01T00:00:00.000Z'), to: new Date('2026-11-08T00:00:00.000Z') },
      { limit: 2, offset: 4 },
    );
    expect(response.rows).toHaveLength(2);
    expect(response).toMatchObject({ hasMore: true, limit: 2, offset: 4 });
  });

  it('refuses a cross-tenant read to anyone but a super admin (403)', async () => {
    const { service, quality } = build({ id: 'ta', roles: ['TENANT_ADMIN'], tenantId: TENANT });
    await expect(service.getProviderLatency(undefined, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(quality.latencyByProvider).not.toHaveBeenCalled();
  });

  it('a zero-attempt group has no error rate rather than a division by zero', async () => {
    const { service, quality } = build();
    quality.latencyByProvider.mockResolvedValue([latencyRow({ attempts: 0, errors: 0, p50TotalMs: null, p95TotalMs: null })]);
    const response = await service.getProviderLatency(TENANT, {});
    expect(response.rows[0]).toMatchObject({ errorRatePct: null, p50LatencyMs: null, p95LatencyMs: null });
  });
});

describe('listByoActivity (H6)', () => {
  const activity = (id: string, startedAt: string) => ({
    id,
    requestId: `req-${id}`,
    startedAt: new Date(startedAt),
    service: 'text',
    operation: 'generate',
    provider: 'openai-compatible',
    connectionId: 'conn-1',
    model: 'qwen3',
    agentSlug: 'clinic',
    deployment: 'BYOK',
    locality: 'local',
    status: 'ok',
    errorClass: null,
    totalMs: 1200,
    ttftMs: 300,
    inputTokens: 100,
    outputTokens: 20,
    requestBytes: 4096,
    responseBytes: 512,
    cpuSeconds: 0.4,
    verdicts: [
      { id: 'ev-1', direction: 'INBOUND', decision: 'ALLOW', at: new Date('2026-11-20T09:59:59.000Z') },
      { id: 'ev-2', direction: 'OUTBOUND', decision: 'BLOCK', at: new Date('2026-11-20T10:00:01.000Z') },
    ],
  });

  it('pages the tenant’s BYO calls with the inbound and outbound verdicts of each request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { service, quality } = build();
    quality.listByoActivity.mockResolvedValue([activity('a-2', '2026-11-20T10:00:00.000Z'), activity('a-1', '2026-11-19T10:00:00.000Z')]);

    const page = await service.listByoActivity(TENANT, { limit: 1 });

    expect(quality.listByoActivity).toHaveBeenCalledWith(
      { tenantId: TENANT, from: new Date('2026-11-16T12:00:00.000Z'), to: NOW },
      { limit: 1, cursor: null },
    );
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      id: 'a-2',
      requestId: 'req-a-2',
      provider: 'openai-compatible',
      connectionId: 'conn-1',
      startedAt: '2026-11-20T10:00:00.000Z',
      inboundDecision: 'ALLOW',
      outboundDecision: 'BLOCK',
      evaluationIds: ['ev-1', 'ev-2'],
    });
    vi.useRealTimers();
  });

  it('decodes the cursor back to the (startedAt, id) keyset, and refuses a malformed one', async () => {
    const { service, quality } = build();
    const cursor = encodeCursor({ k: '2026-11-20T10:00:00.000Z', id: 'a-2' });
    await service.listByoActivity(TENANT, { from: '2026-11-15T00:00:00.000Z', to: '2026-11-22T00:00:00.000Z', cursor });
    expect(quality.listByoActivity.mock.calls[0][1]).toEqual({ limit: 25, cursor: { startedAt: new Date('2026-11-20T10:00:00.000Z'), id: 'a-2' } });
    await expect(service.listByoActivity(TENANT, { cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(ArgumentInvalidException);
  });
});
