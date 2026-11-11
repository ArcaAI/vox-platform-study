import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AiInferenceAttemptRepository,
  InferenceActivityWindow,
  InferenceAttemptDetailRow,
  InferenceAttemptFilter,
  InferenceAttemptKeyset,
  InferenceBreakdownGroupRow,
  InferenceConnectionAggregateRow,
  InferenceRequestFilter,
  InferenceRequestGroupRow,
  InferenceRequestKeyset,
  SYSTEM_TENANT_ID,
  TenantRepository,
} from '@arcaai/domains';

import { INFERENCE_BREAKDOWN_TOP_GROUPS, InferenceActivityBreakdownQuery } from './dto/inference-activity-breakdown.dto';
import {
  InferenceActivityBreakdownResponse,
  InferenceBreakdownBucketResponse,
  InferenceBreakdownGroupResponse,
  InferenceBreakdownOtherResponse,
} from './dto/inference-activity-breakdown.response.dto';
import { clampCursorLimit, decodeCursor, encodeCursor } from '../../common/cursorPagination';
import {
  InferenceActivityBucketResponse,
  InferenceActivityProviderResponse,
  InferenceActivityProvidersQuery,
  InferenceActivityProvidersResponse,
  InferenceActivitySummaryQuery,
  InferenceActivitySummaryResponse,
  InferenceActivityWindowQuery,
  InferenceAttemptActivityPageResponse,
  InferenceAttemptActivityResponse,
  InferenceRequestAttemptResponse,
  InferenceRequestDetailResponse,
  InferenceRequestFilterQuery,
  InferenceRequestPageResponse,
  InferenceRequestResponse,
  InferenceRequestTierResponse,
  ListInferenceAttemptsActivityQuery,
  ListInferenceRequestsQuery,
} from './dto/inference-activity.dto';
import { INFERENCE_NO_AGENT_FILTER } from './inference-attempt.constants';
import { IAiInferenceActivityService } from './IAiInferenceActivityService';
import {
  countRequestAttempts,
  INFERENCE_ACTIVITY_MAX_PROVIDER_ROWS,
  INFERENCE_ACTIVITY_MAX_WINDOW_MS,
  INFERENCE_IN_PROCESS_PROVIDER,
  INFERENCE_PROVIDER_SERVICES,
  INFERENCE_REQUEST_DETAIL_MAX_ATTEMPTS,
  inferenceActivityBucketSeconds,
  requestGroupId,
  RequestSummary,
  requestTaskAttempts,
  summarizeRequestAttempts,
} from './inference-request-grouping';

type Window = Omit<InferenceActivityWindowQuery, 'tenantId'>;

/** `part / whole × 100`, one decimal; null when there is nothing to divide. */
const pct = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** One decimal; GPU seconds are an estimate, not a count. */
const tenthOrNull = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);

const roundOrNull = (value: number | null): number | null => (value === null ? null : Math.round(value));

/** The agent filter: a slug, `-` (no agent, `null`), or absent (no filter). */
const agentFilterOf = (value: string | undefined): { agentSlug?: string | null } =>
  value === undefined || value === '' ? {} : { agentSlug: value === INFERENCE_NO_AGENT_FILTER ? null : value };

/** A cloud call is the one that sends pseudonymized text (A-3); no column records it. */
const pseudonymizedOf = (locality: string | null): boolean | null => (locality === null ? null : locality === 'cloud');

/**
 * The inference activity read plane (TASK-1166 AC-D1…D6): requests grouped from `AiInferenceAttempt`
 * rows at query time over a bounded window (OD-8), the activity summary, and attempts per connection.
 *
 * Read-only, so no `BaseService` and no sys-events (the attempt plane's posture). Scope arrives
 * resolved: `undefined` is the platform-wide read, which only a platform admin with no working tenant
 * reaches; a named tenant must exist (404 otherwise, never an empty page).
 *
 * Bounded everywhere: the window is at most 7 days, pages at most `MAX_CURSOR_LIMIT`, a request's
 * detail at most 200 attempts, the providers aggregate at most 500 connections. Tenant names come
 * from ONE read per response.
 */
@Injectable()
export class AiInferenceActivityService implements IAiInferenceActivityService {
  constructor(
    private readonly attempts: AiInferenceAttemptRepository,
    private readonly tenants: TenantRepository,
  ) {}

