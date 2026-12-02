import {
  ResourceType,
  SysEventType,
  TranscriptionJobEntity,
  TranscriptionJobRepository,
  TranscriptionJobStatus,
  TranscriptionJobType,
} from '@arcaai/domains';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { ClsService } from 'nestjs-cls';

import { BaseService, createWorkerSession } from '../../../../common';
import { IActiveUserContext } from '../../../../interfaces';
import { IAppSettingsService } from '../../../baseServices/_meta/appSettings/IAppSettingsService';
import { IRedisCacheService } from '../../../baseServices/redis/redis-cache.service';
import {
  STT_BATCH_DEFAULTS,
  STT_BATCH_REAPER_CRON_KEY,
  STT_BATCH_STALE_PROCESSING_MINUTES_KEY,
  STT_STREAMING_DEFAULTS,
  STT_STREAMING_STALE_MINUTES_KEY,
} from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import { StreamingSessionService } from '../../streaming/streamingSession.service';
import type { BatchDispatchEnvelope } from '../dto/dispatch-envelope';
import { STT_SESSION_GONE_ERROR_CODE } from '../transcriptionJob.service';

const JOB_NAME = 'stt-batch-job-reaper';
const MS_PER_MINUTE = 60_000;

/**
 * TASK-1184 W11b (F-E14-3) — one replica sweeps per tick. Every gateway pod schedules this cron on
 * the same minute boundary; without the lock N pods each poll STT for every stale STREAMING row
 * and race each other's writes. Held for TTL rather than released: a released lock would let a
 * pod whose timer fired a few ms later run the same tick again. The TTL is below the one-minute
 * cron granularity, so the next tick is always free to run. Same `SET NX EX` shape as the
 * attachment / recording-retention reapers.
 */
const LOCK_KEY = 'stt-job-reaper:lock';
const LOCK_TTL_SECONDS = 50;

/** Rows per page of the stranded-STREAMING query (a batch size, not a threshold: every page is read). */
const STREAMING_PAGE_SIZE = 100;

/**
 * Session statuses STT reports for a session that is OVER. STT keeps a closed session in its table
 * for a while (resume grace, summary retrieval), so "STT still has it" is not "it is live".
 */
const ENDED_SESSION_STATUSES: ReadonlySet<string> = new Set(['closed', 'rejected']);

/**
 * The `errorCode` a reaped job carries.
 *
 * Deliberately its own code rather than a generic failure: "the worker holding
 * this job disappeared" is an infrastructure event, and conflating it with a
 * transcription that genuinely failed would hide a class of incident inside
 * ordinary error-rate noise.
 */
export const STT_JOB_REAPER_ERROR_CODE = 'WORKER_LOST';

export interface SttJobReaperConfig {
  cron: string;
  staleProcessingMinutes: number;
}

export interface SttJobReaperResult {
  eligible: number;
  reaped: number;
  failed: number;
}

/** BUG-042 — the streaming pass also counts the rows it deliberately left alone. */
export interface SttStreamingReaperResult extends SttJobReaperResult {
  /** STT still has the session: a long consultation, not a stranded row. */
  live: number;
  /** STT could not be asked: left for the next tick rather than guessed at. */
  unknown: number;
}

/** The one call the streaming pass needs — STT's view of a session (`null` = STT does not have it). */
type SessionStatusReader = Pick<StreamingSessionService, 'getSessionStatus'>;

/**
 * TASK-992 — the stranded-batch-job sweep.
 *
 * ## What it is for
 *
 * `SttInternalService.startJob` recovers a job whose worker died **as long as
 * the broker redelivers the message**: the new worker's claim reclaims the row
 * and the job runs to a terminal state. That covers the observed incident, and
 * it covers nothing when the message itself is gone — a broker flush, a queue
 * purge, a message whose redelivery was itself ACKed by an older worker build.
 * Then no one ever calls `/start` again and the row sits in PROCESSING with
 * `completedAt` NULL until someone notices by hand. Two rows were in exactly
 * that state on `hope-v2-dev` when this ticket was written, one of them since
 * February. Nothing in the platform could end either.
 *
 * ## Why `updatedAt` is the signal
 *
 * The worker's progress callbacks land through `repository.update`, so
 * `updatedAt` is the closest thing a job row has to a heartbeat. `startedAt`
 * only records when the current attempt began, so it would reap a long,
 * healthy transcription. A job still emitting progress is therefore never
 * eligible, however long it has been running.
 *
 * ## Why the window must stay above the worker's own time limit
 *
 * Dramatiq kills the attempt's thread at `transcription_timeout_seconds`
 * (600 s). Keeping `stt.batch.staleProcessingMinutes` above that means the
 * reaper can only ever touch a job with nothing left alive to interrupt —
 * which matters because diarization emits no progress at all, so a live worker
 * can legitimately be silent for minutes. The default is 2x that limit.
 *
 * ## Shape
 *
 * Self-scheduling, mirroring {@link ConsultationTimeoutSweepService}: a
 * `SchedulerRegistry` cron job re-synced whenever the `GlobalSetting` cache
 * refreshes (`@OnEvent('app-settings.cache-refreshed')`), so both the cadence
 * and the window are tunable live. No `enabled` kill-switch — this performs the
 * same status transition the worker itself would have performed had it lived,
 * on the platform's behalf when nobody is left to do it.
 *
 * The eligibility QUERY runs cross-tenant with no CLS context (a platform-wide
 * maintenance tick — the tenant-scope Prisma extension passes through when no
 * CLS tenant is set). Each row's WRITE is wrapped in its own `clsService.run()`
 * bound to that row's `tenantId`, because `broadcastSysEvent` sources the
 * tenant exclusively from CLS.
 */
