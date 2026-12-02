import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AiProviderConnectionEntity,
  AiProviderConnection,
  AiProviderConnectionEntityMapper,
  AiProviderConnectionRepository,
  CoreDatabaseService,
  ResourceStatusType,
} from '@arcaai/domains';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings/IAppSettingsService';
import { IRedisCacheService } from '../../baseServices/redis/redis-cache.service';
import type { ProviderService } from '../constants';
import type { TestProviderConnectionRequest, TestProviderConnectionResponse } from '../dto';
import { connectionAuthMode, sanitizeProviderExtras } from '../provider-extras';
import { ProviderConnectionProbe } from '../provider-connection-probe';
// The file, not the barrel: the inference-engine barrel re-exports modules that import this one.
import { InferenceEngineHealthRecorder } from '../../inference-engine/inference-engine-health.recorder';
import {
  HEALTH_ATTEMPT_STATUSES,
  HEALTH_FAILED_ATTEMPT_STATUSES,
  INFERENCE_HEALTH_DEFAULTS,
  INFERENCE_HEALTH_KEYS,
  PROVIDER_HEALTH_LOCK_KEY,
  type AiProviderHealthStatus,
} from './provider-health.constants';
import {
  ProbeTimeoutError,
  classifyProbeError,
  classifyProbeOutcome,
  resolveHealthStatus,
  type AttemptStats,
  type ProbeVerdict,
} from './provider-health-status';

export interface ProviderHealthConfig {
  enabled: boolean;
  intervalSeconds: number;
  probeTimeoutMs: number;
  concurrency: number;
  windowMinutes: number;
  degradedErrorRate: number;
  degradedMinAttempts: number;
  /** TASK-1188 P2-OD-3 — consecutive probe failures before an engine is DEGRADED. */
  engineDegradedAfterFailures: number;
}

export interface ProviderHealthSweepResult {
  probed: number;
  healthy: number;
  degraded: number;
  unreachable: number;
  notTested: number;
  writeFailures: number;
}

/** A run another replica (or process) was already making. Nothing was read, probed or written. */
export interface ProviderHealthSweepSkipped {
  skipped: 'locked';
}

export type ProviderHealthSweepOutcome = ProviderHealthSweepResult | ProviderHealthSweepSkipped;

/**
 * TASK-1166 AC-D7 — the scheduled health probe behind the Inference activity screen.
 *
 * ONE sweep:
 *   1. One unscoped read of every enabled, non-deleted connection that has a base URL, SYSTEM and
 *      tenant rows alike. A scheduler has no tenant in context, so this uses the base client, the
 *      same exception `AiInferenceAttemptRetentionService` documents for a cross-tenant maintenance job.
 *   2. ONE `groupBy` over `AiInferenceAttempt` for all of those connection ids (never one query per row).
 *   3. Each row is probed with `ProviderConnectionProbe.test(service, slug, row.tenantId, {})`, so the
 *      stored key and endpoint are used and a tenant row goes through the egress guard and the pinned
 *      request exactly as an admin's "Test connection" does. A tenant endpoint receives no platform header.
 *      Concurrency and the per-probe time limit are settings.
 *   4. The verdict is written through `AiProviderConnectionRepository.writeHealth(id, health, baseClient)`:
 *      the three health columns only. Neither the admin `_version` nor `updatedAt` moves (F-1): health is
 *      machine-written state, so bumping `_version` would make every sweep invalidate an admin's `If-Match`
 *      on an unrelated edit, and a health pass is not an edit.
 *
 * An admin's "Test connection" of a STORED row (`testConnection` below) records its verdict the same way,
 * through the same status rule and write, so the provider screens agree with the last test.
 *
 * ONE SWEEP AT A TIME across replicas and processes: a Redis `SET NX EX` lock per run (exemplar
 * `NotificationRetentionService.acquireLock`), released at the end. Its TTL is derived from the probe
 * settings (the interval plus one probe time limit), so a replica that dies mid-run frees the lock
 * about when the next tick would have wanted it. Like the exemplar it fails OPEN when Redis is absent
 * or unreachable: a duplicate sweep is an idempotent overwrite of the same three columns.
 *
 * Every figure comes from the settings registry (`inference.health.*`); nothing here is a threshold.
 */
