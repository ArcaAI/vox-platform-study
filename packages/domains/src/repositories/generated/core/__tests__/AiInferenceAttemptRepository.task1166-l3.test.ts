/**
 * AiInferenceAttemptRepository — TASK-1166 lanes L3/L4: the agent column and filter, the flat attempts
 * list behind the Attempts tab, and persisted connection health on the providers aggregate. Query
 * SHAPE against a mocked `$queryRaw`; the SQL runs in `integration/ai-inference-activity-repository.integration.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

type Sql = { text: string; values: unknown[] };

const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-11-02T00:00:00.000Z');

describe('AiInferenceAttemptRepository — agent, attempts list, connection health', () => {
  let queryRaw: ReturnType<typeof vi.fn>;
  let repo: any;

  const lastSql = (): Sql => queryRaw.mock.calls[queryRaw.mock.calls.length - 1][0] as Sql;
  const normalised = (): string => lastSql().text.replace(/\s+/g, ' ');

  beforeEach(async () => {
    queryRaw = vi.fn().mockResolvedValue([]);
    const { AiInferenceAttemptRepository } = await import('../AiInferenceAttemptRepository');
    repo = new AiInferenceAttemptRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw, aiInferenceAttempt: {} }) } as never);
  });

  describe('groupRequests — agent', () => {
    it('derives the request agent as the first slug any attempt carried, and returns it', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          tenantId: 't',
          requestId: 'r',
          startedAt: FROM,
          service: 'text',
          operation: 'generate',
          status: 'ok',
          attemptCount: 1,
          totalLatencyMs: 5,
          agentSlug: 'clinic-summarizer',
        },
      ]);

      const [row] = await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      expect(normalised()).toContain(
        '(ARRAY_AGG("agentSlug" ORDER BY "startedAt", "tier", "attempt") FILTER (WHERE "agentSlug" IS NOT NULL))[1] AS "agentSlug"',
      );
      expect(row.agentSlug).toBe('clinic-summarizer');
    });

    it('keeps a request when ANY attempt ran for the named agent, as a bound value', async () => {
      await repo.groupRequests({ from: FROM, to: TO, agentSlug: 'clinic-summarizer' }, { limit: 10 });

      expect(normalised()).toMatch(/BOOL_OR\("agentSlug" = \$\d+\)/);
      expect(lastSql().values).toContain('clinic-summarizer');
    });

    it('agentSlug null keeps only requests no agent made', async () => {
      await repo.groupRequests({ from: FROM, to: TO, agentSlug: null }, { limit: 10 });

      expect(normalised()).toContain('BOOL_AND("agentSlug" IS NULL)');
    });

    it('applies the agent filter to the summary too', async () => {
      await repo.summarizeRequests({ from: FROM, to: TO, agentSlug: 'a1' }, 3600);

      expect(normalised()).toMatch(/BOOL_OR\("agentSlug" = \$\d+\)/);
    });
  });

  describe('findRequestAttempts — agent', () => {
    it('reads the agent slug of each attempt', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          id: 'a',
          tenantId: 't',
          requestId: 'r',
          tier: 1,
          candidateKind: 'primary',
          attempt: 0,
          service: 'text',
          operation: 'generate',
          provider: 'p',
          startedAt: FROM,
          status: 'ok',
          agentSlug: 'a1',
        },
      ]);

      const [row] = await repo.findRequestAttempts('r', undefined, 200);

      expect(normalised()).toContain('"agentSlug"');
      expect(row.agentSlug).toBe('a1');
    });
  });

  describe('listAttempts', () => {
    it('reads attempts in the window across every tenant, newest first by (startedAt, id), one row over', async () => {
      await repo.listAttempts({ from: FROM, to: TO }, { limit: 25 });

      expect(normalised()).toContain('FROM "core"."AiInferenceAttempt"');
      expect(normalised()).toMatch(/"startedAt" >= \$\d+ AND "startedAt" < \$\d+/);
      expect(normalised()).not.toMatch(/"tenantId" = \$/);
      expect(normalised()).toContain('ORDER BY "startedAt" DESC, "id" DESC');
      expect(lastSql().values).toEqual(expect.arrayContaining([FROM, TO, 26]));
    });

    it('binds every filter, and compares the whole keyset tuple on a later page', async () => {
      const cursor = { startedAt: new Date('2026-11-01T06:00:00.000Z'), id: 'att-9' };
      await repo.listAttempts(
        {
          from: FROM,
          to: TO,
          tenantId: 'tenant-a',
          provider: 'openai-compatible',
          connectionId: 'conn-1',
          model: 'm/1',
          service: 'text',
          operation: 'generate',
          agentSlug: 'a1',
          candidateKind: 'fallback-model',
          status: 'error',
        },
        { limit: 10, cursor },
      );

      const sql = normalised();
      for (const column of ['tenantId', 'provider', 'connectionId', 'model', 'service', 'operation', 'agentSlug', 'candidateKind', 'status']) {
        expect(sql).toMatch(new RegExp(`"${column}" = \\$\\d+`));
      }
      expect(sql).toMatch(/\("startedAt", "id"\) < \(\$\d+, \$\d+\)/);
      expect(lastSql().values).toEqual(
        expect.arrayContaining([
          'tenant-a',
          'openai-compatible',
          'conn-1',
          'm/1',
          'text',
          'generate',
          'a1',
          'fallback-model',
          'error',
          cursor.startedAt,
          'att-9',
        ]),
      );
      expect(sql).not.toContain('att-9');
    });

    it('agentSlug null reads attempts no agent made', async () => {
      await repo.listAttempts({ from: FROM, to: TO, agentSlug: null }, { limit: 10 });

      expect(normalised()).toContain('"agentSlug" IS NULL');
    });

    it('maps rows to the detail shape, agent included', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          id: 'a',
          tenantId: 't',
          requestId: 'r',
          tier: 2,
          candidateKind: 'fallback-model',
          attempt: 1,
          service: 'text',
          operation: 'generate',
          provider: 'p',
          startedAt: FROM,
          status: 'timeout',
          totalMs: 4000,
          agentSlug: 'a1',
        },
      ]);

      const [row] = await repo.listAttempts({ from: FROM, to: TO }, { limit: 10 });

      expect(row).toMatchObject({ id: 'a', tier: 2, attempt: 1, status: 'timeout', totalMs: 4000, agentSlug: 'a1', connectionId: null });
    });
  });

  describe('aggregateByConnection — health (L4)', () => {
    it('joins the connection health, enabled flag and resource status', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          connectionId: 'c',
          provider: 'p',
          attempts: 3,
          errors: 0,
          healthStatus: 'DEGRADED',
          healthCheckedAt: TO,
          enabled: true,
          resourceStatus: 'SUSPENDED',
        },
      ]);

      const [row] = await repo.aggregateByConnection({ from: FROM, to: TO }, 500);

      expect(normalised()).toContain('c."healthStatus"');
      expect(normalised()).toContain('c."healthCheckedAt"');
      expect(row).toMatchObject({ healthStatus: 'DEGRADED', healthCheckedAt: TO, enabled: true, resourceStatus: 'SUSPENDED' });
    });

    it('with idle services named, adds connections in scope that had no attempts, never a deleted one', async () => {
      await repo.aggregateByConnection({ from: FROM, to: TO, tenantId: 'tenant-a' }, 500, ['llm', 'stt']);

      const sql = normalised();
      expect(sql).toContain('UNION ALL');
      expect(sql).toContain(`"resourceStatus" <> 'DELETED'`);
      expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM "byConnection"/);
      expect(sql).toMatch(/c2?\."tenantId" = \$\d+/);
      expect(lastSql().values).toEqual(expect.arrayContaining(['tenant-a', 'llm', 'stt']));
    });

    it('without idle services, reads attempts only (no union)', async () => {
      await repo.aggregateByConnection({ from: FROM, to: TO }, 500);

      expect(normalised()).not.toContain('UNION ALL');
    });
  });
});
