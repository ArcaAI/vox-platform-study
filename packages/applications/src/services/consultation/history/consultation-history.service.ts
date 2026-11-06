import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  ConsultationApprovalRepository,
  ConsultationAttachmentEntity,
  ConsultationAttachmentRepository,
  ConsultationAttachmentStatus,
  ConsultationEncounterRepository,
  ConsultationEntity,
  ConsultationHistoryReadRepository,
  ConsultationRepository,
  ContextItemRepository,
  ContextItemSource,
  ContextItemType,
  ContextItemVersionRepository,
  GuardrailEvaluationRepository,
  GuardrailNoticeRepository,
  ResourceType,
  SummaryMetaRepository,
  SysEventType,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import {
  ACTIVITY_KINDS,
  type ActivityEntry,
  type ActivityItemEntry,
  type ActivityKind,
  type ActivityAttachmentFailureEntry,
  type ActivityLifecycleEntry,
  type ActivityRunRecord,
  type ActivitySegmentRunEntry,
  type AdminCitedSegment,
  type AdminConsultationAttachment,
  type AdminConsultationAttachmentDetail,
  type AdminNoteProvenance,
  type Aggregates,
  type ConsultationActivityPage,
  type ConsultationProcessing,
  type ConsultationRecording,
  type ConsultationStatus,
  type ConsultationTranscriptPage,
  type ConsultationTranscriptSegment,
  type EncounterRecap,
  type ItemVersionDetail,
  type ItemVersionSummary,
} from '@arcaai/types';
import { BaseService } from '../../../common';
import { clampCursorLimit, decodeCursor, encodeCursor } from '../../../common/cursorPagination';
import { IActiveUserContext } from '../../../interfaces';
import { IActivityRunRecordReader, IActivityRunRecordReaderToken } from '../../ai-activity-run/IAiActivityRunService';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IBlobStorageService } from '../../baseServices/storage/IBlobStorageService';
import { assertPromptInspectorAccess } from '../../composed-prompt/prompt-inspector-access';
import { countGuardrailAggregates, type GuardrailAggregates } from '../../guardrail-evaluation/guardrail-aggregates';
import { IMediaService } from '../../media/media/IMediaService';
import { ContextDtoMapper } from '../context/context.dto.mapper';
import { EncounterKeyFindingsService } from '../key-findings/encounter-key-findings.service';
import { collectCitedSegmentIds } from '../lib/transcript-segments';
import { SummaryDtoMapper } from '../summary/summary.dto.mapper';
import type { VersionDiffResponse } from '../context/dto/version-diff.response';
import type { FeedbackResponse } from '../feedback/dto/feedback.response';
import { ConsultationHistoryDtoMapper as Mapper, ACTIVITY_KIND_ITEM_TYPES, runOutcomeOf } from './consultation-history.dto.mapper';
import { PRESIGNED_READ_TTL_SECONDS, readConsultationRecording, recordingManifestOf } from './consultation-recording';
import { TRANSCRIPT_PAGE_MAX } from './dto/consultation-admin-read.query';
import { buildNoteCoverageGaps, type NoteCoverageGaps } from './note-coverage-gaps';
import { parseStoredLedger, type FactLedgerV1 } from '../fact-ledger/fact-ledger.schema';
import { buildNoteCriticalTermFlags, citedSegmentSeqs, type FlaggedSegment, type NoteCriticalTermFlags } from './note-critical-term-flags';
import { buildRecordingTimeline, type RecordingTimeline } from './recording-timeline';
import {
  ConsultationActivityFeedbackSource,
  ConsultationActivityFeedbackSourceToken,
  type ConsultationActivityQueryInput,
  type ConsultationTranscriptQueryInput,
  type HistoryItemHeader,
  type HistoryItemRow,
  type HistoryReadOptions,
  type HistoryVersionMetaRow,
  IConsultationHistoryService,
} from './IConsultationHistoryService';

export const HISTORY_DEFAULT_LIMIT = 50;
/** Most transcript segments one `segment_run` entry stands for. */
export const HISTORY_SEGMENT_RUN_CAP = 200;
/** Most item bodies one page decrypts (latest versions + run previews); the page ends where this budget ends. */
export const HISTORY_DECRYPT_CAP_PER_PAGE = 50;
const DECRYPT_BATCH = 20;
type GuardrailItemMarker = NonNullable<ActivityItemEntry['guardrailStatus']>;
const DECRYPT_CONCURRENCY = 2;
const RUN_LOOKUP_CONCURRENCY = 4;
const PREVIEW_SEGMENTS = 3;
const PREVIEW_CHARS = 240;
/** Item rows read per round trip while assembling a page. */
const SCAN_BATCH = 200;
/** Rows one page may scan before it stops and hands back a cursor (long segment runs). */
const MAX_ROWS_SCANNED = 5000;
const FEEDBACK_PAGE = 100;
/** TASK-1143 — the finals one page's wall-clock placement reads; a consultation past this leaves later moments unplaced. */
const SEGMENT_ANCHOR_CAP = MAX_ROWS_SCANNED;
const FILE_NAME_DECRYPT_CONCURRENCY = 4;
/** TASK-1143 — the admin plane's fixed flag, for the routes that exist only there. */
const ADMIN_PLANE: HistoryReadOptions = { admin: true };

/**
 * The audit action of the session-detail reads (TASK-1143). Named apart from `consultation_history_read`
 * because the webhook matcher leaves it out: a recording opened is not an event to tell a subscriber.
 */
const SESSION_DETAIL_READ_ACTION = 'consultation_session_detail_read';
const NOTE_ITEM_TYPES: readonly ContextItemType[] = ACTIVITY_KIND_ITEM_TYPES.NOTE ?? [];

function sttSessionIdOf(metaData: unknown): string | null {
  const id = (metaData as { sttSessionId?: unknown } | null | undefined)?.sttSessionId;
  return typeof id === 'string' && id ? id : null;
}

/**
 * The most bodies one stream element can cost the page: a run decrypts up to `PREVIEW_SEGMENTS`
 * (its length is unknown until it is read, so the worst case is reserved), an item one, an audio
 * recording or a synthetic entry none.
 */
function decryptCostOf(element: { source: 'synthetic' } | { source: 'row'; row: HistoryItemRow }, grouping: 'runs' | 'none'): number {
  if (element.source !== 'row') return 0;
  if (element.row.type === ContextItemType.TRANSCRIPT_SEGMENT && grouping === 'runs') return PREVIEW_SEGMENTS;
  return element.row.type === ContextItemType.AUDIO_RECORDING ? 0 : 1;
}
/** Feedback entries read per consultation; feedback is sparse, and the cap only bounds a pathological one. */
const FEEDBACK_SCAN_CAP = 500;

const FORBIDDEN = {
  code: 'CONSULTATION_HISTORY_FORBIDDEN',
  message: 'Consultation history carries patient data and is readable only by a super administrator or a tenant administrator of this tenant.',
};

/** Sources whose items a run summary is looked up for (an ASR agent's output has a producer too). */
const AI_SOURCES = [ContextItemSource.AI, ContextItemSource.TRANSCRIPTION];
/**
 * TASK-1079 (owner OD-2) — what the `aiRuns` filter admits: AI-generated items only. ASR output
 * (source TRANSCRIPTION) is the transcript, not an AI run, and neither are these item types.
 */
const AI_RUN_FILTER_SOURCES = [ContextItemSource.AI];
const NON_AI_RUN_ITEM_TYPES: ReadonlySet<ContextItemType> = new Set([
  ContextItemType.TRANSCRIPT_SEGMENT,
  ContextItemType.FULL_TRANSCRIPT,
  ContextItemType.AUDIO_RECORDING,
]);
/** Version authors that are the platform itself, never a looked-up principal. */
const SYSTEM_ACTOR_IDS: ReadonlySet<string> = new Set(['system', '60000000-0000-0000-0000-000000000000']);
const SYSTEM_ACTOR_LABEL = 'System';

