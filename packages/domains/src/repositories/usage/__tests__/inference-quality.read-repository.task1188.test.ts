import { describe, expect, it, vi } from 'vitest';

import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { InferenceQualityReadRepository } from '../InferenceQualityReadRepository';

/**
 * TASK-1188 G3 / H6 — the two bounded reads over `AiInferenceAttempt` (P3-OD-6: from the per-call
 * attempt record, no Loki). Same style as `usage-analytics-aggregate.repository.test.ts`: mock
 * `$queryRaw`, assert the SQL shape and the bound parameters, assert the row mapping.
 */

const TENANT = '11111111-1111-1111-1111-111111111111';
const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-11-08T00:00:00.000Z');

function repoWith(rows: unknown[]) {
  const queryRaw = vi.fn().mockResolvedValue(rows);
  const repo = new InferenceQualityReadRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw }) } as unknown as CoreUnitOfWorkService);
  const sql = () => (queryRaw.mock.calls[0][0] as { strings: string[] }).strings.join('?');
  const values = () => (queryRaw.mock.calls[0][0] as { values: unknown[] }).values;
  return { repo, queryRaw, sql, values };
}

describe('InferenceQualityReadRepository.latencyByProvider (G3)', () => {
  it('aggregates attempts, errors and p50/p95 of total and first-token latency per provider, in ONE query', async () => {
    const { repo, queryRaw, sql, values } = repoWith([
      { tenantId: TENANT, provider: 'openai', attempts: 10, errors: 2, p50TotalMs: 800.5, p95TotalMs: 2100, p50TtftMs: 210, p95TtftMs: null },
    ]);

    const rows = await repo.latencyByProvider({ tenantId: TENANT, from: FROM, to: TO }, { limit: 50, offset: 0 });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sql()).toContain('percentile_cont(0.5) WITHIN GROUP (ORDER BY "totalMs")');
    expect(sql()).toContain('percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalMs")');
    expect(sql()).toContain('percentile_cont(0.95) WITHIN GROUP (ORDER BY "ttftMs")');
    expect(sql()).toContain(`"status" IN ('error', 'timeout')`);
    expect(sql()).toContain('GROUP BY "tenantId", "provider"');
    expect(values()).toEqual(expect.arrayContaining([TENANT, FROM, TO, 51, 0]));
    expect(rows).toEqual([
      { tenantId: TENANT, provider: 'openai', attempts: 10, errors: 2, p50TotalMs: 800.5, p95TotalMs: 2100, p50TtftMs: 210, p95TtftMs: null },
    ]);
  });

  it('reads every tenant only when no tenant is named (the platform admin’s per-tenant table)', async () => {
    const { repo, sql, values } = repoWith([]);
    await repo.latencyByProvider({ from: FROM, to: TO }, { limit: 20, offset: 40 });
    expect(sql()).not.toContain('"tenantId" = ?');
    expect(values()).toEqual(expect.arrayContaining([FROM, TO, 21, 40]));
  });
});

describe('InferenceQualityReadRepository.listByoActivity (H6)', () => {
  it('reads ONE tenant’s tenant-funded attempts with their guardrail verdicts joined in the same query', async () => {
    const startedAt = new Date('2026-11-02T10:00:00.000Z');
    const { repo, queryRaw, sql, values } = repoWith([
      {
        id: 'a-1',
        requestId: 'req-1',
        startedAt,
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
        requestBytes: 4096n,
        responseBytes: 512n,
        cpuSeconds: 0.4,
        verdicts: [
          { id: 'ev-1', direction: 'INBOUND', decision: 'ALLOW', at: '2026-11-02T09:59:59.000Z' },
          { id: 'ev-2', direction: 'OUTBOUND', decision: 'WARN', at: '2026-11-02T10:00:01.000Z' },
        ],
      },
    ]);

    const rows = await repo.listByoActivity({ tenantId: TENANT, from: FROM, to: TO }, { limit: 25, cursor: null });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sql()).toContain('"core"."GuardrailEvaluation"');
    expect(sql()).toContain('LEFT JOIN LATERAL');
    expect(sql()).toContain(`"fundingTier" = 'tenant'`);
    expect(sql()).toContain('ORDER BY a."startedAt" DESC, a."id" DESC');
    expect(values()).toEqual(expect.arrayContaining([TENANT, FROM, TO, 26]));
    expect(rows[0]).toMatchObject({
      id: 'a-1',
      requestId: 'req-1',
      provider: 'openai-compatible',
      connectionId: 'conn-1',
      deployment: 'BYOK',
      requestBytes: 4096,
      responseBytes: 512,
      verdicts: [
        { id: 'ev-1', direction: 'INBOUND', decision: 'ALLOW', at: new Date('2026-11-02T09:59:59.000Z') },
        { id: 'ev-2', direction: 'OUTBOUND', decision: 'WARN', at: new Date('2026-11-02T10:00:01.000Z') },
      ],
    });
  });

  it('continues after a keyset cursor (startedAt, id), newest first', async () => {
    const { repo, sql, values } = repoWith([]);
    const cursor = { startedAt: new Date('2026-11-03T00:00:00.000Z'), id: 'a-9' };
    await repo.listByoActivity({ tenantId: TENANT, from: FROM, to: TO }, { limit: 10, cursor });
    expect(sql()).toContain('(a."startedAt", a."id") < (');
    expect(values()).toEqual(expect.arrayContaining([cursor.startedAt, 'a-9', 11]));
  });
});