@Injectable()
export class ProviderHealthService {
  private readonly logger = new Logger(ProviderHealthService.name);

  constructor(
    @Inject(IAppSettingsService) private readonly appSettings: IAppSettingsService,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    private readonly connectionRepository: AiProviderConnectionRepository,
    private readonly probe: ProviderConnectionProbe,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'eval' | 'del'>,
    // TASK-1188 P2-OD-3 — engine status rides this sweep (no job of its own). `@Optional()` and
    // TRAILING so every positional fixture keeps its arity; absent, the sweep is exactly as before.
    // The explicit `@Inject` is load-bearing: a `Pick<…>` type emits `Object` as its design type.
    @Optional() @Inject(InferenceEngineHealthRecorder) private readonly engineHealth?: Pick<InferenceEngineHealthRecorder, 'enginesFor' | 'record'>,
  ) {}

  getConfig(): ProviderHealthConfig {
    const read = <T>(key: keyof typeof INFERENCE_HEALTH_KEYS): T =>
      this.appSettings.getValueWithDefault<T>(INFERENCE_HEALTH_KEYS[key], INFERENCE_HEALTH_DEFAULTS[key] as unknown as T);
    return {
      enabled: read<boolean>('enabled'),
      intervalSeconds: read<number>('probeIntervalSeconds'),
      probeTimeoutMs: read<number>('probeTimeoutMs'),
      concurrency: Math.max(1, Math.floor(read<number>('concurrency'))),
      windowMinutes: read<number>('windowMinutes'),
      degradedErrorRate: read<number>('degradedErrorRate'),
      degradedMinAttempts: read<number>('degradedMinAttempts'),
      engineDegradedAfterFailures: Math.max(1, Math.floor(read<number>('engineDegradedAfterFailures'))),
    };
  }

  async runSweep(now: Date = new Date()): Promise<ProviderHealthSweepOutcome> {
    const config = this.getConfig();
    if (!(await this.acquireLock(config))) {
      this.logger.log({ message: 'Provider health sweep skipped: another run holds the lock' });
      return { skipped: 'locked' };
    }
    try {
      return await this.sweep(now, config);
    } finally {
      await this.releaseLock();
    }
  }

  private async sweep(now: Date, config: ProviderHealthConfig): Promise<ProviderHealthSweepResult> {
    const result: ProviderHealthSweepResult = { probed: 0, healthy: 0, degraded: 0, unreachable: 0, notTested: 0, writeFailures: 0 };

    const rows = await this.loadProbeableRows();
    if (rows.length === 0) return result;

    const [stats, engines] = await Promise.all([
      this.loadAttemptStats(
        rows.map((row) => row.id),
        new Date(now.getTime() - config.windowMinutes * 60_000),
      ),
      this.loadEngines(rows.map((row) => row.id)),
    ]);

    await this.runBounded(rows, config.concurrency, async (row) => {
      const verdict = await this.probeOne(row, config.probeTimeoutMs);
      // TASK-1188 P2-OD-3 — the engine that owns this connection takes the probe's reachability verdict.
      const engine = engines.get(row.id);
      if (engine && this.engineHealth) await this.engineHealth.record(engine, verdict, now, config.engineDegradedAfterFailures);
      const status = resolveHealthStatus(verdict.status, stats.get(row.id), config);
      result.probed += 1;
      if (status === 'HEALTHY') result.healthy += 1;
      else if (status === 'DEGRADED') result.degraded += 1;
      else if (status === 'UNREACHABLE') result.unreachable += 1;
      else result.notTested += 1;
      if (!(await this.persist(row, status, verdict, now))) result.writeFailures += 1;
    });

    this.logger.log({ message: 'Provider health sweep completed', ...result });
    return result;
  }

