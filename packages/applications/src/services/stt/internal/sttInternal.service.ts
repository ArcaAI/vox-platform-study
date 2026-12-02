import {
  AiActivityKind,
  AiActivityRunStatus,
  AiCapability,
  AiCostBasis,
  AiDeploymentKind,
  AiUsageUnit,
  AudioRecordingFactory,
  AudioRecordingRepository,
  ConsultationRepository,
  ContextItemEntity,
  ContextItemFactory,
  ContextItemRepository,
  ContextItemSource,
  ContextItemType,
  CorePrisma,
  CoreUnitOfWorkService,
  JsonValue,
  MediaFactory,
  MediaRepository,
  ResourceType,
  SysEventType,
  TranscriptionJobEntity,
  TranscriptionJobRepository,
  TranscriptSegmentFactory,
  TranscriptSegmentRepository,
} from '@arcaai/domains';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService, encryptPhiFields, isSttAggregateTranscript, STT_AGGREGATE_SUBTYPE } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IRedisCacheService } from '../../baseServices/redis';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings/IAppSettingsService';
import { STT_BATCH_DEFAULTS, STT_BATCH_MAX_RECLAIMS_KEY } from '../../settings-registry/descriptors/stt-gateway.descriptors';
import { ConsultationPipelineEvent, TranscriptionCreatedPayload } from '../../consultation/events';
import { appendComputeAndByteUnits, IUsageLedgerService, UsageIdempotencyKey, type UsageTrigger } from '../../usageLedger';
import { TranscriptionJobResponse } from '../job/dto';
import { TranscriptionJobDtoMapper } from '../job/transcriptionJob.dto.mapper';
// TASK-999 — which chain entry served, and the ONE definition of transcript size.
import { primaryServedBy, resolveServedBy, type ServedBy } from '../served-by';
import { countTranscriptWords, measureTranscript } from '../transcript-size';
import { ISttInternalService } from './ISttInternalService';
import { computeSegmentOffsets, storedCriticalTermFlags, type TranscriptSegmentInputShape } from '../../consultation/lib/transcript-segments';
import {
  AudioRecordResponse,
  CreateAudioRecordRequest,
  CreateTranscriptRequest,
  InternalCreateMediaRequest,
  InternalCreateMediaResponse,
  InternalCompleteJobRequest,
  InternalFailJobRequest,
  InternalStartJobRequest,
  InternalUpdateProgressRequest,
} from './dto';
import { languageResolutionFromWire } from '../../../common/language';
import { type AiActivityRunInput, IAiActivityRunService, IAiActivityRunServiceToken } from '../../ai-activity-run/IAiActivityRunService';
import {
  IAttachmentTranscriptSink,
  IAttachmentTranscriptSinkToken,
  ITranscriptRecordService,
  ITranscriptRecordServiceToken,
} from '../../consultation/transcript-record/ITranscriptRecordService';
import { sttBatchRunKey, sttStreamRunKey } from '../../consultation/transcript-record/transcript-record.keys';

@Injectable()
export class SttInternalService extends BaseService implements ISttInternalService {
  constructor(
    private readonly jobRepository: TranscriptionJobRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly mediaRepository: MediaRepository,
    private readonly audioRecordingRepository: AudioRecordingRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Optional + trailing so existing positional fixtures
    // keep their arity; when wired, the completed job's resultText/resultMetadata
    // are encrypted before persist (dual-write soak).
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // optional + trailing (same arity-preserving reason) so the
    // ingest can persist per-transcript segments when the repo is wired.
    @Optional()
    @Inject(TranscriptSegmentRepository)
    private readonly transcriptSegmentRepository?: TranscriptSegmentRepository,
    // Optional + trailing (same arity-preserving reason) so
    // existing positional unit fixtures keep their arity. Backs the
    // single-flight idempotency guard around `createStreamingTranscript`
    // (see `withTranscriptIdempotency`). Absent (or a Redis hiccup) ⇒ falls
    // through to the pre-existing `findTranscripts` existence check alone.
    @Optional()
    @Inject(IRedisCacheService)
    private readonly redisCache?: IRedisCacheService,
    // Optional + trailing (same arity-preserving reason).
    // Backs the `transcribe.batch` usage-ledger emission on job completion.
    // This is the DOMAINS `CoreUnitOfWorkService` (its `runInTransaction`
    // is the one production callers actually use — see the outbox drainer),
    // NOT the identically-named, unwired class under `services/baseServices`.
    @Optional() private readonly unitOfWorkService?: CoreUnitOfWorkService,
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedgerService?: IUsageLedgerService,
    // TASK-992 — optional + trailing (the arity-preserving convention above) so
    // existing positional unit fixtures keep working. Supplies the reclaim
    // bound `stt.batch.maxReclaims`; absent, the code default applies.
    @Optional() @Inject(IAppSettingsService) private readonly appSettings?: IAppSettingsService,
    // The consultation record (segments → FULL_TRANSCRIPT, recording manifest). Optional +
    // trailing like everything above; absent, a streaming finalize keeps the aggregate-only
    // behaviour and emits `TranscriptionCreated` itself.
    @Optional() @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord?: ITranscriptRecordService,
    // Lets the attachments feature claim a batch transcription it started (uploaded audio).
    @Optional() @Inject(IAttachmentTranscriptSinkToken) private readonly attachmentTranscriptSink?: IAttachmentTranscriptSink,
    // Durable STT run records (TRANSCRIBE_STREAM / TRANSCRIBE_BATCH). Never fails the caller.
    @Optional() @Inject(IAiActivityRunServiceToken) private readonly activityRuns?: IAiActivityRunService,
    // Reads the consultation's current encounter for a recording part.
    @Optional() private readonly consultationRepository?: ConsultationRepository,
  ) {
    super(eventEmitter, clsService, ResourceType.TranscriptionJob);
  }

  /**
   * persist the ordered transcript segments emitted by STT as
   * TranscriptSegment rows. `text` on each input is used ONLY to resolve the
   * [charStart, charEnd) offsets into the transcript content and is NOT stored
   * (the durable row keeps offsets + timings + speaker, never the PHI text).
   *
   * Segments arrive either on the typed `dto.segments` field or (D8: stop
   * dropping metadata) embedded as `metadata.segments`. Best-effort: a failure
   * here must not fail the transcript ingest, so it is guarded + logged.
   */
  private async persistTranscriptSegments(contextItem: ContextItemEntity, dto: CreateTranscriptRequest): Promise<void> {
    if (!this.transcriptSegmentRepository) return;

    const metaSegments = (dto.metadata as { segments?: TranscriptSegmentInputShape[] } | undefined)?.segments;
    const rawSegments = dto.segments ?? metaSegments;
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) return;

