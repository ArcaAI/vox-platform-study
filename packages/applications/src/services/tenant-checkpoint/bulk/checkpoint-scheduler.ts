/**
 * TASK-1162: starts the scheduled all-tenants run, and keeps queued runs moving. Lives in the
 * checkpoint worker. The last SCHEDULED row is the schedule's memory, so a restart cannot make a
 * run start twice or be skipped.
 */
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { JobQueue, TenantCheckpointRepository, TenantCheckpointStatus } from '@arcaai/domains';

import { createWorkerSession } from '../../../common/worker-session';
import { IActiveUserContext } from '../../../interfaces';
import { IRedisCacheService } from '../../baseServices/redis/redis-cache.service';
import {
  TENANT_CHECKPOINT_SCHEDULE_ENABLED_KEY,
  TENANT_CHECKPOINT_SCHEDULE_HOUR_UTC_KEY,
  TENANT_CHECKPOINT_SCHEDULE_INCLUDES_MEDIA_KEY,
  TENANT_CHECKPOINT_SCHEDULE_INTERVAL_DAYS_KEY,
} from '../../settings-registry/descriptors/tenant-checkpoint.descriptors';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import type { CheckpointExportJob } from '../contracts';
import { enqueueAdoptionVerify, patchCheckpoint } from '../export/checkpoint-row';
import { bulkExportJobOptions, CheckpointBulkService } from './checkpoint-bulk.service';

export const SCHEDULE_LOCK_KEY = 'tenant-checkpoint-schedule:lock';
const SCHEDULE_LOCK_TTL_SECONDS = 15 * 60;
const DAY_MS = 24 * 60 * 60_000;
/** A row can wait hours behind other tenants, but not this long: its job is gone. */
const STUCK_PENDING_MS = 2 * DAY_MS;
/** A verification normally starts in seconds; past this its job was lost. */
const STALE_ADOPTION_MS = 10 * 60_000;

@Injectable()
export class CheckpointScheduler {
  private readonly logger = new Logger(CheckpointScheduler.name);
  now: () => Date = () => new Date();

  constructor(
    private readonly checkpoints: TenantCheckpointRepository,
    private readonly bulk: CheckpointBulkService,
    private readonly settings: TenantSettingsService,
    @InjectQueue(JobQueue.TenantCheckpointExport) private readonly exportQueue: Pick<Queue, 'add'>,
    private readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: IRedisCacheService,
  ) {}

  @Cron('5 * * * *', { name: 'tenant-checkpoint-schedule' })
  async onHour(): Promise<void> {
    await this.tick().catch((error) => this.logger.error({ message: 'Scheduled checkpoint run failed to start', error: errorName(error) }));
  }

  @Cron('*/5 * * * *', { name: 'tenant-checkpoint-requeue' })
  async onRequeue(): Promise<void> {
    await this.requeuePending().catch((error) => this.logger.error({ message: 'Requeueing checkpoint run rows failed', error: errorName(error) }));
  }

  async tick(): Promise<void> {
    if (this.settings.resolve<boolean>(TENANT_CHECKPOINT_SCHEDULE_ENABLED_KEY, null).value !== true) return;
    const now = this.now();
    if (now.getUTCHours() !== this.settings.resolve<number>(TENANT_CHECKPOINT_SCHEDULE_HOUR_UTC_KEY, null).value) return;
    if (!(await this.acquireLock())) return;
    try {
      const last = await this.checkpoints.latestScheduledAt();
      const intervalDays = this.settings.resolve<number>(TENANT_CHECKPOINT_SCHEDULE_INTERVAL_DAYS_KEY, null).value ?? 7;
      if (last && dayOf(now) - dayOf(last) < intervalDays) return;
      if (await this.checkpoints.findActiveBulkRunId()) return;
      const includesMedia = this.settings.resolve<boolean>(TENANT_CHECKPOINT_SCHEDULE_INCLUDES_MEDIA_KEY, null).value === true;
      const started = await this.bulk.start({ trigger: 'SCHEDULED', actorId: null, includesMedia });
      this.logger.log({ message: 'Scheduled checkpoint run started', ...started });
    } finally {
      await this.releaseLock();
    }
  }

  /**
   * Redis is not durable, so a run's jobs can vanish while its rows stay PENDING. Re-adding under the
   * same job id does nothing if the job still exists, and the runner ignores a row already claimed.
   */
  async requeuePending(): Promise<void> {
    const cutoff = this.now().getTime() - STUCK_PENDING_MS;
    for (const row of await this.checkpoints.findPendingBulk()) {
      if (row.createdAt.getTime() < cutoff) {
        await this.asTenant(row.tenantId, () =>
          patchCheckpoint(this.checkpoints, row.id, (live) => {
            if (live.status !== TenantCheckpointStatus.PENDING) return false;
            live.status = TenantCheckpointStatus.FAILED;
            live.failureReason = 'WORKER_LOST';
            live.failureDetail = 'The run never reached this tenant; its job was lost.';
            live.finishedAt = this.now();
          }),
        );
        continue;
      }
      const job: CheckpointExportJob = { kind: 'create', checkpointId: row.id, tenantId: row.tenantId };
      await this.exportQueue.add(JobQueue.TenantCheckpointExport, job, bulkExportJobOptions(row.id));
    }
    const staleAdoption = this.now().getTime() - STALE_ADOPTION_MS;
    for (const row of await this.checkpoints.findPendingAdopted()) {
      if (row.updatedAt.getTime() < staleAdoption) await enqueueAdoptionVerify(this.exportQueue, row.id, row.tenantId);
    }
  }

  private asTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    return this.clsService.run(async () => {
      this.clsService.set('tenantId', tenantId);
      this.clsService.set('user', createWorkerSession({ tenantId, kind: 'tenant-checkpoint-bulk' }) as never);
      return work();
    });
  }

  private async acquireLock(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const reply = await this.redis.eval("return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])", 1, SCHEDULE_LOCK_KEY, 'held', SCHEDULE_LOCK_TTL_SECONDS);
      return reply === 'OK';
    } catch (error) {
      // Refuse rather than risk two runs: the next hour's tick tries again.
      this.logger.warn({ message: 'Checkpoint schedule lock unavailable; skipping this tick', error: errorName(error) });
      return false;
    }
  }

  private async releaseLock(): Promise<void> {
    if (!this.redis) return;
    // swallow-ok: the schedule lock has a TTL; a failed release only delays the next tick
    await this.redis.del(SCHEDULE_LOCK_KEY).catch(() => undefined);
  }
}

/** Whole days since the epoch, so a run a few minutes late still counts as the same weekly slot. */
function dayOf(date: Date): number {
  return Math.floor(date.getTime() / DAY_MS);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