  async listRequests(tenantId: string | undefined, query: Omit<ListInferenceRequestsQuery, 'tenantId'>): Promise<InferenceRequestPageResponse> {
    const filter = this.filterOf(tenantId, query);
    const cursor = this.keysetOf(query.cursor);
    await this.assertTenantExists(tenantId);

    const limit = clampCursorLimit(query.limit);
    const rows = await this.attempts.groupRequests(filter, { limit, cursor });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const names = await this.tenantNames(page.map((row) => row.tenantId));

    return {
      data: page.map((row) => this.toRequestResponse(row, names)),
      nextCursor: hasMore && last ? encodeCursor({ k: last.startedAt.toISOString(), id: `${last.tenantId}:${last.requestId}` }) : null,
      hasMore,
      limit,
    };
  }

  async listAttempts(
    tenantId: string | undefined,
    query: Omit<ListInferenceAttemptsActivityQuery, 'tenantId'>,
  ): Promise<InferenceAttemptActivityPageResponse> {
    const window = this.windowOf(tenantId, query);
    const filter: InferenceAttemptFilter = { ...window, ...agentFilterOf(query.agentSlug) };
    if (query.provider) filter.provider = query.provider;
    if (query.connectionId) filter.connectionId = query.connectionId;
    if (query.model) filter.model = query.model;
    if (query.service) filter.service = query.service;
    if (query.operation) filter.operation = query.operation;
    if (query.tier) filter.candidateKind = query.tier;
    if (query.status) filter.status = query.status;
    const cursor = this.attemptKeysetOf(query.cursor);
    await this.assertTenantExists(tenantId);

    const limit = clampCursorLimit(query.limit);
    const rows = await this.attempts.listAttempts(filter, { limit, cursor });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const names = await this.tenantNames(page.map((row) => row.tenantId));

    return {
      data: page.map((row): InferenceAttemptActivityResponse => ({
        id: row.id,
        tenantId: row.tenantId,
        tenantName: names.get(row.tenantId) ?? null,
        requestId: row.requestId,
        startedAt: row.startedAt.toISOString(),
        tier: row.tier,
        candidateKind: row.candidateKind,
        attempt: row.attempt,
        service: row.service,
        operation: row.operation,
        provider: row.provider,
        connectionId: row.connectionId,
        model: row.model,
        agentSlug: row.agentSlug,
        status: row.status,
        errorClass: row.errorClass,
        httpStatus: row.httpStatus,
        ttftMs: row.ttftMs,
        totalMs: row.totalMs,
        locality: row.locality,
        pseudonymized: pseudonymizedOf(row.locality),
      })),
      nextCursor: hasMore && last ? encodeCursor({ k: last.startedAt.toISOString(), id: last.id }) : null,
      hasMore,
      limit,
    };
  }

  async getRequest(tenantId: string | undefined, requestId: string): Promise<InferenceRequestDetailResponse> {
    await this.assertTenantExists(tenantId);
    const rows = await this.attempts.findRequestAttempts(requestId, tenantId, INFERENCE_REQUEST_DETAIL_MAX_ATTEMPTS);
    if (rows.length === 0) throw new NotFoundException('Resource not found');

    const owners = new Set(rows.map((row) => row.tenantId));
    if (owners.size > 1) {
      throw new BadRequestException('This request id belongs to more than one tenant: pass ?tenantId= to choose one.');
    }
    const owner = rows[0].tenantId;
    const names = await this.tenantNames([owner]);
    // F-10: the trace and the summary read the request's own chain, never an auxiliary call that reused its id.
    const own = requestTaskAttempts(rows);

    return {
      // A request grouped by trace is reached through any of its ids and answers by the one the list shows.
      ...this.toRequestResponse({ tenantId: owner, requestId: requestGroupId(own), ...summarizeRequestAttempts(own) }, names),
      tiers: this.tiersOf(own),
    };
  }

  async summary(tenantId: string | undefined, query: Omit<InferenceActivitySummaryQuery, 'tenantId'>): Promise<InferenceActivitySummaryResponse> {
    const filter = this.filterOf(tenantId, query);
    await this.assertTenantExists(tenantId);

    const bucketSeconds = inferenceActivityBucketSeconds(filter.to.getTime() - filter.from.getTime());
    const { totals, buckets } = await this.attempts.summarizeRequests(filter, bucketSeconds);
    const byStart = new Map(buckets.map((bucket) => [bucket.bucketStart.getTime(), bucket]));
    const filled: InferenceActivityBucketResponse[] = [];
    for (let start = filter.from.getTime(); start < filter.to.getTime(); start += bucketSeconds * 1000) {
      const bucket = byStart.get(start);
      filled.push({
        bucketStart: new Date(start).toISOString(),
        requests: bucket?.requests ?? 0,
        attempts: bucket?.attempts ?? 0,
        failedRequests: bucket?.failedRequests ?? 0,
        fallbackServed: bucket?.fallbackServed ?? 0,
        p95LatencyMs: roundOrNull(bucket?.p95LatencyMs ?? null),
      });
    }

    return {
      from: filter.from.toISOString(),
      to: filter.to.toISOString(),
      bucketSeconds,
      requests: totals.requests,
      attempts: totals.attempts,
      failedRequests: totals.failedRequests,
      failurePct: pct(totals.failedRequests, totals.requests),
      fallbackServedPct: pct(totals.fallbackServed, totals.servedRequests),
      p95LatencyMs: roundOrNull(totals.p95LatencyMs),
      buckets: filled,
    };
  }

