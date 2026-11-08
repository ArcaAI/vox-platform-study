import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { SchedulerRegistry } from '@nestjs/schedule';
import { ProviderHealthService } from './provider-health.service';

export const PROVIDER_HEALTH_JOB_NAME = 'ai-provider-health-probe';

/**
 * TASK-1166 AC-D7 — registers the health sweep with the existing `SchedulerRegistry`
 * (the app-level `ScheduleModule.forRoot()`), like `ModelInventoryCronService`, but on an
 * interval in seconds rather than a cron expression: the figure is `inference.health.probeIntervalSeconds`.
 *
 * It follows a settings change without a restart (`app-settings.cache-refreshed`): a new interval
 * replaces the running one, and switching `inference.health.enabled` off removes it. Sweeps never overlap
 * in one process; a second API replica would run its own, which is harmless because every sweep is an
 * idempotent overwrite of the same three columns. Nothing is probed at boot, so a restart is not a probe burst.
 */
@Injectable()
export class ProviderHealthScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProviderHealthScheduler.name);
  private activeIntervalSeconds: number | null = null;
  private running = false;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly health: ProviderHealthService,
  ) {}

  onModuleInit(): void {
    this.syncFromConfig();
  }

  onModuleDestroy(): void {
    this.stop();
  }

  @OnEvent('app-settings.cache-refreshed')
  onSettingsRefreshed(): void {
    this.syncFromConfig();
  }

  private syncFromConfig(): void {
    const { enabled, intervalSeconds } = this.health.getConfig();
    if (!enabled) {
      if (this.activeIntervalSeconds !== null) this.stop();
      return;
    }
    if (intervalSeconds === this.activeIntervalSeconds) return;
    this.stop();
    const handle = setInterval(() => void this.tick(), intervalSeconds * 1000);
    handle.unref?.();
    this.schedulerRegistry.addInterval(PROVIDER_HEALTH_JOB_NAME, handle);
    this.activeIntervalSeconds = intervalSeconds;
    this.logger.log({ message: 'Provider health probe scheduled', intervalSeconds });
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.health.runSweep();
    } catch (error) {
      // A failed sweep must not crash the scheduler; the next tick runs again.
      this.logger.error({ message: 'Provider health sweep failed', errorClass: error instanceof Error ? error.constructor.name : 'unknown' });
    } finally {
      this.running = false;
    }
  }

  private stop(): void {
    this.activeIntervalSeconds = null;
    try {
      if (this.schedulerRegistry.doesExist('interval', PROVIDER_HEALTH_JOB_NAME)) this.schedulerRegistry.deleteInterval(PROVIDER_HEALTH_JOB_NAME);
    } catch {
      // swallow-ok: the interval was never registered, so there is nothing to stop.
    }
  }
}
