/**
 * TASK-1162: a checkpoint of every tenant. A run has no table of its own: its durable state is the
 * `TenantCheckpoint` rows sharing one `bulkRunId`, one per tenant, including the tenants it skipped.
 * The export queue has one consumer, so the exports run one after another whatever is queued here.
 *
 * Used by the gateway (a platform admin starts a run) and the worker (the schedule), so nothing
 * here reads a request. Each tenant is handled in its own tenant session.
 */
import { InjectQueue } from '@nestjs/bullmq';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import {
  generateId,
  JobQueue,
  ResourceType,
  SysEventType,
  TenantCheckpointFactory,
  TenantCheckpointKind,
  TenantCheckpointOrigin,
  TenantCheckpointRepository,
  TenantCheckpointRestoreRepository,
  TenantCheckpointStatus,
  TenantRepository,
  type TenantCheckpointEntity,
} from '@arcaai/domains';

import { BaseService } from '../../../common/base.service';
import { createWorkerSession } from '../../../common/worker-session';
import { IActiveUserContext } from '../../../interfaces';
import { TENANT_CHECKPOINT_SCHEDULE_INCLUDE_TENANT_KEY } from '../../settings-registry/descriptors/tenant-checkpoint.descriptors';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { ICheckpointSealing, ICheckpointStore, SYSTEM_TENANT_ID, type CheckpointExportJob } from '../contracts';

export type BulkRunTrigger = 'MANUAL' | 'SCHEDULED';
export type BulkRunStatus = 'RUNNING' | 'COMPLETED' | 'COMPLETED_WITH_FAILURES';

export interface StartBulkRun {
  trigger: BulkRunTrigger;
  /** Null for the schedule: no person started it. */
  actorId: string | null;
  includesMedia: boolean;
}

export interface BulkRunStarted {
  bulkRunId: string;
  queued: number;
  skipped: number;
  failed: number;
}

export interface BulkRunItem {
  tenantId: string;
  tenantName: string | null;
  checkpointId: string;
  status: string;
  failureReason: string | null;
  sizeBytes: string | null;
}

export interface BulkRun {
  bulkRunId: string;
  status: BulkRunStatus;
  kind: string;
  includesMedia: boolean;
  startedAt: Date;
  items: BulkRunItem[];
}

const IN_FLIGHT: readonly string[] = [TenantCheckpointStatus.PENDING, TenantCheckpointStatus.RUNNING];

/** One job shape for the first enqueue and the requeue, so BullMQ treats them as the same job. */
export function bulkExportJobOptions(checkpointId: string) {
  return { jobId: checkpointId, attempts: 1, removeOnComplete: 100, removeOnFail: 100 };
}

@Injectable()
export class CheckpointBulkService extends BaseService {
  private readonly logger = new Logger(CheckpointBulkService.name);
  now: () => Date = () => new Date();

