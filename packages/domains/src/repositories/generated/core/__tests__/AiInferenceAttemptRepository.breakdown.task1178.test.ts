/**
 * AiInferenceAttemptRepository.breakdownRequests — TASK-1178 C-3. Query SHAPE and row shaping against a
 * mocked `$queryRaw`; the SQL itself is one statement (no N+1, no unbounded read).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

type Sql = { text: string; values: unknown[] };

const FROM = new Date('2026-11-02T00:00:00.000Z');
const TO = new Date('2026-11-03T00:00:00.000Z');
const H1 = new Date('2026-11-02T01:00:00.000Z');
const H2 = new Date('2026-11-02T02:00:00.000Z');

describe('AiInferenceAttemptRepository.breakdownRequests', () => {
  let queryRaw: ReturnType<typeof vi.fn>;
  let repo: any;
  const sql = (): Sql => queryRaw.mock.calls[queryRaw.mock.calls.length - 1][0] as Sql;
  const text = (): string => sql().text.replace(/\s+/g, ' ');

  beforeEach(async () => {
    queryRaw = vi.fn().mockResolvedValue([]);
    const { AiInferenceAttemptRepository } = await import('../AiInferenceAttemptRepository');
    repo = new AiInferenceAttemptRepository({ getDatabaseService: () => ({ $queryRaw: queryRaw, aiInferenceAttempt: {} }) } as never);
  });

  it('is ONE statement that groups requests, folds past the top N and returns buckets, groups and totals together', async () => {
    await repo.breakdownRequests({ from: FROM, to: TO }, 'model', 3600);

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const t = text();
    expect(t).toContain('WITH "scanned" AS');
    expect(t).toContain('GROUP BY GROUPING SETS (("fkey", "bucket"), ("fkey"), ())');
    expect(t).toContain('ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC');
    expect(t).toMatch(/CASE WHEN r\."rank" <= \$\d+ THEN k\."gkey" END AS "fkey"/);
    expect(sql().values).toContain(8);
    expect(sql().values).toContain(3600);
  });

  it('names every CTE once — Postgres refuses a WITH name used twice (42712, seen on the live test stack)', async () => {
    await repo.breakdownRequests({ from: new Date('2026-11-02T00:00:00Z'), to: new Date('2026-11-03T00:00:00Z') }, 'service', 3600);
    const names = [...sql().sql.matchAll(/"([A-Za-z_]+)" AS \(/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('counts GPU time only for HOPE-hosted engines: local locality, not on a tenant`s own funding; processing = total - queue', async () => {
    await repo.breakdownRequests({ from: FROM, to: TO }, 'service', 3600);

    const t = text();
    expect(t).toContain(`"locality" = 'local' AND COALESCE("fundingTier", 'platform') <> 'tenant'`);
    expect(t).toContain('GREATEST(COALESCE("totalMs", 0) - COALESCE("queueMs", 0), 0)');
    expect(t).toContain('AS "gpuMs"');
    expect(t).toContain('AS "hostedLocal"');
  });

  it.each([
    ['service', '"service" AS "gkey"'],
    ['model', `COALESCE("model", 'unknown') AS "gkey"`],
    ['operation', '"operation" AS "gkey"'],
    ['tenant', '"tenantId"::text AS "gkey"'],
  ])('groups by %s', async (groupBy, fragment) => {
    await repo.breakdownRequests({ from: FROM, to: TO }, groupBy, 3600);
    expect(text()).toContain(fragment);
  });

  it.each([
    ['requests', 'ORDER BY COUNT(*) DESC'],
    ['failures', `ORDER BY COUNT(*) FILTER (WHERE "status" IN ('error', 'timeout')) DESC`],
    ['gpuSeconds', 'ORDER BY SUM("gpuMs") DESC'],
  ])('ranks the top groups by %s', async (measure, fragment) => {
    await repo.breakdownRequests({ from: FROM, to: TO }, 'model', 3600, measure);
    expect(text()).toContain(fragment);
  });

  it('keeps the request filters as bound values', async () => {
    await repo.breakdownRequests({ from: FROM, to: TO, tenantId: 't-1', service: 'stt', model: 'm', operation: 'transcribe' }, 'model', 3600);
    expect(sql().values).toEqual(expect.arrayContaining(['t-1', 'stt', 'm', 'transcribe']));
  });

  it('shapes rows: ranked groups with buckets, the folded other, whole-window totals, remote when nothing ran locally', async () => {
    queryRaw.mockResolvedValueOnce([
      { grouping: 3, groupKey: null, bucketStart: null, rank: null, requests: 30, failedRequests: 3, p95LatencyMs: 900, gpuMs: 12000, hostedLocal: true },
      { grouping: 1, groupKey: 'gpt-4.1', bucketStart: null, rank: 2, requests: 10, failedRequests: 1, p95LatencyMs: 4100, gpuMs: 0, hostedLocal: false },
      { grouping: 1, groupKey: 'whisper', bucketStart: null, rank: 1, requests: 15, failedRequests: 1, p95LatencyMs: 3400, gpuMs: 9000, hostedLocal: true },
      { grouping: 1, groupKey: null, bucketStart: null, rank: 3, requests: 5, failedRequests: 1, p95LatencyMs: 200, gpuMs: 3000, hostedLocal: true },
      { grouping: 0, groupKey: 'whisper', bucketStart: H1, rank: 1, requests: 8, failedRequests: 0, p95LatencyMs: 1, gpuMs: 5000, hostedLocal: true },
      { grouping: 0, groupKey: 'whisper', bucketStart: H2, rank: 1, requests: 7, failedRequests: 1, p95LatencyMs: 1, gpuMs: 4000, hostedLocal: true },
      { grouping: 0, groupKey: 'gpt-4.1', bucketStart: H1, rank: 2, requests: 10, failedRequests: 1, p95LatencyMs: 1, gpuMs: 0, hostedLocal: false },
      { grouping: 0, groupKey: null, bucketStart: H2, rank: 3, requests: 5, failedRequests: 1, p95LatencyMs: 1, gpuMs: 3000, hostedLocal: true },
    ]);

    const result = await repo.breakdownRequests({ from: FROM, to: TO }, 'model', 3600);

    expect(result.totals).toEqual({ requests: 30, failedRequests: 3, p95LatencyMs: 900, gpuSeconds: 12 });
    expect(result.groups.map((g: any) => g.key)).toEqual(['whisper', 'gpt-4.1']);
    expect(result.groups[0]).toMatchObject({ requests: 15, gpuSeconds: 9, remote: false });
    expect(result.groups[0].buckets).toEqual([
      { bucketStart: H1, requests: 8, gpuSeconds: 5 },
      { bucketStart: H2, requests: 7, gpuSeconds: 4 },
    ]);
    expect(result.groups[1]).toMatchObject({ requests: 10, gpuSeconds: null, remote: true });
    expect(result.groups[1].buckets).toEqual([{ bucketStart: H1, requests: 10, gpuSeconds: null }]);
    expect(result.other).toMatchObject({ key: null, requests: 5, gpuSeconds: 3, remote: false });
    expect(result.other.buckets).toEqual([{ bucketStart: H2, requests: 5, gpuSeconds: 3 }]);
  });

  it('an empty window has zero totals, no groups and no other', async () => {
    expect(await repo.breakdownRequests({ from: FROM, to: TO }, 'service', 3600)).toEqual({
      totals: { requests: 0, failedRequests: 0, p95LatencyMs: null, gpuSeconds: null },
      groups: [],
      other: null,
    });
  });
});