  /**
   * TASK-1166 (F-1) — `POST admin/providers/:service/:slug/test`. Runs the probe exactly as before and
   * returns its answer unchanged. When the probe tested the caller tenant's own STORED row (no typed key,
   * no endpoint or auth field that differs from the row), its verdict is saved as the sweep would save it:
   * same classification, same attempt error-rate rule, same health write. An ephemeral probe (an unsaved
   * connection, a typed key, an edited endpoint) is never persisted, and neither is a tenant test that fell
   * back to the platform row: only the row at `(service, slug, tenantId)` is written.
   *
   * A probe that throws is recorded like the sweep records it, then rethrown. A failed health write is
   * logged and never turns a working test into an error. No sweep lock: this is one row, one write.
   */
  async testConnection(
    service: ProviderService,
    slug: string,
    tenantId: string,
    body: TestProviderConnectionRequest,
    now: Date = new Date(),
  ): Promise<TestProviderConnectionResponse> {
    let outcome: TestProviderConnectionResponse;
    try {
      outcome = await this.probe.test(service, slug, tenantId, body);
    } catch (error) {
      await this.recordStoredProbe(service, slug, tenantId, body, classifyProbeError(error), now);
      throw error;
    }
    await this.recordStoredProbe(service, slug, tenantId, body, classifyProbeOutcome(outcome), now);
    return outcome;
  }

  private async recordStoredProbe(
    service: ProviderService,
    slug: string,
    tenantId: string,
    body: TestProviderConnectionRequest,
    verdict: ProbeVerdict,
    now: Date,
  ): Promise<void> {
    try {
      const row = await this.connectionRepository.findByTenantServiceSlug(service, slug, tenantId, this.databaseService.baseClient);
      if (!row || !probesStoredRow(row, body)) return;
      const config = this.getConfig();
      const stats = await this.loadAttemptStats([row.id], new Date(now.getTime() - config.windowMinutes * 60_000));
      await this.persist(row, resolveHealthStatus(verdict.status, stats.get(row.id), config), verdict, now);
    } catch (error) {
      // swallow-ok: the test answer is what the admin asked for; a missed health write is logged, not raised.
      this.logger.error({
        message: 'Provider health record after a test failed',
        service,
        slug,
        errorClass: error instanceof Error ? error.constructor.name : 'unknown',
      });
    }
  }

