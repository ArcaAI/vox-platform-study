import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AiProviderConnectionEntity,
  AiProviderConnection,
  AiProviderConnectionEntityMapper,
  AiProviderConnectionRepository,
  CoreDatabaseService,
  ResourceStatusType,
} from '@arcaai/domains';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings/IAppSettingsService';
import type { ProviderService } from '../constants';
import { ProviderConnectionProbe } from '../provider-connection-probe';
import {
  HEALTH_ATTEMPT_STATUSES,
  HEALTH_FAILED_ATTEMPT_STATUSES,
  INFERENCE_HEALTH_DEFAULTS,
  INFERENCE_HEALTH_KEYS,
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
}

export interface ProviderHealthSweepResult {
  probed: number;
  healthy: number;
  degraded: number;
  unreachable: number;
  notTested: number;
  writeFailures: number;
}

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
 *   4. The verdict is written through `AiProviderConnectionRepository.update(id, entity, baseClient)`:
 *      the non-versioned write, a tracked change of the three health fields only. The admin `_version` is
 *      deliberately NOT bumped, because health is machine-written state and bumping it would make every
 *      sweep invalidate an admin's `If-Match` on an unrelated edit.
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
    };
  }

  async runSweep(now: Date = new Date()): Promise<ProviderHealthSweepResult> {
    const config = this.getConfig();
    const result: ProviderHealthSweepResult = { probed: 0, healthy: 0, degraded: 0, unreachable: 0, notTested: 0, writeFailures: 0 };

    const rows = await this.loadProbeableRows();
    if (rows.length === 0) return result;

    const stats = await this.loadAttemptStats(
      rows.map((row) => row.id),
      new Date(now.getTime() - config.windowMinutes * 60_000),
    );

    await this.runBounded(rows, config.concurrency, async (row) => {
      const verdict = await this.probeOne(row, config.probeTimeoutMs);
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

  private async loadProbeableRows(): Promise<AiProviderConnectionEntity[]> {
    const models = await this.databaseService.baseClient.aiProviderConnection.findMany({
      where: { resourceStatus: ResourceStatusType.ENABLED, enabled: true, baseUrl: { not: null } },
    });
    const mapper = AiProviderConnectionEntityMapper.getInstance();
    return models.map((model) => mapper.toDomainEntity(model as AiProviderConnection)).filter((row) => (row.baseUrl ?? '').trim() !== '');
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
      row.healthStatus = status;
      row.healthCheckedAt = checkedAt;
      // Always an object: a Prisma JSON column cannot be set to a bare null.
      row.healthDetail = { ...verdict.detail };
      await this.connectionRepository.update(row.id, row, this.databaseService.baseClient);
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
