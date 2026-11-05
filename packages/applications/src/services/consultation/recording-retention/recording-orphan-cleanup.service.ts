import { createHash } from 'node:crypto';
import {
  AudioRecordingRepository,
  ConsultationRepository,
  MediaRepository,
  ResourceType,
  SysEventType,
  TenantBucketRepository,
  TranscriptionJobRepository,
} from '@arcaai/domains';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { BlobStorageProviderFactory } from '../../baseServices/storage/providers/blob-storage.provider.factory';
import type { BlobObjectSummary, IBlobStorageProvider } from '../../baseServices/storage/providers/IBlobStorageProvider';
import { SYSTEM_TENANT_ID } from '../../workflow-invariant-rule/system-tenant';
import { findInChunks, groupRecordingFolders, parseSessionMetadata, type RecordingFolder } from './recording-folders';

const LIST_PAGE_SIZE = 1000;
const RECORDINGS_BUCKET_PREFIX = 'hope-recordings-';

export type RecordingCleanupDeleteReason = 'consultation_gone' | 'no_consultation_id' | 'no_metadata' | 'job_gone';
export type RecordingCleanupKeepReason =
  'too_new' | 'has_job' | 'registered' | 'media_row' | 'consultation_exists' | 'metadata_unreadable' | 'tenant_mismatch' | 'unknown_layout';

/** Why an approved folder was left: a row now names it, its objects changed, or it could not be checked. */
export type RecordingCleanupSkipReason = RecordingCleanupKeepReason | 'changed' | 'check_failed';

export type RecordingCleanupOptions = { bucket: string; before: Date } & ({ apply: false } | { apply: true; expectHash: string; actor: string });

export interface RecordingCleanupReport {
  apply: boolean;
  bucket: string;
  tenantId: string | null;
  before: string;
  planHash: string;
  delete: { folders: number; objects: number; bytes: number; byReason: Partial<Record<RecordingCleanupDeleteReason, number>> };
  keep: { folders: number; byReason: Partial<Record<RecordingCleanupKeepReason, number>> };
  folders: { prefix: string; reason: RecordingCleanupDeleteReason; objects: number; bytes: number }[];
  applied?: {
    objectsDeleted: number;
    bytesDeleted: number;
    objectsFailed: number;
    foldersSkipped: number;
    skippedByReason: Partial<Record<RecordingCleanupSkipReason, number>>;
    stillListed: number;
  };
}

/** The bucket no longer matches what was approved: run a new dry run and approve that. */
export class RecordingCleanupPlanChangedError extends Error {
  override readonly name = 'RecordingCleanupPlanChangedError';
}

interface Verdict {
  folder: RecordingFolder;
  remove?: RecordingCleanupDeleteReason;
  keep?: RecordingCleanupKeepReason;
}

/**
 * TASK-1153 — the one-off removal of audio nothing refers to, run by `recording-cleanup.main.ts`.
 *
 * A folder goes only when no job, recording, `Media` row or consultation names it, and all its objects
 * are older than `before`. A dry run writes nothing and prints a hash of the exact objects it
 * would delete: key, size, ETag and time. Apply takes that hash, recomputes the plan and refuses on any
 * difference, then lists and judges each folder again just before deleting it, and skips it if anything
 * moved or could not be checked. The buckets are un-versioned: a delete is final.
 *
 * Objects go through the provider factory, as the deleted-tenant purge does, because a bucket whose
 * tenant is gone has no row for `BlobStorageService` to resolve. Reads run outside any tenant, so a
 * row of any tenant keeps a folder. Reports hold ids, counts and sizes.
 */
@Injectable()
export class RecordingOrphanCleanupService extends BaseService {
  private readonly logger = new Logger(RecordingOrphanCleanupService.name);