  private async acquireLock(config: ProviderHealthConfig): Promise<boolean> {
    if (!this.redis) return true;
    const ttlSeconds = Math.ceil(config.intervalSeconds + config.probeTimeoutMs / 1000);
    try {
      const reply = await this.redis.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        PROVIDER_HEALTH_LOCK_KEY,
        'held',
        ttlSeconds,
      );
      return reply === 'OK';
    } catch {
      // swallow-ok: an unreachable Redis does not stop the sweep; the write is an idempotent overwrite.
      return true;
    }
  }

  private async releaseLock(): Promise<void> {
    if (!this.redis) return;
    // swallow-ok: the lock carries a TTL; a failed release only delays the next run until it lapses.
    await this.redis.del(PROVIDER_HEALTH_LOCK_KEY).catch(() => undefined);
  }

  private async loadProbeableRows(): Promise<AiProviderConnectionEntity[]> {
    const models = await this.databaseService.baseClient.aiProviderConnection.findMany({
      where: { resourceStatus: ResourceStatusType.ENABLED, enabled: true, baseUrl: { not: null } },
    });
    const mapper = AiProviderConnectionEntityMapper.getInstance();
    return models.map((model) => mapper.toDomainEntity(model as AiProviderConnection)).filter((row) => (row.baseUrl ?? '').trim() !== '');
  }

  /** TASK-1188 — the engines owning the swept connections, from ONE query; none when no recorder is wired. */
  private async loadEngines(connectionIds: string[]): Promise<Map<string, Parameters<InferenceEngineHealthRecorder['record']>[0]>> {
    if (!this.engineHealth) return new Map();
    try {
      return await this.engineHealth.enginesFor(connectionIds);
    } catch (error) {
      // swallow-ok: engine status is a second reading of the same probe; the connection health sweep still runs.
      this.logger.error({
        message: 'Inference engine read for the health sweep failed',
        errorClass: error instanceof Error ? error.constructor.name : 'unknown',
      });
      return new Map();
    }
  }

  /** Attempts per connection over the window, from ONE grouped query. `cancelled` attempts say nothing about the provider. */
  private async loadAttemptStats(connectionIds: string[], since: Date): Promise<Map<string, AttemptStats>> {
    const groups = await this.databaseService.baseClient.aiInferenceAttempt.groupBy({
      by: ['connectionId', 'status'],
      where: { connectionId: { in: connectionIds }, startedAt: { gte: since }, status: { in: [...HEALTH_ATTEMPT_STATUSES] } },
      _count: { _all: true },
    });
    const stats = new Map<string, AttemptStats>();
    for (const group of groups) {
      if (!group.connectionId) continue;
      const entry = stats.get(group.connectionId) ?? { attempts: 0, failures: 0 };
      entry.attempts += group._count._all;
      if (HEALTH_FAILED_ATTEMPT_STATUSES.includes(group.status)) entry.failures += group._count._all;
      stats.set(group.connectionId, entry);
    }
    return stats;
  }

  private async probeOne(row: AiProviderConnectionEntity, timeoutMs: number): Promise<ProbeVerdict> {
    try {
      const outcome = await this.withTimeout(this.probe.test(row.service as ProviderService, row.slug, row.tenantId, {}), timeoutMs);
      return classifyProbeOutcome(outcome);
    } catch (error) {
      return classifyProbeError(error);
    }
  }

  private async persist(row: AiProviderConnectionEntity, status: AiProviderHealthStatus, verdict: ProbeVerdict, checkedAt: Date): Promise<boolean> {
    try {
      // `healthDetail` is always an object: a JSON column is never written as a bare null.
      await this.connectionRepository.writeHealth(
        row.id,
        { healthStatus: status, healthCheckedAt: checkedAt, healthDetail: { ...verdict.detail } },
        this.databaseService.baseClient,
      );
      return true;
    } catch (error) {
      // The id and the class only: an error message can carry a connection string.
      this.logger.error({
        message: 'Provider health write failed',
        connectionId: row.id,
        errorClass: error instanceof Error ? error.constructor.name : 'unknown',
      });
      return false;
    }
  }

  private withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProbeTimeoutError(timeoutMs)), timeoutMs);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  /** At most `limit` workers pull from one shared cursor. */
  private async runBounded<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++]!;
        await work(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  }
}

const cleanField = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text : null;
};

/**
 * Did this probe test the STORED row, or something the caller typed? A typed key, or any endpoint or
 * auth field that differs from the row, makes it ephemeral. Re-sending the stored values (the platform
 * card sends its drafted fields) is still a test of the stored row. The cleaning mirrors the probe's.
 */
function probesStoredRow(row: AiProviderConnectionEntity, body: TestProviderConnectionRequest): boolean {
  if (cleanField(body.apiKey) !== null) return false;
  const differs = (requested: unknown, stored: unknown) => cleanField(requested) !== null && cleanField(requested) !== cleanField(stored);
  if (differs(body.provider, row.provider)) return false;
  for (const field of ['baseUrl', 'region', 'apiVersion', 'deploymentName'] as const) {
    if (differs(body[field], row[field])) return false;
  }
  if (body.authMode !== undefined && body.authMode !== connectionAuthMode(row.extraJson)) return false;
  const storedProject = sanitizeProviderExtras(row.extraJson).project;
  if (differs(body.project, storedProject)) return false;
  return true;
}
