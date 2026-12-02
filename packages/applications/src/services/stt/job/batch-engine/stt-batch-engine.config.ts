/**
 * TASK-1184 W5 — the governed values the batch engine reads, and the cross-tenant status read.
 *
 * Every value is read per call, so a platform admin's write takes effect on the next dispatch or
 * release pass with no restart. A stored value that is not usable falls to the code default.
 */
import type { TranscriptionJobRepository } from '@arcaai/domains';
import type { ClsService } from 'nestjs-cls';
import type { IAppSettingsService } from '../../../baseServices/_meta/appSettings/IAppSettingsService';
import {
  STT_BATCH_DEFAULTS,
  STT_BATCH_ENGINE_KEY,
  STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY,
  STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY,
  STT_BATCH_TEMPORAL_POOL_KEY,
} from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import type { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import type { BatchJobStatusReader, SttBatchEngine, SttBatchEngineConfig } from './stt-batch-admission.service';

const POOL_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function buildSttBatchEngineConfig(
  appSettings: Pick<IAppSettingsService, 'getValueWithDefault'>,
  tenantSettings: Pick<TenantSettingsService, 'resolve'> | undefined,
): SttBatchEngineConfig {
  return {
    engine(): SttBatchEngine {
      const value = appSettings.getValueWithDefault<unknown>(STT_BATCH_ENGINE_KEY, STT_BATCH_DEFAULTS[STT_BATCH_ENGINE_KEY]);
      return value === 'temporal' ? 'temporal' : 'dramatiq';
    },
    pool(): string {
      const value = appSettings.getValueWithDefault<unknown>(STT_BATCH_TEMPORAL_POOL_KEY, STT_BATCH_DEFAULTS[STT_BATCH_TEMPORAL_POOL_KEY]);
      return typeof value === 'string' && POOL_PATTERN.test(value) ? value : STT_BATCH_DEFAULTS[STT_BATCH_TEMPORAL_POOL_KEY];
    },
    /** Tenant row → SYSTEM row → code default (rule 2). */
    perTenantMaxInFlight(tenantId: string): number {
      const fallback = STT_BATCH_DEFAULTS[STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY];
      const value = tenantSettings
        ? tenantSettings.resolve<unknown>(STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY, tenantId).value
        : appSettings.getValueWithDefault<unknown>(STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY, fallback);
      return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback;
    },
    releaseIntervalMs(): number {
      const fallback = STT_BATCH_DEFAULTS[STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY];
      const value = appSettings.getValueWithDefault<unknown>(STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY, fallback);
      return (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback) * 1_000;
    },
  };
}

/**
 * Row statuses by id, in ONE query, across tenants.
 *
 * A release pass reconciles every tenant's in-flight set, so it must see every tenant's rows. When
 * it runs inside a request (right after a dispatch), CLS carries that request's tenant and the
 * tenant-scope extension would hide every other tenant's jobs, which would read as "gone" and
 * free their slots. So the read runs OUTSIDE the request context (`cls.exit`): the same
 * no-context pass-through the stranded-job reaper's cron relies on.
 */
export class RepositoryBatchJobStatusReader implements BatchJobStatusReader {
  constructor(
    private readonly jobs: Pick<TranscriptionJobRepository, 'findAll'>,
    private readonly cls?: Pick<ClsService, 'isActive' | 'exit'>,
  ) {}

  async statuses(jobIds: string[]): Promise<Map<string, string>> {
    if (jobIds.length === 0) return new Map();
    const read = () => this.jobs.findAll({ where: { id: { in: jobIds } } } as never);
    const rows = this.cls?.isActive() ? await this.cls.exit(read) : await read();
    return new Map(rows.map((job) => [job.id, String(job.status)]));
  }
}
