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
  /**
   * TASK-1166 L3 — requests with an attempt that ran for this agent slug. `null` keeps only requests
   * no agent made; `undefined` does not filter.
   */
  agentSlug?: string | null;
}

/** Filters of the flat attempts list: each matches the attempt itself. */
export interface InferenceAttemptFilter extends InferenceActivityWindow {
  provider?: string;
  connectionId?: string;
  model?: string;
  service?: string;
  operation?: string;
  /** `null` keeps only attempts no agent made. */
  agentSlug?: string | null;
  candidateKind?: string;
  status?: string;
}

/** The keyset position of the last attempt of the previous page. */
export interface InferenceAttemptKeyset {
  startedAt: Date;
  id: string;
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
  /** The earliest row's request id; a request grouped by trace holds several, and any of them opens its detail. */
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
  /** TASK-1166 L3 — the first agent slug any attempt carried; null when no agent made the request. */
  agentSlug: string | null;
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
  /** TASK-1166 L4 — the connection's persisted probe result; null with no connection row. */
  healthStatus: string | null;
  healthCheckedAt: Date | null;
  enabled: boolean | null;
  resourceStatus: string | null;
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
  /** TASK-1166 L3 — the agent the attempt ran for, by slug. */
  agentSlug: string | null;
}

/** TASK-1178 C-3 — what a workload breakdown groups requests by. */
export type InferenceBreakdownGroupBy = 'service' | 'model' | 'operation' | 'tenant';
/** TASK-1178 C-3 — what ranks the groups when only the top N are kept. */
export type InferenceBreakdownMeasure = 'requests' | 'gpuSeconds' | 'failures';

/** One bucket of a breakdown group; `gpuSeconds` is null when nothing in the group ran on a HOPE-hosted engine. */
export interface InferenceBreakdownBucketRow {
  bucketStart: Date;
  requests: number;
  gpuSeconds: number | null;
}

/** Requests, failures, p95 and the GPU-time ESTIMATE of one group (or of the whole window). */
export interface InferenceBreakdownCounts {
  requests: number;
  failedRequests: number;
  p95LatencyMs: number | null;
  /**
   * Sum of attempt processing time (total minus queue) of attempts served by a HOPE-hosted engine: locality
   * `local` and not on a tenant's own funding. An upper bound under batching. Null when no attempt did.
   */
  gpuSeconds: number | null;
}

export interface InferenceBreakdownGroupRow extends InferenceBreakdownCounts {
  /** The group key (service, model, operation or tenant id); null for the folded `other` row. */
  key: string | null;
  /** True when every request of the group ran off HOPE-hosted engines. */
  remote: boolean;
  /** Only the buckets that hold a request; the caller fills the gaps. */
  buckets: InferenceBreakdownBucketRow[];
}

export interface InferenceBreakdownRows {
  /** The whole filtered window, not only the kept groups. */
  totals: InferenceBreakdownCounts;
  /** The top groups, best first by the measure. */
  groups: InferenceBreakdownGroupRow[];
  /** Everything past the top N folded together; null when nothing is left. */
  other: InferenceBreakdownGroupRow | null;
}

/**
 * How far either side of the window the grouping scans, so a request whose attempts straddle an edge
 * is grouped whole and then kept or dropped by its FIRST attempt. A request lasting longer than this
 * is grouped from the attempts inside the slack only.
 */
const REQUEST_SPAN_SLACK_MS = 60 * 60 * 1000;

/**
 * TASK-1166 (F-10) — services that run AUXILIARY model calls (guard and NER checks) on behalf of another
 * service's request. A request is one service's chain; when such a call reused the caller's request id,
 * it is not an attempt of that request. A request's own service is the first service in chain order that
 * is NOT one of these, or the first service when every attempt is (a direct NLP request is still one).
 * `summarizeRequestAttempts` in `@arcaai/applications` applies the same rule to the per-request detail.
 */
export const AUXILIARY_INFERENCE_SERVICES: readonly string[] = ['nlp', 'guardrail'];

/** True for an attempt of an auxiliary service. */
const AUXILIARY_SERVICE = Prisma.sql`("service" IN (${Prisma.join([...AUXILIARY_INFERENCE_SERVICES])}))`;

/** The statuses that count as a failure, request and attempt alike. */
const FAILURE_STATUSES = Prisma.sql`('error', 'timeout')`;

type Raw = Record<string, unknown>;

