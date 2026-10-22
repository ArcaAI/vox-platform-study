import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { JobQueue } from '@arcaai/domains';
import { createWorkerSession } from '../../../common';
import { postponeIfTenantLocked } from '../../../common/worker-session-lock';
import { IActiveUserContext } from '../../../interfaces';
import { QUEUE_CONCURRENCY } from '../../baseServices/redis/queue-concurrency';
import { runJobInContext } from '../../baseServices/observability/job-context';
import { ITenantLockService } from '../../tenant-checkpoint/contracts';
import { FACT_LEDGER_OUTPUT_INVALID, FactLedgerOutputError, FactLedgerService } from './fact-ledger.service';
import type { FactLedgerJobProbe } from './fact-ledger-job-probe';

export interface FactLedgerJob {
  tenantId: string;
  consultationId: string;
  encounterSeq: number;
  /** The digest the job was enqueued for; the worker recomputes and skips when unchanged. */
  inputDigest: string;
  /** TASK-1092 D4 — set on the one re-run of a job that exhausted its retries; never re-run twice. */
  retried?: boolean;
}

/**
 * The enqueue half. One job per `(consultation, encounter, input digest)`: a repeated event for the
 * same input collapses onto the same job id, and a changed input (segment edit, late audio
 * transcript) is a new job.
 */
@Injectable()
export class FactLedgerQueue implements FactLedgerJobProbe {
  constructor(@InjectQueue(JobQueue.ExtractFactLedger) private readonly queue: Queue) {}

  async enqueue(job: FactLedgerJob): Promise<void> {
    await this.queue.add(JobQueue.ExtractFactLedger, job, {
      // BullMQ rejects ':' in a custom id (it delimits its own Redis keys), so the
      // `ledger:{cid}:{seq}:{digest}` key is spelled with '__' and the digest without its prefix.
      jobId: factLedgerJobId(job),
      attempts: 3,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    });
  }

  /**
   * TASK-1092 D4 — a job that exhausted its retries stays in the queue as FAILED under the same id,
   * so every later trigger for that input collapses onto it and nothing ever re-ran it (round 19: the
   * ledger jobs failed during an outage, every note afterwards was `ledger_unavailable`). A FAILED job
   * is replaced by a fresh one, ONCE (`retried` rides the new job's data): a second failure is final.
   * Never throws: an unreadable queue is "not re-run".
   */
  async retryIfFailed(job: FactLedgerJob): Promise<boolean> {
    try {
      const found = await this.queue.getJob(factLedgerJobId(job));
      if (!found || (await found.getState()) !== 'failed') return false;
      if ((found.data as FactLedgerJob | undefined)?.retried) return false;
      // TASK-1094 B2 — an extractor-output failure is deterministic (temperature 0): a re-run only
      // repeats it while the note waits. Re-run only what a dependency outage failed.
      if (String((found as { failedReason?: unknown }).failedReason ?? '').includes(FACT_LEDGER_OUTPUT_INVALID)) return false;
      await found.remove();
      await this.enqueue({
        tenantId: job.tenantId,
        consultationId: job.consultationId,
        encounterSeq: job.encounterSeq,
        inputDigest: job.inputDigest,
        retried: true,
      });
      return true;
    } catch {
      return false; // swallow-ok: the caller's own bounded wait still applies
    }
  }

  /** TASK-1094 B2 — see {@link FactLedgerJobProbe.failedOnOutput}. Never throws: unreadable ⇒ `false`. */
  async failedOnOutput(job: Pick<FactLedgerJob, 'consultationId' | 'encounterSeq' | 'inputDigest'>): Promise<boolean> {
    try {
      const found = await this.queue.getJob(factLedgerJobId(job));
      if (!found || (await found.getState()) !== 'failed') return false;
      return String((found as { failedReason?: unknown }).failedReason ?? '').includes(FACT_LEDGER_OUTPUT_INVALID);
    } catch {
      return false; // swallow-ok: a probe; the caller's own bounded wait still applies
    }
  }

  /**
   * TASK-1079 r10 (#7) — whether the job for `(consultation, encounter, digest)` is still being worked:
   * waiting, running, or delayed for a retry. A note composer waiting for that ledger keeps waiting
   * while it is (e2e r10: the third attempt built it 14 s after the composer gave up). Never throws:
   * an unreadable queue is "not live", which is the earlier behaviour.
   */
  async isLive(job: Pick<FactLedgerJob, 'consultationId' | 'encounterSeq' | 'inputDigest'>): Promise<boolean> {
    try {
      const found = await this.queue.getJob(factLedgerJobId(job));
      return found ? LIVE_JOB_STATES.has(await found.getState()) : false;
    } catch {
      return false; // swallow-ok: a probe; the caller's own bounded wait still applies
    }
  }
}

/** The BullMQ states of a job that has not settled yet. */
const LIVE_JOB_STATES: ReadonlySet<string> = new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']);

export function factLedgerJobId(job: Pick<FactLedgerJob, 'consultationId' | 'encounterSeq' | 'inputDigest'>): string {
  return `ledger__${job.consultationId}__${job.encounterSeq}__${job.inputDigest.replace(/^sha256:/, '')}`;
}

/** The worker: binds the tenant, then builds (or skips) the encounter's ledger and recap. */
@Processor(JobQueue.ExtractFactLedger, { concurrency: QUEUE_CONCURRENCY[JobQueue.ExtractFactLedger] ?? 1 })
export class FactLedgerProcessor extends WorkerHost {
  private readonly logger = new Logger(FactLedgerProcessor.name);

  constructor(
    private readonly factLedger: FactLedgerService,
    private readonly cls: ClsService<IActiveUserContext>,
    @Optional() @Inject(ITenantLockService) private readonly tenantLock?: ITenantLockService,
  ) {
    super();
  }

  async process(job: Job<FactLedgerJob>, token?: string): Promise<void> {
    const { tenantId, consultationId, encounterSeq } = job.data;
    if (!tenantId) throw new Error(`Fact-ledger job ${job.id} is missing required tenantId`);

    await postponeIfTenantLocked(this.tenantLock, job, token, tenantId, ['CLINICAL']);
    return runJobInContext(this.cls, job, async () => {
      this.cls.set('tenantId', tenantId);
      this.cls.set('user', createWorkerSession({ tenantId, kind: 'fact-ledger' }));
      let result: Awaited<ReturnType<FactLedgerService['buildForEncounter']>>;
      try {
        result = await this.factLedger.buildForEncounter({ tenantId, consultationId, encounterSeq });
      } catch (error) {
        // TASK-1094 B2 — terminal: BullMQ skips the remaining attempts, and the failed job's reason
        // carries the code, so the composer neither re-runs it nor waits on it (it is not live).
        if (error instanceof FactLedgerOutputError) throw new UnrecoverableError(`${FACT_LEDGER_OUTPUT_INVALID}: ${error.message}`);
        throw error;
      }
      this.logger.log({
        message: 'Fact ledger processed',
        consultationId,
        encounterSeq,
        status: result.status,
        ...(result.status === 'built' ? { factCount: result.factCount, ledgerVersion: result.ledgerVersion } : { reason: result.reason }),
      });
    });
  }
}
