import {
  AudioRecordingEntity,
  AudioRecordingFactory,
  AudioRecordingRepository,
  CaptureMode,
  ConsultationEntity,
  ConsultationRepository,
  ConsultationStatus,
  ContextItemEntity,
  ContextItemFactory,
  ContextItemRepository,
  MediaFactory,
  MediaRepository,
  ResourceType,
  SysEventType,
  TenantBucketEntity,
  TenantBucketPurpose,
  TenantBucketRepository,
  TenantFrontendConfigRepository,
  TranscriptionJobEntity,
  TranscriptionJobRepository,
  TranscriptionJobStatus,
  TranscriptionJobType,
} from '@arcaai/domains';
import { STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY } from '@arcaai/types';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { IBlobStorageService } from '../../baseServices/storage/IBlobStorageService';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { captureModeToDualCapture } from '../../tenant-frontend-config/capture-mode.translation';
import { recordingManifestOf } from '../history/consultation-recording';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import {
  chooseStoredSide,
  indexStoredSessions,
  parseWavHeader,
  type RecordingSide,
  type StoredSession,
  type StoredWav,
  WAV_HEADER_BYTES,
  wavDurationMs,
  type WavFormat,
} from './recording-backfill.plan';

const WAV_CODEC = 'pcm_s16le';
const LIST_PAGE_SIZE = 1000;
const ACTIVE_JOB_STATUSES: readonly TranscriptionJobStatus[] = [TranscriptionJobStatus.QUEUED, TranscriptionJobStatus.PROCESSING];
const ACTIVE_CONSULTATION_STATUSES: readonly ConsultationStatus[] = [ConsultationStatus.RECORDING, ConsultationStatus.PAUSED];

export interface RecordingBackfillOptions {
  apply: boolean;
  tenantId?: string;
  consultationId?: string;
  /** At most this many consultations written or planned, per tenant. */
  limit?: number;
}

export interface RecordingBackfillTenantReport {
  tenantId: string;
  bucket: string;
  skipped?: 'CAPTURE_NONE' | 'CAPTURE_SETTING_UNREADABLE';
  folders: number;
  sessions: {
    alreadyRegistered: number;
    pending: number;
    registered: number;
    noConsultation: number;
    tenantMismatch: number;
    noAudio: number;
    unreadableWav: number;
    sideMismatch: number;
    jobWithoutAudio: number;
  };
  consultations: { pending: number; written: number; active: number; failed: number };
  audioMs: number;
  bytes: number;
  failures: { consultationId: string; error: string }[];
}

export interface RecordingBackfillReport {
  apply: boolean;
  tenants: RecordingBackfillTenantReport[];
}

interface CaptureSides {
  raw: boolean;
  processed: boolean;
}

/** A stored session once its folder has been read: what its part will be. */
interface PlannedSession {
  sttSessionId: string;
  startedAt: Date;
  encounterSeq: number;
  primary: RecordingSide;
  durationMs: number;
  format: WavFormat;
  sides: Partial<Record<RecordingSide, StoredWav>>;
  bytes: number;
  createdBy?: string | null;
}

interface SessionRef {
  session: StoredSession;
  job?: TranscriptionJobEntity;
  startedAt: Date;
}

/**
 * TASK-1152 — makes streamed consultations recorded before TASK-1151 playable.
 *
 * Registers the WAVs each session already left in its tenant's bucket: no object is written, moved or
 * deleted. Writes nothing without `apply`. Safe to re-run, whatever a previous run reached: rows are
 * found before they are created, and the manifest is written last.
 *
 * Discovery reads jobs and buckets across tenants, in no tenant context, so a folder whose job
 * belongs to another tenant can be refused. Each consultation's reads and writes run pinned to its
 * tenant.
 */
@Injectable()
export class RecordingBackfillService extends BaseService {
  private readonly logger = new Logger(RecordingBackfillService.name);

