import { createHash } from 'node:crypto';
import {
  AudioRecordingRepository,
  ConsultationEntity,
  ConsultationProcessing,
  ConsultationEncounterRepository,
  ConsultationRepository,
  ConsultationStatus,
  ContextItemEntity,
  ContextItemFactory,
  ContextItemRepository,
  ContextItemSource,
  ContextItemType,
  ContextItemVersionEntity,
  ContextItemVersionFactory,
  ContextItemVersionRepository,
  CoreUnitOfWorkService,
  ResourceType,
  SysEventType,
  TranscriptionJobRepository,
} from '@arcaai/domains';
import { isSpeakerRole } from '@arcaai/types';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService, encryptPhiFields } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService, parseKeyVersionFromCiphertext } from '../../baseServices/_meta/secrets';
import { IRedisCacheService } from '../../baseServices/redis';
import { countTranscriptWords } from '../../stt/transcript-size';
import { resolveSpeakerAttribution } from '../../stt/streaming/speaker-label';
import {
  clipSpansToWindow,
  metadataInForce,
  parseMetadataMarks,
  STREAM_SESSION_MARKS_KEY_PREFIX,
  type StreamMetadataMarks,
  wallWindowOf,
} from '../../stt/streaming/stream-metadata-timeline';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import {
  CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT,
  CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY,
  type CrossMicDedupPolicy,
  resolveCrossMicDedupPolicy,
  resolveSpeakerRoleDisplayLabels,
  type SpeakerRoleDisplayLabels,
} from '../../settings-registry/descriptors/stt-capture-group.descriptors';
import { mergeMicTimeline, type MicTimelineEntry } from './mic-timeline';
import { stampContentCounters } from '../shared/contentCounters';
import {
  ConsultationPipelineEvent,
  EncounterStoppedPayload,
  FullTranscriptRebuiltPayload,
  LifecycleChangedPayload,
  SegmentsStoredPayload,
  TranscriptionCreatedPayload,
} from '../events';
import { storedCriticalTermFlags } from '../lib/transcript-segments';
import { AwaitFinalOptions, IngestSegment, IngestSegmentsInput, IngestSegmentsResult, ITranscriptRecordService } from './ITranscriptRecordService';
import {
  AMBIENT_TRANSACTION_CLS_KEY,
  encounterStoppedRedisKey,
  segmentKeyOf,
  sttFinalRedisKey,
  sttStreamRunKey,
  TRANSCRIPT_RECORD_MARKER_TTL_SECONDS,
} from './transcript-record.keys';
import { ISummaryTriggerService, TRANSCRIPT_READY_REASON } from '../summary-trigger/summary-trigger';

/** One part of the consultation recording, in timeline order. */
export interface RecordingManifestPart {
  audioRecordingId: string;
  mediaId: string;
  encounterSeq: number;
  sttSessionId: string | null;
  /** Position on the consultation-wide recording timeline. */
  startMs: number;
  durationMs: number;
  /** TASK-1153 — the stored audio was removed by retention. The part keeps its place on the timeline. */
  expiredAt?: string;
}

/** `metaData.manifest` of the AUDIO_RECORDING item and of each of its versions. */
export interface RecordingManifest {
  codec: string | null;
  totalMs: number;
  parts: RecordingManifestPart[];
}

interface VersionWrite {
  changeSource: string;
  changeReason: string;
  changedBy: string;
  metaData?: Record<string, unknown>;
}

/** English ordinal of a positive integer: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const suffix = ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/**
 * TASK-1079 r9 — the human-readable note on a FULL_TRANSCRIPT version (`metaData.changeNote`):
 * the first version names its encounter, a rebuild that reaches a later encounter appends it, more
 * speech in the same encounter updates it, and a segment edit names the segment it derives from.
 * `priorEncounterSeq` is `undefined` for the first version, `null` for a legacy item that recorded none.
 */
export function transcriptChangeNote(input: {
  priorEncounterSeq: number | null | undefined;
  encounterSeq: number;
  edited?: { segmentSeq: number | null; encounterSeq: number | null };
}): string {
  if (input.edited) {
    const where = input.edited.encounterSeq != null ? `${ordinal(input.edited.encounterSeq)} encounter transcript` : 'transcript';
    return input.edited.segmentSeq != null ? `Edit ${where} (segment ${input.edited.segmentSeq})` : `Edit ${where}`;
  }
  if (input.priorEncounterSeq === undefined) return `Encounter ${input.encounterSeq} transcript`;
  if (input.priorEncounterSeq === null || input.encounterSeq > input.priorEncounterSeq) {
    return `Append ${ordinal(input.encounterSeq)} encounter transcript`;
  }
  return `Update ${ordinal(input.encounterSeq)} encounter transcript`;
}

const AWAIT_FINAL_POLL_MS = 200;
/** How long a segment-edit rebuild waits for the edit's own transaction to commit. */
const SEGMENT_EDIT_COMMIT_WAIT_MS = 5_000;
const SEGMENT_EDIT_POLL_MS = 100;
/** TASK-1100 (review B) — `crossMicDuplicateOf` writes in flight at once during a grouped rebuild. */
const CROSS_MIC_MARK_CONCURRENCY = 8;

/**
 * Set while a lifecycle `stop()` waits in `awaitFinal`: that stop restores processing and
 * announces `transcript_final` itself. Absent ⇒ a session final completes the stop.
 */
export function stopAwaitingFinalRedisKey(consultationId: string): string {
  return `consultation:stop-awaiting-final:${consultationId}`;
}

type Tx = unknown;

/**
 * Owns the consultation record built from speech. Every write goes through the domain
 * repositories; the consultation's activity, sequence and cursor columns move through the
 * no-version-bump writers so a client's If-Match survives the churn.
 */
