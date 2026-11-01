import { ResourceType, SysEventType, TranscriptionJobRepository, UserRoleAssignmentRepository } from '@arcaai/domains';
import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { assertPromptInspectorAccess } from '../../composed-prompt/prompt-inspector-access';
import type {
  TranscriptionJobDetailResponse,
  TranscriptionJobDetailSegmentResponse,
  TranscriptionJobDetailServedByResponse,
  TranscriptionJobDetailWordResponse,
} from './dto/job-detail.response';

const DETAIL_FORBIDDEN = {
  code: 'TRANSCRIPTION_DETAIL_FORBIDDEN',
  message: 'A transcription’s detail carries patient speech and is readable only by a super administrator or a tenant administrator of this tenant.',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function msBetween(from: Date | null | undefined, to: Date | null | undefined): number | undefined {
  if (!from || !to) return undefined;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** `resolvedSpec.audioFrontEnd.<stage>.enabled`, or undefined when the snapshot says nothing. */
function stageEnabled(spec: Record<string, unknown> | null, stage: 'vad' | 'denoise' | 'diarization'): boolean | undefined {
  const value = asRecord(asRecord(spec?.audioFrontEnd)?.[stage])?.enabled;
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * The words apps/stt recorded (`word_timestamps`, seconds), in the engine's spelling mapped to the
 * frozen one. A word without a finite start/end is dropped — it cannot be placed on the timeline.
 */
function wordsOf(metadata: Record<string, unknown>): TranscriptionJobDetailWordResponse[] {
  const raw = metadata.word_timestamps;
  if (!Array.isArray(raw)) return [];
  const words: TranscriptionJobDetailWordResponse[] = [];
  for (const item of raw) {
    const word = asRecord(item);
    const start = finite(word?.start_time);
    const end = finite(word?.end_time);
    if (!word || typeof word.word !== 'string' || start === undefined || end === undefined) continue;
    const confidence = finite(word.confidence);
    words.push({ word: word.word, start, end, ...(confidence !== undefined ? { confidence } : {}) });
  }
  return words;
}

/**
 * The consumer-shaped segments apps/stt persisted (`transcript_segments`: `t0Ms`/`t1Ms`, `speaker`,
 * `text` — `TranscriptionResult.build_transcript_segments`), in SECONDS so they share the words'
 * unit. `null` when the blob carries none (an older worker).
 */
function segmentsOf(metadata: Record<string, unknown>): Array<{ start: number; end: number; speakerId?: string; text: string }> | null {
  const raw = metadata.transcript_segments;
  if (!Array.isArray(raw)) return null;
  const segments: Array<{ start: number; end: number; speakerId?: string; text: string }> = [];
  for (const item of raw) {
    const segment = asRecord(item);
    const t0 = finite(segment?.t0Ms);
    const t1 = finite(segment?.t1Ms);
    if (!segment || t0 === undefined || t1 === undefined) continue;
    const speakerId = nonEmpty(segment.speaker);
    segments.push({ start: t0 / 1000, end: t1 / 1000, ...(speakerId ? { speakerId } : {}), text: typeof segment.text === 'string' ? segment.text : '' });
  }
  return segments;
}

/** Each word goes to the segment its START falls in (the last segment's end is inclusive). */
function assignWords(
  segments: Array<{ start: number; end: number }>,
  words: TranscriptionJobDetailWordResponse[],
): TranscriptionJobDetailWordResponse[][] {
  const out = segments.map(() => [] as TranscriptionJobDetailWordResponse[]);
  for (const word of words) {
    const index = segments.findIndex(
      (segment, i) => word.start >= segment.start && (word.start < segment.end || (i === segments.length - 1 && word.start <= segment.end)),
    );
    if (index >= 0) out[index].push(word);
  }
  return out;
}

function servedByOf(value: unknown): TranscriptionJobDetailServedByResponse | undefined {
  const served = asRecord(value);
  if (!served || typeof served.chainIndex !== 'number' || (served.source !== 'primary' && served.source !== 'fallback')) return undefined;
  return {
    chainIndex: served.chainIndex,
    source: served.source,
    modelSlug: (served.modelSlug as string | null | undefined) ?? null,
    provider: (served.provider as string | null | undefined) ?? null,
    engine: (served.engine as string | null | undefined) ?? null,
  };
}

/**
 * TASK-1114 OD-10 / AC-14 — the admin read of ONE transcription job's detail.
 *
 * Where the data lives (verified 2026-10-31): apps/stt's batch worker posts
 * `TranscriptionResult.to_dict()` as `resultMetadata` on completion, and the gateway persists it
 * ONLY as Vault-Transit ciphertext (`TranscriptionJob.encryptedResultMetadata`). That blob carries
 * `transcript_segments` (text + speaker + ms), `word_timestamps` (word + confidence, seconds),
 * `language`, `language_probability` and `duration_seconds`. Timing, counts, the stage flags
 * (`resolvedSpec.audioFrontEnd`) and `servedBy` are plain columns. No migration was needed.
 *
 * Audience: SUPER_ADMIN, or TENANT_ADMIN of the working tenant — checked BEFORE the row is read,
 * so a lower role gets the same 403 whether the id exists or not. A foreign or unknown job is one
 * 404. Masked by default; `reveal` unmasks and is audited (`ResourceViewed`, `forceAuditLog`), the
 * agent-run-history posture.
 */
@Injectable()
export class TranscriptionJobDetailService extends BaseService {
  private readonly logger = new Logger(TranscriptionJobDetailService.name);

  constructor(
    private readonly jobRepository: TranscriptionJobRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() private readonly roleAssignments?: UserRoleAssignmentRepository,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {
    super(eventEmitter, clsService, ResourceType.TranscriptionJob);
  }

  async getDetail(id: string, reveal: boolean): Promise<TranscriptionJobDetailResponse> {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('A working tenant is required to read a transcription job.');
    // Privilege before existence: the answer does not vary by row, so it cannot leak one.
    // A service account is refused outright: the prompt inspector's service-account pass is earned by
    // the MANAGE scope on its own routes, while this controller's machine scope is a metadata READ.
    if (this.requestServiceAccount) throw new ForbiddenException(DETAIL_FORBIDDEN);
    await assertPromptInspectorAccess(
      {
        user: this.requestUser,
        tenantId,
        roleAssignments: this.roleAssignments as never,
        logger: this.logger,
      },
      DETAIL_FORBIDDEN,
    );

    const job = await this.jobRepository.findByIdOrNull(id);
    if (!job || job.tenantId !== tenantId) throw new NotFoundException(`Transcription job ${id} not found`);

    const metadata = await this.readMetadata(job);
    const payload: TranscriptionJobDetailResponse['payload'] = metadata ? 'present' : 'absent';
    if (reveal && payload === 'present') {
      // Audited BEFORE the answer leaves: every unmasked read of a transcript is on record.
      this.broadcastSysEvent(SysEventType.ResourceViewed, {
        resourceId: job.id,
        forceAuditLog: true,
        data: { action: 'reveal', jobId: job.id },
      });
    }
    const masked = !reveal;

    const spec = asRecord(job.resolvedSpec);
    const durationSeconds = finite(metadata?.duration_seconds);
    const languageCode = nonEmpty(metadata?.language);
    const languageProbability = finite(metadata?.language_probability);
    const servedBy = servedByOf(job.servedBy);
    const agentSlug = nonEmpty(asRecord(spec?.agent)?.slug);

    return {
      jobId: job.id,
      status: String(job.status),
      ...(agentSlug ? { agentSlug } : {}),
      ...(job.agentVersionId ? { agentVersionId: job.agentVersionId } : {}),
      queuedAt: job.queuedAt,
      startedAt: job.startedAt ?? null,
      completedAt: job.completedAt ?? null,
      queueWaitMs: msBetween(job.queuedAt, job.startedAt),
      processingMs: msBetween(job.startedAt, job.completedAt),
      audio: {
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...optionalFlag('vadApplied', stageEnabled(spec, 'vad')),
        ...optionalFlag('denoiseApplied', stageEnabled(spec, 'denoise')),
        ...optionalFlag('diarizationApplied', stageEnabled(spec, 'diarization')),
      },
      ...(languageCode ? { language: { code: languageCode, ...(languageProbability !== undefined ? { probability: languageProbability } : {}) } } : {}),
      ...(typeof job.resultWordCount === 'number' ? { wordCount: job.resultWordCount } : {}),
      ...(typeof job.resultCharCount === 'number' ? { charCount: job.resultCharCount } : {}),
      ...(servedBy ? { servedBy } : {}),
      retryCount: job.retryCount ?? 0,
      maxRetries: job.maxRetries ?? 0,
      segments: metadata ? this.segments(metadata, masked) : null,
      masked,
      payload,
    };
  }

  private segments(metadata: Record<string, unknown>, masked: boolean): TranscriptionJobDetailSegmentResponse[] | null {
    const segments = segmentsOf(metadata);
    if (!segments) return null;
    if (masked) return segments.map(({ text: _text, ...rest }) => ({ ...rest, text: null }));
    const words = assignWords(segments, wordsOf(metadata));
    return segments.map((segment, index) => ({ ...segment, words: words[index] }));
  }

  /** The decrypted result metadata, or null when the job holds none (or it cannot be decrypted here). */
  private async readMetadata(job: { encryptedResultMetadata?: unknown }): Promise<Record<string, unknown> | null> {
    if (!job.encryptedResultMetadata) return null;
    if (!this.secretsService) {
      this.logger.warn('No secrets provider is wired; a transcription job’s result metadata cannot be decrypted for the detail read.');
      return null;
    }
    const { resultMetadata } = await this.jobRepository.decryptFieldsFromEntity(job as never, this.secretsService);
    return asRecord(resultMetadata);
  }
}

function optionalFlag<K extends string>(key: K, value: boolean | undefined): Partial<Record<K, boolean>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, boolean>);
}
