/**
 * TASK-1162: getting back what a wipe stranded. `hope-reset` drops the checkpoint rows but not the
 * bucket, so an archive can outlive the row that named it, and even the tenant it belongs to.
 *
 *  - `listArchives`  every archive with something left to do: no row yet, verifying, refused, or
 *                    verified while its tenant is still missing. The server holds this state so a
 *                    reload cannot lose the way to recovery. Header fields are UNAUTHENTICATED: they
 *                    say which archive this is, and prove nothing until verification.
 *  - `adopt`         gives an archive a row and sends it through the upload verification, with
 *                    `metaData.adopted` so a refusal never deletes it.
 *  - `recoverTenant` re-creates a missing tenant from a verified checkpoint's `tenant.json`, with its
 *                    original id and key. It deliberately skips tenant provisioning: fresh buckets
 *                    would hold the slugs the checkpoint's buckets need, and its media would be lost
 *                    (`wipe-restore.integration.test.ts`). The restore that follows brings the rest.
 *
 * Every method here is for a platform admin; the controller enforces that.
 */
import { InjectQueue } from '@nestjs/bullmq';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Queue } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import type { Readable } from 'node:stream';
import {
  CoreDatabaseService,
  JobQueue,
  ResourceType,
  SysEventType,
  TenantCheckpointFactory,
  TenantCheckpointKind,
  TenantCheckpointOrigin,
  TenantCheckpointRepository,
  TenantCheckpointStatus,
  TenantRepository,
  UserRepository,
  type TenantCheckpointEntity,
} from '@arcaai/domains';

import { BaseService } from '../../../common';
import { createWorkerSession } from '../../../common/worker-session';
import { IActiveUserContext } from '../../../interfaces';
import { ICryptoService } from '../../crypto/ICryptoService';
import { checkBreakGlass } from '../../rbac/breakGlass';
import { openArchive, readHeader } from '../archive';
import { CheckpointError, ICheckpointSealing, ICheckpointStore, SYSTEM_TENANT_ID, type CheckpointExportJob, type CheckpointHeader, type KeyEnvelope, type SqlQuery } from '../contracts';
import { patchCheckpoint } from '../export/checkpoint-row';

const ID = '[0-9a-fA-F-]{36}';
const OBJECT_KEY = new RegExp(`^(${ID})/(${ID})\\.hcp$`);
const RECOVER_BREAK_GLASS_OPERATION = 'Recovering a tenant from a checkpoint';

/** What a recovered tenant does not get back, whatever is restored next. */
const NOT_RESTORED = ['TenantEntitlement', 'PlanEntitlement', 'User passwords', 'API keys', 'Service accounts', 'Storage access keys', 'Provider and webhook secrets', 'SUPER_ADMIN assignments'];

export interface RecoverableArchive {
  objectKey: string;
  sizeBytes: number;
  tenantId: string;
  checkpointId: string;
  /** False when the object has no readable header; the fields below are then absent. */
  readable: boolean;
  tenantKey?: string;
  createdAt?: string;
  includesMedia?: boolean;
  tenantExists: boolean;
  /** The checkpoint status once adopted or uploaded; null while no row holds the archive. */
  checkpointStatus: string | null;
  failureReason: string | null;
}

export interface RecoverTenantCredentials {
  password?: string;
  confirmationName?: string;
}

export interface RecoveredTenant {
  tenantId: string;
  tenantKey: string;
  tenantName: string;
  checkpointId: string;
  notRestored: string[];
}

@Injectable()
export class CheckpointRecoveryService extends BaseService {
  private readonly logger = new Logger(CheckpointRecoveryService.name);

