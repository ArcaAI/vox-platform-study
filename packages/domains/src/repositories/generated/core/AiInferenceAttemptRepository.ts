import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { Repository } from '../../../common';
import { AiInferenceAttemptEntityMapper } from '../../../mappers';
import { AiInferenceAttemptEntity } from '../../../entities';
import { AiInferenceAttempt } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';

/** Outcome of {@link AiInferenceAttemptRepository.appendMany}. */
export interface AppendInferenceAttemptsResult {
  inserted: number;
  /** Rows whose `idempotencyKey` was already recorded: a re-delivery, not an error. */
  duplicates: number;
}

/**
 * The scope and window of an activity read (TASK-1166). `tenantId` absent reads EVERY tenant: only a
 * platform admin's request reaches here without one (the controller resolves the scope).
 */
export interface InferenceActivityWindow {
  from: Date;
  to: Date;
  tenantId?: string;
}

/** Request-level filters. Provider, connection and model match ANY attempt of the request. */
export interface InferenceRequestFilter extends InferenceActivityWindow {
  provider?: string;
  connectionId?: string;
  model?: string;
  service?: string;
  operation?: string;
  /** The `candidateKind` that served the request. */
  servingTier?: string;
  /** The request's final status. */
  status?: string;
}

/** The keyset position of the last row of the previous page. */
export interface InferenceRequestKeyset {
  startedAt: Date;
  requestId: string;
  tenantId: string;
}

/** One request, grouped from its attempts at query time (OD-8). */
export interface InferenceRequestGroupRow {
  tenantId: string;
  requestId: string;
  /** The first attempt's start. */
  startedAt: Date;
  service: string;
  operation: string;
  /** `ok` when any attempt succeeded, otherwise the last attempt's status. */
  status: string;
  /** `candidateKind` of the last successful attempt; null when nothing succeeded. */
  servingTier: string | null;
  servingTierIndex: number | null;
  attemptCount: number;
  /** First start to last end, so the backoff between attempts counts. */
  totalLatencyMs: number;
  /** What served it: null when nothing succeeded. */
  provider: string | null;
  connectionId: string | null;
  model: string | null;
}

export interface InferenceActivityCounts {
  requests: number;
  attempts: number;
  /** Final status `error` or `timeout`. A cancelled request is not a failure. */
  failedRequests: number;
  servedRequests: number;
  /** Served by any candidate other than `primary`. */
  fallbackServed: number;
  p95LatencyMs: number | null;
}

export interface InferenceActivityBucketRow extends InferenceActivityCounts {
  bucketStart: Date;
}

export interface InferenceActivitySummaryRows {
  totals: InferenceActivityCounts;
  /** Only the buckets that hold a request; the caller fills the gaps. */
  buckets: InferenceActivityBucketRow[];
}

/** Attempts per connection over the window. */
export interface InferenceConnectionAggregateRow {
  /** Null for attempts that named no connection (an engine call), grouped per provider. */
  connectionId: string | null;
  provider: string;
  /** From the connection row, when it still exists. */
  service: string | null;
  slug: string | null;
  name: string | null;
  /** The connection's owning tenant, when the row still exists. */
  ownerTenantId: string | null;
  /** The single tenant whose attempts these are, when there is exactly one. */
  soleTenantId: string | null;
  /** Any attempt ran on the tenant's own funding (its endpoint or key). */
  tenantFunded: boolean;
  attempts: number;
  /** Attempts with status `error` or `timeout`. */
  errors: number;
  p95LatencyMs: number | null;
}

