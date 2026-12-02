/**
 * TASK-1184 W5 — admission of batch jobs onto Temporal: hold, release fairly, cancel.
 *
 * With `stt.batch.engine = temporal` a new batch job is HELD (its row stays QUEUED) and a release
 * pass starts workflows for it, at most `stt.batch.perTenantMaxInFlight` per tenant, round-robin
 * across tenants (`stt-batch-fairness.ts`). A pass runs right after each hold, on a timer
 * (`stt.batch.fairness.releaseIntervalSeconds`), and never concurrently with itself fleet-wide.
 *
 * Failure posture:
 * - Temporal down: the job stays held and the next pass retries. Dispatch never fails because
 *   Temporal is down.
 * - Redis is only an index. A held job cancelled in the meantime is dropped on release (its row
 *   is no longer QUEUED). An in-flight entry whose row is terminal frees its slot.
 * - The cap is SOFT during a retry backoff: a job the worker marked FAILED between attempts reads
 *   as terminal, so its slot can be refilled before Temporal retries it.
 */
import { ResourceType } from '@arcaai/domains';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { SysEventType } from '@arcaai/domains';
import { planRoundRobinRelease, type TenantQueueState } from './stt-batch-fairness';
import type { BatchAdmissionStore, HeldBatchJob } from './stt-batch-admission.store';

export type SttBatchEngine = 'dramatiq' | 'temporal';

export interface StartBatchWorkflowInput extends HeldBatchJob {
  pool: string;
}

export interface BatchWorkflowStarter {
  startBatchWorkflow(input: StartBatchWorkflowInput): Promise<{ alreadyStarted: boolean }>;
  cancelBatchWorkflow?(jobId: string): Promise<void>;
}

export interface BatchJobStatusReader {
  /** Row status by job id, read cross-tenant in ONE query. A missing id is absent from the map. */
  statuses(jobIds: string[]): Promise<Map<string, string>>;
}

export interface SttBatchEngineConfig {
  engine(): SttBatchEngine;
  pool(): string;
  perTenantMaxInFlight(tenantId: string): number;
  releaseIntervalMs?(): number;
}

export interface ReleaseResult {
  started: string[];
  dropped: string[];
}

export const STT_BATCH_ADMISSION_STORE = Symbol('STT_BATCH_ADMISSION_STORE');
export const STT_BATCH_WORKFLOW_STARTER = Symbol('STT_BATCH_WORKFLOW_STARTER');
export const STT_BATCH_JOB_STATUS_READER = Symbol('STT_BATCH_JOB_STATUS_READER');
export const STT_BATCH_ENGINE_CONFIG = Symbol('STT_BATCH_ENGINE_CONFIG');

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'DEAD']);
const NOTHING: ReleaseResult = { started: [], dropped: [] };