const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const boolOrNull = (value: unknown): boolean | null => (value === null || value === undefined ? null : value === true);
const dateOrNull = (value: unknown): Date | null => (value instanceof Date ? value : null);

/** The detail columns, as selected. */
const DETAIL_COLUMNS = Prisma.sql`"id", "tenantId", "requestId", "tier", "candidateKind", "attempt", "service", "operation", "provider",
             "connectionId", "endpointHost", "model", "agentSlug", "deployment"::text AS "deployment", "locality", "fundingTier",
             "startedAt", "queueMs", "ttftMs", "totalMs", "status", "errorClass", "httpStatus",
             "cpuSeconds", "cpuSource", "gpuSeconds", "gpuSource", "memoryMb", "memorySource", "traceId"`;

const toDetailRow = (row: Raw): InferenceAttemptDetailRow => ({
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
  agentSlug: strOrNull(row.agentSlug),
});

/** A bound equality on one attempt column, or nothing. */
const eq = (column: string, value: string | undefined): Prisma.Sql =>
  value ? Prisma.sql`AND ${Prisma.raw(`"${column}"`)} = ${value}` : Prisma.empty;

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
   * One row per request (`requestsCte` says what one is) that started in `[from, to)`, newest first, keyset
   * paginated on `(startedAt, requestId, tenantId)`, where `requestId` is the earliest row's. Returns up to
   * `limit + 1` rows so the caller can tell whether there is another page.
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
             "attemptCount", "totalLatencyMs", "provider", "connectionId", "model", "agentSlug"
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
      agentSlug: strOrNull(row.agentSlug),
    }));
  }

  /**
   * TASK-1166 L3 — attempts that started in `[from, to)`, newest first, keyset paginated on
   * `(startedAt, id)` (ids are UUIDv7). Every filter matches the attempt itself. Returns up to
   * `limit + 1` rows so the caller can tell whether there is another page.
   */
  async listAttempts(
    filter: InferenceAttemptFilter,
    page: { limit: number; cursor?: InferenceAttemptKeyset | null },
  ): Promise<InferenceAttemptDetailRow[]> {
    const cursor = page.cursor ?? null;
    const keyset = cursor ? Prisma.sql`AND ("startedAt", "id") < (${cursor.startedAt}, ${cursor.id})` : Prisma.empty;
    const agent =
      filter.agentSlug === null
        ? Prisma.sql`AND "agentSlug" IS NULL`
        : filter.agentSlug
          ? Prisma.sql`AND "agentSlug" = ${filter.agentSlug}`
          : Prisma.empty;

    const rows = (await this.client.$queryRaw(Prisma.sql`
      SELECT ${DETAIL_COLUMNS}
      FROM "core"."AiInferenceAttempt"
      WHERE "startedAt" >= ${filter.from} AND "startedAt" < ${filter.to}
        ${Prisma.join(
          [
            eq('tenantId', filter.tenantId),
            eq('provider', filter.provider),
            eq('connectionId', filter.connectionId),
            eq('model', filter.model),
            eq('service', filter.service),
            eq('operation', filter.operation),
            eq('candidateKind', filter.candidateKind),
            eq('status', filter.status),
            agent,
            keyset,
          ],
          ' ',
        )}
      ORDER BY "startedAt" DESC, "id" DESC
      LIMIT ${page.limit + 1}
    `)) as Raw[];

    return rows.map(toDetailRow);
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
   * TASK-1178 C-3 — the workload breakdown: requests, failures, p95 and the GPU-time estimate per `groupBy`
   * group, with per-bucket requests and GPU seconds, over the requests that started in `[from, to)`. ONE
   * statement: requests are grouped as everywhere (`requestsCte`, which here also sums each request's
   * HOPE-hosted processing time), groups are ranked by `measure`, those past `topN` fold into one `other`
   * group, and `GROUPING SETS ((group, bucket), (group), ())` returns buckets, group totals and the
   * whole-window totals together (the empty set is present, with zeroes, for an empty window).
   *
   * HOPE-hosted = the attempt's `locality` is `local` and its `fundingTier` is not `tenant`: a tenant's own
   * openai-compatible endpoint is local too, but it is not HOPE's GPU. Processing time = `totalMs - queueMs`.
   */
  async breakdownRequests(
    filter: InferenceRequestFilter,
    groupBy: InferenceBreakdownGroupBy,
    bucketSeconds: number,
    measure: InferenceBreakdownMeasure = 'requests',
    topN = 8,
  ): Promise<InferenceBreakdownRows> {
    const hosted = Prisma.sql`("locality" = 'local' AND COALESCE("fundingTier", 'platform') <> 'tenant')`;
    const extra = Prisma.sql`, COALESCE(SUM(CASE WHEN ${hosted} THEN GREATEST(COALESCE("totalMs", 0) - COALESCE("queueMs", 0), 0) END), 0)::float8 AS "gpuMs",
               COALESCE(BOOL_OR(${hosted}), FALSE) AS "hostedLocal"`;
    const key = {
      service: Prisma.sql`"service"`,
      model: Prisma.sql`COALESCE("model", 'unknown')`,
      operation: Prisma.sql`"operation"`,
      tenant: Prisma.sql`"tenantId"::text`,
    }[groupBy];
    const rank = {
      requests: Prisma.sql`COUNT(*)`,
      failures: Prisma.sql`COUNT(*) FILTER (WHERE "status" IN ${FAILURE_STATUSES})`,
      gpuSeconds: Prisma.sql`SUM("gpuMs")`,
    }[measure];

    const rows = (await this.client.$queryRaw(Prisma.sql`
      ${this.requestsCte(filter, filter.to, extra)},
      "breakdown_keyed" AS (
        SELECT *, ${key} AS "gkey", date_bin(make_interval(secs => ${bucketSeconds}), "startedAt", ${filter.from}) AS "bucket"
        FROM "requests"
        WHERE TRUE ${this.requestLevelFilters(filter)}
      ),
      "breakdown_ranked" AS (
        SELECT "gkey", ROW_NUMBER() OVER (ORDER BY ${rank} DESC, COUNT(*) DESC, "gkey") AS "rank"
        FROM "breakdown_keyed"
        GROUP BY "gkey"
      ),
      "breakdown_folded" AS (
        SELECT k.*, r."rank", CASE WHEN r."rank" <= ${topN} THEN k."gkey" END AS "fkey"
        FROM "breakdown_keyed" k
        JOIN "breakdown_ranked" r ON r."gkey" = k."gkey"
      )
      SELECT GROUPING("fkey", "bucket") AS "grouping",
             "fkey" AS "groupKey",
             "bucket" AS "bucketStart",
             MIN("rank")::int AS "rank",
             COUNT(*)::int AS "requests",
             COUNT(*) FILTER (WHERE "status" IN ${FAILURE_STATUSES})::int AS "failedRequests",
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "totalLatencyMs")::float8 AS "p95LatencyMs",
             COALESCE(SUM("gpuMs"), 0)::float8 AS "gpuMs",
             BOOL_OR("hostedLocal") AS "hostedLocal"
      FROM "breakdown_folded"
      GROUP BY GROUPING SETS (("fkey", "bucket"), ("fkey"), ())
      ORDER BY "grouping" DESC, "rank" NULLS LAST, "bucket"
    `)) as Raw[];

    const gpu = (row: Raw): number | null => (row.hostedLocal === true ? Number(row.gpuMs ?? 0) / 1000 : null);
    const counted = (row: Raw): InferenceBreakdownCounts => ({
      requests: num(row.requests),
      failedRequests: num(row.failedRequests),
      p95LatencyMs: numOrNull(row.p95LatencyMs),
      gpuSeconds: gpu(row),
    });
    // GROUPING("fkey", "bucket"): 0 = a bucket of a group, 1 = a group's total, 3 = the whole window.
    const totalRow = rows.find((row) => num(row.grouping) === 3);
    const totalsOf = rows.filter((row) => num(row.grouping) === 1);
    const group = (row: Raw): InferenceBreakdownGroupRow => {
      const folded = row.groupKey === null || row.groupKey === undefined;
      const buckets = rows
        .filter((b) => num(b.grouping) === 0 && (folded ? b.groupKey == null : b.groupKey === row.groupKey) && b.bucketStart instanceof Date)
        .map((b): InferenceBreakdownBucketRow => ({ bucketStart: b.bucketStart as Date, requests: num(b.requests), gpuSeconds: gpu(b) }));
      return { key: folded ? null : String(row.groupKey), ...counted(row), remote: row.hostedLocal !== true, buckets };
    };
    const kept = totalsOf.filter((row) => row.groupKey !== null && row.groupKey !== undefined).sort((a, b) => num(a.rank) - num(b.rank));
    const folded = totalsOf.find((row) => row.groupKey === null || row.groupKey === undefined);

    return {
      totals: totalRow ? counted(totalRow) : { requests: 0, failedRequests: 0, p95LatencyMs: null, gpuSeconds: null },
      groups: kept.map(group),
      other: folded ? group(folded) : null,
    };
  }

  /**
   * Attempts, errors and p95 per connection over `[from, to)`, busiest first, at most `limit + 1` rows.
   * Attempts are aggregated first and the connection row is joined once per group, for its slug, name
   * and owner; a deleted connection still has its attempts (the reference is soft).
   */
  async aggregateByConnection(
    window: InferenceActivityWindow,
    limit: number,
    idleServices?: readonly string[],
  ): Promise<InferenceConnectionAggregateRow[]> {
    const tenant = window.tenantId ? Prisma.sql`AND "tenantId" = ${window.tenantId}` : Prisma.empty;
    // TASK-1166 L4: connections in scope with no attempts in the window, so a quiet or never-used
    // endpoint still shows its health. Raw SQL skips the soft-delete extension: DELETED is explicit.
    const idle =
      idleServices && idleServices.length > 0
        ? Prisma.sql`
      UNION ALL
      SELECT c2."id" AS "connectionId", c2."provider", c2."service", c2."slug", c2."name", c2."tenantId" AS "ownerTenantId",
             NULL AS "soleTenantId", FALSE AS "tenantFunded", 0 AS "attempts", 0 AS "errors", NULL::float8 AS "p95LatencyMs",
             c2."healthStatus", c2."healthCheckedAt", c2."enabled", c2."resourceStatus"::text AS "resourceStatus"
      FROM "core"."AiProviderConnection" c2
      WHERE c2."resourceStatus" <> 'DELETED'
        AND c2."service" IN (${Prisma.join([...idleServices])})
        ${window.tenantId ? Prisma.sql`AND c2."tenantId" = ${window.tenantId}` : Prisma.empty}
        AND NOT EXISTS (SELECT 1 FROM "byConnection" b2 WHERE b2."connectionId" = c2."id")`
        : Prisma.empty;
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
      SELECT * FROM (
        SELECT b."connectionId", b."provider", c."service", c."slug", c."name", c."tenantId" AS "ownerTenantId",
               b."soleTenantId", b."tenantFunded", b."attempts", b."errors", b."p95LatencyMs",
               c."healthStatus", c."healthCheckedAt", c."enabled", c."resourceStatus"::text AS "resourceStatus"
        FROM "byConnection" b
        LEFT JOIN "core"."AiProviderConnection" c ON c."id" = b."connectionId"
        ${idle}
      ) AS "connections"
      ORDER BY "attempts" DESC, "provider", "connectionId"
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
      healthStatus: strOrNull(row.healthStatus),
      healthCheckedAt: dateOrNull(row.healthCheckedAt),
      enabled: boolOrNull(row.enabled),
      resourceStatus: strOrNull(row.resourceStatus),
    }));
  }

  /**
   * Every attempt of the request `requestId` belongs to (at most `limit`), in chain order. A request grouped
   * by trace (`requestsCte`) is read whole from any of its ids: the id's rows name the tenant and the trace
   * (the `requestId` index), the trace's other requests are found within `REQUEST_SPAN_SLACK_MS` of them (the
   * `(tenantId, startedAt)` index), and those requests are read by id. Any other request is its id's rows.
   */
  async findRequestAttempts(requestId: string, tenantId: string | undefined, limit: number): Promise<InferenceAttemptDetailRow[]> {
    const tenant = tenantId ? Prisma.sql`AND "tenantId" = ${tenantId}` : Prisma.empty;
    const slack = Prisma.sql`make_interval(secs => ${REQUEST_SPAN_SLACK_MS / 1000})`;
    const rows = (await this.client.$queryRaw(Prisma.sql`
      WITH "anchor" AS (
        SELECT "tenantId",
               MIN("startedAt") AS "startedAt",
               BOOL_AND(${AUXILIARY_SERVICE}) AS "auxiliaryOnly",
               (ARRAY_AGG("traceId" ORDER BY "startedAt", "tier", "attempt") FILTER (WHERE "traceId" IS NOT NULL))[1] AS "traceId"
        FROM "core"."AiInferenceAttempt"
        WHERE "requestId" = ${requestId} ${tenant}
        GROUP BY "tenantId"
      ),
      "peers" AS (
        SELECT DISTINCT p."tenantId", p."requestId", a."traceId" AS "groupTraceId"
        FROM "core"."AiInferenceAttempt" p
        JOIN "anchor" a ON p."tenantId" = a."tenantId" AND p."traceId" = a."traceId"
        WHERE a."auxiliaryOnly"
          AND p."startedAt" >= a."startedAt" - ${slack} AND p."startedAt" < a."startedAt" + ${slack}
      ),
      "candidates" AS (
        SELECT r.*, p."groupTraceId",
               BOOL_AND(${AUXILIARY_SERVICE}) OVER "sameRequest" AS "auxiliaryOnly",
               FIRST_VALUE("traceId") OVER ("sameRequest" ORDER BY "traceId" IS NULL, "startedAt", "tier", "attempt") AS "requestTraceId"
        FROM "core"."AiInferenceAttempt" r
        JOIN "peers" p ON r."tenantId" = p."tenantId" AND r."requestId" = p."requestId"
        WINDOW "sameRequest" AS (PARTITION BY r."tenantId", r."requestId")
      )
      SELECT ${DETAIL_COLUMNS}
      FROM "candidates"
      WHERE "auxiliaryOnly" AND "requestTraceId" = "groupTraceId"
      UNION ALL
      SELECT ${DETAIL_COLUMNS}
      FROM "core"."AiInferenceAttempt"
      WHERE "requestId" = ${requestId} ${tenant}
        AND "tenantId" IN (SELECT "tenantId" FROM "anchor" WHERE NOT ("auxiliaryOnly" AND "traceId" IS NOT NULL))
      ORDER BY "tenantId", "tier", "attempt", "startedAt"
      LIMIT ${limit}
    `)) as Raw[];

    return rows.map(toDetailRow);
  }

  /**
   * `WITH "requests" AS (...)`: the attempts in the slack-widened scan, grouped per request and kept when
   * the request STARTED in `[from, to)`. A request is `(tenantId, requestId)`, unless every row under that
   * id is auxiliary and one has a trace: since F-10 each window of a guardrail scan has its own id, so such
   * rows group per `(tenantId, traceId)`, with the rows of the other auxiliary-only ids in that trace, under
   * the earliest row's id. Only auxiliary-only ids join: a chain request sharing the trace stays apart, and
   * an auxiliary call that reused its id stays with it. What an id IS is read before the task filters, so a
   * filter cannot turn a chain request into a trace group. "Last" is chain order — start, then
   * tier, then retry — read backwards. The task (service, operation) filters the scanned attempts,
   * since every attempt of one request is the same call; provider, connection and model keep a request
   * when ANY of its attempts matches. An auxiliary call that reused the request id (an NLP guard check
   * inside a text generation, `AUXILIARY_INFERENCE_SERVICES`) is not one of its attempts (F-10).
   *
   * N-4: a request made ONLY of auxiliary calls has no chain. Guardrail scans a text window by window, and
   * NLP writes every call at tier 1, attempt 0, under the trace now and under one request id before F-10.
   * A repeated position there is another window, so it counts distinct positions, and such a request's
   * latency is its longest call: the span of a scan is not a call's latency. A chain service keeps every
   * row (an STT fallback can share tier 1, attempt 0 with the leg it replaced), and a real retry keeps its
   * backoff. `summarizeRequestAttempts` is the twin.
   */
  private requestsCte(filter: InferenceRequestFilter, scanEnd: Date, extraColumns: Prisma.Sql = Prisma.empty): Prisma.Sql {
    const scanFrom = new Date(filter.from.getTime() - REQUEST_SPAN_SLACK_MS);
    const scanTo = new Date(scanEnd.getTime() + REQUEST_SPAN_SLACK_MS);
    const scope = filter.tenantId ? Prisma.sql`AND "tenantId" = ${filter.tenantId}` : Prisma.empty;
    const task = [
      filter.service ? Prisma.sql`AND "service" = ${filter.service}` : Prisma.empty,
      filter.operation ? Prisma.sql`AND "operation" = ${filter.operation}` : Prisma.empty,
    ];
    const anyAttempt = [
      filter.provider ? Prisma.sql`AND BOOL_OR("provider" = ${filter.provider})` : Prisma.empty,
      filter.connectionId ? Prisma.sql`AND BOOL_OR("connectionId" = ${filter.connectionId})` : Prisma.empty,
      filter.model ? Prisma.sql`AND BOOL_OR("model" = ${filter.model})` : Prisma.empty,
      filter.agentSlug === null
        ? Prisma.sql`AND BOOL_AND("agentSlug" IS NULL)`
        : filter.agentSlug
          ? Prisma.sql`AND BOOL_OR("agentSlug" = ${filter.agentSlug})`
          : Prisma.empty,
    ];
    const first = Prisma.sql`ORDER BY "startedAt", "tier", "attempt"`;
    const last = Prisma.sql`ORDER BY "startedAt" DESC, "tier" DESC, "attempt" DESC`;
    const ok = Prisma.sql`FILTER (WHERE "status" = 'ok')`;

    // F-10: `taskService` is the request's own service, the first non-auxiliary one in chain order (FALSE
    // sorts first), else the first. Only that service's attempts make up the request, unless it is grouped by
    // trace: every row there is auxiliary, and all of them are the request.
    const auxiliary = AUXILIARY_SERVICE;
    // N-4: fewer attempts than rows means a repeated position, so those rows are calls, not a chain.
    const attemptCount = Prisma.sql`CASE WHEN BOOL_AND(${auxiliary}) THEN COUNT(DISTINCT ("tier", "attempt")) ELSE COUNT(*) END`;

    return Prisma.sql`
      WITH "scanned" AS (
        SELECT *,
               BOOL_AND(${auxiliary}) OVER "sameRequest" AS "auxiliaryOnly",
               FIRST_VALUE("traceId") OVER ("sameRequest" ORDER BY "traceId" IS NULL, "startedAt", "tier", "attempt") AS "requestTraceId"
        FROM "core"."AiInferenceAttempt"
        WHERE "startedAt" >= ${scanFrom} AND "startedAt" < ${scanTo} ${scope}
        WINDOW "sameRequest" AS (PARTITION BY "tenantId", "requestId")
      ),
      "keyed" AS (
        SELECT *,
               CASE WHEN "auxiliaryOnly" THEN "requestTraceId" END AS "groupTraceId",
               FIRST_VALUE("service") OVER (PARTITION BY "tenantId", "requestId" ORDER BY ${auxiliary}, "startedAt", "tier", "attempt") AS "taskService"
        FROM "scanned"
        WHERE TRUE ${Prisma.join(task, ' ')}
      ),
      "requests" AS (
        SELECT "tenantId",
               COALESCE('trace:' || "groupTraceId", 'request:' || "requestId") AS "groupKey",
               (ARRAY_AGG("requestId" ORDER BY "startedAt", "tier", "attempt", "requestId" COLLATE "C"))[1] AS "requestId",
               MIN("startedAt") AS "startedAt",
               (ARRAY_AGG("service" ${first}))[1] AS "service",
               (ARRAY_AGG("operation" ${first}))[1] AS "operation",
               CASE WHEN BOOL_OR("status" = 'ok') THEN 'ok' ELSE (ARRAY_AGG("status" ${last}))[1] END AS "status",
               (ARRAY_AGG("candidateKind" ${last}) ${ok})[1] AS "servingTier",
               (ARRAY_AGG("tier" ${last}) ${ok})[1] AS "servingTierIndex",
               (ARRAY_AGG("provider" ${last}) ${ok})[1] AS "provider",
               (ARRAY_AGG("connectionId" ${last}) ${ok})[1] AS "connectionId",
               (ARRAY_AGG("model" ${last}) ${ok})[1] AS "model",
               (ARRAY_AGG("agentSlug" ${first}) FILTER (WHERE "agentSlug" IS NOT NULL))[1] AS "agentSlug",
               ${attemptCount}::int AS "attemptCount",
               CASE WHEN ${attemptCount} < COUNT(*) THEN COALESCE(MAX("totalMs"), 0)::float8
                    ELSE ROUND(EXTRACT(EPOCH FROM (MAX("startedAt" + COALESCE("totalMs", 0) * INTERVAL '1 millisecond') - MIN("startedAt"))) * 1000)::float8
               END AS "totalLatencyMs"
               ${extraColumns}
        FROM "keyed"
        WHERE "groupTraceId" IS NOT NULL OR "service" = "taskService"
        GROUP BY "tenantId", "groupKey"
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