/** The columns the per-request detail shows. Ids and numbers only, never a payload. */
export interface InferenceAttemptDetailRow {
  id: string;
  tenantId: string;
  requestId: string;
  tier: number;
  candidateKind: string;
  attempt: number;
  service: string;
  operation: string;
  provider: string;
  connectionId: string | null;
  endpointHost: string | null;
  model: string | null;
  deployment: string | null;
  locality: string | null;
  fundingTier: string | null;
  startedAt: Date;
  queueMs: number | null;
  ttftMs: number | null;
  totalMs: number | null;
  status: string;
  errorClass: string | null;
  httpStatus: number | null;
  cpuSeconds: number | null;
  cpuSource: string | null;
  gpuSeconds: number | null;
  gpuSource: string | null;
  memoryMb: number | null;
  memorySource: string | null;
  traceId: string | null;
}

/**
 * How far either side of the window the grouping scans, so a request whose attempts straddle an edge
 * is grouped whole and then kept or dropped by its FIRST attempt. A request lasting longer than this
 * is grouped from the attempts inside the slack only.
 */
const REQUEST_SPAN_SLACK_MS = 60 * 60 * 1000;

/** The statuses that count as a failure, request and attempt alike. */
const FAILURE_STATUSES = Prisma.sql`('error', 'timeout')`;

type Raw = Record<string, unknown>;

const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

const counts = (row: Raw): InferenceActivityCounts => ({
  requests: num(row.requests),
  attempts: num(row.attempts),
  failedRequests: num(row.failedRequests),
  servedRequests: num(row.servedRequests),
  fallbackServed: num(row.fallbackServed),
  p95LatencyMs: numOrNull(row.p95LatencyMs),
});

/**
 * The append-only per-attempt inference record (TASK-1150 C-6). No soft delete,
 * no sys-events and no update surface: appending is the only mutation, and rows
 * leave only through the retention prune.
 *
 * READS (TASK-1166): requests are grouped from attempts at query time over a bounded window (OD-8).
 * These are raw SQL, so the tenant-scope extension does not apply: the tenant filter is EXPLICIT, and
 * omitting it reads every tenant. That is the deliberate cross-tenant read a platform admin with no
 * working tenant makes; the controller resolves the scope, and a tenant admin always arrives with its
 * own tenant. Every value is a bound parameter (`Prisma.sql`), never interpolated.
 */