@Injectable()
export class SttBatchAdmissionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SttBatchAdmissionService.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    @Inject(STT_BATCH_ADMISSION_STORE) private readonly store: BatchAdmissionStore,
    @Inject(STT_BATCH_WORKFLOW_STARTER) private readonly starter: BatchWorkflowStarter,
    @Inject(STT_BATCH_JOB_STATUS_READER) private readonly reader: BatchJobStatusReader,
    @Inject(STT_BATCH_ENGINE_CONFIG) private readonly config: SttBatchEngineConfig,
  ) {}

  engine(): SttBatchEngine {
    return this.config.engine();
  }

  /** Queue a job for release. Its row is QUEUED and its dispatch envelope is already written. */
  async hold(job: HeldBatchJob): Promise<void> {
    await this.store.hold(job.tenantId, job);
  }

  /** One release pass. Never throws for a Temporal outage. */
  async releaseOnce(): Promise<ReleaseResult> {
    if (this.config.engine() !== 'temporal') return NOTHING;
    const result = await this.store.withLock(() => this.release());
    return result ?? NOTHING;
  }

  private async release(): Promise<ReleaseResult> {
    const tenants = await this.store.tenants();
    const inFlightByTenant = new Map(await Promise.all(tenants.map(async (t) => [t, await this.store.inFlight(t)] as const)));
    const allInFlight = [...inFlightByTenant.values()].flat();
    const flightStatus = allInFlight.length > 0 ? await this.reader.statuses(allInFlight) : new Map<string, string>();

    const states: TenantQueueState[] = [];
    for (const tenantId of tenants) {
      const live: string[] = [];
      for (const jobId of inFlightByTenant.get(tenantId) ?? []) {
        const status = flightStatus.get(jobId);
        if (status === undefined || TERMINAL.has(status)) await this.store.removeInFlight(tenantId, jobId);
        else live.push(jobId);
      }
      const held = await this.store.heldCount(tenantId);
      if (held === 0 && live.length === 0) {
        await this.store.forgetTenant(tenantId);
        continue;
      }
      states.push({ tenantId, held, inFlight: live.length, cap: this.config.perTenantMaxInFlight(tenantId) });
    }

    const plan = planRoundRobinRelease(states, await this.store.getCursor());
    const popped: HeldBatchJob[] = [];
    for (const tenantId of plan.releases) {
      const job = await this.store.popHeld(tenantId);
      if (job) popped.push(job);
    }
    if (popped.length === 0) return NOTHING;

    const rowStatus = await this.reader.statuses(popped.map((j) => j.jobId));
    const started: string[] = [];
    const dropped: string[] = [];
    const pool = this.config.pool();
    for (let i = 0; i < popped.length; i++) {
      const job = popped[i];
      if (rowStatus.get(job.jobId) !== 'QUEUED') {
        dropped.push(job.jobId);
        continue;
      }
      await this.store.addInFlight(job.tenantId, job.jobId);
      try {
        await this.starter.startBatchWorkflow({ ...job, pool });
        started.push(job.jobId);
      } catch (error) {
        // Temporal unreachable: put this job and every one not yet tried back, in order.
        await this.store.removeInFlight(job.tenantId, job.jobId);
        for (const back of popped.slice(i).reverse()) {
          if (rowStatus.get(back.jobId) === 'QUEUED') await this.store.unpop(back.tenantId, back);
        }
        this.logger.warn({
          message: 'STT batch release: Temporal start failed; jobs stay held for the next pass',
          jobId: job.jobId,
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
    }
    await this.store.setCursor(plan.nextCursor);
    return { started, dropped };
  }

  /** A cancelled job's workflow is cancelled too, so the decode loop stops at the next chunk. */
  @OnEvent(SysEventType.ResourceUpdated)
  async onJobUpdated(event: { resourceType?: string; resourceId?: string; data?: { status?: string } }): Promise<void> {
    if (event?.resourceType !== ResourceType.TranscriptionJob || event.data?.status !== 'CANCELLED' || !event.resourceId) return;
    if (this.config.engine() !== 'temporal' || !this.starter.cancelBatchWorkflow) return;
    try {
      await this.starter.cancelBatchWorkflow(event.resourceId);
    } catch (error) {
      // swallow-ok: the worker also polls the row status and stops on CANCELLED.
      this.logger.debug({
        message: 'STT batch cancel: workflow cancel failed (the worker still sees CANCELLED on its next status check)',
        jobId: event.resourceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  onModuleInit(): void {
    this.schedule();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    if (this.stopped) return;
    const intervalMs = Math.max(1_000, this.config.releaseIntervalMs?.() ?? 5_000);
    this.timer = setTimeout(() => {
      this.releaseOnce()
        .catch((error: unknown) =>
          this.logger.warn({ message: 'STT batch release pass failed', error: error instanceof Error ? error.message : String(error) }),
        )
        .finally(() => this.schedule());
    }, intervalMs);
    this.timer.unref?.();
  }
}
