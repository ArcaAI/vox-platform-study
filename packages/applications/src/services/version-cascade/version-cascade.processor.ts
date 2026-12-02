import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { JobQueue } from '@arcaai/domains';
import { createWorkerSession } from '../../common';
import { postponeIfTenantLocked } from '../../common/worker-session-lock';
import { IActiveUserContext } from '../../interfaces';
import { QUEUE_CONCURRENCY } from '../baseServices/redis/queue-concurrency';
import { runJobInContext } from '../baseServices/observability/job-context';
import { ITenantLockService } from '../tenant-checkpoint/contracts';
import { IVersionCascadeEnqueueResult, versionCascadeKey, type IVersionCascadeQueue, type VersionCascadeTrigger } from './IVersionCascadeQueue';
import { VersionCascadeService, type VersionCascadeSummary } from './version-cascade.service';
import { bullmqQueuePrefix } from '../baseServices/redis/connection/bullmq-prefix';

/**
 * TASK-1182 Phase C (P-21) — the enqueue half. One job per trigger: the `jobId` is the trigger key
 * (P-13a), so a re-delivered approval or activation collapses into the job already queued.
 * NEVER throws: the approval / activation has already committed when this runs.
 */
@Injectable()
export class VersionCascadeQueue implements IVersionCascadeQueue {
  private readonly logger = new Logger(VersionCascadeQueue.name);

  constructor(@InjectQueue(JobQueue.VersionCascade) private readonly queue: Queue) {}

  async enqueue(trigger: VersionCascadeTrigger): Promise<IVersionCascadeEnqueueResult> {
    const jobId = versionCascadeKey(trigger);
    try {
      await this.queue.add(JobQueue.VersionCascade, trigger, {
        jobId,
        // P-20 — transient failures (DB, Redis) retry; a refused lineage is reported by the executor, not retried.
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      });
      return { queued: true, jobId };
    } catch (error) {
      this.logger.error({ message: 'version_cascade.enqueue_failed', jobId, error: error instanceof Error ? error.message : String(error) });
      return { queued: false };
    }
  }
}

/**
 * TASK-1182 Phase C — the worker. Runs the executor in a CLS context pinned to the trigger tenant
 * (the tenant-scope Prisma extension reads it), as a ROLELESS worker session attributed to the user
 * who approved or activated (P-19). Postponed while a restore holds the tenant's CONFIG_CONTENT lock.
 * Concurrency 1 (P-13d): two cascades never interleave on one lineage.
 */
@Processor(JobQueue.VersionCascade, { prefix: bullmqQueuePrefix(JobQueue.VersionCascade), concurrency: QUEUE_CONCURRENCY[JobQueue.VersionCascade] })
export class VersionCascadeProcessor extends WorkerHost {
  constructor(
    private readonly cascade: VersionCascadeService,
    private readonly cls: ClsService<IActiveUserContext>,
    @Optional() @Inject(ITenantLockService) private readonly tenantLock?: ITenantLockService,
  ) {
    super();
  }

  async process(job: Job<VersionCascadeTrigger>, token?: string): Promise<VersionCascadeSummary> {
    const trigger = job.data;
    if (!trigger?.tenantId) throw new Error(`Version cascade job ${job.id} is missing required tenantId`);
    await postponeIfTenantLocked(this.tenantLock, job, token, trigger.tenantId, ['CONFIG_CONTENT']);
    return runJobInContext(this.cls, job, async () => {
      this.cls.set('tenantId', trigger.tenantId);
      this.cls.set('user', createWorkerSession({ tenantId: trigger.tenantId, userId: trigger.triggeredBy ?? undefined, kind: 'version-cascade' }));
      // P-20 (review C3) — on the last attempt a transient failure is reported, not rethrown into nothing.
      const finalAttempt = (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      return this.cascade.run(trigger, String(job.id ?? versionCascadeKey(trigger)), { finalAttempt });
    });
  }
}