@Injectable()
export class AiInferenceAttemptRepository extends Repository<AiInferenceAttemptEntity, AiInferenceAttempt> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'aiInferenceAttempt', AiInferenceAttemptEntityMapper.getInstance());
  }

  // The extended client (or in-flight tx) — carries `$queryRaw`.
  private get client(): { $queryRaw: (query: unknown) => Promise<unknown> } {
    return this.unitOfWorkService.getDatabaseService() as unknown as { $queryRaw: (query: unknown) => Promise<unknown> };
  }

  /** Append a batch; a key already on file is skipped, so re-delivery converges on the same rows. */
  async appendMany(entities: AiInferenceAttemptEntity[]): Promise<AppendInferenceAttemptsResult> {
    const { count } = await this.createMany(entities, true);
    return { inserted: count, duplicates: entities.length - count };
  }

  /**
   * One row per `(tenantId, requestId)` that started in `[from, to)`, newest first, keyset paginated on
   * `(startedAt, requestId, tenantId)`. Returns up to `limit + 1` rows so the caller can tell whether
   * there is another page.
   */
  async groupRequests(
    filter: InferenceRequestFilter,
    page: { limit: number; cursor?: InferenceRequestKeyset | null },
  ): Promise<InferenceRequestGroupRow[]> {
    const cursor = page.cursor ?? null;
    // A later page cannot hold a request that started after the cursor, so the scan stops there.
    const scanEnd = cursor && cursor.startedAt < filter.to ? cursor.startedAt : filter.to;
    const keyset = cursor
      ? Prisma.sql`AND ("startedAt", "requestId", "tenantId") < (${cursor.startedAt}, ${cursor.requestId}, ${cursor.tenantId})`
      : Prisma.empty;

    const rows = (await this.client.$queryRaw(Prisma.sql`
      ${this.requestsCte(filter, scanEnd)}
      SELECT "tenantId", "requestId", "startedAt", "service", "operation", "status", "servingTier", "servingTierIndex",
             "attemptCount", "totalLatencyMs", "provider", "connectionId", "model"
      FROM "requests"
      WHERE TRUE ${this.requestLevelFilters(filter)} ${keyset}
      ORDER BY "startedAt" DESC, "requestId" DESC, "tenantId" DESC
      LIMIT ${page.limit + 1}
    `)) as Raw[];

    return rows.map((row) => ({
      tenantId: String(row.tenantId),
      requestId: String(row.requestId),
      startedAt: row.startedAt as Date,
      service: String(row.service),
      operation: String(row.operation),
      status: String(row.status),
      servingTier: strOrNull(row.servingTier),
      servingTierIndex: numOrNull(row.servingTierIndex),
      attemptCount: num(row.attemptCount),
      totalLatencyMs: num(row.totalLatencyMs),
      provider: strOrNull(row.provider),
      connectionId: strOrNull(row.connectionId),
      model: strOrNull(row.model),
    }));
  }

  /**
   * Totals and per-bucket counts of the requests that started in `[from, to)`. Buckets are
   * `bucketSeconds` wide, aligned on `from`; the totals row is the empty grouping set, so it is present
   * (with zeroes) even for an empty window, and its p95 is over every request, not a mean of buckets.
   */
  async summarizeRequests(filter: InferenceRequestFilter, bucketSeconds: number): Promise<InferenceActivitySummaryRows> {
    const rows = (await this.client.$queryRaw(Prisma.sql`
      ${this.requestsCte(filter, filter.to)}
      SELECT GROUPING("bucket") = 1 AS "isTotal",
             "bucket" AS "bucketStart",
             COUNT(*)::int AS "requests",
             COALESCE(SUM("attemptCount"), 0)::int AS "attempts",
             COUNT(*) FILTER (WHERE "status" IN ${FAILURE_STATUSES})::int AS "failedRequests",
             COUNT(*) FILTER (WHERE "status" = 'ok')::int AS "servedRequests",
             COUNT(*) FILTER (WHERE "status" = 'ok' AND "servingTier" <> 'primary')::int AS "fallbackServed",
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalLatencyMs")::float8 AS "p95LatencyMs"
      FROM (
        SELECT *, date_bin(make_interval(secs => ${bucketSeconds}), "startedAt", ${filter.from}) AS "bucket"
        FROM "requests"
        WHERE TRUE ${this.requestLevelFilters(filter)}
      ) AS "binned"
      GROUP BY GROUPING SETS (("bucket"), ())
      ORDER BY "bucket" NULLS FIRST
    `)) as Raw[];

    const total = rows.find((row) => row.isTotal === true);
    return {
      totals: total ? counts(total) : counts({}),
      buckets: rows.filter((row) => row.isTotal !== true && row.bucketStart).map((row) => ({ bucketStart: row.bucketStart as Date, ...counts(row) })),
    };
  }

  /**
   * Attempts, errors and p95 per connection over `[from, to)`, busiest first, at most `limit + 1` rows.
   * Attempts are aggregated first and the connection row is joined once per group, for its slug, name
   * and owner; a deleted connection still has its attempts (the reference is soft).
   */
  async aggregateByConnection(window: InferenceActivityWindow, limit: number): Promise<InferenceConnectionAggregateRow[]> {
    const tenant = window.tenantId ? Prisma.sql`AND "tenantId" = ${window.tenantId}` : Prisma.empty;
    const rows = (await this.client.$queryRaw(Prisma.sql`
      WITH "byConnection" AS (
        SELECT "connectionId", "provider",
               COUNT(*)::int AS "attempts",
               COUNT(*) FILTER (WHERE "status" IN ${FAILURE_STATUSES})::int AS "errors",
               percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalMs")::float8 AS "p95LatencyMs",
               BOOL_OR("fundingTier" = 'tenant') AS "tenantFunded",
               CASE WHEN COUNT(DISTINCT "tenantId") = 1 THEN MIN("tenantId") END AS "soleTenantId"
        FROM "core"."AiInferenceAttempt"
        WHERE "startedAt" >= ${window.from} AND "startedAt" < ${window.to} ${tenant}
        GROUP BY "connectionId", "provider"
      )
      SELECT b."connectionId", b."provider", c."service", c."slug", c."name", c."tenantId" AS "ownerTenantId",
             b."soleTenantId", b."tenantFunded", b."attempts", b."errors", b."p95LatencyMs"
      FROM "byConnection" b
      LEFT JOIN "core"."AiProviderConnection" c ON c."id" = b."connectionId"
      ORDER BY b."attempts" DESC, b."provider", b."connectionId"
      LIMIT ${limit + 1}
    `)) as Raw[];

    return rows.map((row) => ({
      connectionId: strOrNull(row.connectionId),
      provider: String(row.provider),
      service: strOrNull(row.service),
      slug: strOrNull(row.slug),
      name: strOrNull(row.name),
      ownerTenantId: strOrNull(row.ownerTenantId),
      soleTenantId: strOrNull(row.soleTenantId),
      tenantFunded: row.tenantFunded === true,
      attempts: num(row.attempts),
      errors: num(row.errors),
      p95LatencyMs: numOrNull(row.p95LatencyMs),
    }));
  }

  /** Every attempt of one request (at most `limit`), in chain order. Uses the `requestId` index. */
  async findRequestAttempts(requestId: string, tenantId: string | undefined, limit: number): Promise<InferenceAttemptDetailRow[]> {
    const tenant = tenantId ? Prisma.sql`AND "tenantId" = ${tenantId}` : Prisma.empty;
    const rows = (await this.client.$queryRaw(Prisma.sql`
      SELECT "id", "tenantId", "requestId", "tier", "candidateKind", "attempt", "service", "operation", "provider",
             "connectionId", "endpointHost", "model", "deployment"::text AS "deployment", "locality", "fundingTier",
             "startedAt", "queueMs", "ttftMs", "totalMs", "status", "errorClass", "httpStatus",
             "cpuSeconds", "cpuSource", "gpuSeconds", "gpuSource", "memoryMb", "memorySource", "traceId"
      FROM "core"."AiInferenceAttempt"
      WHERE "requestId" = ${requestId} ${tenant}
      ORDER BY "tenantId", "tier", "attempt", "startedAt"
      LIMIT ${limit}
    `)) as Raw[];

    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenantId),
      requestId: String(row.requestId),
      tier: num(row.tier),
      candidateKind: String(row.candidateKind),
      attempt: num(row.attempt),
      service: String(row.service),
      operation: String(row.operation),
      provider: String(row.provider),
      connectionId: strOrNull(row.connectionId),
      endpointHost: strOrNull(row.endpointHost),
      model: strOrNull(row.model),
      deployment: strOrNull(row.deployment),
      locality: strOrNull(row.locality),
      fundingTier: strOrNull(row.fundingTier),
      startedAt: row.startedAt as Date,
      queueMs: numOrNull(row.queueMs),
      ttftMs: numOrNull(row.ttftMs),
      totalMs: numOrNull(row.totalMs),
      status: String(row.status),
      errorClass: strOrNull(row.errorClass),
      httpStatus: numOrNull(row.httpStatus),
      cpuSeconds: numOrNull(row.cpuSeconds),
      cpuSource: strOrNull(row.cpuSource),
      gpuSeconds: numOrNull(row.gpuSeconds),
      gpuSource: strOrNull(row.gpuSource),
      memoryMb: numOrNull(row.memoryMb),
      memorySource: strOrNull(row.memorySource),
      traceId: strOrNull(row.traceId),
    }));
  }

  /**
   * `WITH "requests" AS (...)`: the attempts in the slack-widened scan, grouped per `(tenantId,
   * requestId)` and kept when the request STARTED in `[from, to)`. "Last" is chain order — start, then
   * tier, then retry — read backwards. The task (service, operation) filters the scanned attempts,
   * since every attempt of one request is the same call; provider, connection and model keep a request
   * when ANY of its attempts matches.
   */
  private requestsCte(filter: InferenceRequestFilter, scanEnd: Date): Prisma.Sql {
    const scanFrom = new Date(filter.from.getTime() - REQUEST_SPAN_SLACK_MS);
    const scanTo = new Date(scanEnd.getTime() + REQUEST_SPAN_SLACK_MS);
    const attemptFilters = [
      filter.tenantId ? Prisma.sql`AND "tenantId" = ${filter.tenantId}` : Prisma.empty,
      filter.service ? Prisma.sql`AND "service" = ${filter.service}` : Prisma.empty,
      filter.operation ? Prisma.sql`AND "operation" = ${filter.operation}` : Prisma.empty,
    ];
    const anyAttempt = [
      filter.provider ? Prisma.sql`AND BOOL_OR("provider" = ${filter.provider})` : Prisma.empty,
      filter.connectionId ? Prisma.sql`AND BOOL_OR("connectionId" = ${filter.connectionId})` : Prisma.empty,
      filter.model ? Prisma.sql`AND BOOL_OR("model" = ${filter.model})` : Prisma.empty,
    ];
    const first = Prisma.sql`ORDER BY "startedAt", "tier", "attempt"`;
    const last = Prisma.sql`ORDER BY "startedAt" DESC, "tier" DESC, "attempt" DESC`;
    const ok = Prisma.sql`FILTER (WHERE "status" = 'ok')`;

    return Prisma.sql`
      WITH "requests" AS (
        SELECT "tenantId", "requestId",
               MIN("startedAt") AS "startedAt",
               (ARRAY_AGG("service" ${first}))[1] AS "service",
               (ARRAY_AGG("operation" ${first}))[1] AS "operation",
               CASE WHEN BOOL_OR("status" = 'ok') THEN 'ok' ELSE (ARRAY_AGG("status" ${last}))[1] END AS "status",
               (ARRAY_AGG("candidateKind" ${last}) ${ok})[1] AS "servingTier",
               (ARRAY_AGG("tier" ${last}) ${ok})[1] AS "servingTierIndex",
               (ARRAY_AGG("provider" ${last}) ${ok})[1] AS "provider",
               (ARRAY_AGG("connectionId" ${last}) ${ok})[1] AS "connectionId",
               (ARRAY_AGG("model" ${last}) ${ok})[1] AS "model",
               COUNT(*)::int AS "attemptCount",
               ROUND(EXTRACT(EPOCH FROM (MAX("startedAt" + COALESCE("totalMs", 0) * INTERVAL '1 millisecond') - MIN("startedAt"))) * 1000)::float8 AS "totalLatencyMs"
        FROM "core"."AiInferenceAttempt"
        WHERE "startedAt" >= ${scanFrom} AND "startedAt" < ${scanTo}
          ${Prisma.join(attemptFilters, ' ')}
        GROUP BY "tenantId", "requestId"
        HAVING MIN("startedAt") >= ${filter.from} AND MIN("startedAt") < ${filter.to}
          ${Prisma.join(anyAttempt, ' ')}
      )
    `;
  }

  /** Filters on what the grouping derived: the serving tier and the final status. */
  private requestLevelFilters(filter: InferenceRequestFilter): Prisma.Sql {
    return Prisma.join(
      [
        filter.servingTier ? Prisma.sql`AND "servingTier" = ${filter.servingTier}` : Prisma.empty,
        filter.status ? Prisma.sql`AND "status" = ${filter.status}` : Prisma.empty,
      ],
      ' ',
    );
  }
}
