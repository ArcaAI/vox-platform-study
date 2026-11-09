/**
 * AiInferenceAttemptRepository — the TASK-1166 read side (AC-D1…D6): request grouping, the activity
 * summary and the per-connection aggregate. These assert the QUERY SHAPE against a mocked `$queryRaw`
 * (scope, bounds, filters, keyset, every value bound); the SQL itself executes once in
 * `integration/ai-inference-activity-repository.integration.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

type Sql = { text: string; values: unknown[] };

const FROM = new Date('2026-11-01T00:00:00.000Z');
const TO = new Date('2026-11-02T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;

describe('AiInferenceAttemptRepository — activity reads', () => {
  let queryRaw: ReturnType<typeof vi.fn>;
  let repo: any;

  const lastSql = (): Sql => queryRaw.mock.calls[queryRaw.mock.calls.length - 1][0] as Sql;
  const normalised = (): string => lastSql().text.replace(/\s+/g, ' ');

  beforeEach(async () => {
    queryRaw = vi.fn().mockResolvedValue([]);
    const { AiInferenceAttemptRepository } = await import('../AiInferenceAttemptRepository');
    repo = new AiInferenceAttemptRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw, aiInferenceAttempt: {} }) } as never);
  });

  describe('groupRequests', () => {
    it('reads across every tenant when no tenant is named', async () => {
      await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      expect(normalised()).not.toMatch(/"tenantId" = \$/);
      expect(normalised()).toContain('GROUP BY "tenantId", "groupKey"');
    });

    it('keys an auxiliary-only request on its trace, a chain request on its id, and decides that before the task filters', async () => {
      await repo.groupRequests({ from: FROM, to: TO, service: 'nlp' }, { limit: 10 });

      const sql = normalised();
      expect(sql).toContain('PARTITION BY "tenantId", "requestId"');
      expect(sql).toContain(`COALESCE('trace:' || "groupTraceId", 'request:' || "requestId") AS "groupKey"`);
      expect(sql).toContain('WHERE "groupTraceId" IS NOT NULL OR "service" = "taskService"');
      // The kind of a request cannot depend on what the caller filtered: a chain request stays one.
      expect(sql.indexOf('"auxiliaryOnly"')).toBeLessThan(sql.search(/"service" = \$\d+/));
    });

    it("names the request by its earliest row's id, the id the keyset and the detail link carry", async () => {
      await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      expect(normalised()).toContain(`(ARRAY_AGG("requestId" ORDER BY "startedAt", "tier", "attempt", "requestId" COLLATE "C"))[1] AS "requestId"`);
    });

    it('pins the read to the named tenant, as a bound value', async () => {
      await repo.groupRequests({ from: FROM, to: TO, tenantId: 'tenant-a' }, { limit: 10 });

      expect(normalised()).toMatch(/"tenantId" = \$\d+/);
      expect(lastSql().values).toContain('tenant-a');
    });

    it('scans a slack hour either side, then keeps only requests that STARTED inside the window', async () => {
      await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      const values = lastSql().values;
      expect(values).toContainEqual(new Date(FROM.getTime() - HOUR));
      expect(values).toContainEqual(new Date(TO.getTime() + HOUR));
      expect(normalised()).toMatch(/HAVING MIN\("startedAt"\) >= \$\d+ AND MIN\("startedAt"\) < \$\d+/);
    });

    it('narrows the scan to the cursor on a later page and compares the whole keyset tuple', async () => {
      const cursor = { startedAt: new Date('2026-11-01T06:00:00.000Z'), requestId: 'req-9', tenantId: 'tenant-z' };

      await repo.groupRequests({ from: FROM, to: TO }, { limit: 10, cursor });

      expect(lastSql().values).toContainEqual(new Date(cursor.startedAt.getTime() + HOUR));
      expect(lastSql().values).not.toContainEqual(new Date(TO.getTime() + HOUR));
      expect(normalised()).toMatch(/\("startedAt", "requestId", "tenantId"\) < \(\$\d+, \$\d+, \$\d+\)/);
    });

    it('orders newest first by the keyset and over-fetches one row to detect another page', async () => {
      await repo.groupRequests({ from: FROM, to: TO }, { limit: 25 });

      expect(normalised()).toContain('ORDER BY "startedAt" DESC, "requestId" DESC, "tenantId" DESC');
      expect(normalised()).toMatch(/LIMIT \$\d+\s*$/);
      expect(lastSql().values[lastSql().values.length - 1]).toBe(26);
    });

    it('filters provider, connection and model on ANY attempt of the request', async () => {
      await repo.groupRequests({ from: FROM, to: TO, provider: 'openai', connectionId: 'conn-1', model: 'gpt-x' }, { limit: 10 });

      expect(normalised()).toMatch(/BOOL_OR\("provider" = \$\d+\)/);
      expect(normalised()).toMatch(/BOOL_OR\("connectionId" = \$\d+\)/);
      expect(normalised()).toMatch(/BOOL_OR\("model" = \$\d+\)/);
      expect(lastSql().values).toEqual(expect.arrayContaining(['openai', 'conn-1', 'gpt-x']));
    });

    it('N-4: counts an auxiliary request by chain position and a chain service by row; only a repeated position changes the latency', async () => {
      await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      const count = String.raw`CASE WHEN BOOL_AND\(\("service" IN \(\$\d+,\s*\$\d+\)\)\) THEN COUNT\(DISTINCT \("tier", "attempt"\)\) ELSE COUNT\(\*\) END`;
      expect(normalised()).toMatch(new RegExp(`${count}::int AS "attemptCount"`));
      expect(normalised()).toMatch(new RegExp(String.raw`CASE WHEN ${count} < COUNT\(\*\) THEN COALESCE\(MAX\("totalMs"\), 0\)::float8 ELSE ROUND\(`));
    });

    it('filters the task on the scanned attempts and the serving tier and final status on the request', async () => {
      await repo.groupRequests(
        { from: FROM, to: TO, service: 'text', operation: 'generate', servingTier: 'fallback-model', status: 'error' },
        { limit: 10 },
      );

      expect(normalised()).toMatch(/"service" = \$\d+/);
      expect(normalised()).toMatch(/"operation" = \$\d+/);
      expect(normalised()).toMatch(/"servingTier" = \$\d+/);
      expect(normalised()).toMatch(/"status" = \$\d+/);
      expect(lastSql().values).toEqual(expect.arrayContaining(['text', 'generate', 'fallback-model', 'error']));
    });

    it('interpolates nothing a caller sent', async () => {
      await repo.groupRequests({ from: FROM, to: TO, tenantId: "t'; DROP TABLE x; --", provider: "p' OR 1=1" }, { limit: 10 });

      expect(lastSql().text).not.toContain('DROP TABLE');
      expect(lastSql().text).not.toContain('OR 1=1');
    });

    it('maps the grouped rows to typed values', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          tenantId: 'tenant-a',
          requestId: 'req-1',
          startedAt: new Date('2026-11-01T01:00:00.000Z'),
          service: 'text',
          operation: 'generate',
          status: 'ok',
          servingTier: 'fallback-model',
          servingTierIndex: 3,
          attemptCount: 4,
          totalLatencyMs: 1234n,
          provider: 'openai',
          connectionId: 'conn-1',
          model: 'gpt-x',
        },
      ]);

      const [row] = await repo.groupRequests({ from: FROM, to: TO }, { limit: 10 });

      expect(row).toEqual({
        tenantId: 'tenant-a',
        requestId: 'req-1',
        startedAt: new Date('2026-11-01T01:00:00.000Z'),
        service: 'text',
        operation: 'generate',
        status: 'ok',
        servingTier: 'fallback-model',
        servingTierIndex: 3,
        attemptCount: 4,
        totalLatencyMs: 1234,
        provider: 'openai',
        connectionId: 'conn-1',
        model: 'gpt-x',
        agentSlug: null,
      });
    });
  });

  describe('summarizeRequests', () => {
    it('buckets by request start with one bound interval and returns the totals row beside the buckets', async () => {
      queryRaw.mockResolvedValueOnce([
        { isTotal: true, bucketStart: null, requests: 3, attempts: 5, failedRequests: 1, servedRequests: 2, fallbackServed: 1, p95LatencyMs: 900.5 },
        { isTotal: false, bucketStart: FROM, requests: 3, attempts: 5, failedRequests: 1, servedRequests: 2, fallbackServed: 1, p95LatencyMs: 900.5 },
      ]);

      const result = await repo.summarizeRequests({ from: FROM, to: TO, tenantId: 'tenant-a' }, 3600);

      expect(normalised()).toMatch(/date_bin\(make_interval\(secs => \$\d+\), "startedAt", \$\d+\)/);
      expect(normalised()).toContain('GROUPING SETS (("bucket"), ())');
      expect(lastSql().values).toContain(3600);
      expect(result.totals).toEqual({ requests: 3, attempts: 5, failedRequests: 1, servedRequests: 2, fallbackServed: 1, p95LatencyMs: 900.5 });
      expect(result.buckets).toEqual([
        { bucketStart: FROM, requests: 3, attempts: 5, failedRequests: 1, servedRequests: 2, fallbackServed: 1, p95LatencyMs: 900.5 },
      ]);
    });

    it('answers zeroes, not undefined, for an empty window', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          isTotal: true,
          bucketStart: null,
          requests: 0,
          attempts: null,
          failedRequests: 0,
          servedRequests: 0,
          fallbackServed: 0,
          p95LatencyMs: null,
        },
      ]);

      const result = await repo.summarizeRequests({ from: FROM, to: TO }, 3600);

      expect(result.totals).toEqual({ requests: 0, attempts: 0, failedRequests: 0, servedRequests: 0, fallbackServed: 0, p95LatencyMs: null });
      expect(result.buckets).toEqual([]);
    });
  });

  describe('aggregateByConnection', () => {
    it('aggregates attempts per connection in the window, bounded (one row over, to detect a cut), with the owning connection joined once', async () => {
      await repo.aggregateByConnection({ from: FROM, to: TO, tenantId: 'tenant-a' }, 500);

      expect(normalised()).toContain('GROUP BY "connectionId", "provider"');
      expect(normalised()).toContain('LEFT JOIN "core"."AiProviderConnection"');
      expect(normalised()).toMatch(/"startedAt" >= \$\d+ AND "startedAt" < \$\d+/);
      expect(lastSql().values).toEqual(expect.arrayContaining([FROM, TO, 'tenant-a', 501]));
    });

    it('maps rows to typed values', async () => {
      queryRaw.mockResolvedValueOnce([
        {
          connectionId: 'conn-1',
          provider: 'openai-compatible',
          service: 'llm',
          slug: 'gpu-2',
          name: 'GPU 2',
          ownerTenantId: 'tenant-a',
          soleTenantId: 'tenant-a',
          tenantFunded: true,
          attempts: 10,
          errors: 2,
          p95LatencyMs: 410,
        },
      ]);

      const [row] = await repo.aggregateByConnection({ from: FROM, to: TO }, 500);

      expect(row).toEqual({
        connectionId: 'conn-1',
        provider: 'openai-compatible',
        service: 'llm',
        slug: 'gpu-2',
        name: 'GPU 2',
        ownerTenantId: 'tenant-a',
        soleTenantId: 'tenant-a',
        tenantFunded: true,
        attempts: 10,
        errors: 2,
        p95LatencyMs: 410,
        healthStatus: null,
        healthCheckedAt: null,
        enabled: null,
        resourceStatus: null,
      });
    });
  });

  describe('findRequestAttempts', () => {
    it('reads one request, scoped when a tenant is named, bounded and in chain order', async () => {
      await repo.findRequestAttempts('req-1', 'tenant-a', 200);

      expect(normalised()).toMatch(/"requestId" = \$\d+/);
      expect(normalised()).toMatch(/"tenantId" = \$\d+/);
      expect(normalised()).toContain('ORDER BY "tenantId", "tier", "attempt", "startedAt"');
      // The id and the tenant bound both the anchor and the plain read, and the limit stays last.
      expect(lastSql().values.filter((value) => value === 'req-1')).toHaveLength(2);
      expect(lastSql().values.filter((value) => value === 'tenant-a')).toHaveLength(2);
      expect(lastSql().values[lastSql().values.length - 1]).toBe(200);
    });

    it('reads across tenants when none is named', async () => {
      await repo.findRequestAttempts('req-1', undefined, 200);

      expect(normalised()).not.toMatch(/"tenantId" = \$/);
      expect(lastSql().values.filter((value) => value === 'req-1')).toHaveLength(2);
      expect(lastSql().values[lastSql().values.length - 1]).toBe(200);
    });

    it("finds a trace's other requests per tenant, inside the request-span slack, never scanning the table", async () => {
      await repo.findRequestAttempts('req-1', 'tenant-a', 200);

      const sql = normalised();
      expect(sql).toContain('p."tenantId" = a."tenantId" AND p."traceId" = a."traceId"');
      expect(sql).toMatch(/p\."startedAt" >= a\."startedAt" - make_interval\(secs => \$\d+\) AND p\."startedAt" < a\."startedAt" \+ make_interval\(secs => \$\d+\)/);
      expect(lastSql().values).toContain(3600);
    });
  });
});
