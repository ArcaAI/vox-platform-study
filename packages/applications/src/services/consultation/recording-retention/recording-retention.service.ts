import {
  ConsultationEntity,
  ConsultationRepository,
  ConsultationStatus,
  ResourceStatusType,
  ResourceType,
  SysEventType,
  TenantBucketEntity,
  TenantBucketPurpose,
  TenantBucketRepository,
  TranscriptionJobEntity,
  TranscriptionJobRepository,
  TranscriptionJobStatus,
} from '@arcaai/domains';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { IRedisCacheService } from '../../baseServices/redis/redis-cache.service';
import { IBlobStorageService } from '../../baseServices/storage/IBlobStorageService';
import {
  isRecordingRetentionWindow,
  RECORDINGS_RETENTION_BOUNDS,
  RECORDINGS_RETENTION_DAYS_KEY,
} from '../../settings-registry/descriptors/recordings.descriptors';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import { findInChunks, groupRecordingFolders, parseSessionMetadata, type RecordingFolder } from './recording-folders';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const LIST_PAGE_SIZE = 1000;
const LOCK_KEY = 'recording-retention:lock';
const LOCK_TTL_SECONDS = 60 * 60;
const ACTIVE_JOB_STATUSES: readonly TranscriptionJobStatus[] = [TranscriptionJobStatus.QUEUED, TranscriptionJobStatus.PROCESSING];
const ACTIVE_CONSULTATION_STATUSES: readonly ConsultationStatus[] = [ConsultationStatus.RECORDING, ConsultationStatus.PAUSED];

export interface RecordingRetentionTenantReport {
  tenantId: string;
  bucket: string;
  skipped?: 'KEEP' | 'SETTING_UNREADABLE' | 'SETTING_INVALID' | 'FAILED';
  retentionDays?: number;
  foldersDeleted: number;
  objectsDeleted: number;
  bytesDeleted: number;
  objectsFailed: number;
  consultationsExpired: number;
  tenantMismatch: number;
  metadataUnreadable: number;
}

export interface RecordingRetentionResult {
  skipped?: 'locked';
  tenants: RecordingRetentionTenantReport[];
}

/** A folder past its window, and the consultation whose manifest records that, if any. */
interface Expiring {
  folder: RecordingFolder;
  consultationId?: string;
}

/**
 * TASK-1153 — expires stored session audio past `recordings.retentionDays`, resolved tenant, then
 * platform default. The default is to keep, so nothing happens until an admin sets a window.
 *
 * A daily sweep rather than a bucket lifecycle rule: a rule cannot see a consultation's state and
 * leaves no record. It walks each enabled AUDIO bucket, because a session's folder can outlive or
 * predate its rows. An attached recording's clock is its consultation's later of `closedAt` and
 * `lastActivityAt`, so reopening restarts it. A folder with no consultation goes by its newest
 * object. `LastModified` can only be later than the audio's real time, so the rule errs towards keeping.
 *
 * The manifest is marked before the objects go, so a part is never signed after its object is
 * deleted, and a stopped run is finished by the next one. Rows stay: consultation, job, transcript.
 *
 * Unlike the other purges a window it cannot read is never replaced by a default: that tenant is
 * skipped. Reads run outside any tenant, so a folder whose job is another tenant's can be refused;
 * storage and manifest writes are pinned to the bucket's tenant. Logs hold ids and counts only.
 */
@Injectable()
export class RecordingRetentionService extends BaseService {
  private readonly logger = new Logger(RecordingRetentionService.name);
  now: () => Date = () => new Date();

  constructor(
    private readonly tenantBuckets: TenantBucketRepository,
    private readonly transcriptionJobs: TranscriptionJobRepository,
    private readonly consultations: ConsultationRepository,
    private readonly settings: TenantSettingsService,
    @Inject(IBlobStorageService) private readonly blob: IBlobStorageService,
    @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord: Pick<ITranscriptRecordService, 'expireRecordingParts'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: IRedisCacheService,
  ) {
    super(eventEmitter, clsService, ResourceType.AudioRecording);
  }

  @Cron('15 5 * * *', { name: 'recording-retention' })
  async retention(): Promise<void> {
    await this.purgeExpired().catch((error) =>
      this.logger.error({ message: 'recording_retention.failed', error: error instanceof Error ? error.name : 'unknown' }),
    );
  }