@Injectable()
export class SttJobReaperService extends BaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SttJobReaperService.name);
  private activeCron: string | null = null;

  constructor(
    private readonly jobRepository: TranscriptionJobRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Inject(IAppSettingsService) private readonly appSettingsService: IAppSettingsService,
    private readonly schedulerRegistry: SchedulerRegistry,
    // BUG-042 — STT's session view for the STREAMING pass. Optional + trailing so every existing
    // construction keeps its arity; absent ⇒ the streaming pass does nothing.
    @Optional() @Inject(StreamingSessionService) private readonly streamingSessions?: SessionStatusReader,
    // TASK-1184 W11b — the single-replica tick lock. Optional + trailing like the one above; absent ⇒ every replica sweeps.
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'eval'>,
  ) {
    super(eventEmitter, clsService, ResourceType.TranscriptionJob);
  }

  onModuleInit(): void {
    this.syncSchedulerFromConfig();
  }

  onModuleDestroy(): void {
    this.stopJob();
  }

  /** Re-reads config on each `AppSettingsService` cache refresh (~45 s). */
  @OnEvent('app-settings.cache-refreshed')
  onSettingsRefreshed(): void {
    this.syncSchedulerFromConfig();
  }

  getConfig(): SttJobReaperConfig {
    return {
      cron: this.appSettingsService.getValueWithDefault<string>(STT_BATCH_REAPER_CRON_KEY, STT_BATCH_DEFAULTS[STT_BATCH_REAPER_CRON_KEY]),
      staleProcessingMinutes: this.appSettingsService.getValueWithDefault<number>(
        STT_BATCH_STALE_PROCESSING_MINUTES_KEY,
        STT_BATCH_DEFAULTS[STT_BATCH_STALE_PROCESSING_MINUTES_KEY],
      ),
    };
  }

  syncSchedulerFromConfig(): void {
    const { cron } = this.getConfig();
    if (cron === this.activeCron) {
      return;
    }
    this.replaceJob(cron);
  }

  async handleScheduledSweep(): Promise<void> {
    if (!(await this.acquireTickLock())) return;
    try {
      const result = await this.sweepOnce();
      if (result.eligible > 0) {
        this.logger.warn({ message: 'Stranded STT batch jobs reaped', ...result });
      }
      const streaming = await this.sweepStreamingOnce();
      if (streaming.reaped > 0 || streaming.failed > 0) {
        this.logger.warn({ message: 'Stranded STT streaming jobs closed', ...streaming });
      }
    } catch (error) {
      this.logger.error(`Stranded-job sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * One pass: fail every PROCESSING job whose row has not been written to
   * within the configured window. A single row's failure — most plausibly a
   * race in which it reached a terminal state between the read and the write —
   * is logged and skipped; it never aborts the batch.
   */
  async sweepOnce(): Promise<SttJobReaperResult> {
    const { staleProcessingMinutes } = this.getConfig();

    // A non-positive window would place the cutoff at or after "now" and reap
    // every in-flight job on the platform in a single tick, including ones
    // that started a second ago. Mirrors the same guard in
    // `ConsultationTimeoutSweepService.sweepOnce`.
    if (staleProcessingMinutes < 1) {
      this.logger.warn({ message: 'STT stranded-job window is non-positive — refusing to sweep', staleProcessingMinutes });
      return { eligible: 0, reaped: 0, failed: 0 };
    }

    const cutoff = new Date(Date.now() - staleProcessingMinutes * MS_PER_MINUTE);
    // TASK-999 — BATCH ONLY, and this filter is load-bearing.
    //
    // Realtime sessions became `TranscriptionJob` rows in TASK-999, and a live
    // one sits in PROCESSING for the whole consultation with nothing writing to
    // it — its row is touched exactly twice, at session open and at teardown. So
    // `updatedAt`, the heartbeat this sweep is built on, does not exist for a
    // streaming row, and the default 20-minute window would FAIL the row of every
    // consultation that runs longer than twenty minutes, mid-session.
    //
    // Filtered here rather than in the query because `findStaleProcessingJobs` is
    // the domain repository's, shared with TASK-992's own callers. The cost is
    // that stranded STREAMING rows still occupy the sweep's page; closing THOSE
    // (a session whose gateway died before teardown) needs a reaper that knows
    // about Redis session state, which is not this one.
    // Stated as "not STREAMING" rather than "is BATCH": the invariant this protects is
    // that a LIVE session's row is never failed mid-consultation. An allow-list would also
    // silently stop reaping any future kind, and a reaper that quietly stops reaping is a
    // pile of stranded rows nobody sees.
    const eligible = (await this.jobRepository.findStaleProcessingJobs(cutoff)).filter((job) => job.jobType !== TranscriptionJobType.STREAMING);

    let reaped = 0;
    let failed = 0;

    for (const job of eligible) {
      try {
        await this.reapOne(job, staleProcessingMinutes);
        reaped++;
      } catch (error) {
        failed++;
        this.logger.warn({
          message: 'Stranded-job sweep: failed to fail a job (non-fatal — the sweep continues with the next row)',
          jobId: job.id,
          tenantId: job.tenantId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { eligible: eligible.length, reaped, failed };
  }

  /**
   * BUG-042 — one pass over realtime-session rows the batch pass skips by design.
   *
   * A STREAMING row is written at open and at teardown only, so age alone proves nothing: a
   * long consultation is old AND live. Each stale candidate is therefore checked against STT:
   * a session STT no longer has (`null`) or holds only as `closed` / `rejected` (TASK-1184 W11b) —
   * or a row that never got a session id — is failed as `STT_SESSION_GONE`; a live session is left alone; and an STT that cannot be asked leaves the
   * row for the next tick (fail safe — never close a session on a guess).
   */
  async sweepStreamingOnce(): Promise<SttStreamingReaperResult> {
    const result: SttStreamingReaperResult = { eligible: 0, reaped: 0, failed: 0, live: 0, unknown: 0 };
    if (!this.streamingSessions) return result;

    const staleMinutes = this.appSettingsService.getValueWithDefault<number>(
      STT_STREAMING_STALE_MINUTES_KEY,
      STT_STREAMING_DEFAULTS[STT_STREAMING_STALE_MINUTES_KEY],
    );
    if (staleMinutes < 1) {
      this.logger.warn({ message: 'STT stranded streaming-job window is non-positive — refusing to sweep', staleMinutes });
      return result;
    }

    // TASK-1184 W11b (F-E14-3) — every page, keyset on (createdAt, id). The query used to read only
    // the oldest page, so a page of genuinely live long consultations hid every stranded row behind
    // it. A row closed below drops out of the predicate but never moves the cursor backwards.
    const cutoff = new Date(Date.now() - staleMinutes * MS_PER_MINUTE);
    let after: { createdAt: Date; id: string } | undefined;
    for (;;) {
      const page = await this.jobRepository.findStaleStreamingJobs(cutoff, STREAMING_PAGE_SIZE, after);
      result.eligible += page.length;
      for (const job of page) {
        await this.reconcileStreamingRow(job, staleMinutes, result, this.streamingSessions);
      }
      if (page.length < STREAMING_PAGE_SIZE) break;
      const last = page[page.length - 1];
      after = { createdAt: last.createdAt, id: last.id };
    }

    return result;
  }

  /**
   * One stale STREAMING row: ask STT, then close it or leave it. A session STT reports as live
   * (`active` / `finalizing`) is left alone; one it no longer has (404), or holds only as
   * `closed` / `rejected`, has ended and its row is failed `STT_SESSION_GONE`. An STT that cannot be
   * asked leaves the row for the next tick.
   */
  private async reconcileStreamingRow(
    job: TranscriptionJobEntity,
    staleMinutes: number,
    result: SttStreamingReaperResult,
    sessions: SessionStatusReader,
  ): Promise<void> {
    if (job.streamSessionId) {
      try {
        const session = await sessions.getSessionStatus(job.streamSessionId, job.tenantId);
        if (session !== null && !ENDED_SESSION_STATUSES.has(session.status)) {
          result.live++;
          return;
        }
      } catch (error) {
        // swallow-ok: STT unreachable is "unknown", counted and retried next tick, never a close.
        this.logger.debug({
          message: 'Stranded streaming-job sweep: STT could not be asked',
          jobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        });
        result.unknown++;
        return;
      }
    }
    try {
      await this.closeStrandedStream(job, staleMinutes);
      result.reaped++;
    } catch (error) {
      result.failed++;
      this.logger.warn({
        message: 'Stranded streaming-job sweep: failed to close a row (non-fatal — the sweep continues with the next row)',
        jobId: job.id,
        tenantId: job.tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1184 W11b — true when this replica owns the tick. Fails OPEN when the lock store cannot be
   * asked: every write the sweep makes is conditional on the row still being open, so an overlapping
   * run is wasted work, not a wrong close (the same posture as the attachment reaper's lock).
   */
  private async acquireTickLock(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const reply = await this.redis.eval("return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])", 1, LOCK_KEY, 'held', LOCK_TTL_SECONDS);
      return reply === 'OK';
    } catch (error) {
      this.logger.warn({
        message: 'STT stranded-job reaper lock unavailable; sweeping without it',
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  }

  private async closeStrandedStream(job: TranscriptionJobEntity, staleMinutes: number): Promise<void> {
    await this.clsService.run(async () => {
      this.clsService.set('tenantId', job.tenantId);
      this.clsService.set('user', createWorkerSession({ tenantId: job.tenantId, kind: 'stt-job-reaper' }));

      job.fail(
        job.streamSessionId
          ? `The realtime session ended without a teardown summary; STT no longer had it after more than ${staleMinutes} minutes.`
          : `The realtime session never opened; the row was still ${job.status} after more than ${staleMinutes} minutes.`,
        STT_SESSION_GONE_ERROR_CODE,
      );
      await this.jobRepository.update(job.id, job);

      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: job.id,
        responsibleEntityId: job.createdBy || undefined,
        data: { status: TranscriptionJobStatus.FAILED, errorCode: STT_SESSION_GONE_ERROR_CODE, streamSessionId: job.streamSessionId ?? undefined },
      });
    });
  }

  /**
   * Fails one row, attributed to ITS OWN tenant.
   *
   * The error message names the worker that vanished, because the row's
   * `workerId` is overwritten by any later reclaim and this is the only place
   * that identity is preserved for whoever reads the failure afterwards.
   */
  private async reapOne(job: TranscriptionJobEntity, staleProcessingMinutes: number): Promise<void> {
    await this.clsService.run(async () => {
      this.clsService.set('tenantId', job.tenantId);
      this.clsService.set('user', createWorkerSession({ tenantId: job.tenantId, kind: 'stt-job-reaper' }));

      // TASK-1184 W5 — on Temporal the workflow owns retries. A job still PROCESSING past this window
      // has outlived its heartbeat timeout AND its whole bounded retry policy: nothing will run it
      // again, so it is DEAD (terminal, and it frees its tenant's fairness slot), not FAILED, which
      // reads as "may be retried". The reason and code are kept, written by `fail` first.
      const onTemporal = (job.dispatchEnvelope as unknown as BatchDispatchEnvelope | null | undefined)?.engine === 'temporal';
      job.fail(
        onTemporal
          ? `Worker ${job.workerId ?? 'unknown'} stopped reporting progress for more than ${staleProcessingMinutes} minutes and Temporal has no attempt left.`
          : `Worker ${job.workerId ?? 'unknown'} stopped reporting progress for more than ${staleProcessingMinutes} minutes; the job was never redelivered.`,
        STT_JOB_REAPER_ERROR_CODE,
      );
      if (onTemporal) {
        job.markAsDead();
      }

      await this.jobRepository.update(job.id, job);

      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: job.id,
        responsibleEntityId: job.createdBy || undefined,
        data: {
          status: onTemporal ? TranscriptionJobStatus.DEAD : TranscriptionJobStatus.FAILED,
          errorCode: STT_JOB_REAPER_ERROR_CODE,
          workerId: job.workerId ?? undefined,
        },
      });
    });
  }

  private replaceJob(cron: string): void {
    this.stopJob();

    try {
      const job = new CronJob(cron, async () => {
        await this.handleScheduledSweep();
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- SchedulerRegistry's CronJob generic doesn't line up with the `cron` package's own CronJob type; mirrors the identical cast in ConsultationTimeoutSweepService
      this.schedulerRegistry.addCronJob(JOB_NAME, job as any);
      job.start();
      this.activeCron = cron;

      this.logger.log({ message: 'STT stranded-job reaper scheduled', cron });
    } catch (error) {
      this.activeCron = null;
      this.logger.error({
        message: 'Failed to schedule the STT stranded-job reaper',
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
      // Job doesn't exist — nothing to stop
    }
    this.activeCron = null;
  }
}