  /**
   * TASK-1178 C-3 — requests, failures, p95 and the ESTIMATED GPU time per service, model, operation or
   * tenant. One aggregate read (the repository ranks and folds), one tenant-name read for `groupBy=tenant`.
   * A window over 7 days is `400 { code: 'WINDOW_TOO_LARGE' }`; buckets are hourly up to 48 h, else 6-hourly.
   */
  async breakdown(
    tenantId: string | undefined,
    query: Omit<InferenceActivityBreakdownQuery, 'tenantId'>,
  ): Promise<InferenceActivityBreakdownResponse> {
    const spanMs = new Date(query.to).getTime() - new Date(query.from).getTime();
    if (spanMs > INFERENCE_ACTIVITY_MAX_WINDOW_MS) {
      throw new BadRequestException({ code: 'WINDOW_TOO_LARGE', message: 'The time window is at most 7 days.' });
    }
    const window = this.windowOf(tenantId, query);
    await this.assertTenantExists(tenantId);

    const filter: InferenceRequestFilter = { ...window };
    if (query.service) filter.service = query.service;
    if (query.model) filter.model = query.model;
    if (query.operation) filter.operation = query.operation;
    const bucketSeconds = spanMs <= 48 * 60 * 60 * 1000 ? 3600 : 21600;
    const rows = await this.attempts.breakdownRequests(
      filter,
      query.groupBy,
      bucketSeconds,
      query.measure ?? 'requests',
      INFERENCE_BREAKDOWN_TOP_GROUPS,
    );

    const names = query.groupBy === 'tenant' ? await this.tenantNames(rows.groups.map((group) => group.key ?? '')) : new Map<string, string>();
    const totalGpu = rows.totals.gpuSeconds;
    const shape = (row: InferenceBreakdownGroupRow) => ({
      requests: row.requests,
      failedRequests: row.failedRequests,
      failurePct: pct(row.failedRequests, row.requests),
      p95LatencyMs: roundOrNull(row.p95LatencyMs),
      gpuSeconds: tenthOrNull(row.gpuSeconds),
      gpuSharePct: row.gpuSeconds !== null && totalGpu ? pct(row.gpuSeconds, totalGpu) : row.gpuSeconds !== null ? 0 : null,
      remote: row.remote,
      buckets: this.filledBuckets(row, window.from.getTime(), window.to.getTime(), bucketSeconds),
    });

    const groups = rows.groups.map((row): InferenceBreakdownGroupResponse => ({
      key: row.key ?? '',
      label: query.groupBy === 'tenant' ? (names.get(row.key ?? '') ?? row.key ?? '') : (row.key ?? ''),
      ...shape(row),
    }));
    const other: InferenceBreakdownOtherResponse | null = rows.other ? { label: 'Other', ...shape(rows.other) } : null;

    return {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      bucketSeconds,
      groupBy: query.groupBy,
      totals: {
        requests: rows.totals.requests,
        failedRequests: rows.totals.failedRequests,
        failurePct: pct(rows.totals.failedRequests, rows.totals.requests),
        p95LatencyMs: roundOrNull(rows.totals.p95LatencyMs),
        gpuSeconds: tenthOrNull(rows.totals.gpuSeconds),
      },
      groups,
      other,
    };
  }

  /** Every bucket of the window, zero-filled; a remote group has no GPU time to fill. */
  private filledBuckets(row: InferenceBreakdownGroupRow, fromMs: number, toMs: number, bucketSeconds: number): InferenceBreakdownBucketResponse[] {
    const byStart = new Map(row.buckets.map((bucket) => [bucket.bucketStart.getTime(), bucket]));
    const filled: InferenceBreakdownBucketResponse[] = [];
    for (let start = fromMs; start < toMs; start += bucketSeconds * 1000) {
      const bucket = byStart.get(start);
      filled.push({
        bucketStart: new Date(start).toISOString(),
        requests: bucket?.requests ?? 0,
        gpuSeconds: row.remote ? null : tenthOrNull(bucket?.gpuSeconds ?? 0),
      });
    }
    return filled;
  }