  async purgeExpired(): Promise<RecordingRetentionResult> {
    if (!(await this.acquireLock())) return { skipped: 'locked', tenants: [] };
    try {
      const buckets = (await this.tenantBuckets.findAllCrossTenant()).filter(
        (bucket) => bucket.purpose === TenantBucketPurpose.AUDIO && bucket.resourceStatus === ResourceStatusType.ENABLED,
      );
      const tenants: RecordingRetentionTenantReport[] = [];
      for (const bucket of buckets) {
        const report = emptyReport(bucket);
        try {
          await this.sweepBucket(bucket, report);
        } catch (error) {
          report.skipped = 'FAILED';
          this.logger.error({
            message: 'recording_retention.bucket_failed',
            tenantId: bucket.tenantId,
            error: error instanceof Error ? error.name : 'unknown',
          });
        }
        tenants.push(report);
      }
      return { tenants };
    } finally {
      await this.releaseLock();
    }
  }

  private async sweepBucket(bucket: TenantBucketEntity, report: RecordingRetentionTenantReport): Promise<void> {
    const days = this.windowOf(bucket.tenantId, report);
    if (days === null) return;
    report.retentionDays = days;
    const cutoff = new Date(this.now().getTime() - days * MS_PER_DAY);

    const folders = groupRecordingFolders(await this.listAll(bucket)).filter(
      (folder) => ['stream', 'job', 'consultation'].includes(folder.kind) && folder.newestAt !== null && folder.newestAt < cutoff,
    );
    if (folders.length === 0) return;

    const expiring = await this.expiringFolders(bucket, folders, cutoff, report);
    await this.pinned(bucket.tenantId, async () => {
      for (const group of this.byConsultation(expiring)) {
        const sttSessionIds = group.filter(({ folder }) => folder.kind === 'stream').map(({ folder }) => folder.id);
        const consultationId = group[0].consultationId;
        if (consultationId && sttSessionIds.length > 0) {
          await this.transcriptRecord.expireRecordingParts({ consultationId, sttSessionIds });
          report.consultationsExpired += 1;
        }
        for (const { folder } of group) await this.deleteFolder(bucket.name, folder, report);
      }
      if (report.objectsDeleted > 0) {
        this.broadcastSysEvent(SysEventType.ResourceDeleted, {
          resourceId: bucket.id,
          data: {
            type: 'RECORDING_RETENTION',
            bucket: bucket.name,
            retentionDays: days,
            foldersDeleted: report.foldersDeleted,
            objectsDeleted: report.objectsDeleted,
            bytesDeleted: report.bytesDeleted,
          },
        });
      }
    });
  }

  /** Which of these old folders may go. Anything active, inside its window or not provably this tenant's stays. */
  private async expiringFolders(
    bucket: TenantBucketEntity,
    folders: readonly RecordingFolder[],
    cutoff: Date,
    report: RecordingRetentionTenantReport,
  ): Promise<Expiring[]> {
    const jobsOf = (field: string, ids: string[]) =>
      findInChunks(ids, (chunk) => this.transcriptionJobs.findAll({ filters: { [field]: { in: chunk } } as never }));
    const sessionJobs = await jobsOf(
      'streamSessionId',
      folders.filter((folder) => folder.kind === 'stream').map((folder) => folder.id),
    );
    const batchJobs = await jobsOf(
      'id',
      folders.filter((folder) => folder.kind === 'job').map((folder) => folder.id),
    );
    const jobOf = new Map<string, TranscriptionJobEntity>([
      ...sessionJobs.map((job): [string, TranscriptionJobEntity] => [`stream:${job.streamSessionId}`, job]),
      ...batchJobs.map((job): [string, TranscriptionJobEntity] => [`job:${job.id}`, job]),
    ]);

    const named: { folder: RecordingFolder; consultationId?: string }[] = [];
    for (const folder of folders) {
      const job = jobOf.get(`${folder.kind}:${folder.id}`);
      if (job && job.tenantId !== bucket.tenantId) {
        report.tenantMismatch += 1;
        continue;
      }
      if (job && ACTIVE_JOB_STATUSES.includes(job.status)) continue;
      let consultationId = folder.kind === 'consultation' ? folder.id : (job?.consultationId ?? undefined);
      if (!consultationId && folder.metadataKey) {
        const metadata = await this.readMetadata(bucket, folder.metadataKey);
        if (!metadata) {
          report.metadataUnreadable += 1;
          continue;
        }
        if (metadata.tenantId && metadata.tenantId !== bucket.tenantId) {
          report.tenantMismatch += 1;
          continue;
        }
        consultationId = metadata.consultationId;
      }
      named.push({ folder, consultationId });
    }

    const consultationIds = [...new Set(named.flatMap(({ consultationId }) => (consultationId ? [consultationId] : [])))];
    const consultations = new Map(
      (await findInChunks(consultationIds, (chunk) => this.consultations.findAll({ filters: { id: { in: chunk } } as never }))).map((row) => [
        row.id,
        row,
      ]),
    );
    const activeConsultations = new Set(
      (await jobsOf('consultationId', consultationIds)).filter((job) => ACTIVE_JOB_STATUSES.includes(job.status)).map((job) => job.consultationId),
    );

    const expiring: Expiring[] = [];
    for (const { folder, consultationId } of named) {
      const consultation = consultationId ? consultations.get(consultationId) : undefined;
      if (!consultation) {
        expiring.push({ folder });
      } else if (consultation.tenantId !== bucket.tenantId) {
        report.tenantMismatch += 1;
      } else if (!activeConsultations.has(consultation.id) && this.isPastWindow(consultation, cutoff)) {
        expiring.push({ folder, consultationId: consultation.id });
      }
    }
    return expiring;
  }

