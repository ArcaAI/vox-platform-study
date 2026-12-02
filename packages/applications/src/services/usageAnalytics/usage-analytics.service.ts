import { ForbiddenException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import Decimal from 'decimal.js';
import { ArgumentInvalidException, DataNotFoundException } from '@arcaai/exceptions';
import {
  AiCapability,
  AiUsageRollupDailyRepository,
  AiUsageRollupHourlyRepository,
  AiUsageUnit,
  ByoActivityRow,
  CoreDatabaseService,
  InferenceProviderLatencyRow,
  InferenceQualityReadRepository,
  PlanEntitlementRepository,
  TenantEntitlementRepository,
  TenantRepository,
  UsageAnalyticsAggregateRepository,
} from '@arcaai/domains';

import { isSuperAdmin } from '../../common';
import { decodeCursor, encodeCursor } from '../../common/cursorPagination';
import { IActiveUserContext } from '../../interfaces';
import { resolveBillingAllowances } from '../billing/allowances';
import { parseBillingPeriod } from '../billing/billing-period';
import { CapabilityBurndownLine, TopTenantUsage, UsageSummaryLine, UsageSummaryResponse, UsageSummaryTriggerLine } from './dto';
import { BudgetBurndownResponse, CostPerEncounterResponse, TopTenantsResponse, UsageTimeseriesResponse } from './dto';
import { UsageStorageSnapshotSummary } from './dto';
import { ByoActivityItemResponse, ByoActivityPageResponse, ProviderLatencyResponse, ProviderLatencyRowResponse } from './dto';
import { STORAGE_CLASSES, type StorageClass, USAGE_TRIGGERS } from '../usageLedger/usage-attributes';
import { MeasurableRollup, QUANTITY_DECIMAL_PLACES, summariseByOperation, summariseMeasures } from './usage-measures';
import { ByoActivityQuery, IUsageAnalyticsService, ProviderLatencyQuery, TopTenantsQuery, UsageTimeseriesQuery } from './IUsageAnalyticsService';
import { projectCapabilityBurndown } from './budget-burndown';
import { computeCostDistribution } from './percentile';
import { resolveQualityWindow, validateTimeseriesRange } from './range-bounds';

/** TASK-1188 G3/H6 page sizes. */
const LATENCY_DEFAULT_LIMIT = 50;
const BYO_ACTIVITY_DEFAULT_LIMIT = 25;
const QUALITY_MAX_LIMIT = 100;
const LATENCY_MAX_OFFSET = 10_000;

const clampInt = (value: number | undefined, fallback: number, min: number, max: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(min, Math.trunc(value)));
const roundOrNull = (value: number | null): number | null => (value === null ? null : Math.round(value));

/**
 * Read-only usage-analytics surface over the ledger rollups.
 *
 * DATA SOURCES — same posture as the invoice engine (D13): reads
 * ROLLUPS, never raw ledger events, for anything that scans a full period.
 * The two exceptions are bounded SQL AGGREGATES (`UsageAnalyticsAggregateRepository`,
 * same rationale as `BillingUsageAggregateRepository`) for the two shapes the
 * rollup dimension tuple cannot express: cost-per-CONSULTATION and
 * cross-TENANT top-N.
 *
 * G16 (CLOSED): `PlatformMetricsService.getConsumptionRollup` now
 * derives `transcriptionMinutes` from the STT `AUDIO_SECOND` rollups
 * (`AiUsageRollupDailyRepository.sumQuantityForCapabilityUnits`), so that field
 * agrees with this module's `getUsageSummary` instead of summing raw
 * `AudioRecording` durations. `summaries24h` deliberately stays on
 * `SummaryMetaRepository`: a summary COUNT has no ledger equivalent (the ledger
 * meters tokens per request, not summary cardinality), so the rollups cannot
 * answer it better. Storage/consultation fields keep their authoritative sources.
 */
@Injectable()
export class UsageAnalyticsService implements IUsageAnalyticsService {
  constructor(
    private readonly rollupDailyRepository: AiUsageRollupDailyRepository,
    private readonly rollupHourlyRepository: AiUsageRollupHourlyRepository,
    private readonly aggregateRepository: UsageAnalyticsAggregateRepository,
    private readonly tenantRepository: TenantRepository,
    private readonly planEntitlementRepository: PlanEntitlementRepository,
    private readonly tenantEntitlementRepository: TenantEntitlementRepository,
    private readonly cls: ClsService<IActiveUserContext>,
    // TASK-959. Two reads the ROLLUP grain structurally cannot answer, both
    // bounded and both carrying an explicit `tenantId` predicate:
    //   - the storage snapshot's per-CLASS split, which lives on
    //     `attributesJson.storageClass` and is therefore absent from the rollup
    //     dimension tuple (media and claim-check are BOTH provider `minio`);
    //   - Σ worker CPU for ONE run, keyed on `requestId`, which is likewise not
    //     a rollup dimension.
    // Same escape hatch, and the same justification, as
    // `MeteringService.countGuardrailCalls` — the base client is used because
    // this read must not depend on a CLS tenant, and the tenant is passed
    // explicitly instead.
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    // TASK-1188 G3 / H6 — the two bounded attempt-plane reads. Optional + trailing so positional
    // fixtures keep their arity; the module always provides it.
    @Optional() private readonly inferenceQuality?: InferenceQualityReadRepository,
  ) {}

  // ═════════════════════════════════════════════════════════════════════════
  // getUsageSummary
  // ═════════════════════════════════════════════════════════════════════════

  async getUsageSummary(tenantId: string, period: string): Promise<UsageSummaryResponse> {
    const billingPeriod = parseBillingPeriod(period);
    const rollups = await this.rollupDailyRepository.findByPeriod(tenantId, billingPeriod.start, billingPeriod.end);

    const byKey = new Map<string, UsageSummaryLine>();
    for (const rollup of rollups) {
      const key = `${rollup.capability}::${rollup.provider}::${rollup.model}::${rollup.unit}`;
      const existing = byKey.get(key);
      const quantity = new Decimal(existing?.quantity ?? '0').plus(new Decimal(String(rollup.quantitySum)));
      const cost = (existing ? BigInt(existing.costMicros) : 0n) + rollup.costMicrosSum;
      byKey.set(key, {
        capability: rollup.capability,
        provider: rollup.provider,
        model: rollup.model,
        unit: rollup.unit,
        quantity: quantity.toFixed(6),
        costMicros: cost.toString(),
      });
    }

    const lines = [...byKey.values()].sort(
      (a, b) =>
        a.capability.localeCompare(b.capability) ||
        a.provider.localeCompare(b.provider) ||
        a.model.localeCompare(b.model) ||
        a.unit.localeCompare(b.unit),
    );
    const totalCostMicros = lines.reduce((sum, line) => sum + BigInt(line.costMicros), 0n);

    const [byokRows, storage, byTrigger] = await Promise.all([
      this.aggregateRepository.sumByokNotionalByCapability(tenantId, billingPeriod.start, billingPeriod.end),
      this.readLatestStorageSnapshot(tenantId, billingPeriod.start, billingPeriod.end),
      this.readUsageByTrigger(tenantId, billingPeriod.start, billingPeriod.end),
    ]);
    const byokNotionalCostMicrosByCapability = Object.fromEntries(byokRows.map((row) => [row.capability, row.costMicros.toString()]));

    const response = new UsageSummaryResponse();
    response.period = period;
    response.periodStart = billingPeriod.start.toISOString();
    response.periodEnd = billingPeriod.end.toISOString();
    response.lines = lines;
    response.totalCostMicros = totalCostMicros.toString();
    response.byokNotionalCostMicrosByCapability = byokNotionalCostMicrosByCapability;
    // TASK-959 — derived from the SAME rollups already read above.
    const measures = summariseMeasures(rollups);
    response.computeSeconds = measures.computeSeconds;
    response.workflowCpuSeconds = measures.workflowCpuSeconds;
    response.thirdPartyBytes = measures.thirdPartyBytes;
    response.storage = storage;
    // TASK-957 F-8 — the SAME rollups, regrouped. `operation` is a rollup
    // dimension, so this costs no extra read; `byTrigger` is not, which is why
    // it was resolved above instead.
    response.byOperation = summariseByOperation(rollups);
    response.byTrigger = byTrigger;
    return response;
  }

  /**
   * Usage per TRIGGER over the period, from the RAW ledger (TASK-957 F-8).
   *
   * `trigger` lives on `attributesJson` and is deliberately not a rollup
   * dimension — adding one would multiply every rollup row by five for a facet
   * nothing prices on. So this is the same structural exception as
   * `readLatestStorageSnapshot` above and `MeteringService.countGuardrailCalls`:
   * a bounded aggregate on the base client, with the tenant passed explicitly
   * rather than taken from CLS.
   *
   * ONE AGGREGATE PER TRIGGER, and that is what makes "bounded" a fact rather
   * than a hope: `USAGE_TRIGGERS` is a CLOSED vocabulary, so the query count is
   * a constant and each one returns at most one row per unit. Postgres does the
   * summing; nothing streams a month of ledger rows into this process.
   *
   * A trigger that produced nothing is OMITTED rather than zeroed — a zero row
   * asserts "this activity ran and consumed nothing", which is a different
   * claim from "this activity did not run".
   */
  private async readUsageByTrigger(tenantId: string, from: Date, to: Date): Promise<UsageSummaryTriggerLine[]> {
    const lines = await Promise.all(
      USAGE_TRIGGERS.map(async (trigger) => {
        const groups = await this.databaseService.baseClient.aiUsageEvent.groupBy({
          by: ['unit'],
          where: {
            tenantId,
            occurredAt: { gte: from, lt: to },
            attributesJson: { path: ['trigger'], equals: trigger },
          },
          _sum: { quantity: true },
        });

        const quantityByUnit: Record<string, string> = {};
        for (const group of groups) {
          const sum = group._sum?.quantity;
          if (sum === null || sum === undefined) continue;
          quantityByUnit[group.unit] = new Decimal(String(sum)).toFixed(QUANTITY_DECIMAL_PLACES);
        }

        const line = new UsageSummaryTriggerLine();
        line.trigger = trigger;
        line.quantityByUnit = quantityByUnit;
        return line;
      }),
    );

    // Sorted by NAME, not by the vocabulary's own declaration order: `lines` and
    // `byOperation` on this same response are lexicographic, and one array that
    // orders itself differently is a trap for anyone diffing two periods.
    return lines.filter((line) => Object.keys(line.quantityByUnit).length > 0).sort((a, b) => a.trigger.localeCompare(b.trigger));
  }

  /**
   * The latest nightly storage snapshot WITHIN the period, split by class.
   *
   * Two bounded reads rather than one: find the most recent snapshot instant,
   * then read that instant's rows. Every class of one snapshot shares an
   * `occurredAt` (the measured day's last millisecond) by construction, so the
   * second read returns at most three rows — while a single `orderBy … take: 3`
   * could straddle two days whenever a class was skipped for holding nothing.
   *
   * Reads the RAW ledger, not the rollup, because the class lives on
   * `attributesJson.storageClass`, which the rollup dimension tuple does not
   * carry — and `provider` cannot substitute for it: media and claim-check are
   * both `minio`. This is the same exception, for the same structural reason, as
   * `MeteringService.countGuardrailCalls`.
   */
  private async readLatestStorageSnapshot(tenantId: string, from: Date, to: Date): Promise<UsageStorageSnapshotSummary | null> {
    const scope = {
      tenantId,
      capability: AiCapability.STORAGE,
      unit: AiUsageUnit.STORAGE_GB_DAY,
    };
    const latest = await this.databaseService.baseClient.aiUsageEvent.findFirst({
      where: { ...scope, occurredAt: { gte: from, lt: to } },
      orderBy: { occurredAt: 'desc' },
      select: { occurredAt: true },
    });
    if (!latest) return null;

    const rows = await this.databaseService.baseClient.aiUsageEvent.findMany({
      where: { ...scope, occurredAt: latest.occurredAt },
      select: { quantity: true, attributesJson: true },
    });

    const byClass = new Map<StorageClass, Decimal>(STORAGE_CLASSES.map((storageClass) => [storageClass, new Decimal(0)]));
    for (const row of rows) {
      const storageClass = (row.attributesJson as { storageClass?: StorageClass } | null)?.storageClass;
      if (!storageClass || !byClass.has(storageClass)) continue;
      byClass.set(storageClass, byClass.get(storageClass)!.plus(new Decimal(String(row.quantity))));
    }

    const media = byClass.get('media')!;
    const text = byClass.get('text')!;
    const claimCheck = byClass.get('claim-check')!;

    const summary = new UsageStorageSnapshotSummary();
    summary.mediaGb = media.toFixed(QUANTITY_DECIMAL_PLACES);
    summary.textGb = text.toFixed(QUANTITY_DECIMAL_PLACES);
    summary.claimCheckGb = claimCheck.toFixed(QUANTITY_DECIMAL_PLACES);
    summary.totalGb = media.plus(text).plus(claimCheck).toFixed(QUANTITY_DECIMAL_PLACES);
    summary.asOf = latest.occurredAt.toISOString();
    return summary;
  }

  /**
   * Σ `CPU_SECOND` under capability `WORKFLOW` for ONE run, keyed by its SESSION
   * id (TASK-959 §3.4, corrected under TASK-957).
   *
   * ============================================================================
   * WHY `sessionId` AND NOT `requestId`
   * ============================================================================
   * `requestId` on a WORKFLOW row is Temporal's EXECUTION-ATTEMPT id — the
   * `workflow_run_id` the worker's metering interceptor reads off
   * `activity.info()`, the same value `_TrajectoryBatch.record` puts in a
   * trajectory step's `runId`. That is deliberate and stays: the trajectory
   * table's dedupe tuple is `(tenantId, sessionId, runId, seq)` with the
   * execution id in it, and the LLM `workflow.step` rows of the same run key
   * identically, so one run's inference and its orchestration agree.
   *
   * The DOMAIN run id is a different value, and filtering on it matched nothing:
   * a real run whose ledger held four CPU_SECOND rows answered `cpuSeconds:
   * null`. `WorkflowRun` already joins its own steps by `sessionId` — the
   * derived `"workflow-interpreter-" + runId` (`workflow-run.prisma:10-20`) —
   * so summing by that key reuses the join the run plane already trusts rather
   * than inventing a second one. It also survives a continue-as-new, where one
   * run legitimately spans more than one execution id and a `requestId` sum
   * would silently report only the last leg.
   *
   * Not a rollup read — neither key is a rollup dimension, and a per-run figure
   * is exactly what a rollup discards.
   *
   * `null`, never 0, when there are no rows: a run that predates the interceptor
   * and a run that burned no measurable CPU are different facts, and only the
   * first is a reason to stop looking for the number.
   */
  async getWorkflowRunCpuSeconds(tenantId: string, sessionId: string): Promise<number | null> {
    const result = await this.databaseService.baseClient.aiUsageEvent.aggregate({
      _sum: { quantity: true },
      where: { tenantId, capability: AiCapability.WORKFLOW, unit: AiUsageUnit.CPU_SECOND, sessionId },
    });
    const sum = result._sum?.quantity ?? null;
    if (sum === null || sum === undefined) return null;
    return typeof sum === 'object' && typeof (sum as { toNumber?: unknown }).toNumber === 'function'
      ? (sum as { toNumber: () => number }).toNumber()
      : Number(sum);
  }

  // ═════════════════════════════════════════════════════════════════════════
  // getUsageTimeseries
  // ═════════════════════════════════════════════════════════════════════════

  async getUsageTimeseries(tenantId: string, query: UsageTimeseriesQuery): Promise<UsageTimeseriesResponse> {
    validateTimeseriesRange(query.granularity, query.from, query.to);

    const buckets =
      query.granularity === 'day'
        ? await this.rollupDailyRepository.findByPeriod(tenantId, query.from, query.to)
        : await this.rollupHourlyRepository.findByPeriod(tenantId, query.from, query.to);

    // Every bucket in range gets a point, keyed by its start; the SELECTED
    // (capability, unit) series is filtered per bucket while the TASK-959
    // companion figures are reduced from the bucket's full row set. A bucket
    // that carries only companion rows therefore still appears — with a zeroed
    // selected series — which is the honest answer: the platform spent compute
    // in that hour even though the series being charted did not move.
    const byBucket = new Map<number, { quantity: Decimal; costMicros: bigint; all: MeasurableRollup[] }>();
    for (const bucket of buckets) {
      const key = bucket.bucketStart.getTime();
      const existing = byBucket.get(key) ?? { quantity: new Decimal(0), costMicros: 0n, all: [] };
      const selected = bucket.capability === query.capability && bucket.unit === query.unit;
      byBucket.set(key, {
        quantity: selected ? existing.quantity.plus(new Decimal(String(bucket.quantitySum))) : existing.quantity,
        costMicros: selected ? existing.costMicros + bucket.costMicrosSum : existing.costMicros,
        all: [...existing.all, bucket],
      });
    }

    const points = [...byBucket.entries()]
      .sort(([a], [b]) => a - b)
      .map(([bucketStartMs, sums]) => {
        const measures = summariseMeasures(sums.all);
        return {
          bucketStart: new Date(bucketStartMs).toISOString(),
          quantity: sums.quantity.toFixed(QUANTITY_DECIMAL_PLACES),
          costMicros: sums.costMicros.toString(),
          computeSeconds: measures.computeSeconds,
          workflowCpuSeconds: measures.workflowCpuSeconds,
          thirdPartyBytes: measures.thirdPartyBytes,
          storageGb: measures.storageGb,
        };
      });

    const response = new UsageTimeseriesResponse();
    response.capability = query.capability;
    response.unit = query.unit;
    response.granularity = query.granularity;
    response.from = query.from.toISOString();
    response.to = query.to.toISOString();
    response.points = points;
    return response;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // getCostPerEncounter
  // ═════════════════════════════════════════════════════════════════════════

  async getCostPerEncounter(tenantId: string, period: string): Promise<CostPerEncounterResponse> {
    const billingPeriod = parseBillingPeriod(period);
    const rows = await this.aggregateRepository.sumCostPerConsultation(tenantId, billingPeriod.start, billingPeriod.end);
    const distribution = computeCostDistribution(rows.map((row) => row.costMicros));

    const response = new CostPerEncounterResponse();
    response.period = period;
    response.periodStart = billingPeriod.start.toISOString();
    response.periodEnd = billingPeriod.end.toISOString();
    response.count = distribution.count;
    response.p50Micros = distribution.p50Micros;
    response.p90Micros = distribution.p90Micros;
    response.p99Micros = distribution.p99Micros;
    response.meanMicros = distribution.meanMicros;
    response.totalMicros = distribution.totalMicros;
    return response;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // getTopTenants (SUPER_ADMIN-only cross-tenant)
  // ═════════════════════════════════════════════════════════════════════════

  // AUTH-NOTE: getTopTenants is SUPER_ADMIN-ONLY, enforced imperatively
  // (`isSuperAdmin`) because it deliberately bypasses tenant scope — the
  // permission decorator on the controller route cannot express "and also
  // read every other tenant's rows" (rule 05). Deliberate 403 privilege
  // boundary; every other method on this service stays 404-over-403.
  async getTopTenants(period: string, query: TopTenantsQuery): Promise<TopTenantsResponse> {
    if (!isSuperAdmin(this.cls.get('user'))) {
      throw new ForbiddenException('Cross-tenant usage rankings are restricted to super administrators.');
    }
    const billingPeriod = parseBillingPeriod(period);
    const rows = await this.aggregateRepository.topTenantsByCost(billingPeriod.start, billingPeriod.end, query.limit, query.capability);

    const response = new TopTenantsResponse();
    response.period = period;
    response.periodStart = billingPeriod.start.toISOString();
    response.periodEnd = billingPeriod.end.toISOString();
    response.metric = 'cost';
    response.tenants = rows.map((row): TopTenantUsage => ({ tenantId: row.tenantId, costMicros: row.costMicros.toString() }));
    return response;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // TASK-1188 G3 — latency and errors per provider (P3-OD-6: from the attempt record)
  // ═════════════════════════════════════════════════════════════════════════

  async getProviderLatency(tenantId: string | undefined, query: ProviderLatencyQuery): Promise<ProviderLatencyResponse> {
    // Row-independent privilege gate, so it runs first: the cross-tenant table reads every tenant.
    if (tenantId === undefined && !isSuperAdmin(this.cls.get('user'))) {
      throw new ForbiddenException('The cross-tenant latency table is restricted to super administrators.');
    }
    const window = resolveQualityWindow(query.from, query.to);
    const limit = clampInt(query.limit, LATENCY_DEFAULT_LIMIT, 1, QUALITY_MAX_LIMIT);
    const offset = clampInt(query.offset, 0, 0, LATENCY_MAX_OFFSET);
    const rows = await this.quality().latencyByProvider({ ...(tenantId ? { tenantId } : {}), ...window }, { limit, offset });

    const response = new ProviderLatencyResponse();
    response.from = window.from.toISOString();
    response.to = window.to.toISOString();
    response.rows = rows.slice(0, limit).map((row) => toLatencyRow(row));
    response.limit = limit;
    response.offset = offset;
    response.hasMore = rows.length > limit;
    return response;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // TASK-1188 H6 — BYO activity with its guardrail verdicts
  // ═════════════════════════════════════════════════════════════════════════

  async listByoActivity(tenantId: string, query: ByoActivityQuery): Promise<ByoActivityPageResponse> {
    const window = resolveQualityWindow(query.from, query.to);
    const limit = clampInt(query.limit, BYO_ACTIVITY_DEFAULT_LIMIT, 1, QUALITY_MAX_LIMIT);
    let cursor: { startedAt: Date; id: string } | null = null;
    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      const startedAt = decoded ? new Date(decoded.k) : null;
      if (!decoded || !startedAt || Number.isNaN(startedAt.getTime())) throw new ArgumentInvalidException('Invalid BYO activity cursor.');
      cursor = { startedAt, id: decoded.id };
    }
    const rows = await this.quality().listByoActivity({ tenantId, ...window }, { limit, cursor });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const hasMore = rows.length > limit;

    const response = new ByoActivityPageResponse();
    response.from = window.from.toISOString();
    response.to = window.to.toISOString();
    response.data = page.map((row) => toByoActivityItem(row));
    response.hasMore = hasMore;
    response.nextCursor = hasMore && last ? encodeCursor({ k: last.startedAt.toISOString(), id: last.id }) : null;
    response.limit = limit;
    return response;
  }

  private quality(): InferenceQualityReadRepository {
    if (!this.inferenceQuality) throw new ServiceUnavailableException('The inference attempt read is not wired.');
    return this.inferenceQuality;
  }

  // ═════════════════════════════════════════════════════════════════════════
  // getBudgetBurndown
  // ═════════════════════════════════════════════════════════════════════════

  async getBudgetBurndown(tenantId: string, period: string): Promise<BudgetBurndownResponse> {
    const billingPeriod = parseBillingPeriod(period);
    const now = new Date();
    const usageUntil = new Date(Math.min(now.getTime(), billingPeriod.end.getTime()));

    let plan;
    try {
      const tenant = await this.tenantRepository.findById(tenantId);
      plan = tenant.plan ?? null;
    } catch (err) {
      if (err instanceof DataNotFoundException) throw new NotFoundException(`Tenant ${tenantId} not found`);
      throw err;
    }

    const planRow = plan ? await this.planEntitlementRepository.findByPlan(plan) : null;
    const override = await this.tenantEntitlementRepository.findByTenant(tenantId);
    const resolved = resolveBillingAllowances(plan, planRow, override);

    const rollups =
      usageUntil.getTime() > billingPeriod.start.getTime()
        ? await this.rollupDailyRepository.findByPeriod(tenantId, billingPeriod.start, usageUntil)
        : [];

    const usedByCapability = new Map<AiCapability, Decimal>();
    for (const capability of Object.values(AiCapability)) usedByCapability.set(capability, new Decimal(0));
    for (const rollup of rollups) {
      usedByCapability.set(
        rollup.capability,
        (usedByCapability.get(rollup.capability) ?? new Decimal(0)).plus(new Decimal(String(rollup.quantitySum))),
      );
    }

    const totalPeriodMs = billingPeriod.end.getTime() - billingPeriod.start.getTime();
    const elapsedMs = Math.max(0, usageUntil.getTime() - billingPeriod.start.getTime());
    const fractionElapsed = totalPeriodMs > 0 ? elapsedMs / totalPeriodMs : 0;

    const capabilities: CapabilityBurndownLine[] = Object.values(AiCapability).map((capability) =>
      projectCapabilityBurndown(capability, usedByCapability.get(capability) ?? new Decimal(0), resolved.allowances[capability], fractionElapsed),
    );

    const response = new BudgetBurndownResponse();
    response.period = period;
    response.periodStart = billingPeriod.start.toISOString();
    response.periodEnd = billingPeriod.end.toISOString();
    response.fractionElapsed = Math.max(fractionElapsed, 1e-9);
    response.computedAt = now.toISOString();
    response.capabilities = capabilities;
    return response;
  }
}

/** TASK-1188 G3 — one latency row; error rate one decimal, latencies whole ms. */
function toLatencyRow(row: InferenceProviderLatencyRow): ProviderLatencyRowResponse {
  const response = new ProviderLatencyRowResponse();
  response.tenantId = row.tenantId;
  response.provider = row.provider;
  response.attempts = row.attempts;
  response.errors = row.errors;
  response.errorRatePct = row.attempts > 0 ? Math.round((row.errors / row.attempts) * 1000) / 10 : null;
  response.p50LatencyMs = roundOrNull(row.p50TotalMs);
  response.p95LatencyMs = roundOrNull(row.p95TotalMs);
  response.p50TtftMs = roundOrNull(row.p50TtftMs);
  response.p95TtftMs = roundOrNull(row.p95TtftMs);
  return response;
}

/** TASK-1188 H6 — one BYO attempt; the request's latest decision per direction, every evaluation id. */
function toByoActivityItem(row: ByoActivityRow): ByoActivityItemResponse {
  const latest = (direction: string): string | null => {
    const decisions = row.verdicts.filter((verdict) => verdict.direction === direction);
    return decisions.length > 0 ? decisions[decisions.length - 1]!.decision : null;
  };
  const response = new ByoActivityItemResponse();
  response.id = row.id;
  response.requestId = row.requestId;
  response.startedAt = row.startedAt.toISOString();
  response.service = row.service;
  response.operation = row.operation;
  response.provider = row.provider;
  response.connectionId = row.connectionId;
  response.model = row.model;
  response.agentSlug = row.agentSlug;
  response.deployment = row.deployment;
  response.locality = row.locality;
  response.status = row.status;
  response.errorClass = row.errorClass;
  response.totalMs = row.totalMs;
  response.ttftMs = row.ttftMs;
  response.inputTokens = row.inputTokens;
  response.outputTokens = row.outputTokens;
  response.requestBytes = row.requestBytes;
  response.responseBytes = row.responseBytes;
  response.cpuSeconds = row.cpuSeconds;
  response.inboundDecision = latest('INBOUND');
  response.outboundDecision = latest('OUTBOUND');
  response.evaluationIds = row.verdicts.map((verdict) => verdict.id);
  return response;
}