  async providers(
    tenantId: string | undefined,
    query: Omit<InferenceActivityProvidersQuery, 'tenantId'>,
  ): Promise<InferenceActivityProvidersResponse> {
    const window = this.windowOf(tenantId, query);
    await this.assertTenantExists(tenantId);

    const rows = await this.attempts.aggregateByConnection(window, INFERENCE_ACTIVITY_MAX_PROVIDER_ROWS, INFERENCE_PROVIDER_SERVICES);
    const kept = this.foldInProcessConnection(rows.slice(0, INFERENCE_ACTIVITY_MAX_PROVIDER_ROWS));
    const owners = kept.map((row) => this.ownerOf(row));
    const names = await this.tenantNames(owners.filter((owner): owner is string => owner !== null));

    return {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      truncated: rows.length > INFERENCE_ACTIVITY_MAX_PROVIDER_ROWS,
      data: kept.map((row, index): InferenceActivityProviderResponse => {
        const owner = owners[index];
        return {
          connectionId: row.connectionId,
          provider: row.provider,
          service: row.service,
          slug: row.slug,
          name: row.name,
          kind: owner && owner !== SYSTEM_TENANT_ID ? 'tenant' : 'built-in',
          tenantId: owner,
          tenantName: owner ? (names.get(owner) ?? null) : null,
          attempts: row.attempts,
          errors: row.errors,
          errorRatePct: pct(row.errors, row.attempts) ?? 0,
          p95LatencyMs: roundOrNull(row.p95LatencyMs),
          healthStatus: row.healthStatus,
          healthCheckedAt: row.healthCheckedAt ? row.healthCheckedAt.toISOString() : null,
          enabled: row.enabled,
          suspended: row.resourceStatus === 'SUSPENDED',
        };
      }),
    };
  }

  /**
   * TASK-1166 (N-4) — the in-process models are one provider. Their calls name no connection, so they
   * aggregate apart from the platform's seeded `built-in` connection, which then lists as idle beside
   * them. That idle row folds into the one holding the attempts, which keeps its health. A connection
   * with attempts of its own, a tenant's, or any other engine's stays a row of its own.
   */
  private foldInProcessConnection(rows: InferenceConnectionAggregateRow[]): InferenceConnectionAggregateRow[] {
    const engine = rows.find((row) => row.connectionId === null && row.provider === INFERENCE_IN_PROCESS_PROVIDER);
    const idle = rows.find(
      (row) =>
        row.connectionId !== null && row.provider === INFERENCE_IN_PROCESS_PROVIDER && row.ownerTenantId === SYSTEM_TENANT_ID && row.attempts === 0,
    );
    if (!engine || !idle) return rows;
    return rows
      .filter((row) => row !== idle)
      .map((row) =>
        row === engine
          ? {
              ...engine,
              healthStatus: idle.healthStatus,
              healthCheckedAt: idle.healthCheckedAt,
              enabled: idle.enabled,
              resourceStatus: idle.resourceStatus,
            }
          : row,
      );
  }

  /**
   * Who owns a connection: its row while it exists; once it is gone, the one tenant whose own funding
   * the attempts ran on (its endpoint). A platform engine call with no connection has no owner.
   */
  private ownerOf(row: InferenceConnectionAggregateRow): string | null {
    if (row.ownerTenantId) return row.ownerTenantId;
    return row.tenantFunded ? row.soleTenantId : null;
  }