  private isPastWindow(consultation: ConsultationEntity, cutoff: Date): boolean {
    if (ACTIVE_CONSULTATION_STATUSES.includes(consultation.status)) return false;
    const times = [consultation.closedAt, consultation.lastActivityAt].filter((at): at is Date => at instanceof Date);
    return times.length > 0 && times.every((at) => at < cutoff);
  }

  /** One group per consultation, so its manifest is written once; each other folder alone. */
  private byConsultation(expiring: readonly Expiring[]): Expiring[][] {
    const groups = new Map<string, Expiring[]>();
    for (const entry of expiring) {
      const key = entry.consultationId ?? `folder:${entry.folder.prefix}`;
      groups.set(key, [...(groups.get(key) ?? []), entry]);
    }
    return [...groups.values()];
  }

  /** A failed delete is left for the next run: the folder is listed again tomorrow. */
  private async deleteFolder(bucket: string, folder: RecordingFolder, report: RecordingRetentionTenantReport): Promise<void> {
    let failed = 0;
    for (const object of folder.objects) {
      try {
        await this.blob.deleteObject({ bucket, key: object.key });
        report.objectsDeleted += 1;
        report.bytesDeleted += object.size;
      } catch (error) {
        failed += 1;
        // The error's name only: a storage message can quote the key.
        this.logger.warn({ message: 'recording_retention.delete_failed', bucket, error: error instanceof Error ? error.name : 'unknown' });
      }
    }
    report.objectsFailed += failed;
    if (failed === 0) report.foldersDeleted += 1;
  }

  /** The window, or null with the reason on the report. Never a default in place of an unreadable value. */
  private windowOf(tenantId: string, report: RecordingRetentionTenantReport): number | null {
    let value: unknown;
    try {
      value = this.settings.resolve<unknown>(RECORDINGS_RETENTION_DAYS_KEY, tenantId).value;
    } catch (error) {
      report.skipped = 'SETTING_UNREADABLE';
      this.logger.error({ message: 'recording_retention.setting_unreadable', tenantId, error: error instanceof Error ? error.name : 'unknown' });
      return null;
    }
    if (!isRecordingRetentionWindow(value)) {
      report.skipped = 'SETTING_INVALID';
      this.logger.error({ message: 'recording_retention.setting_invalid', tenantId });
      return null;
    }
    if (value === RECORDINGS_RETENTION_BOUNDS.keep) {
      report.skipped = 'KEEP';
      return null;
    }
    return value;
  }

  private async readMetadata(bucket: TenantBucketEntity, key: string): Promise<{ tenantId?: string; consultationId?: string } | null> {
    try {
      return parseSessionMetadata(await this.pinned(bucket.tenantId, () => this.blob.getObject({ bucket: bucket.name, key })));
    } catch {
      return null;
    }
  }

  private listAll(bucket: TenantBucketEntity) {
    return this.pinned(bucket.tenantId, async () => {
      const objects = [];
      let continuationToken: string | undefined;
      do {
        const page = await this.blob.listObjects({ bucket: bucket.name, continuationToken, maxKeys: LIST_PAGE_SIZE });
        objects.push(...page.objects);
        continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
      } while (continuationToken);
      return objects;
    });
  }

  private pinned<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    return this.clsService.run(async () => {
      this.clsService.set('tenantId' as never, tenantId as never);
      return work();
    });
  }

  private async acquireLock(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const reply = await this.redis.eval("return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])", 1, LOCK_KEY, 'held', LOCK_TTL_SECONDS);
      return reply === 'OK';
    } catch {
      return true;
    }
  }

  private async releaseLock(): Promise<void> {
    if (!this.redis) return;
    // swallow-ok: the lock carries a TTL; a failed release only delays the next run until it lapses.
    await this.redis.del(LOCK_KEY).catch(() => undefined);
  }
}

function emptyReport(bucket: TenantBucketEntity): RecordingRetentionTenantReport {
  return {
    tenantId: bucket.tenantId,
    bucket: bucket.name,
    foldersDeleted: 0,
    objectsDeleted: 0,
    bytesDeleted: 0,
    objectsFailed: 0,
    consultationsExpired: 0,
    tenantMismatch: 0,
    metadataUnreadable: 0,
  };
}