  constructor(
    private readonly tenantBuckets: TenantBucketRepository,
    private readonly transcriptionJobs: TranscriptionJobRepository,
    private readonly consultations: ConsultationRepository,
    private readonly contextItems: ContextItemRepository,
    private readonly audioRecordings: AudioRecordingRepository,
    private readonly media: MediaRepository,
    private readonly frontendConfigs: TenantFrontendConfigRepository,
    @Inject(EffectiveSettingsService) private readonly effectiveSettings: Pick<EffectiveSettingsService, 'resolveEffective'>,
    @Inject(IBlobStorageService) private readonly blob: IBlobStorageService,
    @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord: Pick<ITranscriptRecordService, 'rebuildRecordingManifest'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.AudioRecording);
  }

  async run(options: RecordingBackfillOptions): Promise<RecordingBackfillReport> {
    const buckets = (await this.tenantBuckets.findAllCrossTenant()).filter(
      (bucket) => bucket.purpose === TenantBucketPurpose.AUDIO && (!options.tenantId || bucket.tenantId === options.tenantId),
    );
    // STREAMING rows carry no transcript ciphertext, so this read decrypts nothing.
    const jobs = await this.transcriptionJobs.findAll({ filters: { jobType: TranscriptionJobType.STREAMING } as never });
    const jobBySession = new Map(jobs.filter((job) => job.streamSessionId).map((job) => [job.streamSessionId as string, job]));

    const tenants: RecordingBackfillTenantReport[] = [];
    for (const bucket of buckets) {
      tenants.push(await this.runBucket(bucket, jobs, jobBySession, options));
    }
    return { apply: options.apply, tenants };
  }

  private async runBucket(
    bucket: TenantBucketEntity,
    jobs: readonly TranscriptionJobEntity[],
    jobBySession: ReadonlyMap<string, TranscriptionJobEntity>,
    options: RecordingBackfillOptions,
  ): Promise<RecordingBackfillTenantReport> {
    const report = emptyReport(bucket);
    const sides = await this.pinned(bucket.tenantId, () => this.captureSides(bucket.tenantId, report));
    if (!sides) return report;

    const stored = indexStoredSessions(await this.listAll(bucket.name));
    report.folders = stored.size;
    for (const job of jobs) {
      const inScope =
        job.tenantId === bucket.tenantId && job.consultationId && (!options.consultationId || job.consultationId === options.consultationId);
      if (inScope && !stored.has(job.streamSessionId as string)) report.sessions.jobWithoutAudio += 1;
    }

    const byConsultation = new Map<string, SessionRef[]>();
    for (const session of stored.values()) {
      const target = await this.targetOf(bucket, session, jobBySession.get(session.sttSessionId), report);
      if (!target) continue;
      if (options.consultationId && target.consultationId !== options.consultationId) continue;
      byConsultation.set(target.consultationId, [...(byConsultation.get(target.consultationId) ?? []), target.ref]);
    }

    let handled = 0;
    for (const [consultationId, refs] of [...byConsultation].sort(([a], [b]) => a.localeCompare(b))) {
      if (options.limit !== undefined && handled >= options.limit) break;
      try {
        const counted = await this.pinned(bucket.tenantId, () => this.runConsultation(bucket, consultationId, refs, jobs, sides, options, report));
        if (counted) handled += 1;
      } catch (error) {
        // The report holds the error's name only: its message may quote a stored value.
        report.consultations.failed += 1;
        report.failures.push({ consultationId, error: error instanceof Error ? error.name : 'Unknown' });
        this.logger.error({
          message: 'recording_backfill.consultation_failed',
          consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return report;
  }

  /** The consultation a stored session belongs to: its job's, or its `metadata.json`'s when the job names none. */
  private async targetOf(
    bucket: TenantBucketEntity,
    session: StoredSession,
    job: TranscriptionJobEntity | undefined,
    report: RecordingBackfillTenantReport,
  ): Promise<{ consultationId: string; ref: SessionRef } | null> {
    if (job && job.tenantId !== bucket.tenantId) {
      report.sessions.tenantMismatch += 1;
      return null;
    }
    if (job?.consultationId) return { consultationId: job.consultationId, ref: { session, job, startedAt: job.createdAt } };

    const metadata = await this.readMetadata(bucket.name, session);
    if (metadata?.tenantId && metadata.tenantId !== bucket.tenantId) {
      report.sessions.tenantMismatch += 1;
      return null;
    }
    if (!metadata?.consultationId) {
      report.sessions.noConsultation += 1;
      return null;
    }
    return { consultationId: metadata.consultationId, ref: { session, job, startedAt: job?.createdAt ?? metadata.createdAt ?? new Date(0) } };
  }

  /** `true` when this consultation had something to do, so it counts against `limit`. */
  private async runConsultation(
    bucket: TenantBucketEntity,
    consultationId: string,
    refs: readonly SessionRef[],
    jobs: readonly TranscriptionJobEntity[],
    sides: CaptureSides,
    options: RecordingBackfillOptions,
    report: RecordingBackfillTenantReport,
  ): Promise<boolean> {
    const consultation = await this.consultations.findByIdOrNull(consultationId);
    if (!consultation) {
      report.sessions.noConsultation += refs.length;
      return false;
    }
    if (consultation.tenantId !== bucket.tenantId) {
      report.sessions.tenantMismatch += refs.length;
      return false;
    }

    let container: ContextItemEntity | null = (await this.contextItems.findAudioRecordings(consultationId))[0] ?? null;
    const manifest = recordingManifestOf(container?.metaData as Record<string, unknown> | undefined);
    const inManifest = new Set((manifest?.parts ?? []).map((part) => part.sttSessionId));
    const pendingRefs = refs.filter((ref) => !inManifest.has(ref.session.sttSessionId));
    report.sessions.alreadyRegistered += refs.length - pendingRefs.length;
    if (pendingRefs.length === 0) return false;

    const consultationJobs = jobs.filter((job) => job.consultationId === consultationId);
    if (this.isActive(consultation, consultationJobs)) {
      report.consultations.active += 1;
      return false;
    }

    const planned: PlannedSession[] = [];
    for (const ref of pendingRefs) {
      const session = await this.planSession(bucket.name, ref, sides, consultation, report);
      if (session) planned.push(session);
    }
    if (planned.length === 0) return false;

    report.audioMs += planned.reduce((sum, session) => sum + session.durationMs, 0);
    report.bytes += planned.reduce((sum, session) => sum + session.bytes, 0);
    if (!options.apply) {
      report.sessions.pending += planned.length;
      report.consultations.pending += 1;
      return true;
    }

    // The status may have moved since discovery; a live session's part must not race this write.
    const fresh = await this.consultations.findByIdOrNull(consultationId);
    if (!fresh || this.isActive(fresh, consultationJobs)) {
      report.consultations.active += 1;
      return false;
    }

    container ??= await this.contextItems.create(ContextItemFactory.CreateAudioRecording(consultation.tenantId, consultationId));
    const newParts: { startedAt: Date; part: Parameters<ITranscriptRecordService['rebuildRecordingManifest']>[0]['parts'][number] }[] = [];
    for (const session of planned) {
      const audio = await this.ensureAudioRecording(bucket.name, container.id, consultation, session);
      newParts.push({
        startedAt: session.startedAt,
        part: {
          audioRecordingId: audio.id,
          mediaId: audio.mediaId,
          encounterSeq: session.encounterSeq,
          sttSessionId: session.sttSessionId,
          durationMs: audio.duration ?? session.durationMs,
        },
      });
    }

    const startOf = (sttSessionId: string | null) =>
      (sttSessionId ? jobs.find((job) => job.streamSessionId === sttSessionId)?.createdAt : undefined) ?? new Date(0);
    const kept = (manifest?.parts ?? []).map((part) => ({
      startedAt: startOf(part.sttSessionId),
      part: {
        audioRecordingId: part.audioRecordingId,
        mediaId: part.mediaId,
        encounterSeq: part.encounterSeq,
        sttSessionId: part.sttSessionId,
        durationMs: part.durationMs,
      },
    }));
    const parts = [...kept, ...newParts]
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime() || (a.part.sttSessionId ?? '').localeCompare(b.part.sttSessionId ?? ''))
      .map((entry) => entry.part);

    await this.transcriptRecord.rebuildRecordingManifest({ consultationId, codec: WAV_CODEC, parts });
    report.sessions.registered += planned.length;
    report.consultations.written += 1;
    return true;
  }

  private isActive(consultation: ConsultationEntity, jobs: readonly TranscriptionJobEntity[]): boolean {
    return ACTIVE_CONSULTATION_STATUSES.includes(consultation.status) || jobs.some((job) => ACTIVE_JOB_STATUSES.includes(job.status));
  }

  /** What this session's part will be, from the WAV headers. Only the first bytes of each are read. */
  private async planSession(
    bucket: string,
    ref: SessionRef,
    sides: CaptureSides,
    consultation: ConsultationEntity,
    report: RecordingBackfillTenantReport,
  ): Promise<PlannedSession | null> {
    const { session, job } = ref;
    const allowed: Partial<Record<RecordingSide, StoredWav>> = {
      ...(sides.raw && session.raw && session.raw.size > WAV_HEADER_BYTES ? { raw: session.raw } : {}),
      ...(sides.processed && session.processed && session.processed.size > WAV_HEADER_BYTES ? { processed: session.processed } : {}),
    };
    if (!allowed.raw && !allowed.processed) {
      report.sessions.noAudio += 1;
      return null;
    }

    const rawFormat = allowed.raw ? parseWavHeader(await this.blob.getObjectRange(bucket, allowed.raw.key, 0, WAV_HEADER_BYTES - 1)) : null;
    const processedFormat = allowed.processed
      ? parseWavHeader(await this.blob.getObjectRange(bucket, allowed.processed.key, 0, WAV_HEADER_BYTES - 1))
      : null;
    if ((allowed.raw && !rawFormat) || (allowed.processed && !processedFormat)) {
      report.sessions.unreadableWav += 1;
      return null;
    }

    const rawMs = allowed.raw && rawFormat ? wavDurationMs(allowed.raw.size, rawFormat) : null;
    const processedMs = allowed.processed && processedFormat ? wavDurationMs(allowed.processed.size, processedFormat) : null;
    const choice = chooseStoredSide({ rawMs, processedMs });
    if (!choice) return null;
    if (choice.mismatch) report.sessions.sideMismatch += 1;

    const durationMs = (choice.primary === 'raw' ? rawMs : processedMs) as number;
    const format = (choice.primary === 'raw' ? rawFormat : processedFormat) as WavFormat;
    const boundEncounter = (job?.metaData as Record<string, unknown> | undefined)?.encounterSeq;
    return {
      sttSessionId: session.sttSessionId,
      startedAt: ref.startedAt,
      // The live path's fallback for a session bound to no encounter.
      encounterSeq: typeof boundEncounter === 'number' ? boundEncounter : consultation.currentEncounterSeq,
      primary: choice.primary,
      durationMs,
      format,
      sides: allowed,
      bytes: (allowed.raw?.size ?? 0) + (allowed.processed?.size ?? 0),
      createdBy: job?.createdBy,
    };
  }

  /** The session's row, created with its `Media` rows if a previous run did not get that far. */
  private async ensureAudioRecording(
    bucket: string,
    contextItemId: string,
    consultation: ConsultationEntity,
    session: PlannedSession,
  ): Promise<AudioRecordingEntity> {
    const [existing] = await this.audioRecordings.findAll({ filters: { sttSessionId: session.sttSessionId } as never, limit: 1 });
    if (existing) return existing;

    const rawMediaId = session.sides.raw ? await this.ensureMedia(bucket, consultation.tenantId, session, 'raw', session.sides.raw) : undefined;
    const processedMediaId = session.sides.processed
      ? await this.ensureMedia(bucket, consultation.tenantId, session, 'processed', session.sides.processed)
      : undefined;
    const audio = AudioRecordingFactory.CreateAudioRecording({
      tenantId: consultation.tenantId,
      contextItemId,
      mediaId: (session.primary === 'raw' ? rawMediaId : processedMediaId) as string,
      rawMediaId,
      processedMediaId,
      duration: session.durationMs,
      format: 'wav',
      sampleRate: session.format.sampleRate,
      channels: session.format.channels,
      sequenceNumber: await this.audioRecordings.getNextSequenceNumber(contextItemId),
      recordedAt: session.startedAt,
      encounterSeq: session.encounterSeq,
      sttSessionId: session.sttSessionId,
      codec: WAV_CODEC,
    });
    const saved = await this.audioRecordings.create(audio);
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      responsibleEntityId: session.createdBy ?? undefined,
      data: { type: 'AUDIO_RECORDING', mediaId: saved.mediaId, contextItemId, consultationId: consultation.id },
    });
    return saved;
  }

  private async ensureMedia(bucket: string, tenantId: string, session: PlannedSession, side: RecordingSide, wav: StoredWav): Promise<string> {
    const uri = `s3://${bucket}/${wav.key}`;
    const [existing] = await this.media.findAll({ filters: { uri } as never, limit: 1 });
    if (existing) return existing.id;
    const media = MediaFactory.CreateMedia({
      tenantId,
      name: `${session.sttSessionId}-${side}.wav`,
      uri,
      extension: 'wav',
      mimeType: 'audio/wav',
      size: wav.size,
      hash: '',
    });
    return (await this.media.create(media)).id;
  }

  /**
   * Tenant `captureMode`, else the platform default. `findAll`, not `findByTenant`: that one answers
   * null on any error, which would read a failed query as "no opinion" and register a `NONE` tenant.
   */
  private async captureSides(tenantId: string, report: RecordingBackfillTenantReport): Promise<CaptureSides | null> {
    try {
      const [config] = await this.frontendConfigs.findAll({ filters: { tenantId } });
      const mode =
        config?.captureMode ?? (await this.effectiveSettings.resolveEffective(STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY, { tenantId })).value;
      const flags = captureModeToDualCapture(mode as CaptureMode);
      if (!flags) throw new Error('the capture mode is not one of the known values');
      if (!flags.captureRaw && !flags.captureProcessed) {
        report.skipped = 'CAPTURE_NONE';
        return null;
      }
      return { raw: flags.captureRaw, processed: flags.captureProcessed };
    } catch (error) {
      this.logger.warn({
        message: 'recording_backfill.capture_setting_unreadable',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      report.skipped = 'CAPTURE_SETTING_UNREADABLE';
      return null;
    }
  }

  private async readMetadata(
    bucket: string,
    session: StoredSession,
  ): Promise<{ tenantId?: string; consultationId?: string; createdAt?: Date } | null> {
    if (!session.metadataKey) return null;
    try {
      const parsed = JSON.parse((await this.blob.getObject({ bucket, key: session.metadataKey })).toString('utf8')) as Record<string, unknown>;
      const createdAt = typeof parsed.created_at === 'string' ? new Date(parsed.created_at) : undefined;
      return {
        tenantId: typeof parsed.tenant_id === 'string' ? parsed.tenant_id : undefined,
        consultationId: typeof parsed.consultation_id === 'string' ? parsed.consultation_id : undefined,
        createdAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : undefined,
      };
    } catch (error) {
      this.logger.warn({
        message: 'recording_backfill.metadata_unreadable',
        sttSessionId: session.sttSessionId,
        error: error instanceof Error ? error.name : 'Unknown',
      });
      return null;
    }
  }

  private async listAll(bucket: string): Promise<{ key: string; size: number }[]> {
    const objects: { key: string; size: number }[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await this.blob.listObjects({ bucket, continuationToken, maxKeys: LIST_PAGE_SIZE });
      objects.push(...page.objects);
      continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
    } while (continuationToken);
    return objects;
  }

  private pinned<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    return this.clsService.run(async () => {
      this.clsService.set('tenantId' as never, tenantId as never);
      return work();
    });
  }
}

function emptyReport(bucket: TenantBucketEntity): RecordingBackfillTenantReport {
  return {
    tenantId: bucket.tenantId,
    bucket: bucket.name,
    folders: 0,
    sessions: {
      alreadyRegistered: 0,
      pending: 0,
      registered: 0,
      noConsultation: 0,
      tenantMismatch: 0,
      noAudio: 0,
      unreadableWav: 0,
      sideMismatch: 0,
      jobWithoutAudio: 0,
    },
    consultations: { pending: 0, written: 0, active: 0, failed: 0 },
    audioMs: 0,
    bytes: 0,
    failures: [],
  };
}