  private windowOf(tenantId: string | undefined, query: Window): InferenceActivityWindow {
    if (!query.from || !query.to) {
      throw new BadRequestException('A time window is required: pass `from` and `to`.');
    }
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw new BadRequestException('`from` and `to` must be ISO 8601 timestamps.');
    }
    if (from >= to) {
      throw new BadRequestException('`from` must be before `to`.');
    }
    if (to.getTime() - from.getTime() > INFERENCE_ACTIVITY_MAX_WINDOW_MS) {
      throw new BadRequestException('The time window is at most 7 days.');
    }
    return { from, to, ...(tenantId ? { tenantId } : {}) };
  }

  private filterOf(tenantId: string | undefined, query: Omit<InferenceRequestFilterQuery, 'tenantId'>): InferenceRequestFilter {
    const filter: InferenceRequestFilter = { ...this.windowOf(tenantId, query), ...agentFilterOf(query.agentSlug) };
    if (query.provider) filter.provider = query.provider;
    if (query.connectionId) filter.connectionId = query.connectionId;
    if (query.model) filter.model = query.model;
    if (query.service) filter.service = query.service;
    if (query.operation) filter.operation = query.operation;
    if (query.tier) filter.servingTier = query.tier;
    if (query.status) filter.status = query.status;
    return filter;
  }

  /** The cursor carries `(startedAt, "tenantId:requestId")`. A tenant id is a uuid, so the first colon splits. */
  private keysetOf(token: string | undefined): InferenceRequestKeyset | null {
    if (!token) return null;
    const cursor = decodeCursor(token);
    const startedAt = cursor ? new Date(cursor.k) : null;
    const split = cursor ? cursor.id.indexOf(':') : -1;
    if (!cursor || !startedAt || Number.isNaN(startedAt.getTime()) || split <= 0 || split === cursor.id.length - 1) {
      throw new BadRequestException('Invalid inference request cursor');
    }
    return { startedAt, tenantId: cursor.id.slice(0, split), requestId: cursor.id.slice(split + 1) };
  }

  /** The attempts cursor carries `(startedAt, id)`. */
  private attemptKeysetOf(token: string | undefined): InferenceAttemptKeyset | null {
    if (!token) return null;
    const cursor = decodeCursor(token);
    const startedAt = cursor ? new Date(cursor.k) : null;
    if (!cursor || !startedAt || Number.isNaN(startedAt.getTime()) || !cursor.id) {
      throw new BadRequestException('Invalid inference attempt cursor');
    }
    return { startedAt, id: cursor.id };
  }

  private async assertTenantExists(tenantId: string | undefined): Promise<void> {
    if (tenantId === undefined) return;
    if (!(await this.tenants.findByIdOrNull(tenantId))) throw new NotFoundException('Resource not found');
  }

  /** One read for every tenant on the response. A deleted tenant keeps its rows and loses its name. */
  private async tenantNames(ids: readonly string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const tenants = await this.tenants.findAll({ where: { id: { in: unique } }, page: 1, limit: unique.length } as never);
    return new Map(tenants.map((tenant) => [tenant.id, tenant.name]));
  }

  private toRequestResponse(
    row: Pick<InferenceRequestGroupRow, 'tenantId' | 'requestId'> & RequestSummary,
    names: Map<string, string>,
  ): InferenceRequestResponse {
    return {
      tenantId: row.tenantId,
      tenantName: names.get(row.tenantId) ?? null,
      requestId: row.requestId,
      startedAt: row.startedAt.toISOString(),
      service: row.service,
      operation: row.operation,
      status: row.status,
      servingTier: row.servingTier,
      servingTierIndex: row.servingTierIndex,
      attemptCount: row.attemptCount,
      totalLatencyMs: row.totalLatencyMs,
      provider: row.provider,
      connectionId: row.connectionId,
      model: row.model,
      agentSlug: row.agentSlug,
    };
  }

  /** Attempts grouped by chain position; the rows arrive in `(tier, attempt, startedAt)` order. */
  private tiersOf(rows: readonly InferenceAttemptDetailRow[]): InferenceRequestTierResponse[] {
    const tiers = new Map<number, InferenceAttemptDetailRow[]>();
    for (const row of rows) tiers.set(row.tier, [...(tiers.get(row.tier) ?? []), row]);

    return [...tiers.entries()]
      .sort(([a], [b]) => a - b)
      .map(([tier, attempts]) => ({
        tier,
        candidateKind: attempts[0].candidateKind,
        provider: attempts[0].provider,
        connectionId: attempts[0].connectionId,
        model: attempts[0].model,
        retries: countRequestAttempts(attempts) - 1,
        attempts: attempts.map((row): InferenceRequestAttemptResponse => this.toAttemptResponse(row)),
      }));
  }

  private toAttemptResponse(row: InferenceAttemptDetailRow): InferenceRequestAttemptResponse {
    return {
      id: row.id,
      attempt: row.attempt,
      startedAt: row.startedAt.toISOString(),
      status: row.status,
      errorClass: row.errorClass,
      httpStatus: row.httpStatus,
      queueMs: row.queueMs,
      ttftMs: row.ttftMs,
      totalMs: row.totalMs,
      locality: row.locality,
      pseudonymized: pseudonymizedOf(row.locality),
      deployment: row.deployment,
      fundingTier: row.fundingTier,
      endpointHost: row.endpointHost,
      traceId: row.traceId,
      agentSlug: row.agentSlug,
      compute: {
        cpuSeconds: row.cpuSeconds,
        cpuSource: row.cpuSource,
        gpuSeconds: row.gpuSeconds,
        gpuSource: row.gpuSource,
        memoryMb: row.memoryMb,
        memorySource: row.memorySource,
      },
    };
  }
}