@Injectable()
export class TranscriptRecordService extends BaseService implements ITranscriptRecordService {
  private readonly logger = new Logger(TranscriptRecordService.name);

  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly contextItemVersionRepository: ContextItemVersionRepository,
    private readonly consultationRepository: ConsultationRepository,
    private readonly transcriptionJobRepository: TranscriptionJobRepository,
    private readonly audioRecordingRepository: AudioRecordingRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    @Optional() @Inject(IRedisCacheService) private readonly redisCache?: IRedisCacheService,
    @Optional() private readonly unitOfWorkService?: CoreUnitOfWorkService,
    @Optional() private readonly encounterRepository?: ConsultationEncounterRepository,
    // TASK-1101 (AC-4) — a pending MANUAL-mode stop completes to IDLE + TRANSCRIPT_READY. Unwired ⇒
    // the pre-1101 restore.
    @Optional() @Inject(ISummaryTriggerService) private readonly summaryTrigger?: Pick<ISummaryTriggerService, 'isManual'>,
    // TASK-1100 (AC-8) — the tenant's `consultation.transcript.crossMicDedup`. Unwired ⇒ the default policy.
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
  ) {
    super(eventEmitter, clsService, ResourceType.ContextItem);
  }

  // ===========================================================================
  // Segments
  // ===========================================================================

  async ingestSegments(input: IngestSegmentsInput): Promise<IngestSegmentsResult> {
    if (!input.tenantId || !input.consultationId || !input.sttSessionId) {
      throw new BadRequestException('tenantId, consultationId and sttSessionId are required');
    }
    const consultation = await this.loadConsultation(input.consultationId, input.tenantId);
    await this.consultationRepository.touchActivity(consultation.id);

    const segments = input.segments ?? [];
    if (segments.length === 0) {
      return { accepted: 0, duplicates: 0, lastSegmentSeq: consultation.segmentSeqHead };
    }

    // In-batch replays first, then keys already stored: neither may consume a sequence number.
    const byIndex = new Map<number, IngestSegment>();
    for (const segment of segments) {
      if (!byIndex.has(segment.utteranceIndex)) byIndex.set(segment.utteranceIndex, segment);
    }
    const unique = [...byIndex.values()].sort((a, b) => a.utteranceIndex - b.utteranceIndex);
    const keys = unique.map((s) => segmentKeyOf(input.sttSessionId, s.utteranceIndex));
    const stored = await this.contextItemRepository.findAll({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
      filters: { consultationId: consultation.id, segmentKey: { in: keys } } as any,
    });
    const storedKeys = new Set(stored.map((item) => item.segmentKey));
    const fresh = unique.filter((s) => !storedKeys.has(segmentKeyOf(input.sttSessionId, s.utteranceIndex)));
    if (fresh.length === 0) {
      return { accepted: 0, duplicates: segments.length, lastSegmentSeq: consultation.segmentSeqHead };
    }

    const { offsetMs, encounterSeq } = await this.sessionBinding(consultation, input.sttSessionId);
    // TASK-1100 AC-5 — read for EVERY batch now: a declaration wins over a diarization speaker (PB-3).
    // The same one record carries a grouped session's capture identity and clock marks (AC-6/7).
    const marks = await this.sessionMarks(input.sttSessionId);
    const declaredSpans = marks.spans;
    const capture = marks.capture;
    const clock = marks.clock ?? [];
    // TASK-1100 (review B) — the declared role of the SESSION: a grouped member's `capture.speakerRole`,
    // else the role an ungrouped session declared at create (owner rule: declared role beats the
    // diarizer, ungrouped included). Shown as the tenant's display label, resolved once per batch and
    // only when some role is declared, so a role-less session costs no settings read.
    const sessionRole = capture?.speakerRole ?? marks.speakerRole;
    const displayLabels =
      sessionRole !== undefined || declaredSpans.some((span) => isSpeakerRole(span.value.speaker_role))
        ? await this.speakerRoleDisplayLabels(consultation.tenantId)
        : undefined;
    const ciphertexts = await this.encryptTexts(fresh.map((s) => s.text));
    const runKey = sttStreamRunKey(input.sttSessionId);

    const { inserted, last } = await this.inTransaction(async (tx) => {
      const range = await this.consultationRepository.allocateSegmentSeqs(consultation.id, fresh.length, tx);
      const entities = fresh.map((segment, i) => {
        // TASK-1100 AC-5 — declared role (tenant display label) → declared `speaker_label` → the
        // segment's own (diarizer) speaker → none. The role is stamped so a renderer can re-label it.
        const declared =
          declaredSpans.length > 0
            ? metadataInForce(clipSpansToWindow(declaredSpans, segment.startMs / 1000, segment.endMs / 1000, segment.endMs / 1000))
            : undefined;
        const { speakerLabel, speakerRole } = resolveSpeakerAttribution({
          metadata: declared,
          sessionRole,
          diarizerLabel: segment.speaker,
          displayLabels,
        });
        // TASK-1100 — only a GROUPED session's segment carries the capture fields, so an ungrouped
        // record is unchanged. The wall window orders the group's mics at rebuild (AC-7); the level
        // picks which copy of a cross-mic duplicate is rendered (AC-8).
        const wall = capture ? wallWindowOf(clock, segment.startMs / 1000, segment.endMs / 1000) : undefined;
        const entity = ContextItemFactory.CreateTranscriptSegment({
          tenantId: consultation.tenantId,
          consultationId: consultation.id,
          // TASK-1092 N2 — the encounter that OWNED the session, never the one the consultation
          // has moved on to by the time a late segment lands.
          encounterSeq,
          segmentSeq: range.first + i,
          segmentKey: segmentKeyOf(input.sttSessionId, segment.utteranceIndex),
          content: segment.text,
          t0Ms: offsetMs + Math.max(0, Math.round(segment.startMs)),
          t1Ms: offsetMs + Math.max(0, Math.round(segment.endMs)),
          speaker: speakerLabel ?? null,
          capturedAt: this.parseDate(segment.capturedAt),
          metaData: {
            sttRunKey: runKey,
            sttSessionId: input.sttSessionId,
            utteranceIndex: segment.utteranceIndex,
            ...(segment.language ? { language: segment.language } : {}),
            ...(speakerRole ? { speakerRole } : {}),
            ...(capture ? { captureGroupId: capture.captureGroupId, micId: capture.micId } : {}),
            ...(wall ?? {}),
            ...(capture && typeof segment.levelDbfs === 'number' && Number.isFinite(segment.levelDbfs) ? { levelDbfs: segment.levelDbfs } : {}),
            ...(segment.criticalTermFlags?.length ? { criticalTermFlags: storedCriticalTermFlags(segment.criticalTermFlags) } : {}),
          },
        });
        stampContentCounters(entity, segment.text);
        const ciphertext = ciphertexts?.[i];
        if (ciphertext) {
          entity.encryptedContent = Buffer.from(ciphertext, 'utf8');
          entity.contentKeyVersion = parseKeyVersionFromCiphertext(ciphertext);
        }
        return entity;
      });
      const batch = await this.contextItemRepository.createSegmentsBatch(entities, tx);
      const versions = batch.inserted.map((item) => {
        const version = ContextItemVersionFactory.CreateVersion({
          contextItemId: item.id,
          versionNumber: 1,
          tenantId: item.tenantId,
          content: item.content,
          changeReason: 'initial_creation',
          changedBy: 'system',
          changeSource: 'ai',
        });
        version.metaData = { sttRunKey: runKey };
        if (item.encryptedContent) {
          version.encryptedContent = item.encryptedContent;
          version.keyVersion = item.contentKeyVersion ?? null;
        }
        return version;
      });
      if (versions.length > 0) await this.contextItemVersionRepository.createMany(versions, true, tx);
      return { inserted: batch.inserted, last: range.last };
    });

    if (inserted.length > 0) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: inserted[0].id,
        data: { consultationId: consultation.id, type: ContextItemType.TRANSCRIPT_SEGMENT, count: inserted.length, lastSegmentSeq: last },
      });
      this.announceSegmentsStored(consultation);
    }

    return { accepted: inserted.length, duplicates: segments.length - inserted.length, lastSegmentSeq: last };
  }

  /** TASK-1143 — state only, never a segment: the live monitor's `activity` frame. The segments are already stored, so a failure stops here. */
  private announceSegmentsStored(consultation: ConsultationEntity): void {
    try {
      this.eventEmitter.emit(ConsultationPipelineEvent.SegmentsStored, {
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        timestamp: new Date().toISOString(),
        status: consultation.status as SegmentsStoredPayload['status'],
        processing: consultation.processing as SegmentsStoredPayload['processing'],
        processingReason: consultation.processingReason ?? null,
        closedReason: (consultation.closedReason ?? null) as SegmentsStoredPayload['closedReason'],
        encounterSeq: consultation.currentEncounterSeq,
        version: consultation.version,
      } satisfies SegmentsStoredPayload);
    } catch (error) {
      this.logger.warn({
        message: 'Segments-stored announcement failed (best-effort, the segments are stored)',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The session's marks record as the gateway persisted it: the declared microphones
   * (`setMetadata({ mic_id, speaker_label })`) and, for a capture-group member, its capture identity
   * and clock marks (TASK-1100). EMPTY — never a failure — when nothing was recorded or the record
   * cannot be read; the segment is then stored as an ungrouped one.
   */
  private async sessionMarks(sttSessionId: string): Promise<StreamMetadataMarks> {
    const empty: StreamMetadataMarks = { spans: [], audioSec: 0 };
    if (!this.redisCache) return empty;
    try {
      const raw = await this.redisCache.get(`${STREAM_SESSION_MARKS_KEY_PREFIX}${sttSessionId}`);
      return typeof raw === 'string' && raw.length > 0 ? parseMetadataMarks(JSON.parse(raw)) : empty;
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.declared_mic_spans_unreadable',
        sttSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return empty;
    }
  }

  // ===========================================================================
  // Full transcript
  // ===========================================================================

  async onSessionFinal(input: {
    tenantId: string;
    consultationId: string;
    sttSessionId: string;
    sessionDurationMs?: number;
  }): Promise<{ contextItemId: string; versionNumber: number; segmentCount: number }> {
    const consultation = await this.loadConsultation(input.consultationId, input.tenantId);
    const runKey = sttStreamRunKey(input.sttSessionId);

    const rebuilt = await this.rebuildFullTranscript(consultation, {
      changeSource: 'ai',
      changeReason: 'stt_session_final',
      changedBy: 'system',
      metaData: { sttRunKey: runKey },
    });

    // TASK-1092 N2 — the encounter that owned this session. A late final of an EARLIER encounter
    // must neither complete the current encounter's pending stop nor announce it.
    const sessionEncounterSeq = await this.sessionEncounterSeq(consultation.id, input.sttSessionId);

    // Before `TranscriptionCreated`: its listeners may start the note (processing SUMMARIZING),
    // which this restore must never overwrite.
    await this.completePendingStop(consultation.id, sessionEncounterSeq);

    await this.settleSessionSpan(consultation, input.sttSessionId);

    if (rebuilt?.appended) {
      const timestamp = new Date().toISOString();
      this.eventEmitter.emit(ConsultationPipelineEvent.FullTranscriptRebuilt, {
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        timestamp,
        contextItemId: rebuilt.item.id,
        versionNumber: rebuilt.versionNumber,
        segmentCount: rebuilt.segmentCount,
      } satisfies FullTranscriptRebuiltPayload);
      this.eventEmitter.emit(ConsultationPipelineEvent.TranscriptionCreated, {
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        timestamp,
        contextItemId: rebuilt.item.id,
        wordCount: countTranscriptWords(rebuilt.content),
        transcriptionSource: 'streaming',
      } satisfies TranscriptionCreatedPayload);
    }

    await this.emitEncounterStoppedIfPending(consultation.id, sessionEncounterSeq);
    await this.markSessionFinal(consultation.id, input.sttSessionId);

    return rebuilt
      ? { contextItemId: rebuilt.item.id, versionNumber: rebuilt.versionNumber, segmentCount: rebuilt.segmentCount }
      : { contextItemId: '', versionNumber: 0, segmentCount: 0 };
  }

  async awaitFinal(
    consultationId: string,
    sttSessionIds: string[],
    timeoutMs: number,
    options: AwaitFinalOptions = {},
  ): Promise<'complete' | 'pending'> {
    if (sttSessionIds.length === 0) return 'complete';
    if (!this.redisCache) return 'pending';
    const deadline = Date.now() + Math.max(0, timeoutMs);
    // TASK-1100 follow-up — a session the caller reports as settled without a final (it finalized
    // with no audio, so no final will ever come) stops holding the wait. Settled is sticky; a
    // predicate failure answers "not settled", which is the old wait.
    const settled = new Set<string>();
    const isSettled = async (sid: string): Promise<boolean> => {
      if (settled.has(sid)) return true;
      if (!options.settledWithoutFinal) return false;
      try {
        if (!(await options.settledWithoutFinal(sid))) return false;
      } catch {
        return false;
      }
      settled.add(sid);
      return true;
    };
    const allFinal = async (): Promise<boolean> =>
      (
        await Promise.all(sttSessionIds.map(async (sid) => (await this.redisCache!.exists(sttFinalRedisKey(consultationId, sid))) || isSettled(sid)))
      ).every(Boolean);
    await this.markStopAwaiting(consultationId, timeoutMs);
    try {
      for (;;) {
        if (await allFinal()) return 'complete';
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          // Stop waiting BEFORE the last look: a final that lands after it finds no waiter and
          // completes the stop itself, so a final is never left to nobody.
          await this.clearStopAwaiting(consultationId);
          return (await allFinal()) ? 'complete' : 'pending';
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(AWAIT_FINAL_POLL_MS, remaining)));
      }
    } finally {
      await this.clearStopAwaiting(consultationId);
    }
  }

  async onSegmentEdited(segmentItemId: string, versionNumber: number, changedBy: string): Promise<void> {
    const segment = await this.contextItemRepository.findByIdOrNull(segmentItemId);
    if (!segment) throw new NotFoundException(`Context item ${segmentItemId} not found`);
    if (segment.type !== ContextItemType.TRANSCRIPT_SEGMENT) return;

    // The edit may still be inside its caller's transaction; the rebuild must read it committed.
    if (!(await this.awaitSegmentVersion(segment, versionNumber))) {
      this.logger.warn({ message: 'transcript_record.segment_edit_not_visible', segmentItemId, versionNumber });
      return;
    }

    // Before the first session final there is no FULL_TRANSCRIPT to derive from; the
    // final rebuild reads the edited version anyway.
    if (!(await this.contextItemRepository.findFullTranscript(segment.consultationId))) return;

    const consultation = await this.loadConsultation(segment.consultationId, segment.tenantId);
    const rebuilt = await this.rebuildFullTranscript(
      consultation,
      {
        changeSource: 'segment_edit',
        changeReason: 'segment_edit',
        changedBy,
        metaData: { derivedFrom: { contextItemId: segmentItemId, versionNumber } },
      },
      { segmentSeq: segment.segmentSeq ?? null, encounterSeq: segment.encounterSeq ?? null },
    );
    if (rebuilt?.appended) {
      this.eventEmitter.emit(ConsultationPipelineEvent.FullTranscriptRebuilt, {
        consultationId: consultation.id,
        tenantId: consultation.tenantId,
        userId: changedBy,
        timestamp: new Date().toISOString(),
        contextItemId: rebuilt.item.id,
        versionNumber: rebuilt.versionNumber,
        segmentCount: rebuilt.segmentCount,
      } satisfies FullTranscriptRebuiltPayload);
    }
  }

  // ===========================================================================
  // Recording
  // ===========================================================================

  async appendRecordingPart(input: {
    consultationId: string;
    audioRecordingId: string;
    mediaId: string;
    durationMs: number;
    encounterSeq: number;
    sttSessionId: string;
  }): Promise<{ contextItemId: string; versionNumber: number; totalMs: number }> {
    const consultation = await this.loadConsultation(input.consultationId);
    const audio = await this.audioRecordingRepository.findByIdOrNull(input.audioRecordingId);
    if (!audio) throw new NotFoundException(`Audio recording ${input.audioRecordingId} not found`);

    let container = (await this.contextItemRepository.findAudioRecordings(consultation.id))[0] ?? null;
    const current = this.manifestOf(container);
    if (container && current.parts.some((part) => part.audioRecordingId === input.audioRecordingId)) {
      return { contextItemId: container.id, versionNumber: container.currentVersionNumber, totalMs: current.totalMs };
    }

    const durationMs = Math.max(0, Math.round(input.durationMs));
    const settled = await this.settledSessionSpan(input.sttSessionId);
    const span = settled
      ? {
          startMs: settled.offsetMs,
          endMs: (await this.consultationRepository.advanceRecordingCursor(consultation.id, Math.max(0, durationMs - settled.spanMs))).endMs,
        }
      : await this.consultationRepository.advanceRecordingCursor(consultation.id, durationMs);
    const codec = current.codec ?? audio.codec ?? audio.format ?? null;

    audio.encounterSeq = input.encounterSeq;
    audio.recordingStartMs = span.startMs;
    audio.sttSessionId = input.sttSessionId || null;
    if (!audio.codec && codec) audio.codec = codec;
    await this.audioRecordingRepository.update(audio.id, audio);

    const manifest: RecordingManifest = {
      codec,
      totalMs: current.totalMs + durationMs,
      parts: [
        ...current.parts,
        {
          audioRecordingId: input.audioRecordingId,
          mediaId: input.mediaId,
          encounterSeq: input.encounterSeq,
          sttSessionId: input.sttSessionId || null,
          startMs: span.startMs,
          durationMs,
        },
      ],
    };

    if (!container) {
      container = await this.contextItemRepository.create(ContextItemFactory.CreateAudioRecording(consultation.tenantId, consultation.id));
    }
    const versionNumber = await this.appendVersion(
      container,
      null,
      {
        changeSource: 'system',
        changeReason: 'recording_part',
        changedBy: 'system',
        metaData: { manifest },
      },
      { ...(container.metaData ?? {}), manifest },
    );
    await this.extendEncounterWindow(consultation.id, input.encounterSeq, span.endMs);

    return { contextItemId: container.id, versionNumber, totalMs: manifest.totalMs };
  }

  /**
   * BUG-068 — the stop closes the encounter at the cursor as it stands, before this session's part
   * has landed, so the part's end moves the window. A repeat of the part returns earlier, so this
   * runs once per part. Never throws: the manifest is written and a retry would return early.
   */
  private async extendEncounterWindow(consultationId: string, encounterSeq: number, endMs: number): Promise<void> {
    if (!this.encounterRepository) return;
    try {
      const encounter = await this.encounterRepository.findBySeq(consultationId, encounterSeq);
      if (!encounter || (encounter.recordingEndMs ?? 0) >= endMs) return;
      encounter.recordingEndMs = endMs;
      await this.encounterRepository.update(encounter.id, encounter);
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.encounter_window_not_extended',
        consultationId,
        encounterSeq,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1152 — the recording backfill's one write per consultation. `parts` are every part the
   * consultation should hold, in timeline order; they are laid end to end, which the timeline's
   * `part.startMs + (time within the session)` reads correctly whatever a session's bound offset was.
   *
   * The manifest version goes last, and an unchanged manifest writes nothing, so a run stopped at
   * any point is finished by the next run. Refuses to drop a part the manifest already holds.
   */
  async rebuildRecordingManifest(input: {
    consultationId: string;
    codec: string | null;
    parts: readonly Omit<RecordingManifestPart, 'startMs'>[];
  }): Promise<{ contextItemId: string; versionNumber: number; totalMs: number; changed: boolean }> {
    const consultation = await this.loadConsultation(input.consultationId);
    const container = (await this.contextItemRepository.findAudioRecordings(consultation.id))[0];
    if (!container) throw new NotFoundException(`Consultation ${consultation.id} has no ${ContextItemType.AUDIO_RECORDING} item`);

    const current = this.manifestOf(container);
    const wanted = new Set(input.parts.map((part) => part.audioRecordingId));
    const dropped = current.parts.find((part) => !wanted.has(part.audioRecordingId));
    if (dropped) throw new BadRequestException(`Rebuilding the recording of ${consultation.id} would drop part ${dropped.audioRecordingId}`);

    let totalMs = 0;
    const parts = input.parts.map((part) => {
      const expiredAt = current.parts.find((held) => held.audioRecordingId === part.audioRecordingId)?.expiredAt;
      const placed: RecordingManifestPart = { ...part, startMs: totalMs, ...(expiredAt ? { expiredAt } : {}) };
      totalMs += part.durationMs;
      return placed;
    });
    const manifest: RecordingManifest = { codec: current.codec ?? input.codec, totalMs, parts };
    const samePart = (a: RecordingManifestPart, b: RecordingManifestPart | undefined) =>
      !!b &&
      a.audioRecordingId === b.audioRecordingId &&
      a.mediaId === b.mediaId &&
      a.encounterSeq === b.encounterSeq &&
      a.sttSessionId === b.sttSessionId &&
      a.startMs === b.startMs &&
      a.durationMs === b.durationMs;
    if (
      manifest.codec === current.codec &&
      manifest.totalMs === current.totalMs &&
      parts.length === current.parts.length &&
      parts.every((part, index) => samePart(part, current.parts[index]))
    ) {
      return { contextItemId: container.id, versionNumber: container.currentVersionNumber, totalMs, changed: false };
    }

    for (const part of parts) {
      const audio = await this.audioRecordingRepository.findByIdOrNull(part.audioRecordingId);
      if (!audio) throw new NotFoundException(`Audio recording ${part.audioRecordingId} not found`);
      audio.encounterSeq = part.encounterSeq;
      audio.recordingStartMs = part.startMs;
      audio.sttSessionId = part.sttSessionId;
      await this.audioRecordingRepository.update(audio.id, audio);
    }
    await this.placeEncountersOnParts(consultation.id, parts);
    const cursorMs = consultation.recordingCursorMs ?? 0;
    if (totalMs > cursorMs) await this.consultationRepository.advanceRecordingCursor(consultation.id, totalMs - cursorMs);

    const versionNumber = await this.appendVersion(
      container,
      null,
      { changeSource: 'system', changeReason: 'recording_backfill', changedBy: 'system', metaData: { manifest } },
      { ...(container.metaData ?? {}), manifest },
    );
    return { contextItemId: container.id, versionNumber, totalMs, changed: true };
  }

  /**
   * TASK-1153 — retention is about to remove these sessions' audio. Marks their parts in one version,
   * before the objects go, so a part is never signed after its object is deleted. Positions do not
   * change, so transcript offsets stay right. Writes nothing when no part changes.
   */
  async expireRecordingParts(input: { consultationId: string; sttSessionIds: readonly string[] }): Promise<{ expired: number; changed: boolean }> {
    const container = (await this.contextItemRepository.findAudioRecordings(input.consultationId))[0] ?? null;
    const current = this.manifestOf(container);
    const sessions = new Set(input.sttSessionIds);
    const expiring = current.parts.filter((part) => part.sttSessionId && sessions.has(part.sttSessionId) && !part.expiredAt);
    if (!container || expiring.length === 0) return { expired: 0, changed: false };

    const expiredAt = new Date().toISOString();
    const manifest: RecordingManifest = { ...current, parts: current.parts.map((part) => (expiring.includes(part) ? { ...part, expiredAt } : part)) };
    await this.appendVersion(
      container,
      null,
      { changeSource: 'system', changeReason: 'recording_expired', changedBy: 'system', metaData: { manifest } },
      { ...(container.metaData ?? {}), manifest },
    );
    return { expired: expiring.length, changed: true };
  }

  /** Each encounter's window becomes the span of its parts; an encounter with no part keeps its own. */
  private async placeEncountersOnParts(consultationId: string, parts: readonly RecordingManifestPart[]): Promise<void> {
    if (!this.encounterRepository) return;
    const windows = new Map<number, { startMs: number; endMs: number }>();
    for (const part of parts) {
      const window = windows.get(part.encounterSeq);
      const endMs = part.startMs + part.durationMs;
      windows.set(
        part.encounterSeq,
        window ? { startMs: Math.min(window.startMs, part.startMs), endMs: Math.max(window.endMs, endMs) } : { startMs: part.startMs, endMs },
      );
    }
    for (const [seq, window] of windows) {
      const encounter = await this.encounterRepository.findBySeq(consultationId, seq);
      if (!encounter) continue;
      encounter.recordingStartMs = window.startMs;
      encounter.recordingEndMs = window.endMs;
      await this.encounterRepository.update(encounter.id, encounter);
    }
  }

  /**
   * A session whose capture was never stored (dual capture off) still occupied the recording
   * timeline: advance the cursor to the end of its last segment and close its encounter's
   * window there. The advance is recorded on the session job (`recordingSpanMs`) so a recording
   * part that arrives afterwards only adds what the segments did not already cover. Never throws.
   */
  private async settleSessionSpan(consultation: ConsultationEntity, sttSessionId: string): Promise<void> {
    try {
      const container = (await this.contextItemRepository.findAudioRecordings(consultation.id))[0] ?? null;
      if (this.manifestOf(container).parts.some((part) => part.sttSessionId === sttSessionId)) return;

      const segments = (await this.contextItemRepository.findSegments(consultation.id)).filter(
        (segment) => (segment.metaData as Record<string, unknown> | undefined)?.sttSessionId === sttSessionId,
      );
      if (segments.length === 0) return;
      const sessionEndMs = segments.reduce((max, segment) => Math.max(max, segment.t1Ms ?? 0), 0);
      const offsetMs = segments.reduce((min, segment) => Math.min(min, segment.t0Ms ?? min), sessionEndMs);

      const current = await this.loadConsultation(consultation.id, consultation.tenantId);
      let cursorMs = current.recordingCursorMs ?? 0;
      if (sessionEndMs > cursorMs) {
        cursorMs = (await this.consultationRepository.advanceRecordingCursor(consultation.id, sessionEndMs - cursorMs)).endMs;
        await this.stampSessionSpan(sttSessionId, sessionEndMs - offsetMs);
      }

      const encounterSeq = segments[segments.length - 1].encounterSeq;
      const encounter =
        this.encounterRepository && encounterSeq != null ? await this.encounterRepository.findBySeq(consultation.id, encounterSeq) : null;
      if (encounter && this.encounterRepository) {
        const startMs = encounter.recordingStartMs ?? offsetMs;
        const endMs = Math.max(encounter.recordingEndMs ?? 0, cursorMs);
        if (encounter.recordingStartMs !== startMs || encounter.recordingEndMs !== endMs) {
          encounter.recordingStartMs = startMs;
          encounter.recordingEndMs = endMs;
          await this.encounterRepository.update(encounter.id, encounter);
        }
      }
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.session_span_not_settled',
        consultationId: consultation.id,
        sttSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async stampSessionSpan(sttSessionId: string, spanMs: number): Promise<void> {
    const [job] = await this.transcriptionJobRepository.findAll({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
      filters: { streamSessionId: sttSessionId } as any,
      limit: 1,
      sort: [{ createdAt: 'desc' }],
    });
    if (!job) return;
    job.metaData = { ...((job.metaData ?? {}) as Record<string, unknown>), recordingSpanMs: spanMs };
    await this.transcriptionJobRepository.update(job.id, job);
  }

  /** The span the segments already put on the timeline for this session, when the fallback ran. */
  private async settledSessionSpan(sttSessionId: string): Promise<{ offsetMs: number; spanMs: number } | null> {
    if (!sttSessionId) return null;
    const [job] = await this.transcriptionJobRepository.findAll({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
      filters: { streamSessionId: sttSessionId } as any,
      limit: 1,
      sort: [{ createdAt: 'desc' }],
    });
    const meta = (job?.metaData ?? {}) as Record<string, unknown>;
    if (typeof meta.recordingSpanMs !== 'number' || typeof meta.recordingOffsetMs !== 'number') return null;
    return { offsetMs: meta.recordingOffsetMs, spanMs: meta.recordingSpanMs };
  }

  // ===========================================================================
  // Per-encounter artifacts
  // ===========================================================================

  async upsertEncounterArtifact(input: {
    consultationId: string;
    encounterSeq: number;
    type: 'FACT_LEDGER' | 'ENCOUNTER_RECAP';
    content: string;
    source: 'AI' | 'SYSTEM';
    changedBy: string;
    metaData: Record<string, unknown>;
  }): Promise<{ contextItemId: string; versionNumber: number }> {
    const consultation = await this.loadConsultation(input.consultationId);
    const type = input.type === 'FACT_LEDGER' ? ContextItemType.FACT_LEDGER : ContextItemType.ENCOUNTER_RECAP;
    const write: VersionWrite = {
      changeSource: input.source === 'AI' ? 'ai' : 'system',
      changeReason: input.type === 'FACT_LEDGER' ? 'fact_ledger' : 'encounter_recap',
      changedBy: input.changedBy,
      metaData: input.metaData,
    };

    const existing = await this.contextItemRepository.findEncounterArtifact(consultation.id, type, input.encounterSeq);
    if (existing) {
      const versionNumber = await this.appendVersion(existing, input.content, write, { ...(existing.metaData ?? {}), ...input.metaData });
      return { contextItemId: existing.id, versionNumber };
    }

    const item = ContextItemFactory.CreateContextItem({
      tenantId: consultation.tenantId,
      consultationId: consultation.id,
      type,
      source: input.source === 'AI' ? ContextItemSource.AI : ContextItemSource.SYSTEM,
      content: input.content,
      encounterSeq: input.encounterSeq,
      metaData: input.metaData,
      createdBy: input.changedBy,
    });
    try {
      const saved = await this.createWithFirstVersion(item, write);
      return { contextItemId: saved.id, versionNumber: 1 };
    } catch (error) {
      // A concurrent producer won the partial unique index — append to its item instead.
      const winner = await this.contextItemRepository.findEncounterArtifact(consultation.id, type, input.encounterSeq);
      if (!winner) throw error;
      const versionNumber = await this.appendVersion(winner, input.content, write, { ...(winner.metaData ?? {}), ...input.metaData });
      return { contextItemId: winner.id, versionNumber };
    }
  }

  // ===========================================================================
  // Internals
  // ===========================================================================

  private async awaitSegmentVersion(segment: ContextItemEntity, versionNumber: number): Promise<boolean> {
    let current: ContextItemEntity | null = segment;
    const deadline = Date.now() + SEGMENT_EDIT_COMMIT_WAIT_MS;
    while ((current?.currentVersionNumber ?? 0) < versionNumber) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, SEGMENT_EDIT_POLL_MS));
      current = await this.contextItemRepository.findByIdOrNull(segment.id);
    }
    return true;
  }

  private async loadConsultation(consultationId: string, tenantId?: string): Promise<ConsultationEntity> {
    const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
    if (!consultation || (tenantId !== undefined && consultation.tenantId !== tenantId)) {
      throw new NotFoundException(`Consultation ${consultationId} not found`);
    }
    return consultation;
  }

  /**
   * Where this STT session sits on the consultation: its offset on the recording timeline and the
   * encounter that owns it. The session's `TranscriptionJob.metaData` is authoritative
   * (`recordingOffsetMs` and `encounterSeq`, both stamped by the lifecycle `start` that bound the
   * session); a job without them is bound here, ONCE, to the recording cursor and the current
   * encounter as they stand at the session's first ingest (TASK-1092 N2).
   */
  private async sessionBinding(consultation: ConsultationEntity, sttSessionId: string): Promise<{ offsetMs: number; encounterSeq: number }> {
    const [job] = await this.transcriptionJobRepository.findAll({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
      filters: { streamSessionId: sttSessionId } as any,
      limit: 1,
      sort: [{ createdAt: 'desc' }],
    });
    const meta = (job?.metaData ?? {}) as Record<string, unknown>;
    const boundOffset = typeof meta.recordingOffsetMs === 'number' ? meta.recordingOffsetMs : null;
    const boundEncounter = typeof meta.encounterSeq === 'number' && meta.encounterSeq > 0 ? meta.encounterSeq : null;
    const offsetMs = boundOffset ?? consultation.recordingCursorMs ?? 0;
    const encounterSeq = boundEncounter ?? consultation.currentEncounterSeq;
    if (job && (boundOffset === null || boundEncounter === null)) {
      try {
        job.metaData = { ...meta, recordingOffsetMs: offsetMs, encounterSeq };
        await this.transcriptionJobRepository.update(job.id, job);
      } catch (error) {
        this.logger.warn({
          message: 'transcript_record.binding_offset_not_stamped',
          sttSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { offsetMs, encounterSeq };
  }

  /**
   * The encounter that owns an STT session (TASK-1092 N2): the job's bound `encounterSeq`, else the
   * encounter its segments were stamped with. `null` when neither says — the caller then treats the
   * session as the current encounter's, which is what it did before the binding existed.
   */
  private async sessionEncounterSeq(consultationId: string, sttSessionId: string): Promise<number | null> {
    try {
      const [job] = await this.transcriptionJobRepository.findAll({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
        filters: { streamSessionId: sttSessionId } as any,
        limit: 1,
        sort: [{ createdAt: 'desc' }],
      });
      const bound = (job?.metaData as Record<string, unknown> | null | undefined)?.encounterSeq;
      if (typeof bound === 'number' && bound > 0) return bound;
      const segment = (await this.contextItemRepository.findSegments(consultationId)).find(
        (item) => (item.metaData as Record<string, unknown> | undefined)?.sttSessionId === sttSessionId && typeof item.encounterSeq === 'number',
      );
      return segment?.encounterSeq ?? null;
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.session_encounter_unreadable',
        consultationId,
        sttSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** One Transit round trip for the whole batch; `null` when encryption is skipped (dev/test). */
  private async encryptTexts(texts: string[]): Promise<string[] | null> {
    let ciphertexts: string[] | null = null;
    await encryptPhiFields(
      this.secretsService,
      'ContextItem segment content',
      async () => {
        const secrets = this.secretsService!;
        const key = secrets.getPhiTransitKeyName();
        const plaintexts = texts.map((text) => Buffer.from(text, 'utf8'));
        const out = await secrets.encryptBatch(plaintexts, key);
        if (out.length !== texts.length) throw new Error('Transit batch encrypt returned a mismatched result count');
        ciphertexts = out;
      },
      this.logger,
    );
    return ciphertexts;
  }

  /**
   * The FULL_TRANSCRIPT item is attributed to the latest encounter its segments reach (TASK-1079 r9):
   * when a rebuild reaches a later encounter the item moves there — `encounterSeq` and `occurredAt`
   * (now, after that encounter's segments) — so the timeline groups it under the newest encounter.
   * Each version carries `metaData.changeNote` (see `transcriptChangeNote`).
   */
  private async rebuildFullTranscript(
    consultation: ConsultationEntity,
    write: VersionWrite,
    edited?: { segmentSeq: number | null; encounterSeq: number | null },
  ): Promise<{ item: ContextItemEntity; versionNumber: number; segmentCount: number; content: string; appended: boolean } | null> {
    const segments = (await this.contextItemRepository.findSegments(consultation.id)).filter(
      (segment) => !(segment.metaData as Record<string, unknown> | undefined)?.origin,
    );
    if (segments.length === 0) return null;

    const texts = await this.segmentTexts(segments);
    // TASK-1100 (AC-7/AC-8) — a capture group's mics in wall-clock order, cross-mic duplicates once.
    // A consultation with no grouped segment comes back in `findSegments` order, untouched.
    const merged = await this.mergeGroupedSegments(consultation, segments, texts);
    const content = this.render(merged.segments, merged.texts);
    const segmentDigest = createHash('sha256')
      .update(segments.map((s) => `${s.id}:${s.currentVersionNumber}`).join('|') + merged.digestSuffix)
      .digest('hex');
    const itemMeta = { ...(write.metaData?.sttRunKey ? { sttRunKey: write.metaData.sttRunKey } : {}), segmentDigest, segmentCount: segments.length };
    const encounterSeq =
      segments.reduce<number | null>(
        (latest, segment) =>
          typeof segment.encounterSeq === 'number' && (latest === null || segment.encounterSeq > latest) ? segment.encounterSeq : latest,
        null,
      ) ??
      consultation.currentEncounterSeq ??
      1;

    const existing = await this.contextItemRepository.findFullTranscript(consultation.id);
    if (existing) {
      const existingMeta = (existing.metaData ?? {}) as Record<string, unknown>;
      if (existingMeta.segmentDigest === segmentDigest) {
        return { item: existing, versionNumber: existing.currentVersionNumber, segmentCount: segments.length, content, appended: false };
      }
      const priorEncounterSeq = existing.encounterSeq ?? null;
      const changeNote = transcriptChangeNote({ priorEncounterSeq, encounterSeq, edited });
      if (priorEncounterSeq !== encounterSeq) {
        existing.encounterSeq = encounterSeq;
        existing.occurredAt = new Date();
      }
      const versionNumber = await this.appendVersion(
        existing,
        content,
        { ...write, metaData: { ...write.metaData, segmentDigest, segmentCount: segments.length, changeNote } },
        { ...existingMeta, ...itemMeta },
      );
      return { item: existing, versionNumber, segmentCount: segments.length, content, appended: true };
    }

    const item = ContextItemFactory.CreateContextItem({
      tenantId: consultation.tenantId,
      consultationId: consultation.id,
      type: ContextItemType.FULL_TRANSCRIPT,
      source: ContextItemSource.TRANSCRIPTION,
      content,
      encounterSeq,
      metaData: itemMeta,
      createdBy: write.changedBy,
    });
    const saved = await this.createWithFirstVersion(item, {
      ...write,
      metaData: {
        ...write.metaData,
        segmentDigest,
        segmentCount: segments.length,
        changeNote: transcriptChangeNote({ priorEncounterSeq: undefined, encounterSeq, edited }),
      },
    });
    return { item: saved, versionNumber: 1, segmentCount: segments.length, content, appended: true };
  }

  /**
   * TASK-1100 — order and de-duplicate the segments for rendering ({@link mergeMicTimeline}), and keep
   * each suppressed copy's `metaData.crossMicDuplicateOf` in step (set, changed or cleared; written only
   * on a difference, so a rebuild with nothing new writes nothing). The suppressed copy stays stored.
   * `digestSuffix` folds the dedup policy into the rebuild digest of a GROUPED consultation only, so a
   * tenant changing the policy re-renders it while every ungrouped digest stays as it was.
   */
  private async mergeGroupedSegments(
    consultation: ConsultationEntity,
    segments: ContextItemEntity[],
    texts: string[],
  ): Promise<{ segments: ContextItemEntity[]; texts: string[]; digestSuffix: string }> {
    const metaOf = (segment: ContextItemEntity) => (segment.metaData ?? {}) as Record<string, unknown>;
    if (!segments.some((segment) => typeof metaOf(segment).captureGroupId === 'string')) return { segments, texts, digestSuffix: '' };

    const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
    const text = new Map(segments.map((segment, i) => [segment.id, texts[i]]));
    const byId = new Map(segments.map((segment) => [segment.id, segment]));
    const entries: Array<MicTimelineEntry & { segment: ContextItemEntity }> = segments.map((segment) => {
      const meta = metaOf(segment);
      return {
        segment,
        id: segment.id,
        encounterSeq: segment.encounterSeq,
        segmentSeq: segment.segmentSeq,
        t0Ms: segment.t0Ms,
        t1Ms: segment.t1Ms,
        text: text.get(segment.id) ?? '',
        ...(typeof meta.captureGroupId === 'string' ? { captureGroupId: meta.captureGroupId } : {}),
        ...(typeof meta.micId === 'string' ? { micId: meta.micId } : {}),
        ...(typeof meta.sttSessionId === 'string' ? { sessionId: meta.sttSessionId } : {}),
        ...(finite(meta.wallStartMs) !== undefined ? { wallStartMs: finite(meta.wallStartMs) } : {}),
        ...(finite(meta.wallEndMs) !== undefined ? { wallEndMs: finite(meta.wallEndMs) } : {}),
        ...(finite(meta.levelDbfs) !== undefined ? { levelDbfs: finite(meta.levelDbfs) } : {}),
      };
    });

    const policy = await this.crossMicDedupPolicy(consultation.tenantId);
    const { ordered, duplicateOf } = mergeMicTimeline(entries, policy);

    const changed: ContextItemEntity[] = [];
    for (const segment of segments) {
      const keptId = duplicateOf.get(segment.id);
      const kept = keptId ? byId.get(keptId) : undefined;
      const want = kept ? { contextItemId: kept.id, segmentSeq: kept.segmentSeq ?? null } : undefined;
      const meta = metaOf(segment);
      if (JSON.stringify(meta.crossMicDuplicateOf) === JSON.stringify(want)) continue;
      const { crossMicDuplicateOf: _previous, ...rest } = meta;
      segment.metaData = want ? { ...rest, crossMicDuplicateOf: want } : rest;
      changed.push(segment);
    }
    // TASK-1100 (review B) — each segment's metaData differs, so this is not one `updateMany`; the
    // writes go out in bounded parallel chunks instead of one awaited round trip per segment.
    for (let i = 0; i < changed.length; i += CROSS_MIC_MARK_CONCURRENCY) {
      await Promise.all(changed.slice(i, i + CROSS_MIC_MARK_CONCURRENCY).map((segment) => this.contextItemRepository.update(segment.id, segment)));
    }

    return {
      segments: ordered.map((entry) => entry.segment),
      texts: ordered.map((entry) => entry.text),
      digestSuffix: `|crossMicDedup:${policy.enabled}:${policy.overlapRatio}:${policy.similarity}`,
    };
  }

  /** TASK-1100 (review B) — the tenant's `consultation.speakerRoles.displayLabels` (tenant → SYSTEM → default). Never throws. */
  private async speakerRoleDisplayLabels(tenantId: string): Promise<SpeakerRoleDisplayLabels | undefined> {
    if (!this.effectiveSettings) return undefined;
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_SPEAKER_ROLE_DISPLAY_LABELS_KEY, { tenantId });
      return resolveSpeakerRoleDisplayLabels(resolved.value);
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.speaker_role_labels_unresolved — using the default labels',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** The tenant's `consultation.transcript.crossMicDedup` (tenant → SYSTEM → default). Never throws. */
  private async crossMicDedupPolicy(tenantId: string): Promise<CrossMicDedupPolicy> {
    if (!this.effectiveSettings) return { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT };
    try {
      const resolved = await this.effectiveSettings.resolveEffective(CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_KEY, { tenantId });
      return resolveCrossMicDedupPolicy(resolved.value);
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.cross_mic_dedup_unresolved — using the default policy',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT };
    }
  }

  /** Plaintext of each segment's current version (decrypt-on-read first, one batch decrypt for the rest). */
  private async segmentTexts(segments: ContextItemEntity[]): Promise<string[]> {
    const texts = segments.map((segment) => segment.content ?? null);
    const missing = segments
      .map((segment, i) => ({ i, ct: segment.encryptedContent }))
      .filter(({ i, ct }) => texts[i] === null && ct && ct.length > 0);
    if (missing.length > 0 && this.secretsService) {
      const plaintexts = await this.secretsService.decryptBatch(
        missing.map(({ ct }) => Buffer.from(ct as Uint8Array).toString('utf8')),
        this.secretsService.getPhiTransitKeyName(),
      );
      missing.forEach(({ i }, n) => (texts[i] = plaintexts[n].toString('utf8')));
    }
    return texts.map((text) => text ?? '');
  }

  /** One line per segment (`speaker: text`), a blank line between encounters. */
  private render(segments: ContextItemEntity[], texts: string[]): string {
    const lines: string[] = [];
    let encounter: number | null | undefined;
    segments.forEach((segment, i) => {
      const text = texts[i].trim();
      if (!text) return;
      if (encounter !== undefined && segment.encounterSeq !== encounter) lines.push('');
      encounter = segment.encounterSeq;
      lines.push(segment.speaker ? `${segment.speaker}: ${text}` : text);
    });
    return lines.join('\n');
  }

  private async createWithFirstVersion(item: ContextItemEntity, write: VersionWrite): Promise<ContextItemEntity> {
    await this.encryptItem(item);
    const version = this.buildVersion(item, 1, item.content ?? null, write);
    await this.encryptVersion(version);
    const saved = await this.inTransaction(async (tx) => {
      const created = await this.contextItemRepository.create(item, tx);
      await this.contextItemVersionRepository.create(version, tx);
      return created;
    });
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      data: { consultationId: saved.consultationId, type: saved.type, versionCreated: 1 },
    });
    return saved;
  }

  /** Append the next version and move the item to it. `content === null` keeps a media item body-less. */
  private async appendVersion(
    item: ContextItemEntity,
    content: string | null,
    write: VersionWrite,
    itemMetaData: Record<string, unknown>,
  ): Promise<number> {
    const latest = await this.contextItemVersionRepository.getLatestVersionNumber(item.id);
    const versionNumber = latest + 1;

    if (content !== null) {
      item.content = content;
      stampContentCounters(item, content);
      item.markQdrantNeedsSync();
      await this.encryptItem(item);
    }
    item.metaData = itemMetaData;
    item.currentVersionNumber = versionNumber;
    item.updatedBy = write.changedBy;

    const version = this.buildVersion(item, versionNumber, content, write);
    await this.encryptVersion(version);
    await this.inTransaction(async (tx) => {
      await this.contextItemVersionRepository.create(version, tx);
      await this.contextItemRepository.update(item.id, item, tx);
    });
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: item.id,
      data: { consultationId: item.consultationId, type: item.type, versionCreated: versionNumber, changeSource: write.changeSource },
    });
    return versionNumber;
  }

  private buildVersion(item: ContextItemEntity, versionNumber: number, content: string | null, write: VersionWrite): ContextItemVersionEntity {
    const version = ContextItemVersionFactory.CreateVersion({
      contextItemId: item.id,
      versionNumber,
      tenantId: item.tenantId,
      content,
      changeReason: write.changeReason,
      changedBy: write.changedBy,
      changeSource: write.changeSource,
    });
    if (write.metaData) version.metaData = write.metaData;
    return version;
  }

  private async encryptItem(item: ContextItemEntity): Promise<void> {
    await encryptPhiFields(
      this.secretsService,
      'ContextItem content',
      () => this.contextItemRepository.encryptContentIntoEntity(item, this.secretsService!),
      this.logger,
    );
  }

  private async encryptVersion(version: ContextItemVersionEntity): Promise<void> {
    await encryptPhiFields(
      this.secretsService,
      'ContextItemVersion',
      () => this.contextItemVersionRepository.encryptFieldsIntoEntity(version, this.secretsService!),
      this.logger,
    );
  }

  private manifestOf(container: ContextItemEntity | null): RecordingManifest {
    const manifest = (container?.metaData as Record<string, unknown> | undefined)?.manifest as RecordingManifest | undefined;
    return {
      codec: manifest?.codec ?? null,
      totalMs: typeof manifest?.totalMs === 'number' ? manifest.totalMs : 0,
      parts: Array.isArray(manifest?.parts) ? manifest.parts : [],
    };
  }

  /**
   * A stop that returned `pending` (D-28) left processing at FINALIZING_TRANSCRIPT, which the note
   * writer does not overwrite and the stop poll reads as `pending`. The session final that lands
   * after it restores the processing the stop replaced (IDLE when none) and announces
   * `transcript_final`, exactly as a `complete` stop does. Skipped while a stop still waits in
   * `awaitFinal` — that stop does both itself. Best-effort: the transcript is already written.
   */
  private async completePendingStop(consultationId: string, sessionEncounterSeq: number | null): Promise<void> {
    try {
      const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
      if (!consultation || consultation.status !== ConsultationStatus.STOPPED) return;
      // The pending stop is the CURRENT encounter's: an earlier encounter's late final is not its final.
      if (sessionEncounterSeq !== null && sessionEncounterSeq !== consultation.currentEncounterSeq) return;
      if (consultation.processing !== ConsultationProcessing.FINALIZING_TRANSCRIPT) return;
      if (await this.isStopAwaiting(consultationId)) return;

      const restored = consultation.processingPrior ?? ConsultationProcessing.IDLE;
      // TASK-1101 — manual mode: "transcript ready, no note yet", in a compare-and-set on the stop's
      // FINALIZING_TRANSCRIPT so a value another writer set meanwhile is kept.
      // An unreadable mode costs only the reason, never the completion of the stop.
      const transcriptReady =
        restored === ConsultationProcessing.IDLE &&
        // swallow-ok: the mode only decides the TRANSCRIPT_READY reason; the restore itself must happen
        (await this.summaryTrigger?.isManual(consultation).catch(() => false)) === true;
      if (transcriptReady) {
        const written = await this.consultationRepository.setProcessing(consultationId, restored, {
          prior: null,
          reason: TRANSCRIPT_READY_REASON,
          onlyIfProcessing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
        });
        if (!written) return;
      } else {
        await this.consultationRepository.setProcessing(consultationId, restored, { prior: null });
      }
      const at = new Date().toISOString();
      const processingReason = ConsultationEntity.processingReasonFor(restored, transcriptReady ? TRANSCRIPT_READY_REASON : null);
      this.eventEmitter.emit(ConsultationPipelineEvent.LifecycleChanged, {
        consultationId,
        tenantId: consultation.tenantId,
        timestamp: at,
        event: {
          type: 'transcript_final',
          consultationId,
          status: consultation.status as LifecycleChangedPayload['event']['status'],
          processing: restored as LifecycleChangedPayload['event']['processing'],
          ...(processingReason ? { processingReason } : {}),
          encounterSeq: consultation.currentEncounterSeq,
          version: consultation.version,
          at,
          // The lifecycle publisher assigns the stream sequence.
          seq: 0,
        },
      } satisfies LifecycleChangedPayload);
    } catch (error) {
      this.logger.warn({
        message: 'transcript_record.pending_stop_not_completed',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async markStopAwaiting(consultationId: string, timeoutMs: number): Promise<void> {
    try {
      await this.redisCache?.setex(stopAwaitingFinalRedisKey(consultationId), Math.ceil(Math.max(0, timeoutMs) / 1000) + 60, '1');
    } catch (error) {
      this.logger.warn({ message: 'transcript_record.stop_waiter_mark_failed', error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async clearStopAwaiting(consultationId: string): Promise<void> {
    try {
      await this.redisCache?.del(stopAwaitingFinalRedisKey(consultationId));
    } catch (error) {
      this.logger.warn({ message: 'transcript_record.stop_waiter_clear_failed', error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Unreadable ⇒ `false`: completing the stop twice is harmless, never completing it is not. */
  private async isStopAwaiting(consultationId: string): Promise<boolean> {
    if (!this.redisCache) return false;
    try {
      return Boolean(await this.redisCache.exists(stopAwaitingFinalRedisKey(consultationId)));
    } catch {
      return false;
    }
  }

  /**
   * A session final that lands after `stop()` returned `pending` completes that stop: the
   * consultation is STOPPED and nobody has announced the encounter yet. The Redis claim makes
   * this and the lifecycle's own emission mutually exclusive.
   */
  private async emitEncounterStoppedIfPending(consultationId: string, sessionEncounterSeq: number | null): Promise<void> {
    const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
    if (!consultation) return;
    // TASK-1092 N2 — an encounter before the current one has ended by definition (a later `open`
    // appended its successor): its late final announces IT, whatever the consultation is doing now.
    const earlier = sessionEncounterSeq !== null && sessionEncounterSeq < consultation.currentEncounterSeq;
    if (!earlier && consultation.status !== ConsultationStatus.STOPPED) return;
    const encounterSeq = earlier ? sessionEncounterSeq : consultation.currentEncounterSeq;
    if (!(await this.claim(encounterStoppedRedisKey(consultationId, encounterSeq)))) return;
    this.eventEmitter.emit(ConsultationPipelineEvent.EncounterStopped, {
      consultationId,
      tenantId: consultation.tenantId,
      timestamp: new Date().toISOString(),
      encounterSeq,
    } satisfies EncounterStoppedPayload);
  }

  private async claim(key: string): Promise<boolean> {
    if (!this.redisCache) return true;
    try {
      const result = await this.redisCache.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        key,
        '1',
        TRANSCRIPT_RECORD_MARKER_TTL_SECONDS,
      );
      return result === 'OK';
    } catch (error) {
      this.logger.warn({ message: 'transcript_record.claim_failed', error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }

  private async markSessionFinal(consultationId: string, sttSessionId: string): Promise<void> {
    if (!this.redisCache) return;
    try {
      await this.redisCache.setex(sttFinalRedisKey(consultationId, sttSessionId), TRANSCRIPT_RECORD_MARKER_TTL_SECONDS, '1');
    } catch (error) {
      this.logger.warn({ message: 'transcript_record.final_marker_failed', error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async inTransaction<T>(work: (tx: Tx | undefined) => Promise<T>): Promise<T> {
    // Never nest: a caller already inside `runInTransaction` gets its writes on that client.
    const ambient = this.clsService.get(AMBIENT_TRANSACTION_CLS_KEY as never) as Tx | undefined;
    if (ambient) return work(ambient);
    if (!this.unitOfWorkService) return work(undefined);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- repository filters / tx clients are untyped Prisma shapes
    return this.unitOfWorkService.runInTransaction(async (tx: any) => work(tx));
  }

  private parseDate(value: string | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
}