  constructor(
    private readonly checkpoints: TenantCheckpointRepository,
    private readonly restores: TenantCheckpointRestoreRepository,
    private readonly tenants: TenantRepository,
    @Inject(ICheckpointSealing) private readonly sealing: ICheckpointSealing,
    @Inject(ICheckpointStore) private readonly store: ICheckpointStore,
    private readonly settings: TenantSettingsService,
    @InjectQueue(JobQueue.TenantCheckpointExport) private readonly exportQueue: Pick<Queue, 'add'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.TenantCheckpoint);
  }

  async start(request: StartBulkRun): Promise<BulkRunStarted> {
    if (await this.checkpoints.findActiveBulkRunId()) {
      throw new ConflictException({ code: 'TENANT_CHECKPOINT_BULK_BUSY', message: 'A run across all tenants is already in progress.' });
    }
    const bulkRunId = generateId();
    const outcome: BulkRunStarted = { bulkRunId, queued: 0, skipped: 0, failed: 0 };
    for (const tenant of await this.tenants.findActiveTenants()) {
      if (tenant.id === SYSTEM_TENANT_ID) continue;
      if (request.trigger === 'SCHEDULED' && this.settings.resolve<boolean>(TENANT_CHECKPOINT_SCHEDULE_INCLUDE_TENANT_KEY, tenant.id).value === false) continue;
      const result = await this.startTenant(tenant.id, bulkRunId, request);
      outcome[result]++;
    }
    this.eventEmitter.emit(SysEventType.ResourceCreated, {
      responsibleEntityId: request.actorId ?? undefined,
      resourceType: ResourceType.TenantCheckpoint,
      resourceId: bulkRunId,
      tenantId: SYSTEM_TENANT_ID,
      forceAuditLog: true,
      data: { action: 'TENANT_CHECKPOINT_BULK_STARTED', trigger: request.trigger, includesMedia: request.includesMedia, ...outcome },
    });
    return outcome;
  }

  async getRun(bulkRunId: string): Promise<BulkRun> {
    const rows = await this.checkpoints.findBulkRun(bulkRunId);
    if (!rows.length) throw new NotFoundException('Run not found');
    const names = new Map((await this.tenants.findActiveTenants()).map((t) => [t.id, t.name]));
    return {
      bulkRunId,
      status: runStatus(rows),
      kind: rows[0].kind,
      includesMedia: rows[0].includesMedia,
      startedAt: rows[0].createdAt,
      items: rows.map((row) => ({
        tenantId: row.tenantId,
        tenantName: names.get(row.tenantId) ?? null,
        checkpointId: row.id,
        status: row.status,
        failureReason: row.failureReason ?? null,
        sizeBytes: row.sizeBytes == null ? null : String(row.sizeBytes),
      })),
    };
  }

  async listRuns(take: number): Promise<BulkRun[]> {
    const recent = await this.checkpoints.findRecentBulkRuns(take);
    return Promise.all(recent.map((run) => this.getRun(run.bulkRunId)));
  }

  private startTenant(tenantId: string, bulkRunId: string, request: StartBulkRun): Promise<'queued' | 'skipped' | 'failed'> {
    return this.clsService.run({ ifNested: 'inherit' }, async () => {
      this.clsService.set('tenantId', tenantId);
      this.clsService.set('user', createWorkerSession({ tenantId, kind: 'tenant-checkpoint-bulk' }) as never);
      try {
        if (await this.isBusy(tenantId)) {
          await this.checkpoints.create(this.newRow(tenantId, bulkRunId, request, TenantCheckpointStatus.CANCELLED, 'TENANT_BUSY'));
          return 'skipped';
        }
        const { plaintext, platformWrapped } = await this.sealing.generateDataKey();
        plaintext.fill(0);
        const row = this.newRow(tenantId, bulkRunId, request, TenantCheckpointStatus.PENDING);
        row.keyEnvelope = { platform: platformWrapped } as never;
        row.objectKey = this.store.objectKey(tenantId, row.id);
        await this.checkpoints.create(row);
        const job: CheckpointExportJob = { kind: 'create', checkpointId: row.id, tenantId };
        await this.exportQueue.add(JobQueue.TenantCheckpointExport, job, bulkExportJobOptions(row.id));
        return 'queued';
      } catch (error) {
        // Ids only: a tenant's failure must not stop the run, and must not put data in a log.
        this.logger.error({ message: 'A tenant could not join the checkpoint run', tenantId, bulkRunId, error: error instanceof Error ? error.name : typeof error });
        return 'failed';
      }
    });
  }

  private async isBusy(tenantId: string): Promise<boolean> {
    const [running, active] = await Promise.all([this.checkpoints.findRunningByTenant(tenantId), this.restores.findActiveByTenant(tenantId)]);
    return !!active || running.some((c) => c.status !== TenantCheckpointStatus.UPLOADING);
  }

  private newRow(tenantId: string, bulkRunId: string, request: StartBulkRun, status: TenantCheckpointStatus, failureReason?: string): TenantCheckpointEntity {
    const day = this.now().toISOString().slice(0, 10);
    return TenantCheckpointFactory.CreateTenantCheckpoint({
      tenantId,
      label: request.trigger === 'SCHEDULED' ? `Scheduled checkpoint ${day}` : `All-tenants checkpoint ${day}`,
      kind: request.trigger === 'SCHEDULED' ? TenantCheckpointKind.SCHEDULED : TenantCheckpointKind.MANUAL,
      origin: TenantCheckpointOrigin.CREATED,
      status,
      includesMedia: request.includesMedia,
      passphraseProtected: false,
      bulkRunId,
      failureReason: failureReason ?? null,
      ...(request.actorId ? { createdBy: request.actorId } : {}),
    });
  }
}

function runStatus(rows: readonly TenantCheckpointEntity[]): BulkRunStatus {
  if (rows.some((row) => IN_FLIGHT.includes(row.status))) return 'RUNNING';
  return rows.every((row) => row.status === TenantCheckpointStatus.READY) ? 'COMPLETED' : 'COMPLETED_WITH_FAILURES';
}
