import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { CoreDatabaseService } from '@arcaai/domains';

import { AuditRetentionService } from '../audit-retention/audit-retention.service';

const JOB_NAME = 'ai-inference-attempt-retention';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface InferenceAttemptRetentionResult {
  cutoff: Date;
  totalDeleted: number;
  batches: number;
}

/**
 * Hard-prunes `AiInferenceAttempt` rows on the audit retention setting (TASK-1150 Q-2).
 *
 * Every figure (enable flag, cron, window, batch size, run cap) comes from
 * `AuditRetentionService.getConfig()`, so an operator who tunes `audit-retention.*` tunes this too,
 * and it adds no setting or default of its own. OFF until an operator opts in, as audit retention is.
 *
 * Uses the UNSCOPED base client, the same exception `AuditRetentionService` documents: a scheduler
 * has no CLS tenant, and retention is a cross-tenant maintenance job.
 */
@Injectable()
export class AiInferenceAttemptRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiInferenceAttemptRetentionService.name);
  private activeCron: string | null = null;

  constructor(
    private readonly auditRetention: AuditRetentionService,
    private readonly schedulerRegistry: SchedulerRegistry,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
  ) {}

  onModuleInit(): void {
    this.syncSchedulerFromConfig();
  }

  onModuleDestroy(): void {
    this.stopJob();
  }

  @OnEvent('app-settings.cache-refreshed')
  onSettingsRefreshed(): void {
    this.syncSchedulerFromConfig();
  }

  async handleScheduledPurge(): Promise<void> {
    if (!this.auditRetention.getConfig().enabled) return;
    try {
      const result = await this.purgeExpired();
      this.logger.log({
        message: 'Inference attempt retention purge completed',
        cutoff: result.cutoff.toISOString(),
        totalDeleted: result.totalDeleted,
        batches: result.batches,
      });
    } catch (error) {
      this.logger.error(`Inference attempt retention purge failed: ${error}`);
    }
  }

  /** Bounded batches, so a large first purge is never one long-locking transaction. */
  async purgeExpired(): Promise<InferenceAttemptRetentionResult> {
    const { retentionDays, batchSize, maxBatchesPerRun } = this.auditRetention.getConfig();
    const cutoff = new Date(Date.now() - retentionDays * MS_PER_DAY);

    // A non-positive window would put the cutoff at or after now and empty the table.
    if (retentionDays < 1) {
      this.logger.warn({ message: 'Retention window is non-positive, refusing to purge inference attempts', retentionDays });
      return { cutoff, totalDeleted: 0, batches: 0 };
    }

    const attempts = this.databaseService.baseClient.aiInferenceAttempt;
    let totalDeleted = 0;
    let batches = 0;

    while (batches < maxBatchesPerRun) {
      const expired = await attempts.findMany({
        where: { startedAt: { lt: cutoff } },
        select: { id: true },
        take: batchSize,
        orderBy: { startedAt: 'asc' },
      });
      if (expired.length === 0) break;

      const { count } = await attempts.deleteMany({ where: { id: { in: expired.map((row: { id: string }) => row.id) } } });
      totalDeleted += count;
      batches += 1;

      if (expired.length < batchSize) break;
    }

    return { cutoff, totalDeleted, batches };
  }

  private syncSchedulerFromConfig(): void {
    const { enabled, cron } = this.auditRetention.getConfig();
    if (!enabled) {
      if (this.activeCron) this.stopJob();
      return;
    }
    if (cron !== this.activeCron) this.replaceJob(cron);
  }

  private replaceJob(cron: string): void {
    this.stopJob();
    try {
      const job = new CronJob(cron, async () => {
        await this.handleScheduledPurge();
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.schedulerRegistry.addCronJob(JOB_NAME, job as any);
      job.start();
      this.activeCron = cron;
    } catch (error) {
      this.activeCron = null;
      this.logger.error({
        message: 'Failed to schedule inference attempt retention',
        cron,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private stopJob(): void {
    try {
      const existing = this.schedulerRegistry.getCronJob(JOB_NAME);
      if (existing) {
        existing.stop();
        this.schedulerRegistry.deleteCronJob(JOB_NAME);
      }
    } catch {
      // No job scheduled: nothing to stop.
    }
    this.activeCron = null;
  }
}