  constructor(
    private readonly checkpoints: TenantCheckpointRepository,
    private readonly tenants: TenantRepository,
    private readonly users: UserRepository,
    @Inject(ICryptoService) private readonly crypto: ICryptoService,
    @Inject(ICheckpointSealing) private readonly sealing: ICheckpointSealing,
    @Inject(ICheckpointStore) private readonly store: ICheckpointStore,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    @InjectQueue(JobQueue.TenantCheckpointExport) private readonly exportQueue: Pick<Queue, 'add'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.TenantCheckpoint);
  }

  async listArchives(): Promise<RecoverableArchive[]> {
    const held = new Map((await this.checkpoints.findHeldObjects()).map((row) => [row.objectKey, row]));
    const out: RecoverableArchive[] = [];
    for (const object of await this.store.listArchives()) {
      const match = OBJECT_KEY.exec(object.key);
      if (!match) continue;
      const [, tenantId, checkpointId] = match;
      const tenant = await this.tenants.findByIdOrNull(tenantId);
      const tenantExists = !!tenant && !tenant.isDeleted;
      const row = held.get(object.key);
      if (row?.status === TenantCheckpointStatus.READY && tenantExists) continue; // nothing left to do
      const header = await this.headerOf(object.key).catch(() => null);
      out.push({
        objectKey: object.key,
        sizeBytes: object.sizeBytes,
        tenantId,
        checkpointId,
        readable: header?.tenantId === tenantId,
        tenantExists,
        checkpointStatus: row?.status ?? null,
        failureReason: row?.failureReason ?? null,
        ...(header ? { tenantKey: header.tenantKey, createdAt: header.createdAt, includesMedia: header.includesMedia } : {}),
      });
    }
    return out;
  }

  async adopt(objectKey: string): Promise<TenantCheckpointEntity> {
    const match = OBJECT_KEY.exec(objectKey);
    if (!match) throw new BadRequestException({ code: 'CHECKPOINT_OBJECT_KEY_INVALID', message: 'That is not a checkpoint archive key.' });
    const [, tenantId, checkpointId] = match;
    if (tenantId === SYSTEM_TENANT_ID) throw new BadRequestException({ code: 'SYSTEM_TENANT_NOT_CHECKPOINTABLE', message: 'The SYSTEM tenant has no checkpoints.' });
    await this.headerOf(objectKey).catch((error: unknown) => {
      if (error instanceof CheckpointError) return null; // a damaged archive is verification's verdict, not a 404
      throw new NotFoundException('Archive not found');
    });

    return this.asTenant(tenantId, async () => {
      const existing = await this.checkpoints.findByIdAnyTenant(checkpointId);
      if (existing && existing.status !== TenantCheckpointStatus.FAILED) return existing;
      const row = existing ? await this.retry(existing) : await this.checkpoints.create(this.adoptedRow(tenantId, checkpointId, objectKey));
      const job: CheckpointExportJob = { kind: 'verify-upload', checkpointId, tenantId };
      // Not the upload's job id: a retry must not be swallowed by the kept job of the refused attempt.
      await this.exportQueue.add(JobQueue.TenantCheckpointExport, job, { jobId: `adopt-${checkpointId}-${row.version}`, attempts: 1, removeOnComplete: 100, removeOnFail: 100 });
      this.audit(tenantId, checkpointId, { action: 'TENANT_CHECKPOINT_ADOPTED', objectKey });
      return row;
    });
  }

  async recoverTenant(checkpointId: string, credentials: RecoverTenantCredentials): Promise<RecoveredTenant> {
    const row = await this.checkpoints.findByIdAnyTenant(checkpointId);
    if (!row) throw new NotFoundException('Checkpoint not found');
    if (row.status !== TenantCheckpointStatus.READY || !row.objectKey) {
      throw new ConflictException({ code: 'CHECKPOINT_NOT_READY', message: 'Only a verified (READY) checkpoint can recover a tenant.' });
    }
    const snapshot = await this.tenantSnapshot(row);
    const tenantKey = String(snapshot.key);
    if (snapshot.id !== row.tenantId) throw new ConflictException({ code: 'CHECKPOINT_TENANT_MISMATCH', message: 'The checkpoint does not describe its own tenant.' });

    const result = await checkBreakGlass({
      operation: RECOVER_BREAK_GLASS_OPERATION,
      expectedName: tenantKey,
      userId: this.requestUserId,
      credentials,
      loadPasswordHash: async () => ((await this.users.findById(this.requestUserId as string)) as unknown as { password: string }).password,
      verifyPassword: (password, hash) => this.crypto.verify(password, hash),
    });
    if (!result.ok) {
      this.audit(row.tenantId, checkpointId, { action: 'TENANT_RECOVERY_REFUSED', outcome: result.outcome });
      throw result.error;
    }

    const query = this.sqlQuery();
    // Soft-deleted rows count: they still hold the id and the key.
    const taken = await query<{ id: string }>(`SELECT "id" FROM core."Tenant" WHERE "id" = $1 OR "key" = $2`, [row.tenantId, tenantKey]);
    if (taken.length) throw new ConflictException({ code: 'TENANT_ALREADY_EXISTS', message: 'A tenant with this id or key already exists.' });
    await this.insertTenant(snapshot, query);

    this.audit(row.tenantId, checkpointId, { action: 'TENANT_RECOVERED_FROM_CHECKPOINT', tenantKey });
    return { tenantId: row.tenantId, tenantKey, tenantName: String(snapshot.name), checkpointId, notRestored: NOT_RESTORED };
  }

  /** Reads no more of the object than its header. */
  private async headerOf(objectKey: string): Promise<CheckpointHeader> {
    const source = await this.store.openReadStream(objectKey);
    try {
      return (await readHeader(source)).header;
    } finally {
      source.destroy();
    }
  }

  /** `tenant.json` is the archive's first entry, so this stops long before the table data. */
  private async tenantSnapshot(row: TenantCheckpointEntity): Promise<Record<string, unknown>> {
    const envelope = row.keyEnvelope as unknown as KeyEnvelope;
    const dataKey = await this.sealing.unwrapPlatform(envelope.platform);
    const source = await this.store.openReadStream(row.objectKey as string);
    try {
      const reader = await openArchive(source, dataKey);
      for await (const entry of reader.entries()) {
        if (entry.name !== 'tenant.json') break;
        return JSON.parse((await readAll(entry.body)).toString('utf8')) as Record<string, unknown>;
      }
      throw new ConflictException({ code: 'CHECKPOINT_TENANT_MISSING', message: 'The checkpoint does not describe a tenant.' });
    } finally {
      dataKey.fill(0);
      source.destroy();
    }
  }

  /** Only columns both sides have: a column added since the checkpoint takes its default. */
  private async insertTenant(snapshot: Record<string, unknown>, query: SqlQuery): Promise<void> {
    const live = await query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'Tenant' ORDER BY ordinal_position`);
    const columns = live.map((c) => c.column_name).filter((c) => c in snapshot);
    const list = columns.map((c) => `"${c}"`).join(', ');
    await query(`INSERT INTO core."Tenant" (${list}) SELECT ${list} FROM json_populate_record(NULL::core."Tenant", $1::json)`, [JSON.stringify(snapshot)]);
  }

  private adoptedRow(tenantId: string, checkpointId: string, objectKey: string): TenantCheckpointEntity {
    return TenantCheckpointFactory.CreateTenantCheckpoint({
      id: checkpointId,
      tenantId,
      label: 'Adopted from the checkpoint bucket',
      kind: TenantCheckpointKind.MANUAL,
      origin: TenantCheckpointOrigin.UPLOADED,
      status: TenantCheckpointStatus.PENDING,
      objectKey,
      metaData: { adopted: true },
      createdBy: this.requestUserId,
    });
  }

  private async retry(row: TenantCheckpointEntity): Promise<TenantCheckpointEntity> {
    const patched = await patchCheckpoint(this.checkpoints, row.id, (live) => {
      if (live.status !== TenantCheckpointStatus.FAILED) return false;
      live.status = TenantCheckpointStatus.PENDING;
      live.failureReason = null;
      live.failureDetail = null;
      live.finishedAt = null;
    });
    return patched ?? row;
  }

  private sqlQuery(): SqlQuery {
    return async <T = Record<string, unknown>>(sql: string, params: readonly unknown[] = []) =>
      (await this.databaseService.baseClient.$queryRawUnsafe(sql, ...params)) as T[];
  }

  private asTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    return this.clsService.run({ ifNested: 'inherit' }, async () => {
      this.clsService.set('tenantId', tenantId);
      this.clsService.set('user', createWorkerSession({ tenantId, kind: 'tenant-checkpoint-bulk' }) as never);
      return work();
    });
  }

  private audit(tenantId: string, checkpointId: string, data: Record<string, unknown>): void {
    this.eventEmitter.emit(SysEventType.ResourceUpdated, {
      responsibleEntityId: this.requestUserId ?? undefined,
      resourceType: ResourceType.TenantCheckpoint,
      resourceId: checkpointId,
      tenantId,
      forceAuditLog: true,
      data,
    });
  }
}

async function readAll(body: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of body) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}