/**
 * TASK-1079 (D-4) — the change source of an item version no row was recorded for, derived from the
 * item instead of the literal `unknown`.
 */
function derivedChangeSource(source: string | undefined | null): string {
  if (source === ContextItemSource.AI) return 'ai_generated';
  if (source === ContextItemSource.TRANSCRIPTION) return 'transcription';
  return 'initial';
}

interface Key {
  at: Date;
  id: string;
}

type StreamElement = (Key & { source: 'row'; row: HistoryItemRow }) | (Key & { source: 'synthetic'; entry: ActivityEntry });

type PendingEntry =
  | { type: 'item'; key: Key; row: HistoryItemRow }
  | { type: 'run'; key: Key; rows: HistoryItemRow[] }
  | { type: 'synthetic'; key: Key; entry: ActivityEntry };

function compareKeys(a: Key, b: Key): number {
  const byTime = a.at.getTime() - b.at.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

async function mapBounded<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Item rows and synthetic entries merged in one `(at, id)` ascending order, rows read lazily in batches. */
class ActivityStream {
  private readonly buffer: HistoryItemRow[] = [];
  private exhausted: boolean;
  private lastRowKey: Key | null;
  private syntheticIndex = 0;
  scanned = 0;

  constructor(
    private readonly fetchRows: (after: Key | null, take: number) => Promise<HistoryItemRow[]>,
    private readonly synthetic: ReadonlyArray<Key & { entry: ActivityEntry }>,
    after: Key | null,
    private readonly batch: number,
    readRows: boolean,
  ) {
    this.lastRowKey = after;
    this.exhausted = !readRows;
  }

  async peek(): Promise<StreamElement | null> {
    if (this.buffer.length === 0 && !this.exhausted) await this.fill();
    const row = this.buffer[0];
    const syn = this.synthetic[this.syntheticIndex];
    const rowKey = row ? { at: row.occurredAt, id: row.id } : null;
    if (rowKey && (!syn || compareKeys(rowKey, syn) <= 0)) return { ...rowKey, source: 'row', row };
    return syn ? { at: syn.at, id: syn.id, source: 'synthetic', entry: syn.entry } : null;
  }

  /** Consume the element `peek` just returned. */
  consume(element: StreamElement): void {
    if (element.source === 'row') this.buffer.shift();
    else this.syntheticIndex += 1;
  }

  private async fill(): Promise<void> {
    const rows = await this.fetchRows(this.lastRowKey, this.batch);
    this.scanned += rows.length;
    if (rows.length < this.batch) this.exhausted = true;
    const last = rows[rows.length - 1];
    if (last) this.lastRowKey = { at: last.occurredAt, id: last.id };
    this.buffer.push(...rows);
  }
}

/**
 * The consultation's history as one oldest-first time series: its items (latest version by
 * default, decrypted under a per-page cap), consecutive transcript segments collapsed into runs,
 * feedback, and the lifecycle derivable from encounters, approvals and the close.
 *
 * The admin plane (`admin: true`) is gated by the prompt-inspector audience and additionally sees
 * the producing AI run of each item and the consultation's aggregates. The business plane relies
 * on the consultation being the caller's tenant's. Every read is audited.
 */
@Injectable()
export class ConsultationHistoryService extends BaseService implements IConsultationHistoryService {
  private readonly logger = new Logger(ConsultationHistoryService.name);

  constructor(
    private readonly consultationRepository: ConsultationRepository,
    private readonly encounterRepository: ConsultationEncounterRepository,
    private readonly approvalRepository: ConsultationApprovalRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly contextItemVersionRepository: ContextItemVersionRepository,
    private readonly historyReads: ConsultationHistoryReadRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() private readonly roleAssignments?: UserRoleAssignmentRepository,
    @Optional() @Inject(ConsultationActivityFeedbackSourceToken) private readonly feedbackSource?: ConsultationActivityFeedbackSource,
    @Optional() @Inject(IActivityRunRecordReaderToken) private readonly runReader?: IActivityRunRecordReader,
    // TASK-1050 — the guardrail counts on the admin aggregates. Unwired ⇒ the aggregates carry none.
    @Optional() @Inject(GuardrailEvaluationRepository) private readonly guardrailEvaluations?: Pick<GuardrailEvaluationRepository, 'count'>,
    // TASK-1078 — `findAll` for the notices on a page's items, `findOpenByConsultation` for `guardrail=open` (reads only).
    @Optional()
    @Inject(GuardrailNoticeRepository)
    private readonly guardrailNotices?: Pick<GuardrailNoticeRepository, 'count'> &
      Partial<Pick<GuardrailNoticeRepository, 'findAll' | 'findOpenByConsultation'>>,
    // The note coverage report (encrypted on SummaryMeta). Unwired ⇒ every note reads as unavailable.
    @Optional()
    @Inject(SummaryMetaRepository)
    private readonly summaryMetas?: SummaryMetaRepository,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // TASK-1143 — the admin plane's links. Unwired ⇒ every part and file answers `url: null`.
    @Optional() @Inject(IMediaService) private readonly mediaService?: IMediaService,
    @Optional() @Inject(IBlobStorageService) private readonly blobStorage?: IBlobStorageService,
    // TASK-1143 — the admin plane's attachment reads. Unwired ⇒ none are listed.
    @Optional() private readonly attachmentRepository?: ConsultationAttachmentRepository,
    // TASK-1074 — each NOTE item's own encounter's Key Findings. Unwired ⇒ NOTE items carry none.
    @Optional() private readonly keyFindings?: EncounterKeyFindingsService,
  ) {
    super(eventEmitter, clsService, ResourceType.Consultation);
  }

  // ── Activity feed ─────────────────────────────────────────────────────────────────────────

  async getActivity(consultationId: string, query: ConsultationActivityQueryInput, options: HistoryReadOptions): Promise<ConsultationActivityPage> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    const consultation = await this.loadConsultation(consultationId, tenantId);

    const limit = clampCursorLimit(query.limit ?? HISTORY_DEFAULT_LIMIT);
    const after = this.parseCursor(query.cursor);
    const kinds = this.parseKinds(query.kinds);
    const grouping = query.grouping ?? 'runs';
    const includeVersions = (query.include ?? []).includes('versions');
    const runFiltered = !!query.agent || !!query.node || !!query.outcome || !!query.stopReason;
    const itemFiltered =
      query.encounterSeq !== undefined ||
      !!query.edited ||
      !!query.aiRuns ||
      query.segmentSeqFrom !== undefined ||
      query.segmentSeqTo !== undefined ||
      runFiltered ||
      !!query.guardrail;
    // TASK-1078 — run and open-notice filters resolve to item ids first (intersected when both are set).
    const ids = await this.filterItemIds(tenantId, consultationId, query);
    const wants = (kind: ActivityKind) => !kinds || kinds.has(kind);

    const itemTypes = (kinds ? [...kinds] : [...ACTIVITY_KINDS])
      .flatMap((kind) => ACTIVITY_KIND_ITEM_TYPES[kind] ?? [])
      .filter((type) => !query.aiRuns || !NON_AI_RUN_ITEM_TYPES.has(type));

    const [encounters, approvals, feedback, lifecycleAudit, failedAttachments] = await Promise.all([
      this.encounterRepository.findByConsultation(consultationId),
      this.approvalRepository.findByConsultation(consultationId),
      this.readFeedback(consultationId),
      wants('LIFECYCLE') && !itemFiltered ? this.historyReads.listLifecycleEvents(tenantId, consultationId) : Promise.resolve([]),
      options.admin && wants('ATTACHMENT') && !itemFiltered ? this.readFailedAttachments(tenantId, consultationId) : Promise.resolve([]),
    ]);

    const synthetic: Array<Key & { entry: ActivityEntry }> = [];
    if (wants('LIFECYCLE') && !itemFiltered) {
      const audited = Mapper.fromLifecycleAudit(lifecycleAudit);
      synthetic.push(...(audited.length > 0 ? audited : Mapper.toLifecycleEntries(encounters, approvals, consultation.closedAt)));
      if (options.admin) synthetic.push(...Mapper.fromProcessingAudit(lifecycleAudit));
    }
    for (const failed of failedAttachments) synthetic.push(Mapper.toAttachmentFailureEntry(failed));
    if (wants('FEEDBACK') && !itemFiltered) {
      for (const record of feedback) synthetic.push({ at: new Date(record.createdAt), id: record.id, entry: Mapper.toFeedbackEntry(record) });
    }
    synthetic.sort(compareKeys);
    const pendingSynthetic = after ? synthetic.filter((entry) => compareKeys(entry, after) > 0) : synthetic;

    const stream = new ActivityStream(
      (from, take) =>
        this.historyReads.pageItems({
          tenantId,
          consultationId,
          after: from,
          take,
          types: itemTypes,
          ...(query.aiRuns ? { sources: AI_RUN_FILTER_SOURCES } : {}),
          ...(query.encounterSeq !== undefined ? { encounterSeq: query.encounterSeq } : {}),
          ...(query.edited ? { editedOnly: true } : {}),
          ...(query.segmentSeqFrom !== undefined ? { segmentSeqFrom: query.segmentSeqFrom } : {}),
          ...(query.segmentSeqTo !== undefined ? { segmentSeqTo: query.segmentSeqTo } : {}),
          ...(ids ? { ids } : {}),
          ...(query.guardrail === 'warned'
            ? { guardrailStatuses: ['WARNED'] }
            : query.guardrail === 'blocked'
              ? { guardrailStatuses: ['BLOCKED', 'WITHHELD'] }
              : {}),
        }),
      pendingSynthetic,
      after,
      Math.min(Math.max(limit + 1, 50), SCAN_BATCH),
      itemTypes.length > 0 && (!ids || ids.length > 0),
    );

    const { pending, hasMore } = await this.assemble(stream, limit, grouping);
    const items = await this.hydrate(pending, { tenantId, consultationId, admin: options.admin, includeVersions, feedback });
    if (options.admin) await this.attachRecordingOffsets(pending, items, tenantId, consultationId);
    const last = pending[pending.length - 1];

    const page: ConsultationActivityPage = {
      consultationId,
      status: consultation.status as unknown as ConsultationStatus,
      processing: consultation.processing as unknown as ConsultationProcessing,
      ...(consultation.processingReason ? { processingReason: consultation.processingReason } : {}),
      encounters: Mapper.toEncounterBlocks(encounters),
      items,
      nextCursor: hasMore && last ? encodeCursor({ k: last.key.at.toISOString(), id: last.key.id }) : null,
      hasMore,
    };
    if (options.admin && !after) page.aggregates = await this.aggregates(tenantId, consultationId, feedback);

    this.audit(consultationId, options, { view: 'activity', entryCount: items.length });
    return page;
  }

  private async assemble(stream: ActivityStream, limit: number, grouping: 'runs' | 'none'): Promise<{ pending: PendingEntry[]; hasMore: boolean }> {
    const pending: PendingEntry[] = [];
    // Bodies this page will decrypt. The page ends where the budget would be exceeded, so an entry
    // is never listed without the body it carries; the cursor picks up from there.
    let decrypts = 0;
    while (pending.length < limit) {
      if (stream.scanned >= MAX_ROWS_SCANNED) return { pending, hasMore: true };
      const element = await stream.peek();
      if (!element) return { pending, hasMore: false };
      const cost = decryptCostOf(element, grouping);
      if (pending.length > 0 && decrypts + cost > HISTORY_DECRYPT_CAP_PER_PAGE) return { pending, hasMore: true };
      decrypts += cost;
      stream.consume(element);

      if (element.source === 'synthetic') {
        pending.push({ type: 'synthetic', key: element, entry: element.entry });
      } else if (grouping === 'runs' && element.row.type === ContextItemType.TRANSCRIPT_SEGMENT) {
        const rows = [element.row];
        while (rows.length < HISTORY_SEGMENT_RUN_CAP) {
          const next = await stream.peek();
          if (
            !next ||
            next.source !== 'row' ||
            next.row.type !== ContextItemType.TRANSCRIPT_SEGMENT ||
            next.row.encounterSeq !== element.row.encounterSeq
          )
            break;
          stream.consume(next);
          rows.push(next.row);
        }
        const tail = rows[rows.length - 1];
        pending.push({ type: 'run', key: { at: tail.occurredAt, id: tail.id }, rows });
      } else {
        pending.push({ type: 'item', key: element, row: element.row });
      }
    }
    return { pending, hasMore: (await stream.peek()) !== null };
  }

  private async hydrate(
    pending: PendingEntry[],
    context: { tenantId: string; consultationId: string; admin: boolean; includeVersions: boolean; feedback: FeedbackResponse[] },
  ): Promise<ActivityEntry[]> {
    const itemRows = pending.flatMap((entry) => (entry.type === 'item' ? [entry.row] : []));

    // Bodies to decrypt, in page order, capped.
    const toDecrypt: string[] = [];
    for (const entry of pending) {
      if (entry.type === 'item' && entry.row.type !== ContextItemType.AUDIO_RECORDING) toDecrypt.push(entry.row.id);
      if (entry.type === 'run') toDecrypt.push(...entry.rows.slice(0, PREVIEW_SEGMENTS).map((row) => row.id));
    }

    const [metaRows, contents] = await Promise.all([
      this.historyReads.listVersionMeta(
        context.tenantId,
        itemRows.map((row) => row.id),
      ),
      this.decryptCapped(context.tenantId, toDecrypt.slice(0, HISTORY_DECRYPT_CAP_PER_PAGE)),
    ]);
    const metaByItem = new Map<string, HistoryVersionMetaRow[]>();
    for (const meta of metaRows) metaByItem.set(meta.contextItemId, [...(metaByItem.get(meta.contextItemId) ?? []), meta]);
    for (const list of metaByItem.values()) list.sort((a, b) => a.versionNumber - b.versionNumber);

    const ratings = new Map<string, { up: number; down: number }>();
    for (const record of context.feedback) {
      if (!record.isLatest || !record.target || (record.rating !== 'up' && record.rating !== 'down')) continue;
      const counts = ratings.get(record.target.contextItemId) ?? { up: 0, down: 0 };
      counts[record.rating] += 1;
      ratings.set(record.target.contextItemId, counts);
    }

    const markers = await this.guardrailMarkers(itemRows);
    const entries = pending.map((entry): ActivityEntry => {
      if (entry.type === 'synthetic') return entry.entry;
      if (entry.type === 'run') return this.toRunEntry(entry.rows, contents);
      const item = this.toItemEntry(entry.row, metaByItem.get(entry.row.id) ?? [], contents, ratings, context.includeVersions);
      if (markers) item.guardrailStatus = markers.get(entry.row.id) ?? 'CLEAN';
      return item;
    });

    // Four independent enrichments, each writing its own fields — run together, not in sequence.
    await Promise.all([
      this.attachAuthorNames(entries, context.admin),
      context.admin ? this.attachGuardrailNotices(entries, context) : undefined,
      this.keyFindings ? this.attachKeyFindings(entries, context.consultationId) : undefined,
      context.admin && this.runReader ? this.attachRuns(entries, context) : undefined,
    ]);
    return entries;
  }

  /**
   * TASK-1074 (key-findings contract) — `keyFindings` + `keyFindingsEncounterSeq` on every NOTE item
   * that carries its content, read for THAT note's encounter and located in THAT content (the
   * broker's per-encounter note read). Enrichment only: a failed read leaves the item without them.
   */
  private async attachKeyFindings(entries: ActivityEntry[], consultationId: string): Promise<void> {
    const notes = entries.filter(
      (entry): entry is ActivityItemEntry => entry.entryType === 'item' && entry.kind === 'NOTE' && typeof entry.latestVersion.content === 'string',
    );
    if (notes.length === 0) return;
    const toInput = (entry: ActivityItemEntry) => ({
      consultationId,
      encounterSeq: entry.encounterSeq,
      content: entry.latestVersion.content as string,
    });
    const warn = (error: unknown) =>
      this.logger.warn(`Key findings unreadable for a NOTE item: ${error instanceof Error ? error.message : String(error)}`);
    const reader = this.keyFindings!;
    // One batched read (one snapshot read, one hygiene election) when the reader offers it; otherwise
    // the per-note reads run concurrently instead of one after another.
    if (typeof reader.forNotes === 'function') {
      try {
        const found = await reader.forNotes(notes.map(toInput));
        notes.forEach((entry, index) => found[index] && Object.assign(entry, found[index]));
      } catch (error) {
        warn(error);
      }
      return;
    }
    await Promise.all(
      notes.map(async (entry) => {
        try {
          const found = await reader.forNote(toInput(entry));
          if (found) Object.assign(entry, found);
        } catch (error) {
          warn(error);
        }
      }),
    );
  }

  /**
   * TASK-1079 (OD-6) — `latestVersion.changedByName` on every item of the page and, on the admin plane
   * (TASK-1143), `actorName` on lifecycle and failed-upload entries: one batched lookup for them all.
   */
  private async attachAuthorNames(entries: ActivityEntry[], admin: boolean): Promise<void> {
    const items = entries.filter((entry): entry is ActivityItemEntry => entry.entryType === 'item');
    const actors = admin
      ? entries.filter(
          (entry): entry is ActivityLifecycleEntry | ActivityAttachmentFailureEntry =>
            (entry.entryType === 'lifecycle' || entry.entryType === 'attachment_failure') && !!entry.actor,
        )
      : [];
    if (items.length === 0 && actors.length === 0) return;
    const names = await this.resolveAuthorNames([
      ...items.map((item) => item.latestVersion.changedBy),
      ...actors.map((entry) => entry.actor?.userId),
    ]);
    for (const item of items) item.latestVersion.changedByName = this.authorName(item.latestVersion.changedBy, names);
    for (const entry of actors) entry.actorName = this.authorName(entry.actor?.userId, names);
  }

  /**
   * TASK-1143 (AC-10) — `recordingOffsetMs` on every entry inside a recorded part: a segment by its own
   * timing, anything else by its wall-clock moment. Enrichment only: a failed read leaves the entries without it.
   */
  private async attachRecordingOffsets(pending: PendingEntry[], entries: ActivityEntry[], tenantId: string, consultationId: string): Promise<void> {
    if (pending.length === 0) return;
    try {
      const needsWallClock = pending.some((entry) => this.segmentRowOf(entry) === null);
      const timeline = await this.loadTimeline(tenantId, consultationId, needsWallClock);
      if (!timeline) return;
      pending.forEach((entry, index) => {
        const segment = this.segmentRowOf(entry);
        const offset = segment
          ? timeline.partOffset({ sttSessionId: sttSessionIdOf(segment.metaData), t0Ms: segment.t0Ms })
          : timeline.wallOffset(entry.key.at);
        if (offset !== undefined) entries[index].recordingOffsetMs = offset;
      });
    } catch (error) {
      this.logger.warn(`Recording offsets unreadable for an activity page: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The transcript segment an entry stands for (a run by its first), or null when it has no audio clock of its own. */
  private segmentRowOf(entry: PendingEntry): HistoryItemRow | null {
    if (entry.type === 'run') return entry.rows[0];
    return entry.type === 'item' && entry.row.type === ContextItemType.TRANSCRIPT_SEGMENT ? entry.row : null;
  }

  /** The consultation's recording timeline, or null with no stored audio. Three small reads, whatever the page holds. */
  private async loadTimeline(tenantId: string, consultationId: string, withAnchors: boolean): Promise<RecordingTimeline | null> {
    const containers = await this.contextItemRepository.findAudioRecordings(consultationId);
    const parts = containers
      .map((item) => recordingManifestOf(item.metaData as Record<string, unknown> | undefined))
      .find((manifest) => !!manifest)?.parts;
    if (!parts?.length) return null;
    const [bindings, anchors] = await Promise.all([
      this.historyReads.listSessionBindings(
        tenantId,
        parts.flatMap((part) => (part.sttSessionId ? [part.sttSessionId] : [])),
      ),
      withAnchors ? this.historyReads.listSegmentAnchors(tenantId, consultationId, SEGMENT_ANCHOR_CAP) : Promise.resolve([]),
    ]);
    return buildRecordingTimeline({ parts, bindings, anchors });
  }

  /** TASK-1143 — the uploads the feed's ATTACHMENT items cannot show, since they never became a context item. */
  private async readFailedAttachments(tenantId: string, consultationId: string): Promise<ConsultationAttachmentEntity[]> {
    if (!this.attachmentRepository) return [];
    const rows = await this.attachmentRepository.findFailedByConsultation(consultationId);
    return rows.filter((row) => row.tenantId === tenantId);
  }

  /** Display names for the given authors; platform markers are never looked up. A failed lookup is an empty map. */
  private async resolveAuthorNames(ids: ReadonlyArray<string | null | undefined>): Promise<Map<string, string>> {
    const lookup = [...new Set(ids.filter((id): id is string => !!id && !SYSTEM_ACTOR_IDS.has(id)))];
    if (lookup.length === 0 || typeof this.historyReads.resolveActorNames !== 'function') return new Map();
    try {
      return await this.historyReads.resolveActorNames(lookup);
    } catch (error) {
      this.logger.warn(`Version author names unreadable: ${error instanceof Error ? error.message : String(error)}`);
      return new Map();
    }
  }

  private authorName(id: string | null | undefined, names: Map<string, string>): string | null {
    if (!id) return null;
    if (SYSTEM_ACTOR_IDS.has(id)) return SYSTEM_ACTOR_LABEL;
    return names.get(id) ?? null;
  }

  /**
   * TASK-1079 (D-3) — the item's current version as served when no version row was recorded for it:
   * the item itself (`synthesized: true`), authored by its creator, never content.
   */
  private synthesizedSummary(item: HistoryItemHeader): ItemVersionSummary {
    return {
      versionNumber: item.currentVersionNumber,
      changeSource: derivedChangeSource(item.source ? String(item.source) : null),
      changedBy: item.createdBy ?? null,
      changeReason: null,
      createdAt: (item.createdAt ?? new Date(0)).toISOString(),
      synthesized: true,
    };
  }

  /**
   * TASK-1050 — the page items' guardrail markers. A row that already carries the column is read as
   * is; otherwise ONE read fetches just the marked (non-CLEAN) items of the page. `null` (no field
   * is set) when the marker cannot be read — the feed never fails on it.
   */
  private async guardrailMarkers(rows: HistoryItemRow[]): Promise<Map<string, GuardrailItemMarker> | null> {
    if (rows.length === 0) return new Map();
    const carried = rows as Array<HistoryItemRow & { guardrailStatus?: string | null }>;
    if (carried.every((row) => typeof row.guardrailStatus === 'string')) {
      return new Map(carried.map((row) => [row.id, row.guardrailStatus as GuardrailItemMarker]));
    }
    const reader = this.contextItemRepository as Partial<Pick<ContextItemRepository, 'findAll'>>;
    if (typeof reader.findAll !== 'function') return null;
    try {
      const marked = (await reader.findAll({
        where: { id: { in: rows.map((row) => row.id) }, guardrailStatus: { not: 'CLEAN' } } as never,
      })) as Array<{ id: string; guardrailStatus?: string | null }>;
      return new Map(marked.map((item) => [item.id, (item.guardrailStatus ?? 'CLEAN') as GuardrailItemMarker]));
    } catch (error) {
      this.logger.warn(`Guardrail markers unreadable for an activity page: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private toItemEntry(
    row: HistoryItemRow,
    metas: HistoryVersionMetaRow[],
    contents: Map<string, string | null>,
    ratings: Map<string, { up: number; down: number }>,
    includeVersions: boolean,
  ): ActivityItemEntry {
    const latest = metas[metas.length - 1];
    const edited = row.currentVersionNumber > 1 || metas.length > 1;
    const entry: ActivityItemEntry = {
      entryType: 'item',
      id: row.id,
      kind: Mapper.kindOf(row.type) ?? 'STRUCTURED',
      encounterSeq: row.encounterSeq ?? null,
      occurredAt: row.occurredAt.toISOString(),
      source: String(row.source),
      latestVersion: {
        number: latest?.versionNumber ?? row.currentVersionNumber,
        ...(contents.has(row.id) ? { content: contents.get(row.id) ?? null } : {}),
        ...(row.mediaId ? { mediaId: row.mediaId } : {}),
        changeSource: latest?.changeSource ?? derivedChangeSource(String(row.source)),
        changedBy: latest?.changedBy ?? row.createdBy ?? null,
        createdAt: (latest?.createdAt ?? row.createdAt).toISOString(),
      },
      versionCount: metas.length || row.currentVersionNumber,
      edited,
    };
    if (row.createdBy) entry.actor = { userId: row.createdBy };
    if (edited && latest) entry.lastEditedAt = latest.createdAt.toISOString();
    if (includeVersions) entry.versions = [...metas].reverse().map((meta) => Mapper.toVersionSummary(meta));
    const counts = ratings.get(row.id);
    if (counts) entry.feedback = counts;
    if (row.segmentSeq !== null && row.segmentSeq !== undefined) {
      entry.segment = { seq: row.segmentSeq, speaker: row.speaker ?? null, t0Ms: row.t0Ms ?? 0, t1Ms: row.t1Ms ?? 0 };
    }
    if (row.mediaId) entry.media = { mediaId: row.mediaId };
    const subType = (row.metaData as { subType?: unknown } | null | undefined)?.subType;
    if (typeof subType === 'string' && subType) entry.metadata = { subType };
    return entry;
  }

  private toRunEntry(rows: HistoryItemRow[], contents: Map<string, string | null>): ActivitySegmentRunEntry {
    const first = rows[0];
    const last = rows[rows.length - 1];
    const preview = rows
      .slice(0, PREVIEW_SEGMENTS)
      .map((row) => contents.get(row.id))
      .filter((text): text is string => !!text)
      .join(' ')
      .slice(0, PREVIEW_CHARS);
    return {
      entryType: 'segment_run',
      runId: first.id,
      encounterSeq: first.encounterSeq ?? 0,
      firstSeq: first.segmentSeq ?? 0,
      lastSeq: last.segmentSeq ?? 0,
      count: rows.length,
      t0Ms: first.t0Ms ?? 0,
      t1Ms: last.t1Ms ?? 0,
      speakers: [...new Set(rows.map((row) => row.speaker).filter((speaker): speaker is string => !!speaker))],
      occurredAt: first.occurredAt.toISOString(),
      preview,
      edited: rows.some((row) => row.currentVersionNumber > 1),
    };
  }

  /** Decrypt in batches (one Vault batch each), at most `DECRYPT_CONCURRENCY` in flight. */
  private async decryptCapped(tenantId: string, ids: string[]): Promise<Map<string, string | null>> {
    const batches: string[][] = [];
    for (let index = 0; index < ids.length; index += DECRYPT_BATCH) batches.push(ids.slice(index, index + DECRYPT_BATCH));
    const maps = await mapBounded(batches, DECRYPT_CONCURRENCY, (batch) => this.historyReads.readContents(tenantId, batch));
    return new Map(maps.flatMap((map) => [...map]));
  }

  /**
   * TASK-1078 — the item ids the run filters (agent / node / outcome / stop reason) and the open-notice
   * filter admit, intersected; `null` when neither is set. A run counts for the item it produced.
   */
  private async filterItemIds(tenantId: string, consultationId: string, query: ConsultationActivityQueryInput): Promise<string[] | null> {
    let ids: string[] | null = null;
    if (query.agent || query.node || query.outcome || query.stopReason) {
      const runs = this.runReader ? await this.runReader.listForConsultation({ tenantId, consultationId }) : [];
      const matched = runs.filter(
        (run) =>
          !!run.contextItemId &&
          (!query.agent || run.agentSlug === query.agent) &&
          (!query.node || run.nodeId === query.node) &&
          (!query.outcome || (!!run.status && runOutcomeOf(run.status) === query.outcome)) &&
          (!query.stopReason || run.stopReason === query.stopReason),
      );
      ids = [...new Set(matched.map((run) => run.contextItemId as string))];
    }
    if (query.guardrail === 'open') {
      const open = this.guardrailNotices?.findOpenByConsultation ? await this.guardrailNotices.findOpenByConsultation(tenantId, consultationId) : [];
      const marked = [...new Set(open.flatMap((notice) => [...(notice.itemIds ?? [])]))];
      ids = ids ? ids.filter((id) => marked.includes(id)) : marked;
    }
    return ids;
  }

  /** TASK-1078 — each item's guardrail notices with their acknowledgement (admin plane; no content). */
  private async attachGuardrailNotices(entries: ActivityEntry[], context: { tenantId: string; consultationId: string }): Promise<void> {
    const items = entries.filter((entry): entry is ActivityItemEntry => entry.entryType === 'item');
    if (items.length === 0 || !this.guardrailNotices?.findAll) return;
    try {
      const notices = await this.guardrailNotices.findAll({
        where: { tenantId: context.tenantId, consultationId: context.consultationId, itemIds: { hasSome: items.map((item) => item.id) } },
        sort: [{ createdAt: 'asc' }, { id: 'asc' }],
      } as never);
      for (const item of items) {
        const marking = notices.filter((notice) => (notice.itemIds ?? []).includes(item.id));
        if (marking.length > 0) item.guardrailNotices = marking.map((notice) => Mapper.toItemGuardrailNotice(notice));
      }
    } catch (error) {
      this.logger.warn(`Guardrail notice lookup failed for the activity feed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async attachRuns(entries: ActivityEntry[], context: { tenantId: string; consultationId: string }): Promise<void> {
    const reader = this.runReader!;
    const targets = entries.filter(
      (entry): entry is ActivityItemEntry => entry.entryType === 'item' && (AI_SOURCES as string[]).includes(entry.source),
    );
    await mapBounded(targets, RUN_LOOKUP_CONCURRENCY, async (entry) => {
      try {
        const producer = await reader.findProducerOf({
          tenantId: context.tenantId,
          consultationId: context.consultationId,
          contextItemId: entry.id,
          versionNumber: entry.latestVersion.number,
        });
        if (producer) entry.run = Mapper.toRunSummary(producer);
      } catch (error) {
        this.logger.warn(`Run lookup failed for an activity item: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  private async aggregates(
    tenantId: string,
    consultationId: string,
    feedback: FeedbackResponse[],
  ): Promise<Aggregates & { guardrail?: GuardrailAggregates }> {
    const [runs, editedItems, guardrail] = await Promise.all([
      this.runReader ? this.runReader.listForConsultation({ tenantId, consultationId }) : Promise.resolve([]),
      this.historyReads.countEditedItems(tenantId, consultationId),
      this.guardrailEvaluations && this.guardrailNotices
        ? countGuardrailAggregates(this.guardrailEvaluations, this.guardrailNotices, tenantId, consultationId)
        : Promise.resolve(null),
    ]);
    const latestRatings = feedback.filter((record) => record.isLatest);
    return {
      aiRunCount: runs.length,
      tokensIn: runs.reduce((sum, run) => sum + (run.tokensIn ?? 0), 0),
      tokensOut: runs.reduce((sum, run) => sum + (run.tokensOut ?? 0), 0),
      costMicros: runs.reduce((sum, run) => sum + Number(run.costMicros ?? 0), 0),
      costBasis: [...new Set(runs.map((run) => run.costBasis).filter((basis): basis is string => !!basis))].sort(),
      editedItems,
      feedbackUp: latestRatings.filter((record) => record.rating === 'up').length,
      feedbackDown: latestRatings.filter((record) => record.rating === 'down').length,
      ...(guardrail ? { guardrail } : {}),
    };
  }

  private async readFeedback(consultationId: string): Promise<FeedbackResponse[]> {
    if (!this.feedbackSource) return [];
    const out: FeedbackResponse[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: FeedbackResponse[]; nextCursor: string | null } = await this.feedbackSource.listForActivity(consultationId, {
        cursor,
        limit: FEEDBACK_PAGE,
      });
      out.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor && out.length < FEEDBACK_SCAN_CAP);
    return out.slice(0, FEEDBACK_SCAN_CAP);
  }

  // ── Versions, runs, recap ─────────────────────────────────────────────────────────────────

  async listItemVersions(consultationId: string, contextItemId: string, options: HistoryReadOptions): Promise<ItemVersionSummary[]> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, contextItemId);
    const metas = await this.historyReads.listVersionMeta(tenantId, [contextItemId]);
    const list =
      metas.length > 0
        ? metas.sort((a, b) => b.versionNumber - a.versionNumber).map((meta) => Mapper.toVersionSummary(meta))
        : [this.synthesizedSummary(item)];
    const names = await this.resolveAuthorNames(list.map((version) => version.changedBy));
    for (const version of list) version.changedByName = this.authorName(version.changedBy, names);
    this.audit(consultationId, options, { view: 'item_versions', contextItemId, versionCount: list.length });
    return list;
  }

  async getItemVersion(
    consultationId: string,
    contextItemId: string,
    versionNumber: number,
    options: HistoryReadOptions,
  ): Promise<ItemVersionDetail> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, contextItemId);
    const version = await this.contextItemVersionRepository.getVersion(contextItemId, versionNumber, tenantId);
    let detail: ItemVersionDetail;
    if (version) {
      detail = Mapper.toVersionDetail(version);
    } else if (versionNumber === item.currentVersionNumber) {
      // TASK-1079 (D-3) — the current version of a readable item never 404s: no row was recorded for
      // it (a write path that kept none), so the item itself is served in its place.
      const contents = await this.historyReads.readContents(tenantId, [contextItemId]);
      const { versionNumber: number, changeSource, changedBy, changeReason, createdAt, synthesized } = this.synthesizedSummary(item);
      detail = {
        contextItemId,
        versionNumber: number,
        content: contents.get(contextItemId) ?? null,
        ...(item.mediaId ? { mediaId: item.mediaId } : {}),
        changeSource,
        changedBy,
        changeReason,
        createdAt,
        synthesized,
      };
    } else {
      throw new NotFoundException(`Version ${versionNumber} not found for context item ${contextItemId}`);
    }
    detail.changedByName = this.authorName(detail.changedBy, await this.resolveAuthorNames([detail.changedBy]));
    this.audit(consultationId, options, { view: 'item_version', contextItemId, versionNumber, ...(detail.synthesized ? { synthesized: true } : {}) });
    return detail;
  }

  async diffItemVersions(
    consultationId: string,
    contextItemId: string,
    versionNumber: number,
    against: number,
    options: HistoryReadOptions,
  ): Promise<VersionDiffResponse> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    await this.loadItem(tenantId, consultationId, contextItemId);
    const [from, to] = await Promise.all([
      this.contextItemVersionRepository.getVersion(contextItemId, against, tenantId),
      this.contextItemVersionRepository.getVersion(contextItemId, versionNumber, tenantId),
    ]);
    if (!from) throw new NotFoundException(`Version ${against} not found for context item ${contextItemId}`);
    if (!to) throw new NotFoundException(`Version ${versionNumber} not found for context item ${contextItemId}`);
    this.audit(consultationId, options, { view: 'item_diff', contextItemId, fromVersion: against, toVersion: versionNumber });
    return { contextItemId, from: ContextDtoMapper.toVersionResponse(from), to: ContextDtoMapper.toVersionResponse(to) };
  }

  async listItemRuns(
    consultationId: string,
    contextItemId: string,
    versionNumber: number | undefined,
    options: HistoryReadOptions,
  ): Promise<ActivityRunRecord[]> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, contextItemId);
    const version = versionNumber ?? item.currentVersionNumber;
    const producer = this.runReader ? await this.runReader.findProducerOf({ tenantId, consultationId, contextItemId, versionNumber: version }) : null;
    this.audit(consultationId, options, { view: 'item_runs', contextItemId, versionNumber: version });
    return producer ? [Mapper.toRunRecord(producer, version)] : [];
  }

  async getRecap(consultationId: string, encounterSeq: number, options: HistoryReadOptions): Promise<EncounterRecap> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const recap = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.ENCOUNTER_RECAP, encounterSeq);
    if (!recap) throw new NotFoundException(`No recap for encounter ${encounterSeq} of consultation ${consultationId}`);

    const meta = (recap.metaData ?? {}) as Record<string, unknown>;
    let ledgerContextItemId = typeof meta.ledgerItemId === 'string' ? meta.ledgerItemId : null;
    if (!ledgerContextItemId) {
      const ledger = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, encounterSeq);
      ledgerContextItemId = ledger?.id ?? '';
    }
    const structured = Mapper.parseRecap(recap.content);

    const recapAudit = { view: 'recap', contextItemId: recap.id, encounterSeq };
    if (options.admin) this.auditSessionDetail(consultationId, recapAudit);
    else this.audit(consultationId, options, recapAudit);
    return {
      encounterSeq,
      contextItemId: recap.id,
      versionNumber: recap.currentVersionNumber,
      text: structured ? structured.text : (recap.content ?? ''),
      ...(structured ? { sections: structured.sections } : {}),
      generatedAt: recap.updatedAt.toISOString(),
      ledgerContextItemId,
    };
  }

  // ── Note coverage gaps ────────────────────────────────────────────────────────────────────

  async getNoteCoverageGaps(consultationId: string, noteId: string, options: HistoryReadOptions): Promise<NoteCoverageGaps> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, noteId);
    if (item.type !== ContextItemType.RAW_SUMMARY) throw new NotFoundException(`Note ${noteId} not found`);

    const meta = this.summaryMetas ? await this.summaryMetas.findByContextItem(noteId) : null;
    let report: unknown = null;
    let noteContent: string | null = null;
    if (meta?.encryptedCoverageReport) {
      if (!this.secretsService) throw new Error('SecretsService is not wired; the coverage report cannot be decrypted');
      const [plaintext, contents] = await Promise.all([
        this.summaryMetas!.decryptFieldsFromEntity(meta, this.secretsService),
        this.historyReads.readContents(tenantId, [noteId]),
      ]);
      report = plaintext.coverageReport;
      noteContent = contents.get(noteId) ?? null;
    }
    const note = await this.contextItemRepository.findByIdOrNull(noteId);
    const ledger = await this.readNoteLedger(tenantId, consultationId, note?.encounterSeq ?? null, report);
    const result = buildNoteCoverageGaps({ noteId, consultationId, encounterSeq: note?.encounterSeq ?? null, report, noteContent, ledger });
    if (report !== null && !result.available) {
      // Shape only: the gap wording is clinical.
      this.logger.warn({ message: 'Stored note coverage report did not match hope.note_coverage.v1; served as unavailable', consultationId, noteId });
    }
    this.audit(consultationId, options, {
      view: 'note_coverage_gaps',
      contextItemId: noteId,
      available: result.available,
      gapCount: result.counts.total,
      safetyCriticalCount: result.counts.safetyCritical,
    });
    return result;
  }

  /** BUG-068 — the ledger behind the warn-only gaps. They are an extra, so a failed read leaves them out. */
  private async readNoteLedger(tenantId: string, consultationId: string, encounterSeq: number | null, report: unknown): Promise<FactLedgerV1 | null> {
    if (report === null || encounterSeq === null) return null;
    try {
      const item = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, encounterSeq);
      if (!item) return null;
      return parseStoredLedger((await this.historyReads.readContents(tenantId, [item.id])).get(item.id));
    } catch (error) {
      this.logger.warn({
        message: 'Fact ledger not read for the coverage view; served without its unstated facts',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  // ── Note critical-term flags ──────────────────────────────────────────────────────────────

  async getNoteCriticalTermFlags(consultationId: string, noteId: string, options: HistoryReadOptions): Promise<NoteCriticalTermFlags> {
    await this.assertReadable(options);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, noteId);
    if (item.type !== ContextItemType.RAW_SUMMARY) throw new NotFoundException(`Note ${noteId} not found`);

    const noteContent = (await this.historyReads.readContents(tenantId, [noteId])).get(noteId) ?? null;
    const meta = this.summaryMetas ? await this.summaryMetas.findByContextItem(noteId) : null;
    let report: unknown = null;
    if (meta?.encryptedCoverageReport && this.secretsService) {
      report = (await this.summaryMetas!.decryptFieldsFromEntity(meta, this.secretsService)).coverageReport;
    }

    // Only a flagged segment the note cites is decrypted. An edited segment's positions no longer fit its text.
    const flagged = (await this.contextItemRepository.findSegments(consultationId)).flatMap((segment) => {
      const flags = (segment.metaData as { criticalTermFlags?: FlaggedSegment['flags'] } | null)?.criticalTermFlags;
      return flags?.length && segment.currentVersionNumber === 1 && segment.segmentSeq != null
        ? [{ id: segment.id, segmentSeq: segment.segmentSeq, flags }]
        : [];
    });
    const cited = new Set(citedSegmentSeqs(noteContent ?? ''));
    const citedFlagged = flagged.filter((segment) => cited.has(segment.segmentSeq));
    const texts = await this.decryptCapped(
      tenantId,
      citedFlagged.map((segment) => segment.id),
    );

    const result = buildNoteCriticalTermFlags({
      noteId,
      consultationId,
      noteContent,
      report,
      segments: citedFlagged.map(({ id, segmentSeq, flags }) => ({ segmentSeq, flags, text: texts.get(id) ?? null })),
      transcriptFlagCount: flagged.reduce((sum, segment) => sum + segment.flags.length, 0),
    });
    this.audit(consultationId, options, {
      view: 'note_critical_term_flags',
      contextItemId: noteId,
      available: result.available,
      flaggedLineCount: result.counts.flaggedLines,
      flagCount: result.counts.flags,
    });
    return result;
  }

  // ── Admin session detail (TASK-1143) ──────────────────────────────────────────────────────

  async getRecording(consultationId: string, query: { resign?: boolean } = {}): Promise<ConsultationRecording> {
    await this.assertReadable(ADMIN_PLANE);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const containers = await this.contextItemRepository.findAudioRecordings(consultationId);
    const recording = await readConsultationRecording(
      consultationId,
      containers.map((item) => ({
        id: item.id,
        currentVersionNumber: item.currentVersionNumber,
        metadata: item.metaData as Record<string, unknown> | undefined,
      })),
      { media: this.mediaService, blob: this.blobStorage, logger: this.logger },
    );
    this.auditSessionDetail(consultationId, {
      view: 'recording',
      contextItemId: recording.contextItemId,
      partCount: recording.parts.length,
      audioRecordingIds: recording.parts.map((part) => part.audioRecordingId),
      ...(query.resign ? { resign: true } : {}),
    });
    return recording;
  }

  async getTranscript(consultationId: string, query: ConsultationTranscriptQueryInput): Promise<ConsultationTranscriptPage> {
    await this.assertReadable(ADMIN_PLANE);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);

    const limit = Math.min(query.limit ?? TRANSCRIPT_PAGE_MAX, TRANSCRIPT_PAGE_MAX);
    const rows = await this.historyReads.pageItems({
      tenantId,
      consultationId,
      after: this.parseCursor(query.cursor),
      take: limit + 1,
      types: [ContextItemType.TRANSCRIPT_SEGMENT],
      ...(query.encounterSeq !== undefined ? { encounterSeq: query.encounterSeq } : {}),
      ...(query.seqs ? { segmentSeqs: [...query.seqs] } : {}),
    });
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const items = await this.toTranscriptSegments(tenantId, consultationId, page);
    const last = page[page.length - 1];
    this.auditSessionDetail(consultationId, {
      view: 'transcript',
      segmentCount: items.length,
      ...(query.seqs ? { seqCount: query.seqs.length } : {}),
    });
    return {
      consultationId,
      items,
      nextCursor: hasMore && last ? encodeCursor({ k: last.occurredAt.toISOString(), id: last.id }) : null,
      hasMore,
    };
  }

  /**
   * Segments `fromSeq` to `toSeq`, in number order, as `getTranscript` serves them. Neither gated nor
   * audited: the live transcript stream checks its reader before it opens and audits the open, once.
   */
  async readSegmentRange(tenantId: string, consultationId: string, fromSeq: number, toSeq: number): Promise<ConsultationTranscriptSegment[]> {
    const rows = await this.historyReads.pageItems({
      tenantId,
      consultationId,
      after: null,
      take: toSeq - fromSeq + 1,
      types: [ContextItemType.TRANSCRIPT_SEGMENT],
      segmentSeqFrom: fromSeq,
      segmentSeqTo: toSeq,
    });
    const items = await this.toTranscriptSegments(tenantId, consultationId, rows);
    return items.sort((a, b) => a.idx - b.idx);
  }

  private async toTranscriptSegments(tenantId: string, consultationId: string, rows: HistoryItemRow[]): Promise<ConsultationTranscriptSegment[]> {
    const [contents, timeline] = await Promise.all([
      this.decryptCapped(
        tenantId,
        rows.map((row) => row.id),
      ),
      this.readableTimeline(tenantId, consultationId),
    ]);
    return rows.map((row): ConsultationTranscriptSegment => {
      const meta = (row.metaData ?? {}) as Record<string, unknown>;
      return {
        id: row.id,
        idx: row.segmentSeq ?? 0,
        encounterSeq: row.encounterSeq ?? null,
        offsetMs: timeline ? timeline.segmentOffset({ sttSessionId: sttSessionIdOf(meta), t0Ms: row.t0Ms }) : (row.t0Ms ?? 0),
        durationMs: Math.max(0, (row.t1Ms ?? 0) - (row.t0Ms ?? 0)),
        speaker: row.speaker ?? null,
        text: contents.get(row.id) ?? null,
        ...(meta.crossMicDuplicateOf ? { crossMicDuplicate: true } : {}),
      };
    });
  }

  /** The timeline, or null when it cannot be read: a transcript stays readable at its own `t0Ms`. */
  private async readableTimeline(tenantId: string, consultationId: string): Promise<RecordingTimeline | null> {
    try {
      return await this.loadTimeline(tenantId, consultationId, false);
    } catch (error) {
      this.logger.warn(`Recording timeline unreadable for a transcript page: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async listAttachments(consultationId: string): Promise<AdminConsultationAttachment[]> {
    await this.assertReadable(ADMIN_PLANE);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const rows = this.attachmentRepository ? await this.attachmentRepository.findByConsultation(consultationId) : [];
    const own = rows.filter((row) => row.tenantId === tenantId);
    const [fileNames, names] = await Promise.all([
      mapBounded(own, FILE_NAME_DECRYPT_CONCURRENCY, (row) => this.readFileName(row)),
      this.resolveAuthorNames(own.map((row) => row.createdBy)),
    ]);
    const list = own.map((row, index) => Mapper.toAdminAttachment(row, fileNames[index], this.authorName(row.createdBy, names)));
    this.auditSessionDetail(consultationId, { view: 'attachments', attachmentCount: list.length });
    return list;
  }

  async getAttachment(consultationId: string, attachmentId: string): Promise<AdminConsultationAttachmentDetail> {
    await this.assertReadable(ADMIN_PLANE);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const row = await this.attachmentRepository?.findByIdOrNull(attachmentId);
    if (!row || row.tenantId !== tenantId || row.consultationId !== consultationId)
      throw new NotFoundException(`Attachment ${attachmentId} not found`);

    const [fileName, names, link] = await Promise.all([
      this.readFileName(row),
      this.resolveAuthorNames([row.createdBy]),
      this.presignAttachment(row),
    ]);
    const detail = { ...Mapper.toAdminAttachment(row, fileName, this.authorName(row.createdBy, names)), ...link };
    this.auditSessionDetail(consultationId, {
      view: 'attachment_open',
      attachmentId,
      kind: detail.kind,
      status: detail.status,
      urlIssued: detail.url !== null,
    });
    return detail;
  }

  /** The client's file name, decrypted; null when none was stored or it cannot be read. */
  private async readFileName(row: ConsultationAttachmentEntity): Promise<string | null> {
    if (!row.encryptedFileName || !this.secretsService) return null;
    try {
      return await this.attachmentRepository!.decryptFileName(row, this.secretsService);
    } catch (error) {
      this.logger.warn(`Attachment file name unreadable: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** A READY file's presigned link; anything else, or a link that cannot be signed, answers nulls. */
  private async presignAttachment(row: ConsultationAttachmentEntity): Promise<{ url: string | null; expiresAt: string | null }> {
    if (row.status !== ConsultationAttachmentStatus.READY || !this.blobStorage) return { url: null, expiresAt: null };
    try {
      const expiresAt = new Date(Date.now() + PRESIGNED_READ_TTL_SECONDS * 1000).toISOString();
      const url = await this.blobStorage.presignGet({ bucket: row.bucketName, key: row.objectKey, expiresInSeconds: PRESIGNED_READ_TTL_SECONDS });
      return { url, expiresAt };
    } catch (error) {
      this.logger.warn(`Attachment ${row.id} could not be presigned: ${error instanceof Error ? error.message : String(error)}`);
      return { url: null, expiresAt: null };
    }
  }

  async getNoteProvenance(consultationId: string, noteId: string): Promise<AdminNoteProvenance> {
    await this.assertReadable(ADMIN_PLANE);
    const tenantId = this.requireTenant();
    await this.loadConsultation(consultationId, tenantId);
    const item = await this.loadItem(tenantId, consultationId, noteId);
    if (!NOTE_ITEM_TYPES.includes(item.type)) throw new NotFoundException(`Note ${noteId} not found`);

    const meta = this.summaryMetas ? await this.summaryMetas.findByContextItem(noteId) : null;
    if (!meta) {
      this.auditSessionDetail(consultationId, { view: 'note_provenance', contextItemId: noteId, hasProvenance: false, citedSegmentCount: 0 });
      return {
        contextItemId: noteId,
        modelName: null,
        redactionApplied: null,
        entityFaithfulnessScore: null,
        coverageScore: null,
        ragTriadScore: null,
        sensorScores: null,
        citationsMap: null,
        generatedAt: null,
        citedSegments: [],
      };
    }
    const cited = await this.historyReads.listCitedTranscriptSegments(
      tenantId,
      consultationId,
      collectCitedSegmentIds(meta.citationsMap as Record<string, unknown> | null | undefined),
    );
    const timeline = cited.length > 0 ? await this.readableTimeline(tenantId, consultationId) : null;
    const citedSegments = cited.map(({ sttSessionId, ...segment }): AdminCitedSegment => ({
      ...segment,
      recordingOffsetMs: timeline ? timeline.sessionOffset(sttSessionId, segment.t0Ms) : null,
    }));
    this.auditSessionDetail(consultationId, {
      view: 'note_provenance',
      contextItemId: noteId,
      hasProvenance: true,
      citedSegmentCount: citedSegments.length,
    });
    return { ...(SummaryDtoMapper.toProvenanceResponse(meta) as Omit<AdminNoteProvenance, 'citedSegments'>), citedSegments };
  }

  // ── Gate, existence, parsing, audit ───────────────────────────────────────────────────────

  /** Admin plane only, and FIRST: the answer never depends on a row. */
  private async assertReadable(options: HistoryReadOptions): Promise<void> {
    if (!options.admin) return;
    await assertPromptInspectorAccess(
      {
        user: this.requestUser,
        serviceAccount: (this.clsService as unknown as { get(key: string): unknown }).get('serviceAccount'),
        tenantId: this.tenantId ?? '',
        roleAssignments: this.roleAssignments,
        logger: this.logger,
      },
      FORBIDDEN,
    );
  }

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');
    return tenantId;
  }

  /** The consultation, or 404 when it is unknown or another tenant's. */
  private async loadConsultation(consultationId: string, tenantId: string): Promise<ConsultationEntity> {
    const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
    if (!consultation || consultation.tenantId !== tenantId) throw new NotFoundException(`Consultation ${consultationId} not found`);
    return consultation;
  }

  /** The item, or 404 when it is unknown or belongs to another consultation. */
  private async loadItem(tenantId: string, consultationId: string, contextItemId: string): Promise<HistoryItemHeader> {
    const item = await this.historyReads.findItem(tenantId, contextItemId);
    if (!item || item.consultationId !== consultationId) throw new NotFoundException(`Context item ${contextItemId} not found`);
    return item;
  }

  private parseCursor(cursor: string | undefined): Key | null {
    if (!cursor) return null;
    const decoded = decodeCursor(cursor);
    const at = decoded ? new Date(decoded.k) : null;
    if (!decoded || !at || Number.isNaN(at.getTime())) throw new BadRequestException('Invalid cursor');
    return { at, id: decoded.id };
  }

  private parseKinds(kinds: ConsultationActivityQueryInput['kinds']): Set<ActivityKind> | null {
    if (!kinds || kinds.length === 0) return null;
    const unknown = kinds.filter((kind) => !(ACTIVITY_KINDS as readonly string[]).includes(kind));
    if (unknown.length > 0) throw new BadRequestException(`Unknown activity kind: ${unknown.join(', ')}`);
    return new Set(kinds as ActivityKind[]);
  }

  /** Ids and counts only — never content. */
  private audit(consultationId: string, options: HistoryReadOptions, data: Record<string, unknown>): void {
    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: consultationId,
      forceAuditLog: true,
      data: { action: 'consultation_history_read', consultationId, plane: options.admin ? 'admin' : 'business', ...data },
    });
  }

  /** Ids and counts only, like `audit`: same row, except that no webhook hears about it. */
  private auditSessionDetail(consultationId: string, data: Record<string, unknown>): void {
    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: consultationId,
      forceAuditLog: true,
      data: { action: SESSION_DETAIL_READ_ACTION, consultationId, plane: 'admin', ...data },
    });
  }
}