    try {
      // Report (never silently swallow) a segment that resolved to
      // nothing but its ordinal. That was the defect's whole signature: the batch
      // producer sent a text-less, seconds-based, snake_case shape, every field
      // coerced to null, and the ingest wrote ungroundable rows without a murmur.
      // `computeSegmentOffsets` now normalizes both shapes, so reaching this log
      // means a producer sent something genuinely unusable — alert on it.
      const unusable: number[] = [];
      const resolved = computeSegmentOffsets(dto.transcriptText ?? '', rawSegments, (report) => {
        if (unusable.length === 0) {
          this.logger.error(
            `stt.transcript.segment_shape_unusable — contextItem ${contextItem.id}: segment ` +
              `#${report.position} carries no timing, speaker or offsets after normalization ` +
              `(keys: ${report.keys.join(',') || 'none'}). Evidence grounding will find no source ` +
              `for this transcript; check the stt producer payload shape.`,
          );
        }
        unusable.push(report.position);
      });
      if (unusable.length > 0) {
        this.logger.error(
          `stt.transcript.segment_shape_unusable_total — contextItem ${contextItem.id}: ` +
            `${unusable.length}/${resolved.length} segments unusable.`,
        );
      }
      // Batch-insert in ONE createMany round trip (F-14) instead of one
      // INSERT per segment — dozens to hundreds per consult.
      const entities = resolved.map((seg, position) => {
        const entity = TranscriptSegmentFactory.CreateTranscriptSegment({
          tenantId: contextItem.tenantId ?? dto.tenantId ?? '',
          contextItemId: contextItem.id,
          idx: seg.idx,
          t0Ms: seg.t0Ms,
          t1Ms: seg.t1Ms,
          speaker: seg.speaker,
          charStart: seg.charStart,
          charEnd: seg.charEnd,
          createdBy: contextItem.createdBy ?? undefined,
        });
        const flags = rawSegments[position]?.criticalTermFlags;
        // The `_metadata` column is real and the mapper carries it; this entity just declares no accessor.
        if (flags?.length) Object.assign(entity, { metaData: { criticalTermFlags: storedCriticalTermFlags(flags) } });
        return entity;
      });
      await this.transcriptSegmentRepository.createMany(entities);
    } catch (error) {
      this.logger.error(`TranscriptSegment persist skipped for contextItem ${contextItem.id}: ${(error as Error).message}`);
    }
  }

  private readonly logger = new Logger(SttInternalService.name);

  // Single-flight dedup namespace + TTL for the streaming-transcript create
  // path (F-09). 24h mirrors the harness callback idempotency window
  // (`HarnessInternalService.IDEMPOTENCY_TTL`) — long enough to outlive any
  // realistic outbox re-drive/retry window for a single finalize.
  private readonly TRANSCRIPT_IDEMPOTENCY_KEY_PREFIX = 'idempotency:stt-transcript:';
  private readonly TRANSCRIPT_IDEMPOTENCY_TTL = 86400; // 24 hours
  private readonly TRANSCRIPT_LOCK_WAIT_ATTEMPTS = 3;
  private readonly TRANSCRIPT_LOCK_WAIT_MS = 50;

  /**
   * Encrypt PHI on write through the shared env-gated guard: a soft
   * no-op in dev/test (SECRETS_PROVIDER!=vault) but FAIL-CLOSED (throws) in
   * staging/prod (SECRETS_PROVIDER=vault) instead of persisting plaintext-only.
   */
  private async encryptBestEffort(label: string, run: () => Promise<void>): Promise<void> {
    await encryptPhiFields(this.secretsService, label, run, this.logger);
  }

  /**
   * Derive a stable idempotency key for a streaming-transcript create when
   * the caller sent no `Idempotency-Key` header. Mirrors the key shape
   * STT-v2 already sends (`{consultationId}:{sessionId}`,
   * `session_manager.py:_transcript_idempotency_key`), namespaced by tenant.
   * `sessionId` best-effort read from `metadata` (untyped on the DTO); falls
   * back to `tenantId:consultationId` alone when absent.
   */
  private deriveStreamingIdempotencyKey(dto: CreateTranscriptRequest): string {
    return `${dto.tenantId ?? ''}:${dto.consultationId ?? ''}:${this.streamingSessionIdOf(dto) ?? ''}`;
  }

  /** The STT streaming session a finalize names (`metadata.sessionId`), or `null` when it names none. */
  private streamingSessionIdOf(dto: CreateTranscriptRequest): string | null {
    const meta = dto.metadata as Record<string, unknown> | undefined;
    return typeof meta?.sessionId === 'string' && meta.sessionId ? meta.sessionId : null;
  }

  private buildTranscriptIdempotencyKey(tenantId: string, idempotencyKey: string): string {
    return `${this.TRANSCRIPT_IDEMPOTENCY_KEY_PREFIX}${tenantId}:${idempotencyKey}`;
  }

  /**
   * Single-flight guard around `createStreamingTranscript` (F-09): two
   * concurrent finalize calls for the same session (worker restart racing a
   * slow-but-successful call, an outbox re-drive racing the inline attempt)
   * must produce exactly one TRANSCRIPT ContextItem + one
   * `TranscriptionCreated` event.
   *
   *   1. Replay: a prior COMPLETED call's response is cached — return it
   *      without re-running `work`.
   *   2. Lock: a Redis `SET NX` acquires exclusivity for this key. The
   *      winner runs `work` and caches the result. A loser waits briefly for
   *      the winner to finish (polling the cache), then falls through to
   *      `work` regardless — `createStreamingTranscriptInner`'s own
   *      `findTranscripts` existence check is the second layer that returns
   *      the winner's row instead of creating a duplicate.
   *
   * Best-effort: no Redis (or a Redis throw) ⇒ fall through to `work()` —
   * the pre-existing `findTranscripts` check is the sole guard, matching the
   * pre-fix behavior exactly.
   */
  private async withTranscriptIdempotency<T>(tenantId: string, idempotencyKey: string, work: () => Promise<T>): Promise<T> {
    if (!this.redisCache) {
      return work();
    }

    const redisKey = this.buildTranscriptIdempotencyKey(tenantId, idempotencyKey);

    const replay = await this.tryReplayTranscript<T>(redisKey);
    if (replay.hit) {
      return replay.result;
    }

    let acquired = true;
    try {
      const lockResult = await this.redisCache.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        redisKey,
        'in-flight',
        this.TRANSCRIPT_IDEMPOTENCY_TTL,
      );
      acquired = lockResult === 'OK';
    } catch (error) {
      this.logger.warn({
        message: 'Streaming transcript idempotency lock failed — processing normally',
        idempotencyKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (!acquired) {
      // Someone else already holds (or just released) the lock. Give the
      // winner a brief head start to finish + cache its response before
      // falling through to `work()` (whose findTranscripts check is the
      // authoritative second layer).
      for (let attempt = 0; attempt < this.TRANSCRIPT_LOCK_WAIT_ATTEMPTS; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, this.TRANSCRIPT_LOCK_WAIT_MS));
        const retry = await this.tryReplayTranscript<T>(redisKey);
        if (retry.hit) {
          return retry.result;
        }
      }
      return work();
    }

    const result = await work();
    try {
      await this.redisCache.setex(redisKey, this.TRANSCRIPT_IDEMPOTENCY_TTL, JSON.stringify({ done: true, result }));
    } catch (error) {
      this.logger.warn({
        message: 'Streaming transcript idempotency record failed — a race may double-create',
        idempotencyKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return result;
  }

  /**
   * Read back a completed `withTranscriptIdempotency` response, if any.
   * The lock's `SET NX` sentinel value (`'in-flight'`) is not valid JSON for
   * the `{done:true, result}` envelope, so a JSON parse failure is treated as
   * "not yet complete" rather than an error.
   */
  private async tryReplayTranscript<T>(redisKey: string): Promise<{ hit: true; result: T } | { hit: false }> {
    try {
      const cached = await this.redisCache!.get(redisKey);
      if (cached) {
        const parsed = JSON.parse(cached) as { done?: boolean; result?: T };
        if (parsed?.done) {
          this.logger.log({ message: 'Streaming transcript idempotency hit — replaying prior response', redisKey });
          return { hit: true, result: parsed.result as T };
        }
      }
    } catch {
      // Either a Redis hiccup or the in-flight sentinel (not JSON) — treat
      // both as "no completed response yet".
    }
    return { hit: false };
  }

  /**
   * Create a transcript context item from completed transcription.
   *
   * `idempotencyKey` is the caller-supplied `Idempotency-Key` header
   * (`stt-internal.controller.ts`) — read through from the STT-v2 gateway
   * (`gateway.py` sends `{consultationId}:{sessionId}`), forwarded ONLY to
   * the no-job streaming path, which is the one with a real concurrent-finalize
   * TOCTOU risk (see `createStreamingTranscript`). The batch/job path already
   * has a unique job-scoped write target, so it does not need this guard.
   */
  async createTranscript(dto: CreateTranscriptRequest, idempotencyKey?: string): Promise<{ contextItemId: string }> {
    // Streaming finalize has no TranscriptionJob. When no
    // jobId is supplied, persist the transcript keyed directly to the
    // consultation (+ tenant) and skip the job lookup / setContextItem link-back.
    if (!dto.jobId) {
      return this.createStreamingTranscript(dto, idempotencyKey);
    }

    // An uploaded-audio attachment owns its own transcript item: when the sink claims the job,
    // nothing is written here and no `TranscriptionCreated` (auto-summary) fires.
    if (this.attachmentTranscriptSink && (await this.attachmentTranscriptSink.onBatchTranscript({ jobId: dto.jobId, text: dto.transcriptText }))) {
      const claimed = await this.jobRepository.findByIdOrNull(dto.jobId);
      return { contextItemId: claimed?.contextItemId ?? '' };
    }

    // Find the job (batch path)
    const job = await this.jobRepository.findById(dto.jobId);
    if (!job) {
      throw new NotFoundException(`Job ${dto.jobId} not found`);
    }

    // Determine consultation ID
    const consultationId = dto.consultationId || job.consultationId;
    if (!consultationId) {
      throw new BadRequestException('Consultation ID is required to create transcript');
    }

    // Create context item for the transcript
    const contextItem = ContextItemFactory.CreateContextItem({
      tenantId: job.tenantId || undefined,
      consultationId,
      type: ContextItemType.TRANSCRIPT,
      source: ContextItemSource.TRANSCRIPTION,
      content: dto.transcriptText,
      createdBy: job.createdBy || undefined,
    });
    await this.stampCurrentEncounter(contextItem, consultationId);

    // Mark this row as THE aggregate transcript, so a per-segment client write
    // can never be mistaken for it (see `transcript-provenance.ts`). `sttRunKey` resolves the
    // batch run that produced it.
    contextItem.metaData = { subType: STT_AGGREGATE_SUBTYPE, sttRunKey: sttBatchRunKey(dto.jobId) };

    // Encrypt the transcript text into `encryptedContent` before
    // persistence — the plaintext `content` column was dropped by the PHI
    // field-encryption migration, so an unencrypted create silently loses the
    // clinical text at rest (mirrors context.service.ts `encryptContent`).
    await this.encryptBestEffort('ContextItem content', () => this.contextItemRepository.encryptContentIntoEntity(contextItem, this.secretsService!));

    const savedContextItem = await this.contextItemRepository.create(contextItem);

    // persist ordered transcript segments (offsets resolved from text).
    await this.persistTranscriptSegments(savedContextItem, dto);

    // Update job with context item ID
    job.setContextItem(savedContextItem.id);
    await this.jobRepository.update(dto.jobId, job);

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: savedContextItem.id,
      responsibleEntityId: job.createdBy || undefined,
      data: {
        type: 'TRANSCRIPT',
        jobId: dto.jobId,
        consultationId,
      },
    });

    // Emit pipeline event to trigger auto-summary → auto-NER
    this.eventEmitter.emit(ConsultationPipelineEvent.TranscriptionCreated, {
      consultationId,
      tenantId: job.tenantId || '',
      userId: job.createdBy || undefined,
      timestamp: new Date().toISOString(),
      contextItemId: savedContextItem.id,
      jobId: dto.jobId,
      // TASK-999 — the same counter that now writes `TranscriptionJob.resultWordCount`,
      // extracted so the number on the event and the number on the row cannot drift.
      wordCount: dto.transcriptText ? countTranscriptWords(dto.transcriptText) : undefined,
      transcriptionSource: dto.transcriptionSource ?? 'batch',
    } satisfies TranscriptionCreatedPayload);

    return { contextItemId: savedContextItem.id };
  }

  /**
   * Persist a streaming-session transcript that has no
   * TranscriptionJob. Keyed directly to the consultation (+ tenant).
   *
   * TWO layers guard against a duplicate TRANSCRIPT ContextItem when two
   * finalize calls for the same session race each other (server restart racing
   * a slow-but-successful call, an outbox re-drive racing the inline attempt):
   *   1. `withTranscriptIdempotency` — a Redis single-flight lock + replayed
   *      response, keyed on the caller's `Idempotency-Key` (falls back to a
   *      derived `tenantId:consultationId:sessionId` key when absent).
   *   2. `findTranscripts` existence check (below) — the original check-then-act
   *      guard, kept as a second layer for when Redis is unwired/unavailable or
   *      the lock race still lets two callers through.
   */
  private async createStreamingTranscript(dto: CreateTranscriptRequest, idempotencyKey?: string): Promise<{ contextItemId: string }> {
    const consultationId = dto.consultationId;
    if (!consultationId) {
      throw new BadRequestException('consultationId is required to create a transcript without a jobId');
    }

    const key = idempotencyKey || this.deriveStreamingIdempotencyKey(dto);
    return this.withTranscriptIdempotency(dto.tenantId ?? consultationId, key, () => this.createStreamingTranscriptInner(dto, consultationId));
  }

  private async createStreamingTranscriptInner(dto: CreateTranscriptRequest, consultationId: string): Promise<{ contextItemId: string }> {
    // Idempotency guard (second layer): if THIS consultation's aggregate
    // transcript already exists, return it without creating a duplicate or
    // re-emitting the pipeline event.
    //
    // Keyed on the aggregate specifically, NOT on `type: TRANSCRIPT` alone:
    // the SDK also writes one TRANSCRIPT row per final utterance, and a
    // type-only guard let the first of those suppress the aggregate — and
    // with it `TranscriptionCreated`, the sole trigger for harness note
    // generation. See `transcript-provenance.ts`.
    //
    // TASK-1001 wave 4 (OD-14) — and keyed on the STT SESSION when the caller names one. A resumed
    // recording is a new session on the same consultation; keying on the consultation alone dropped
    // every resumed session's transcript AND its `TranscriptionCreated`, so the final note could never
    // cover what was said after a resume. An aggregate without a session stamp (written before this
    // change) blocks only a caller that also names no session.
    const sttSessionId = this.streamingSessionIdOf(dto);
    const existing = await this.contextItemRepository.findTranscripts(consultationId);
    const existingAggregate = existing.find(
      (item) =>
        isSttAggregateTranscript(item) &&
        (sttSessionId === null || (item.metaData as Record<string, unknown> | undefined)?.sttSessionId === sttSessionId),
    );
    if (existingAggregate) {
      // A redelivered finalize: the aggregate exists, but the record fold may not have
      // happened (the first attempt can fail after the insert). The fold is idempotent.
      if (sttSessionId !== null && this.transcriptRecord && dto.tenantId) {
        await this.transcriptRecord.onSessionFinal({ tenantId: dto.tenantId, consultationId, sttSessionId });
      }
      return { contextItemId: existingAggregate.id };
    }

    const contextItem = ContextItemFactory.CreateContextItem({
      tenantId: dto.tenantId || undefined,
      consultationId,
      type: ContextItemType.TRANSCRIPT,
      source: ContextItemSource.TRANSCRIPTION,
      content: dto.transcriptText,
    });
    // TASK-1092 N2 — the session's own encounter (bound at `start`), else the current one.
    const sessionEncounterSeq = sttSessionId === null ? null : await this.sessionEncounterSeq(sttSessionId);
    if (sessionEncounterSeq !== null) contextItem.encounterSeq = sessionEncounterSeq;
    else await this.stampCurrentEncounter(contextItem, consultationId);

    contextItem.metaData = sttSessionId === null ? { subType: STT_AGGREGATE_SUBTYPE } : { subType: STT_AGGREGATE_SUBTYPE, sttSessionId };

    // Encrypt the transcript text into `encryptedContent` before
    // persistence — the plaintext `content` column was dropped by the PHI
    // field-encryption migration, so an unencrypted create silently loses the
    // clinical text at rest (mirrors context.service.ts `encryptContent`).
    await this.encryptBestEffort('ContextItem content', () => this.contextItemRepository.encryptContentIntoEntity(contextItem, this.secretsService!));

    const savedContextItem = await this.contextItemRepository.create(contextItem);

    // persist ordered transcript segments (offsets resolved from text).
    await this.persistTranscriptSegments(savedContextItem, dto);

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: savedContextItem.id,
      data: {
        type: 'TRANSCRIPT',
        consultationId,
      },
    });

    // The aggregate row is still written for one release. When the session's finals reached
    // the consultation record, FULL_TRANSCRIPT is rebuilt and `onSessionFinal` emits
    // `TranscriptionCreated` for it (so the note reads the rebuilt transcript). A session that
    // produced no segments (an older STT without the segment outbox) falls back to announcing
    // the aggregate here.
    if (sttSessionId !== null && this.transcriptRecord && dto.tenantId) {
      const startedAt = await this.streamSessionStartedAt(sttSessionId);
      const final = await this.transcriptRecord.onSessionFinal({ tenantId: dto.tenantId, consultationId, sttSessionId });
      const encounterSeq = sessionEncounterSeq ?? (await this.currentEncounterSeq(consultationId));
      await this.recordRun({
        tenantId: dto.tenantId,
        runKey: sttStreamRunKey(sttSessionId),
        consultationId,
        encounterSeq,
        activityKind: AiActivityKind.TRANSCRIBE_STREAM,
        status: AiActivityRunStatus.OK,
        startedAt: startedAt.at,
        endedAt: new Date(),
        durationMs: startedAt.known ? Date.now() - startedAt.at.getTime() : null,
        agentSlug: startedAt.servedBy?.agentSlug ?? null,
        model: startedAt.servedBy?.modelSlug ?? null,
        provider: startedAt.servedBy?.provider ?? startedAt.servedBy?.engine ?? null,
        contextItemId: final.segmentCount > 0 ? final.contextItemId : savedContextItem.id,
        outputVersionNumber: final.segmentCount > 0 ? final.versionNumber : 1,
      });
      if (final.segmentCount > 0) {
        return { contextItemId: savedContextItem.id };
      }
    }

    // Emit pipeline event to trigger the harness auto-draft (GAP #1).
    this.eventEmitter.emit(ConsultationPipelineEvent.TranscriptionCreated, {
      consultationId,
      tenantId: dto.tenantId || '',
      timestamp: new Date().toISOString(),
      contextItemId: savedContextItem.id,
      // TASK-999 — one shared counter (see the batch sibling above).
      wordCount: dto.transcriptText ? countTranscriptWords(dto.transcriptText) : undefined,
      transcriptionSource: dto.transcriptionSource ?? 'streaming',
    } satisfies TranscriptionCreatedPayload);

    return { contextItemId: savedContextItem.id };
  }

  /** When the session's `TranscriptionJob` row says it started (and what served it); now when unknown. */
  private async streamSessionStartedAt(sttSessionId: string): Promise<{ at: Date; known: boolean; servedBy: ServedBy | null }> {
    try {
      const [job] = await this.jobRepository.findAll({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- streamSessionId is not in the generated filter type
        filters: { streamSessionId: sttSessionId } as any,
        limit: 1,
        sort: [{ createdAt: 'desc' }],
      });
      if (job?.startedAt) {
        const servedBy = (job.servedBy as unknown as ServedBy | null) ?? primaryServedBy(job.resolvedSpec ?? null);
        return { at: job.startedAt, known: true, servedBy };
      }
    } catch {
      // swallow-ok: bookkeeping only — the run record is written with what is known.
    }
    return { at: new Date(), known: false, servedBy: null };
  }

  /**
   * TASK-1092 N2 — the encounter that owns a streaming session: its job's `metaData.encounterSeq`
   * (stamped by the lifecycle `start`, or by the transcript record at the session's first ingest).
   * `null` when the job carries none or cannot be read.
   */
  private async sessionEncounterSeq(sttSessionId: string): Promise<number | null> {
    try {
      const [job] = await this.jobRepository.findAll({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- streamSessionId is not in the generated filter type
        filters: { streamSessionId: sttSessionId } as any,
        limit: 1,
        sort: [{ createdAt: 'desc' }],
      });
      const bound = (job?.metaData as Record<string, unknown> | null | undefined)?.encounterSeq;
      return typeof bound === 'number' && bound > 0 ? bound : null;
    } catch {
      // swallow-ok: the transcript falls back to the current encounter, as it did before the binding.
      return null;
    }
  }

  /** The consultation's current encounter, for a run record; `null` when it cannot be read. */
  private async currentEncounterSeq(consultationId: string): Promise<number | null> {
    if (!this.consultationRepository) return null;
    try {
      return (await this.consultationRepository.findByIdOrNull(consultationId))?.currentEncounterSeq ?? null;
    } catch {
      // swallow-ok: bookkeeping only — the run record is written without the encounter.
      return null;
    }
  }

  /**
   * The transcript belongs to the encounter it was recorded in: the consultation's current one, the
   * same rule every encounter-scoped context write follows. Unset when the encounter cannot be read.
   */
  private async stampCurrentEncounter(contextItem: ContextItemEntity, consultationId: string): Promise<void> {
    const encounterSeq = await this.currentEncounterSeq(consultationId);
    if (typeof encounterSeq === 'number') contextItem.encounterSeq = encounterSeq;
  }

  /** Write one STT run record. Ids, enums and numbers only; a failure is logged, never thrown. */
  private async recordRun(input: AiActivityRunInput): Promise<void> {
    if (!this.activityRuns) return;
    try {
      await this.activityRuns.record(input);
    } catch (error) {
      this.logger.warn({
        message: 'stt.run_record_failed',
        runKey: input.runKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-992 — CLAIM a job for a worker. Despite the route name (`/start`),
   * this is not only a QUEUED → PROCESSING transition.
   *
   * The STT worker calls this at the top of the actor on EVERY delivery, and
   * Dramatiq delivers the same message more than once in two ordinary
   * situations the old QUEUED-only rule could not express:
   *
   *  1. The worker process DIED mid-flight and the broker requeued its
   *     message. The row is still PROCESSING under the dead worker's id.
   *  2. The worker marked the job FAILED and re-raised for the broker to
   *     retry (`transcribe_file`). The row is FAILED and the retry is the
   *     intended recovery.
   *
   * Both were refused, and because the refusal arrived as a generic
   * `500 DOMAIN.BUSINESS` the worker classified it as "already finished" and
   * ACKed. Job `01a0b94c-…` sat in PROCESSING at 75% with `retryCount` 0 and
   * nothing in the platform able to end it.
   *
   * | current status                | outcome                          |
   * |-------------------------------|----------------------------------|
   * | QUEUED                        | start                            |
   * | PROCESSING, same worker       | idempotent — no write             |
   * | PROCESSING, other worker      | reclaim (bounded by reclaimCount) |
   * | FAILED, retries left          | re-attempt (spends retryCount)    |
   * | either budget spent           | mark DEAD, then refuse (terminal) |
   * | COMPLETED / CANCELLED / DEAD  | refuse (terminal)                 |
   */
  async startJob(jobId: string, dto: InternalStartJobRequest): Promise<TranscriptionJobResponse> {
    const job = await this.jobRepository.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    // The worker that already holds this job re-sent its claim (a retried HTTP
    // call, not a redelivery). Answering the current row is the only correct
    // response: reclaiming would reset the LIVE attempt's progress, and
    // refusing would abort work that is going fine.
    if (job.isProcessing && job.workerId === dto.workerId) {
      return TranscriptionJobDtoMapper.toResponse(job);
    }

    const previousWorkerId = job.workerId ?? undefined;
    let reclaimed = false;

    if (job.isQueued) {
      job.startProcessing(dto.workerId);
    } else if (job.isProcessing) {
      const maxReclaims = this.resolveMaxReclaims();
      if (job.reclaimCount >= maxReclaims) {
        await this.retireExhaustedClaim(jobId, job, previousWorkerId);
      }
      // Refuses if `retireExhaustedClaim` just moved the row to DEAD — which is
      // the point: the refusal is then honestly terminal and the worker ACKs
      // instead of spinning. The entity is the only place a refusal is worded.
      job.reclaimProcessing(dto.workerId, maxReclaims);
      reclaimed = true;
    } else if (job.isFailed) {
      if (job.retryCount >= job.maxRetries) {
        await this.retireExhaustedClaim(jobId, job, previousWorkerId);
      }
      job.reattemptAfterFailure(dto.workerId);
    } else {
      // COMPLETED / CANCELLED / DEAD — nothing to claim, and nothing to write.
      job.startProcessing(dto.workerId);
    }

    const updated = await this.jobRepository.update(jobId, job);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: jobId,
      responsibleEntityId: job.createdBy || undefined,
      data: {
        status: 'PROCESSING',
        workerId: dto.workerId,
        // Only the CURRENT worker survives on the row, so the one we took the
        // job from exists nowhere else — without this the audit trail cannot
        // answer "which worker died".
        ...(reclaimed ? { reclaimedFrom: previousWorkerId, reclaimCount: job.reclaimCount } : {}),
      },
    });

    return TranscriptionJobDtoMapper.toResponse(updated);
  }

  /**
   * TASK-992 — a job whose claim budget is spent is retired to DEAD, and the
   * write LANDS before the caller's refusal is thrown.
   *
   * There is no transaction around `startJob`, so throwing first would leave
   * the row in exactly the stuck state this ticket exists to remove — a job
   * nobody will reclaim again and nothing will ever fail.
   */
  private async retireExhaustedClaim(jobId: string, job: TranscriptionJobEntity, previousWorkerId?: string): Promise<void> {
    job.markAsDead();
    await this.jobRepository.update(jobId, job);
    await this.releaseFailedAttachment(jobId, 'CLAIM_BUDGET_EXHAUSTED');
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: jobId,
      responsibleEntityId: job.createdBy || undefined,
      data: { status: 'DEAD', workerId: previousWorkerId, reason: 'CLAIM_BUDGET_EXHAUSTED' },
    });
  }

  /**
   * TASK-992 — the reclaim bound (`stt.batch.maxReclaims`, global-kv).
   *
   * `open-to-default`: an absent row degrades to the code default. A reclaim
   * refused because a `GlobalSetting` was missing would re-create the stranded
   * job this whole path exists to clear.
   */
  private resolveMaxReclaims(): number {
    const fallback = STT_BATCH_DEFAULTS[STT_BATCH_MAX_RECLAIMS_KEY];
    if (!this.appSettings) return fallback;
    const value = this.appSettings.getValueWithDefault<number>(STT_BATCH_MAX_RECLAIMS_KEY, fallback);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  /**
   * Update job progress
   */
  async updateProgress(jobId: string, dto: InternalUpdateProgressRequest): Promise<TranscriptionJobResponse> {
    const job = await this.jobRepository.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    job.updateProgress(dto.progress);
    const updated = await this.jobRepository.update(jobId, job);

    return TranscriptionJobDtoMapper.toResponse(updated);
  }

  /**
   * Complete a job.
   *
   * When the STT worker sent typed `durationSeconds` +
   * `engine` (both lifted OUT of the soon-to-be-encrypted `resultMetadata`
   * blob — see `InternalCompleteJobRequest`), this also emits ONE
   * `transcribe.batch` `AUDIO_SECOND` usage row through the ledger, in the
   * SAME transaction as the completing write (`updateWithVersion` + `tx`
   * passthrough — ws-b-contract.md That guards both directions: usage
   * lost after a successful call, and usage recorded for a completion that
   * rolled back. `durationSeconds`/`engine` absent (older worker, or a job
   * that decoded no audio) skips emission — never guessed.
   *
   * A metering failure must never fail the caller's request (contract
   * "Frequently-made mistakes"), so `recordUsage` is caught, not propagated;
   * the completing write still commits.
   */
  async completeJob(jobId: string, dto: InternalCompleteJobRequest): Promise<TranscriptionJobResponse> {
    const job = await this.jobRepository.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    const expectedVersion = job.version;
    job.complete(dto.resultText, dto.resultMetadata);

    // TASK-999 (D-3(a)) — measure the transcript HERE, while the plaintext is
    // still in hand. Two lines below it becomes Vault-Transit ciphertext, and an
    // admin read must never be the thing that decrypts PHI to produce a number.
    const size = measureTranscript(dto.resultText);
    if (size) {
      job.resultWordCount = size.wordCount;
      job.resultCharCount = size.charCount;
    }

    // TASK-999 (D-6(a)) — which entry of the job's own `resolvedSpec` chain
    // actually served, derived from the engine the worker reported. `null` when
    // the worker sent no engine (an older worker) or the engine matches nothing —
    // never guessed, because this is the field a cost review reads.
    const servedBy = resolveServedBy(job.resolvedSpec ?? null, dto.engine);
    if (servedBy) {
      job.servedBy = servedBy as unknown as JsonValue;
    }

    // TASK-1004 — the worker's language receipt, camelCased through the ONE projector and kept
    // beside the dispatch facts of the attempt it describes (see `BatchDispatchEnvelope`). A
    // malformed one is dropped: a completion never fails over a display/audit fact.
    const languageResolution = dto.languageResolution ? languageResolutionFromWire(dto.languageResolution) : null;
    if (languageResolution) {
      const envelope = (job.dispatchEnvelope as Record<string, unknown> | null | undefined) ?? {};
      job.dispatchEnvelope = { ...envelope, languageResolution } as unknown as JsonValue;
    }

    // Encrypt resultText/resultMetadata into the ciphertext
    // columns before the completing persist (dual-write; plaintext kept for soak).
    await this.encryptBestEffort('TranscriptionJob', () => this.jobRepository.encryptFieldsIntoEntity(job, this.secretsService!));

    const canEmitUsage = Boolean(
      this.unitOfWorkService && this.usageLedgerService && dto.durationSeconds != null && dto.durationSeconds > 0 && dto.engine,
    );

    let updated;
    if (canEmitUsage) {
      updated = await this.unitOfWorkService!.runInTransaction(async (tx) => {
        const saved = await this.jobRepository.updateWithVersion(jobId, job, expectedVersion, tx);
        await this.emitBatchUsage(jobId, job, dto, tx, servedBy);
        return saved;
      });
    } else {
      updated = await this.jobRepository.update(jobId, job);
    }

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: jobId,
      responsibleEntityId: job.createdBy || undefined,
      data: { status: 'COMPLETED' },
    });

    await this.recordBatchRun(job, AiActivityRunStatus.OK, { engine: dto.engine, deployment: dto.deployment, servedBy });

    return TranscriptionJobDtoMapper.toResponse(updated);
  }

  /** The TRANSCRIBE_BATCH run record of a job that just finished (completed or failed). */
  private async recordBatchRun(
    job: TranscriptionJobEntity,
    status: AiActivityRunStatus,
    facts: { engine?: string; deployment?: string; servedBy?: ServedBy | null; errorCode?: string },
  ): Promise<void> {
    const endedAt = job.completedAt ?? new Date();
    const startedAt = job.startedAt ?? endedAt;
    await this.recordRun({
      tenantId: job.tenantId ?? '',
      runKey: sttBatchRunKey(job.id),
      consultationId: job.consultationId ?? null,
      activityKind: AiActivityKind.TRANSCRIBE_BATCH,
      status,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt.getTime() - startedAt.getTime()),
      agentSlug: facts.servedBy?.agentSlug ?? null,
      model: facts.servedBy?.modelSlug ?? null,
      provider: facts.engine ?? facts.servedBy?.provider ?? null,
      deployment: facts.deployment ?? null,
      errorCode: facts.errorCode ?? null,
      contextItemId: job.contextItemId ?? null,
    });
  }

  /**
   * Build and record the `transcribe.batch` usage rows: the `AUDIO_SECOND` the
   * job was always billed on, plus TASK-959's compute and network units when the
   * worker measured them.
   * Caller guarantees `dto.durationSeconds > 0` and `dto.engine` present.
   * Never throws — a ledger-side failure is logged and swallowed so it can
   * never roll back the job-completion transaction it rides inside.
   */
  private async emitBatchUsage(
    jobId: string,
    job: {
      tenantId?: string | null;
      consultationId?: string | null;
      completedAt?: Date | null;
      // TASK-957 F-8 — set ONLY by the agent transcriptions route (TASK-861
      // resolves an ASR Agent and writes `agentVersionId` + `resolvedSpec`), so
      // its presence IS the trigger. Read from the widened entity rather than
      // added to the worker callback: the row was written at job creation by the
      // route that knows, and a worker must not be able to assert its own
      // billing dimension.
      agentVersionId?: string | null;
    },
    dto: InternalCompleteJobRequest,
    tx: CorePrisma.TransactionClient,
    // TASK-999 — the chain entry the caller just resolved. Passed in rather than
    // re-derived so the row and the ledger can never disagree about what served.
    servedBy: ServedBy | null,
  ): Promise<void> {
    try {
      const costBasis = dto.deployment === 'BYOK' ? AiCostBasis.BYOK_NOTIONAL : undefined;

      const common = {
        tenantId: job.tenantId ?? '',
        idempotencyKey: UsageIdempotencyKey.sttBatchJob(jobId),
        occurredAt: job.completedAt ?? new Date(),
        capability: AiCapability.STT,
        operation: 'transcribe.batch' as const,
        provider: dto.engine!,
        // TASK-999 — the ASR model that actually produced this transcript. It was
        // a hardcoded `null`, so no STT spend could be attributed to a model on a
        // cost surface. Still `null` — never guessed — when the reported engine
        // matches no entry of this job's own resolved chain.
        model: servedBy?.modelSlug ?? null,
        deployment: AiDeploymentKind[dto.deployment ?? 'SELF_HOSTED'],
        ...(costBasis ? { costBasis } : {}),
        // TASK-958 D-7 — WHICH account of that engine. Carried from the worker's
        // own attribution (`resolve_usage_attribution`), which reads the key the
        // LOADER authenticated with; never re-derived from `engine`, which two of
        // a tenant's accounts share.
        connectionId: dto.connectionId ?? null,
        consultationId: job.consultationId ?? null,
        requestId: jobId,
        attributesJson: {
          engine: dto.engine!,
          channelCount: 1,
          // TASK-957 F-8 — WHY this transcription happened. When this was
          // written, two routes created a BATCH job and the row told them apart:
          // an agent-keyed job carried `agentVersionId`, the consultation lane
          // (the realtime service and the harness batch trigger) carried a
          // `pipelineId` and no agent. TASK-1006 retired `pipelineId`, and every
          // batch job — the harness trigger included — is now agent-keyed, so
          // this reads `AGENT_INVOCATION` for both; the consultation lane needs a
          // signal of its own to be told apart again.
          trigger: (job.agentVersionId ? 'AGENT_INVOCATION' : 'CONSULTATION') as UsageTrigger,
        },
      };

      // TASK-959 §3.2/§4.2 — the occupancy seconds and the third-party bytes the
      // worker measured, appended by the ONE shared helper (`usageLedger/compute-units.ts`)
      // because this method is what BUILDS the batch. `device` decides which compute unit they
      // are and arrives ON THE WIRE; an absent device emits no compute row rather than guessing.
      const { batch, platformBatch } = appendComputeAndByteUnits(
        { common, units: [{ unit: AiUsageUnit.AUDIO_SECOND, quantity: dto.durationSeconds! }] },
        {
          seconds: dto.processingTimeSeconds,
          device: dto.device,
          requestBytes: dto.requestBytes,
          responseBytes: dto.responseBytes,
          byteSource: dto.byteSource,
          // TASK-1188 P3-OD-2 — the vLLM pool's measured decode, its own compute row.
          remoteEngineMs: dto.engineMs,
          remoteEngineDevice: dto.engineDevice,
        },
      );

      await this.usageLedgerService!.recordUsage(batch, tx);

      // The one sanctioned mixed-basis case: a BYOK job's vendor spend is the
      // tenant's, but the CPU this service burned CALLING the vendor is the
      // platform's. `costBasis` lives on `common`, so the second basis is a
      // second batch — same base key, same transaction, distinct rows because
      // `expandUsageBatch` appends `:<UNIT>`.
      if (platformBatch) {
        await this.usageLedgerService!.recordUsage(platformBatch, tx);
      }
    } catch (error) {
      this.logger.error({
        message: 'stt.batch.usage_emit_failed — job completed but the transcribe.batch usage row was not recorded',
        jobId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Best-effort: lets an uploaded-audio attachment waiting on this job leave PROCESSING. */
  private async releaseFailedAttachment(jobId: string, errorCode?: string): Promise<void> {
    if (!this.attachmentTranscriptSink) return;
    try {
      await this.attachmentTranscriptSink.onBatchFailure({ jobId, errorCode });
    } catch (error) {
      this.logger.warn({
        message: 'Attachment not released after a failed batch job',
        jobId,
        error: error instanceof Error ? error.name : 'Error',
      });
    }
  }

  /**
   * Fail a job
   */
  async failJob(jobId: string, dto: InternalFailJobRequest): Promise<TranscriptionJobResponse> {
    const job = await this.jobRepository.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }

    job.fail(dto.errorMessage, dto.errorCode);
    const updated = await this.jobRepository.update(jobId, job);

    await this.recordBatchRun(job, AiActivityRunStatus.ERROR, { errorCode: dto.errorCode });
    // A failure the worker will retry is not the end of the job; only a spent budget is.
    if (!job.canRetry) await this.releaseFailedAttachment(jobId, dto.errorCode);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: jobId,
      responsibleEntityId: job.createdBy || undefined,
      data: { status: 'FAILED', errorMessage: dto.errorMessage },
    });

    return TranscriptionJobDtoMapper.toResponse(updated);
  }

  /**
   * Get job status (lightweight check for worker cancellation polling)
   */
  async getJobStatus(jobId: string): Promise<{ status: string }> {
    const job = await this.jobRepository.findById(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }
    return { status: job.status };
  }

  /**
   * Create an audio recording record
   * Called by STT-v2 after storing audio blob to MinIO
   */
  async createAudioRecord(dto: CreateAudioRecordRequest): Promise<AudioRecordResponse> {
    // Validate the two input shapes up-front (before any side effects, so an
    // invalid request never leaves an orphan container behind).
    if (!dto.contextItemId && !dto.consultationId) {
      throw new BadRequestException('Either contextItemId or consultationId is required');
    }
    const hasStorageObject = Boolean(dto.storagePath && dto.filename && dto.mimeType) && dto.fileSizeBytes != null;
    if (!dto.mediaId && !hasStorageObject) {
      throw new BadRequestException('Either mediaId or (storagePath, filename, fileSizeBytes, mimeType) is required');
    }

    // Resolve the container: explicit contextItemId (batch/local) OR resolve the
    // consultation's AUDIO_RECORDING container (streaming dual-capture, parity
    // with the local path's findOrCreateAudioContainer).
    let contextItemId: string;
    let tenantId: string | undefined;
    if (dto.contextItemId) {
      const contextItem = await this.contextItemRepository.findById(dto.contextItemId);
      if (!contextItem) {
        throw new NotFoundException(`Context item ${dto.contextItemId} not found`);
      }
      contextItemId = dto.contextItemId;
      tenantId = dto.tenantId ?? contextItem.tenantId ?? undefined;
    } else {
      if (!dto.tenantId) {
        throw new BadRequestException('tenantId is required when attaching by consultationId');
      }
      const container = await this.findOrCreateAudioContainer(dto.consultationId as string, dto.tenantId);
      contextItemId = container.id;
      tenantId = dto.tenantId ?? container.tenantId ?? undefined;
    }

    // Resolve the primary Media: a pre-registered mediaId (streaming, where the
    // raw/processed Media were already created via createMedia) wins; otherwise
    // create one from the storage object (batch/local).
    let primaryMediaId: string;
    let extension: string | undefined;
    if (dto.mediaId) {
      primaryMediaId = dto.mediaId;
    } else {
      extension = this.extractExtension(dto.filename as string, dto.mimeType as string);
      const media = MediaFactory.CreateMedia({
        tenantId,
        name: dto.filename as string,
        uri: dto.storagePath as string,
        extension,
        mimeType: dto.mimeType as string,
        size: dto.fileSizeBytes as number,
        hash: dto.hash || '',
      });
      const savedMedia = await this.mediaRepository.create(media);
      primaryMediaId = savedMedia.id;
    }

    // Get next sequence number for this context item
    const sequenceNumber = dto.sequenceNumber || (await this.audioRecordingRepository.getNextSequenceNumber(contextItemId));

    // Create AudioRecording record (links Media to ContextItem with audio metadata)
    const audioRecording = AudioRecordingFactory.CreateAudioRecording({
      tenantId,
      contextItemId,
      mediaId: primaryMediaId,
      rawMediaId: dto.rawMediaId,
      processedMediaId: dto.processedMediaId,
      duration: dto.durationMs,
      format: extension,
      sampleRate: dto.sampleRate,
      channels: dto.channels,
      bitrate: dto.bitrate,
      language: dto.language,
      sequenceNumber,
      recordedAt: dto.recordedAt ? new Date(dto.recordedAt) : new Date(),
      sttSessionId: dto.sttSessionId,
      codec: dto.codec,
    });

    const savedAudioRecording = await this.audioRecordingRepository.create(audioRecording);

    // A streaming capture attached by consultation becomes the next part of the consultation's
    // single recording (timeline position, manifest version).
    if (!dto.contextItemId && dto.consultationId) {
      await this.appendRecordingPart(dto.consultationId, savedAudioRecording.id, primaryMediaId, dto);
    }

    // If associated with a job, update the job's mediaId
    if (dto.jobId) {
      const job = await this.jobRepository.findById(dto.jobId);
      if (job) {
        job.mediaId = primaryMediaId;
        await this.jobRepository.update(dto.jobId, job);
      }
    }

    // For audio records, try to attribute to the job creator if a job is linked
    let audioResponsibleEntityId: string | undefined;
    if (dto.jobId) {
      const relatedJob = await this.jobRepository.findById(dto.jobId).catch(() => null);
      audioResponsibleEntityId = relatedJob?.createdBy || undefined;
    }

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: savedAudioRecording.id,
      responsibleEntityId: audioResponsibleEntityId,
      data: {
        type: 'AUDIO_RECORDING',
        mediaId: primaryMediaId,
        contextItemId,
        consultationId: dto.consultationId,
        storagePath: dto.storagePath,
      },
    });

    return {
      audioRecordingId: savedAudioRecording.id,
      mediaId: primaryMediaId,
    };
  }

  /**
   * Fold a just-stored capture into the consultation recording manifest. Best-effort: the
   * AudioRecording row is already persisted, so a manifest failure costs a log line, not the
   * upload.
   */
  private async appendRecordingPart(consultationId: string, audioRecordingId: string, mediaId: string, dto: CreateAudioRecordRequest): Promise<void> {
    if (!this.transcriptRecord || !this.consultationRepository) return;
    try {
      const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
      if (!consultation) return;
      await this.transcriptRecord.appendRecordingPart({
        consultationId,
        audioRecordingId,
        mediaId,
        durationMs: dto.durationMs ?? 0,
        // TASK-1092 N2 — a capture uploaded after the next encounter opened is still its session's.
        encounterSeq: (dto.sttSessionId ? await this.sessionEncounterSeq(dto.sttSessionId) : null) ?? consultation.currentEncounterSeq,
        sttSessionId: dto.sttSessionId ?? '',
      });
    } catch (error) {
      this.logger.error({
        message: 'stt.recording_part_not_appended — the audio is stored but missing from the consultation recording manifest',
        audioRecordingId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Resolve (or create) the consultation's AUDIO_RECORDING container context
   * item. Mirrors `ContextService.findOrCreateAudioContainer` so the streaming
   * dual-capture path attaches recordings exactly like the local path. Uses the
   * already-injected ContextItemRepository — no cross-service dependency.
   */
  private async findOrCreateAudioContainer(consultationId: string, tenantId: string): Promise<ContextItemEntity> {
    const existing = await this.contextItemRepository.findAudioRecordings(consultationId);
    if (existing.length > 0) {
      return existing[0];
    }
    const container = ContextItemFactory.CreateAudioRecording(tenantId, consultationId);
    return this.contextItemRepository.create(container);
  }

  /**
   * Register a stored object as a Media row.
   *
   * The streaming dual-capture path uploads raw/processed WAVs to object
   * storage and calls this once per capture to obtain the Media ids it then
   * threads onto the AudioRecording. Mirrors the internal Media creation that
   * `createAudioRecord` does from a `storagePath`, but as a standalone step so
   * the caller can register raw and processed independently.
   */
  async createMedia(dto: InternalCreateMediaRequest): Promise<InternalCreateMediaResponse> {
    const media = MediaFactory.CreateMedia({
      tenantId: dto.tenantId,
      name: dto.name,
      uri: dto.uri,
      extension: dto.extension,
      mimeType: dto.mimeType,
      size: dto.size,
      hash: dto.hash || '',
      createdBy: dto.createdBy,
    });

    const savedMedia = await this.mediaRepository.create(media);

    return { id: savedMedia.id };
  }

  /**
   * Extract file extension from filename or mimeType
   */
  private extractExtension(filename: string, mimeType: string): string {
    // Try to get from filename first
    const dotIndex = filename.lastIndexOf('.');
    if (dotIndex > 0) {
      return filename.substring(dotIndex + 1).toLowerCase();
    }

    // Fallback to mimeType mapping
    const mimeToExt: Record<string, string> = {
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/wave': 'wav',
      'audio/webm': 'webm',
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/mp4': 'm4a',
      'audio/aac': 'aac',
      'audio/flac': 'flac',
    };

    return mimeToExt[mimeType] || 'bin';
  }
}