  constructor(
    private readonly tenantBuckets: TenantBucketRepository,
    private readonly transcriptionJobs: TranscriptionJobRepository,
    private readonly audioRecordings: AudioRecordingRepository,
    private readonly consultations: ConsultationRepository,
    private readonly media: MediaRepository,
    private readonly providerFactory: BlobStorageProviderFactory,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.AudioRecording);
  }

  async run(options: RecordingCleanupOptions): Promise<RecordingCleanupReport> {
    if (!options.bucket.startsWith(RECORDINGS_BUCKET_PREFIX)) {
      throw new BadRequestException(`${options.bucket} is not a recordings bucket`);
    }
    const row = (await this.tenantBuckets.findAllCrossTenant()).find((bucket) => bucket.name === options.bucket);
    const tenantId = row?.tenantId ?? null;
    const provider = tenantId ? await this.providerFactory.getProviderForBucket(tenantId, options.bucket) : await this.providerFactory.getProvider();

    const folders = groupRecordingFolders(await this.listAll(provider, options.bucket));
    const verdicts = await this.judge(provider, options.bucket, tenantId, folders, options.before);
    const report = this.reportOf(options, tenantId, verdicts);
    if (!options.apply) return report;

    if (report.planHash !== options.expectHash) {
      throw new RecordingCleanupPlanChangedError(`The plan for ${options.bucket} is now ${report.planHash}, not the approved ${options.expectHash}`);
    }
    report.applied = await this.applyPlan(provider, options.bucket, tenantId, verdicts, options.before);
    await this.announce(options.bucket, tenantId, options.actor, report);
    return report;
  }

  private async applyPlan(
    provider: IBlobStorageProvider,
    bucket: string,
    tenantId: string | null,
    verdicts: readonly Verdict[],
    before: Date,
  ): Promise<NonNullable<RecordingCleanupReport['applied']>> {
    const applied: NonNullable<RecordingCleanupReport['applied']> = {
      objectsDeleted: 0,
      bytesDeleted: 0,
      objectsFailed: 0,
      foldersSkipped: 0,
      skippedByReason: {},
      stillListed: 0,
    };
    const attempted = new Set<string>();
    for (const { folder, remove } of verdicts) {
      if (!remove) continue;
      const skip = await this.skipReason(provider, bucket, tenantId, folder, before);
      if (skip) {
        applied.foldersSkipped += 1;
        applied.skippedByReason[skip] = (applied.skippedByReason[skip] ?? 0) + 1;
        continue;
      }
      for (const object of folder.objects) {
        attempted.add(object.key);
        try {
          await provider.deleteObject({ bucket, key: object.key });
          applied.objectsDeleted += 1;
          applied.bytesDeleted += object.size;
        } catch (error) {
          applied.objectsFailed += 1;
          this.logger.error({ message: 'recording_cleanup.delete_failed', bucket, error: error instanceof Error ? error.name : 'unknown' });
        }
      }
    }
    applied.stillListed = (await this.listAll(provider, bucket)).filter((object) => attempted.has(object.key)).length;
    return applied;
  }

  /** The last look at one folder before its delete. A folder that cannot be checked stays. */
  private async skipReason(
    provider: IBlobStorageProvider,
    bucket: string,
    tenantId: string | null,
    folder: RecordingFolder,
    before: Date,
  ): Promise<RecordingCleanupSkipReason | null> {
    try {
      const listed = await this.listAll(provider, bucket, folder.prefix);
      if (linesOf(listed) !== linesOf(folder.objects)) return 'changed';
      const [fresh] = await this.judge(provider, bucket, tenantId, [folder], before);
      return fresh.remove ? null : (fresh.keep ?? 'check_failed');
    } catch (error) {
      this.logger.error({ message: 'recording_cleanup.check_failed', bucket, error: error instanceof Error ? error.name : 'unknown' });
      return 'check_failed';
    }
  }

  /** One verdict per folder. Refers to rows in batches, so a whole bucket costs a few queries. */
  private async judge(
    provider: IBlobStorageProvider,
    bucket: string,
    tenantId: string | null,
    folders: readonly RecordingFolder[],
    before: Date,
  ): Promise<Verdict[]> {
    const idsOf = (...kinds: RecordingFolder['kind'][]) => [
      ...new Set(folders.filter((folder) => kinds.includes(folder.kind)).map((folder) => folder.id)),
    ];
    const sessionIds = idsOf('stream');
    const sessionJobs = await this.idsIn(
      sessionIds,
      (chunk) => this.transcriptionJobs.findAll({ filters: { streamSessionId: { in: chunk } } as never }),
      (job) => job.streamSessionId,
    );
    const batchJobs = await this.idsIn(
      idsOf('job'),
      (chunk) => this.transcriptionJobs.findAll({ filters: { id: { in: chunk } } as never }),
      (job) => job.id,
    );
    const recordings = await this.idsIn(
      sessionIds,
      (chunk) => this.audioRecordings.findAll({ filters: { sttSessionId: { in: chunk } } as never }),
      (audio) => audio.sttSessionId,
    );

    const metadata = new Map<string, ReturnType<typeof parseSessionMetadata>>();
    for (const folder of folders) {
      if (folder.metadataKey) metadata.set(folder.prefix, await this.readMetadata(provider, bucket, folder.metadataKey));
    }
    const consultationIds = [
      ...new Set([
        ...idsOf('consultation', 'attachment'),
        ...[...metadata.values()].flatMap((entry) => (entry?.consultationId ? [entry.consultationId] : [])),
      ]),
    ];
    const consultations = await this.idsIn(
      consultationIds,
      (chunk) => this.consultations.findAll({ filters: { id: { in: chunk } } as never }),
      (row) => row.id,
    );

    const uriPrefix = `s3://${bucket}/${folders.length === 1 ? folders[0].prefix : ''}`;
    const mediaRows = await this.media.findAll({ filters: { uri: { startsWith: uriPrefix } } as never });
    const mediaUris = mediaRows.map((row) => row.uri);

    return folders.map((folder) => {
      const verdict = (reason: { remove?: RecordingCleanupDeleteReason; keep?: RecordingCleanupKeepReason }): Verdict => ({ folder, ...reason });
      if (folder.kind === 'unknown') return verdict({ keep: 'unknown_layout' });
      if (!folder.newestAt || folder.newestAt >= before) return verdict({ keep: 'too_new' });
      if (mediaUris.some((uri) => uri?.startsWith(`s3://${bucket}/${folder.prefix}`))) return verdict({ keep: 'media_row' });

      if (folder.kind === 'job') return batchJobs.has(folder.id) ? verdict({ keep: 'has_job' }) : verdict({ remove: 'job_gone' });
      if (folder.kind !== 'stream')
        return consultations.has(folder.id) ? verdict({ keep: 'consultation_exists' }) : verdict({ remove: 'consultation_gone' });

      if (sessionJobs.has(folder.id)) return verdict({ keep: 'has_job' });
      if (recordings.has(folder.id)) return verdict({ keep: 'registered' });
      if (!folder.metadataKey) return verdict({ remove: 'no_metadata' });
      const stored = metadata.get(folder.prefix);
      if (!stored) return verdict({ keep: 'metadata_unreadable' });
      if (tenantId && stored.tenantId && stored.tenantId !== tenantId) return verdict({ keep: 'tenant_mismatch' });
      if (!stored.consultationId) return verdict({ remove: 'no_consultation_id' });
      return consultations.has(stored.consultationId) ? verdict({ keep: 'consultation_exists' }) : verdict({ remove: 'consultation_gone' });
    });
  }

  private async idsIn<T>(
    ids: readonly string[],
    read: (chunk: string[]) => Promise<T[]>,
    idOf: (row: T) => string | null | undefined,
  ): Promise<Set<string>> {
    return new Set((await findInChunks(ids, read)).flatMap((row) => idOf(row) ?? []));
  }

  private reportOf(options: RecordingCleanupOptions, tenantId: string | null, verdicts: readonly Verdict[]): RecordingCleanupReport {
    const report: RecordingCleanupReport = {
      apply: options.apply,
      bucket: options.bucket,
      tenantId,
      before: options.before.toISOString(),
      planHash: '',
      delete: { folders: 0, objects: 0, bytes: 0, byReason: {} },
      keep: { folders: 0, byReason: {} },
      folders: [],
    };
    const lines: string[] = [];
    for (const { folder, remove, keep } of verdicts) {
      if (keep) {
        report.keep.folders += 1;
        report.keep.byReason[keep] = (report.keep.byReason[keep] ?? 0) + 1;
      }
      if (!remove) continue;
      report.delete.folders += 1;
      report.delete.objects += folder.objects.length;
      report.delete.bytes += folder.bytes;
      report.delete.byReason[remove] = (report.delete.byReason[remove] ?? 0) + 1;
      report.folders.push({ prefix: folder.prefix, reason: remove, objects: folder.objects.length, bytes: folder.bytes });
      lines.push(...folder.objects.map(lineOf));
    }
    report.planHash = createHash('sha256')
      .update(`${options.bucket}\n${lines.sort().join('\n')}`)
      .digest('hex');
    return report;
  }

  /** Awaited: the process exits straight after this, and the audit job must be on its queue by then. */
  private announce(bucket: string, tenantId: string | null, actor: string, report: RecordingCleanupReport): Promise<void> {
    return this.clsService.run(async () => {
      this.clsService.set('tenantId' as never, (tenantId ?? SYSTEM_TENANT_ID) as never);
      await this.eventEmitter.emitAsync(
        SysEventType.ResourceDeleted,
        this.sysEventEnvelope(SysEventType.ResourceDeleted, {
          resourceId: bucket,
          data: {
            type: 'RECORDING_ORPHAN_CLEANUP',
            ticket: 'TASK-1153',
            actor,
            bucket,
            planHash: report.planHash,
            before: report.before,
            ...report.applied,
          },
        }),
      );
    });
  }

  private async readMetadata(provider: IBlobStorageProvider, bucket: string, key: string): Promise<ReturnType<typeof parseSessionMetadata>> {
    try {
      return parseSessionMetadata(await provider.getObject({ bucket, key }));
    } catch (error) {
      this.logger.warn({ message: 'recording_cleanup.metadata_unreadable', bucket, error: error instanceof Error ? error.name : 'unknown' });
      return null;
    }
  }

  private async listAll(provider: IBlobStorageProvider, bucket: string, prefix?: string): Promise<BlobObjectSummary[]> {
    const objects: BlobObjectSummary[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await provider.listObjects({ bucket, prefix, continuationToken, maxKeys: LIST_PAGE_SIZE });
      objects.push(...page.objects);
      continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
    } while (continuationToken);
    return objects;
  }
}

function lineOf(object: BlobObjectSummary): string {
  return `${object.key}\t${object.size}\t${object.etag ?? ''}\t${object.lastModified?.toISOString() ?? ''}`;
}

function linesOf(objects: readonly BlobObjectSummary[]): string {
  return objects.map(lineOf).sort().join('\n');
}
